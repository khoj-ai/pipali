/**
 * Shared Research Runner
 *
 * This module provides a shared function for running research with conversation persistence.
 * It's used by:
 * - api.ts: Simple non-streaming research
 * - ws.ts: Streaming research with callbacks
 * - automation executor: Automation-triggered research
 *
 * This consolidates the common pattern of:
 * 1. Loading conversation from DB
 * 2. Running the research loop
 * 3. Adding ATIF steps for each iteration
 * 4. Handling the final response
 */

import { User } from '../db/schema';
import { research, ResearchPausedError } from './director';
import { atifConversationService, type ConversationRole } from './conversation/atif/atif.service';
import type { LlmStreamEvent } from './conversation/conversation';
import { addStepToTrajectory } from './conversation/atif/atif.utils';
import { maxIterations as defaultMaxIterations } from '../utils';
import { loadUserContext } from '../user-context';
import { loadMemorySettings } from '../memory/settings';
import { loadCatalogue, memoryPathsExtra, resolveMemoryContext, surfacedMemories, MEMORY_RECALL_KIND } from '../memory';
import { recallMemories } from '../memory/recall';
import { extendMcpCatalog, mcpCatalogExtra, readMcpCatalog, resolveMcpInventoryContext } from './actor/search_tools';
import { conversationStartedAt, resolveClockContext } from './clock';
import { resolveStepLimitReset, resolveStepLimitWarning } from './step-limit';
import { getMcpToolDefinitions, isMcpServerConnecting } from './mcp';
import type { ResearchIteration } from './director/types';
import type { ATIFStep } from './conversation/atif/atif.types';
import { COMPACTION_SOURCE_STEPS_KEY, PLATFORM_NOTICE_KIND, RAW_OUTPUT_MODEL_KEY } from './conversation/utils';
import type { ConfirmationContext } from './confirmation';
import type { BillingErrorDetails } from '../http/billing-errors';
import { createChildLogger } from '../logger';
import { routineHistoryPolicy, routineHistoryView } from '../automation/history';
import { foldRoutineHistory } from '../automation/summary';

const log = createChildLogger({ component: 'research-runner' });

export { ResearchPausedError };

export interface ResearchRunnerOptions {
    /** The conversation ID to run research on */
    conversationId: string;
    /** The user running the research */
    user: typeof User.$inferSelect;
    /** User message to add before running research */
    userMessage?: string;
    /** Maximum number of iterations (default: from utils) */
    maxIterations?: number;
    /** Abort signal for pause support */
    abortSignal?: AbortSignal;
    /** Optional system prompt override (persisted at run start by caller) */
    systemPrompt?: string;
    /** Confirmation context for dangerous operations */
    confirmationContext?: ConfirmationContext;
    /** Chat model ID to use for this conversation */
    chatModelId?: number;
    /** Row-less platform model alias to use for this run */
    chatModelAlias?: string;
    /** Unique ID of current research run */
    runId?: string;
    /** Home, a delegated task, or an ordinary chat */
    conversationRole?: ConversationRole;
    /**
     * Returns and clears the steps delivered to this conversation mid-run, so the
     * running loop picks them up instead of only the next run seeing them.
     */
    drainInjectedSteps?: () => Promise<ATIFStep[]>;
    /** Callback when tool calls are about to start (before execution) */
    onToolCallStart?: (iteration: ResearchIteration) => void;
    /** Callback when an iteration completes (after execution) */
    onIteration?: (iteration: ResearchIteration) => void;
    /** Callback to update reasoning/thought display */
    onReasoning?: (thought: string) => void;
    /** Callback when user message is persisted to DB (provides step_id for deletion) */
    onUserMessagePersisted?: (stepId: number) => void;
    /** Live signals from the model's response stream, for real-time UI updates */
    onStreamEvent?: (event: LlmStreamEvent) => void;
}

export interface ResearchRunnerResult {
    /** The final response text */
    response: string;
    /** Number of iterations completed */
    iterationCount: number;
    /** The conversation ID */
    conversationId: string;
    /** Step ID of the final response in ATIF trajectory */
    stepId: number;
    /** Set when the account ran out of budget and the response only wraps up */
    billingError?: BillingErrorDetails;
}

/**
 * Run research on a conversation and persist results to DB.
 *
 * This is an async generator that yields iterations as they complete.
 * The final result can be obtained by consuming all iterations.
 *
 * @example
 * // Simple usage (api.ts style)
 * const runner = runResearchWithConversation({ conversationId, user });
 * let result: ResearchRunnerResult | undefined;
 * for await (const iteration of runner) {
 *   // Optionally process iterations
 * }
 * result = runner.result;
 *
 * @example
 * // Streaming usage (ws.ts style)
 * const runner = runResearchWithConversation({
 *   conversationId,
 *   user,
 *   onToolCallStart: (iter) => sendToClient({ type: 'tool_call_start', data: iter }),
 *   onIteration: (iter) => sendToClient({ type: 'iteration', data: iter }),
 * });
 * for await (const iteration of runner) {
 *   // Iterations are handled via callbacks
 * }
 */
export async function* runResearchWithConversation(
    options: ResearchRunnerOptions
): AsyncGenerator<ResearchIteration, ResearchRunnerResult> {
    const {
        conversationId,
        user,
        userMessage,
        maxIterations = defaultMaxIterations,
        abortSignal,
        systemPrompt,
        confirmationContext,
        onToolCallStart,
        onIteration,
        onReasoning,
        onUserMessagePersisted,
        onStreamEvent,
    } = options;

    // Load conversation from DB
    const conversation = await atifConversationService.getConversation(conversationId);

    if (!conversation) {
        throw new Error('Conversation not found');
    }

    const trajectory = conversation.trajectory;
    // Memories recalled anywhere in the conversation stay recalled, in context or not
    const recalledBefore = surfacedMemories(trajectory.steps);

    // A routine's run is given only the history its routine keeps. Everything from here
    // on reads and extends that view, while new steps still land in the whole conversation.
    const historyPolicy = await routineHistoryPolicy(conversationId);
    if (historyPolicy?.mode === 'summarized') {
        // Before the run is given its summary, bring it up to the runs it leaves out
        trajectory.extra = await foldRoutineHistory({
            conversationId,
            steps: trajectory.steps,
            extra: trajectory.extra,
            keep: historyPolicy.runs,
            user,
            chatModelId: options.chatModelId,
        });
    }
    const history = historyPolicy ? routineHistoryView(trajectory.steps, historyPolicy, trajectory.extra) : undefined;
    if (history) trajectory.steps = history.steps;

    // Check if this is a new conversation (no system prompt yet) or existing
    const isNewConversation = !trajectory.steps.some(s => s.source === 'system');

    // Add memory context to trajectory
    const { memoriesEnabled } = await loadMemorySettings(user.id);
    const { memoryCatalogue, systemSteps } = await resolveMemoryContext({
        steps: trajectory.steps,
        memoriesEnabled,
        isNewConversation,
        freshBaseline: history?.freshCatalogue,
    });

    // Requests carry the external tools in the conversation's catalog, not the ones
    // connected now, so tools that connected since are added to it and any change is
    // announced. Non-fatal: MCP servers must not cost the user their turn.
    const resolveMcpChanges = async () => {
        try {
            const connected = await getMcpToolDefinitions();
            const saved = readMcpCatalog(trajectory.extra);
            const catalog = extendMcpCatalog(saved, connected);
            if (catalog !== saved) {
                const extra = mcpCatalogExtra(catalog);
                trajectory.extra = { ...trajectory.extra, ...extra };
                await atifConversationService.mergeExtra(conversationId, extra);
            }
            // Without a system prompt yet, the one about to be written lists the current tools
            if (!trajectory.steps.some(step => step.source === 'system')) return [];
            return resolveMcpInventoryContext({
                steps: trajectory.steps, catalog, connected, isConnecting: isMcpServerConnecting,
            }).systemSteps;
        } catch (error) {
            log.warn({ err: error, conversationId }, 'Failed to resolve MCP tool changes');
            return [];
        }
    };
    const mcpSteps = await resolveMcpChanges();

    const persistSystemSteps = async (steps: Array<{ message: string; extra: Record<string, unknown> }>) => {
        for (const step of steps) {
            const persistedStep = await atifConversationService.addStep(
                conversationId,
                'system',
                step.message,
                undefined, // no metrics
                undefined, // no tool calls
                undefined, // no observation
                undefined, // no reasoning
                undefined, // no raw
                step.extra
            );
            trajectory.steps.push(persistedStep);
        }
    };

    // Only messages from a compaction step onward are sent to the model. It summarizes
    // every step before it, so it records how many there were: a later deletion among
    // them leaves it describing history that is gone
    const persistCompaction = async (summary: string) => {
        log.info({ conversationId }, 'Inserting compaction step');
        const compactionStep = await atifConversationService.addStep(
            conversationId, 'user', summary,
            undefined, undefined, undefined, undefined, undefined,
            { is_compaction: true, [COMPACTION_SOURCE_STEPS_KEY]: await atifConversationService.countSteps(conversationId) },
        );
        trajectory.steps.push(compactionStep);
    };

    // Save what the platform added to the context ahead of the response written with it, so
    // later requests replay it: the response can answer it, and reads oddly without it
    const persistAddedContext = async ({ compactionSummary, systemNotice }: ResearchIteration) => {
        if (compactionSummary) await persistCompaction(compactionSummary);
        if (systemNotice) await persistSystemSteps([{ message: systemNotice, extra: { kind: PLATFORM_NOTICE_KIND } }]);
    };

    // The clock goes first, so what follows reads as announced at that time
    await persistSystemSteps([
        ...resolveClockContext(trajectory.steps).systemSteps,
        ...systemSteps,
        ...mcpSteps,
        ...resolveStepLimitReset(trajectory.steps, maxIterations),
    ]);

    // For existing conversations, persist user message immediately.
    // For new conversations, we add to in-memory first, then persist after system prompt.
    if (userMessage) {
        if (isNewConversation) {
            // Add to in-memory only - will persist after system prompt for correct ordering
            addStepToTrajectory(trajectory, 'user', userMessage);
        } else {
            // Existing conversation - persist immediately
            const userStep = await atifConversationService.addStep(
                conversationId,
                'user',
                userMessage,
            );
            trajectory.steps.push(userStep);
            // Notify client of user message step_id for deletion support
            if (onUserMessagePersisted) {
                onUserMessagePersisted(userStep.step_id);
            }
        }
    }

    // Proactively recall memories relevant to the user's message, injected as a
    // persisted system step after the user turn - appended, kept for the life of
    // the conversation, each memory at most once (memory-architecture.md §5).
    let pendingRecallStep: { message: string; extra: Record<string, unknown> } | undefined;
    if (memoriesEnabled) {
        const lastUserMessage = trajectory.steps.findLast(
            s => s.source === 'user' && s.extra?.is_compaction !== true)?.message;
        if (lastUserMessage) {
            const recall = await recallMemories(lastUserMessage, recalledBefore);
            if (recall && isNewConversation) {
                // The system prompt is not persisted yet; a recall step persisted now
                // would precede it and read as part of the base prompt on later turns.
                // Hold it in memory and persist it once the user turn is.
                addStepToTrajectory(trajectory, 'system', recall.message).extra = recall.extra;
                pendingRecallStep = recall;
            } else if (recall) {
                const recallStep = await atifConversationService.addStep(
                    conversationId,
                    'system',
                    recall.message,
                    undefined, // no metrics
                    undefined, // no tool calls
                    undefined, // no observation
                    undefined, // no reasoning
                    undefined, // no raw
                    recall.extra,
                );
                trajectory.steps.push(recallStep);
            }
        }
    }

    let finalResponse = '';
    let finalThought: ResearchIteration['thought'];
    let finalMetrics: ResearchIteration['metrics'];
    let finalRaw: ResearchIteration['raw'];
    let finalRawModel: ResearchIteration['rawModel'];
    let billingError: ResearchIteration['billingError'];
    let iterationCount = 0;
    let systemPromptPersisted = false;

    // ID to track research run
    const runId = options.runId ?? crypto.randomUUID();

    // Load user context for personalization
    const userContext = await loadUserContext();

    // The prompt is rebuilt every iteration but states the conversation's start, so it
    // stays a stable cache prefix while the clock steps carry the time since
    const startedAt = conversationStartedAt(trajectory.steps) ?? new Date();

    // Run research loop
    for await (const iteration of research({
        chatHistory: trajectory,
        maxIterations,
        startedAt,
        username: userContext.name,
        location: userContext.location,
        language: userContext.language,
        userContext: userContext.instructions,
        memoryCatalogue,
        // Behind a routine's compaction boundary the catalogue is listed as it is now
        currentMemoryCatalogue: historyPolicy && memoriesEnabled ? loadCatalogue : undefined,
        memoriesEnabled,
        user,
        systemPrompt,
        abortSignal,
        confirmationContext,
        chatModelId: options.chatModelId,
        chatModelAlias: options.chatModelAlias,
        conversationId,
        conversationRole: options.conversationRole,
        runId,
        onStreamEvent,
        drainInjectedSteps: options.drainInjectedSteps,
    })) {
        // On first iteration (new conversation), persist system prompt and user message to DB
        // System prompt is persisted first to maintain correct ordering: system → user → agent
        if (iteration.systemPrompt && !systemPromptPersisted) {
            const systemStep = await atifConversationService.addStep(
                conversationId,
                'system',
                iteration.systemPrompt,
            );
            // Insert system prompt at start of in-memory trajectory
            trajectory.steps.unshift(systemStep);

            // Now persist the user message (which was added to in-memory earlier)
            if (userMessage) {
                const userStep = await atifConversationService.addStep(
                    conversationId,
                    'user',
                    userMessage,
                );
                // Replace the temporary in-memory user step with the DB version
                const userStepIndex = trajectory.steps.findLastIndex(s => s.source === 'user');
                if (userStepIndex >= 0) {
                    trajectory.steps[userStepIndex] = userStep;
                }
                // Notify client of user message step_id for deletion support
                if (onUserMessagePersisted) {
                    onUserMessagePersisted(userStep.step_id);
                }
            }

            // Persist the recall step held back until the turn it follows existed
            if (pendingRecallStep) {
                const recallStep = await atifConversationService.addStep(
                    conversationId,
                    'system',
                    pendingRecallStep.message,
                    undefined, // no metrics
                    undefined, // no tool calls
                    undefined, // no observation
                    undefined, // no reasoning
                    undefined, // no raw
                    pendingRecallStep.extra,
                );
                const recallIndex = trajectory.steps.findLastIndex(s => s.extra?.kind === MEMORY_RECALL_KIND);
                if (recallIndex >= 0) {
                    trajectory.steps[recallIndex] = recallStep;
                }
                pendingRecallStep = undefined;
            }
            systemPromptPersisted = true;
        }

        // Update reasoning if callback provided
        if (iteration.thought && onReasoning) {
            onReasoning(iteration.thought);
        }

        // Handle tool call start (before execution)
        if (iteration.isToolCallStart) {
            if (onToolCallStart) {
                onToolCallStart(iteration);
            }
            yield iteration;
            continue;
        }

        // Count iterations (after tool execution completes)
        iterationCount++;

        // Check for final response (no tool calls means model is done)
        if (iteration.toolCalls.length === 0) {
            await persistAddedContext(iteration);

            finalResponse = iteration.message || '';
            finalThought = iteration.thought;
            finalMetrics = iteration.metrics;
            finalRaw = iteration.raw;
            finalRawModel = iteration.rawModel;
            billingError = iteration.billingError;

            // If there's a thought with the final response, yield it for display
            if (iteration.thought || iteration.message) {
                const thoughtIteration: ResearchIteration = {
                    thought: iteration.thought,
                    message: iteration.message,
                    toolCalls: [],
                    toolResults: [],
                };
                if (onIteration) {
                    onIteration(thoughtIteration);
                }
                yield thoughtIteration;
            }
        } else if (iteration.toolResults) {
            await persistAddedContext(iteration);

            // Persist to DB and update in-memory trajectory so the director sees it in the next iteration
            const agentStep = await atifConversationService.addStep(
                conversationId,
                'agent',
                iteration.message ?? '',
                iteration.metrics,
                iteration.toolCalls,
                { results: iteration.toolResults },
                iteration.thought,
                iteration.raw,
                {
                    [RAW_OUTPUT_MODEL_KEY]: iteration.rawModel,
                    // A memory the model opened or wrote is in context, so recall skips it
                    ...memoryPathsExtra(iteration.toolCalls),
                },
            );
            trajectory.steps.push(agentStep);

            // A long run crosses into a new time of day, or sees a server connect, like a later turn does
            await persistSystemSteps([
                ...resolveClockContext(trajectory.steps).systemSteps,
                ...await resolveMcpChanges(),
                ...resolveStepLimitWarning(iterationCount, maxIterations),
            ]);

            // Include the step_id in the iteration for the client to use as message identifier
            const iterationWithStepId = { ...iteration, stepId: agentStep.step_id };

            if (onIteration) {
                onIteration(iterationWithStepId);
            }
            yield iterationWithStepId;
        }
    }

    // If no final response was generated after retries, return an empty response
    if (!finalResponse) {
        log.warn({ conversationId, iterationCount, rawOutputTypes: finalRaw?.map((item: any) => item.type) }, 'Model returned no message after retries, return empty response');
        finalResponse = '';
    }

    // Add final response as the last agent step
    const finalStep = await atifConversationService.addStep(
        conversationId,
        'agent',
        finalResponse,
        finalMetrics,
        undefined,
        undefined,
        finalThought,
        finalRaw,
        { [RAW_OUTPUT_MODEL_KEY]: finalRawModel },
    );

    return {
        response: finalResponse,
        iterationCount,
        conversationId,
        stepId: finalStep.step_id,
        billingError,
    };
}
