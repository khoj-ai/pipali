/**
 * Run Executor
 *
 * Transport-agnostic run execution. Publishes events to a ConversationEventBus.
 * Extracted from ws.ts to decouple runs from WebSocket connections.
 */

import type { User } from '../db/schema';
import type { ConfirmationPreferences, ConfirmationContext, ConfirmationPersistence } from '../processor/confirmation';
import type { QueuedMessage, StopReason } from '../routes/ws/message-types';
import { type ConversationEventBus, type RunHandle, createRunHandle } from './conversation-event-bus';
import { runResearchWithConversation, ResearchPausedError } from '../processor/research-runner';
import { PlatformBillingError } from '../http/billing-errors';
import { PlatformAuthError } from '../http/platform-fetch';
import { atifConversationService, type ConversationRole } from '../processor/conversation/atif/atif.service';
import type { ATIFStep } from '../processor/conversation/atif/atif.types';
import { buildSystemPrompt, FIRST_CONVERSATION_KEY, ModelRefusalError } from '../processor/director';
import { loadUserContext } from '../user-context';
import { loadMemorySettings } from '../memory/settings';
import { loadCatalogue } from '../memory';
import { maybeDream } from '../memory/dream';
import { isFirstRunEasterEgg, maxIterations as defaultMaxIterations } from '../utils';
import { setSessionActive, setSessionInactive, updateSessionReasoning } from '../sessions';
import { createConfirmationCallback } from '../routes/ws/confirmation-manager';
import { recordVoiceMode } from './voice-mode';
import { createChildLogger } from '../logger';
import { getServer } from '../server-instance';
import { pushRunComplete } from '../push';
import { someoneIsPresent } from './presence';

const log = createChildLogger({ component: 'run-executor' });

export interface ExecuteRunOptions {
    bus: ConversationEventBus;
    conversationId: string;
    user: typeof User.$inferSelect;
    userMessage?: string;
    /** Saved with userMessage, never with messages queued after it: extra on its step, and a system step right after it */
    userMessageContext?: {
        extra: Record<string, unknown>;
        systemStep: { message: string; extra: Record<string, unknown> };
    };
    runId: string;
    clientMessageId: string;
    confirmationPreferences: ConfirmationPreferences;
    chatModelId?: number;
    chatModelAlias?: string;
    /** Whether the client sending userMessage is in voice mode */
    voiceMode?: boolean;
    /** Record this run's confirmations so they outlive the socket carrying them (automations) */
    confirmationPersistence?: ConfirmationPersistence;
}

/**
 * Sanitize error message for client display.
 */
function sanitizeErrorForClient(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('Failed query:')) {
        return 'A database error occurred. Please try again.';
    }
    const maxLength = 300;
    if (message.length > maxLength) {
        return message.slice(0, maxLength / 2) + '...' + message.slice(-maxLength / 2);
    }
    return message;
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

/** A model alias belongs to one queued run; omitting it explicitly returns to the concrete model. */
function resolveQueuedModel(
    currentChatModelId: number | undefined,
    next: Pick<QueuedMessage, 'chatModelId' | 'chatModelAlias'>,
): [chatModelId: number | undefined, chatModelAlias: string | undefined] {
    return [next.chatModelId ?? currentChatModelId, next.chatModelAlias];
}

function ensureUniqueRunId(
    runHandle: RunHandle,
): { runId: string; suggestedRunId?: string } {
    // With bus-based model, collisions between queued run IDs are checked here
    const runIdInUse = new Set<string>();
    for (const qm of runHandle.queuedMessages) runIdInUse.add(qm.runId);

    if (!runIdInUse.has(runHandle.runId)) {
        return { runId: runHandle.runId };
    }

    const regenerated = crypto.randomUUID();
    return { runId: regenerated, suggestedRunId: runHandle.runId };
}

async function ensureSystemPromptPersisted(
    conversationId: string,
    userId: number,
    conversationRole: ConversationRole,
    userMessage?: string,
): Promise<string | undefined> {
    const conversation = await atifConversationService.getConversation(conversationId);
    const hasSystem = !!conversation?.trajectory.steps.some(s => s.source === 'system');
    if (hasSystem) return undefined;

    const isFirstEverConversation = (!!userMessage && isFirstRunEasterEgg(userMessage))
        || (await atifConversationService.countUserConversations(userId)) <= 1;

    const userContext = await loadUserContext();
    const { memoriesEnabled } = await loadMemorySettings(userId);
    const systemPrompt = await buildSystemPrompt({
        location: userContext.location,
        language: userContext.language,
        username: userContext.name,
        userContext: userContext.instructions,
        modelName: conversation?.trajectory.agent.model_name,
        isFirstEverConversation,
        conversationRole,
        // Only reached for a conversation without a system prompt, so this is its baseline
        memoryCatalogue: memoriesEnabled ? await loadCatalogue() : undefined,
        memoriesEnabled,
    });

    // Recorded, as later runs rebuild the prompt and could no longer count it as the first
    await atifConversationService.addStep(
        conversationId, 'system', systemPrompt,
        undefined, undefined, undefined, undefined, undefined,
        isFirstEverConversation ? { [FIRST_CONVERSATION_KEY]: true } : undefined,
    );
    return systemPrompt;
}

async function persistUserMessage(
    bus: ConversationEventBus,
    conversationId: string,
    runId: string,
    clientMessageId: string,
    message: string,
    context?: ExecuteRunOptions['userMessageContext'],
): Promise<number> {
    const userStep = await atifConversationService.addStep(
        conversationId, 'user', message,
        undefined, undefined, undefined, undefined, undefined, context?.extra,
    );
    if (context) {
        const { message: systemMessage, extra } = context.systemStep;
        await atifConversationService.addStep(
            conversationId, 'system', systemMessage,
            undefined, undefined, undefined, undefined, undefined, extra,
        );
    }
    bus.publish({
        type: 'user_step_saved',
        conversationId,
        runId,
        clientMessageId,
        stepId: userStep.step_id,
        message,
    });
    return userStep.step_id;
}

/**
 * Take the updates delivered to a run in flight, for its next model call.
 *
 * An update is saved as it arrives, which can be ahead of a reply the model was already
 * writing without it. It moves to where the model first reads it, so later runs replay
 * the same order: anything else misses the prompt cache and voids the reasoning since.
 */
async function claimInjectedSteps(conversationId: string, runHandle: RunHandle): Promise<ATIFStep[]> {
    const steps = runHandle.injectedSteps.splice(0);
    try {
        const moved = await atifConversationService.moveStepsToEnd(conversationId, steps.map(step => step.step_id));
        return moved.length > 0 ? moved : steps;
    } catch (error) {
        log.warn({ err: error, conversationId }, 'Failed to move updates to where the run read them');
        return steps;
    }
}

/**
 * Execute a run on a conversation, publishing all events to the bus.
 * Handles queued messages by looping internally.
 */
export async function executeRun(options: ExecuteRunOptions): Promise<void> {
    const { bus, conversationId, user, confirmationPreferences, confirmationPersistence } = options;
    let userMessage: string | undefined = options.userMessage;
    let userMessageContext = options.userMessageContext;
    let voiceMode = options.voiceMode;
    let runId = options.runId;
    let clientMessageId = options.clientMessageId;
    let currentChatModelId = options.chatModelId;
    let currentChatModelAlias = options.chatModelAlias;
    let carryOverQueue: QueuedMessage[] = [];

    while (true) {
        const runHandle = createRunHandle(runId, clientMessageId, conversationId);
        // Carry over remaining queued messages from previous run
        if (carryOverQueue.length > 0) {
            runHandle.queuedMessages = carryOverQueue;
            runHandle.stopMode = 'soft';
            runHandle.stopReason = 'soft_interrupt';
            carryOverQueue = [];
        }
        bus.activeRun = runHandle;
        // A hard stop ends the run on the spot (see stopConversationRun) and the next one
        // may start while this one unwinds. From then on the bus and the conversation's
        // active state belong to that run, so this one finishes quietly.
        const ownsBus = () => bus.activeRun === runHandle;

        const { runId: runIdAuthoritative, suggestedRunId: suggestedRunIdOverride } =
            ensureUniqueRunId(runHandle);

        if (runIdAuthoritative !== runHandle.runId) {
            runHandle.runId = runIdAuthoritative;
        }

        const runStartedEvent = {
            type: 'run_started' as const,
            conversationId,
            runId: runIdAuthoritative,
            clientMessageId: runHandle.clientMessageId,
            ...(suggestedRunIdOverride ? { suggestedRunId: suggestedRunIdOverride } : {}),
        };
        bus.publish(runStartedEvent);

        // Broadcast to all connected clients so the home page discovers new runs
        // without requiring navigation or polling.
        getServer()?.publish('runs', JSON.stringify(runStartedEvent));

        setSessionActive(conversationId);

        // Resolved per run rather than once, so a conversation that becomes Home or a
        // delegated task picks up the right framing on its next run.
        const conversationRole = await atifConversationService
            .getConversationRole(conversationId, user)
            .catch(() => 'manual' as ConversationRole);

        let systemPromptOverride: string | undefined;
        try {
            systemPromptOverride = await ensureSystemPromptPersisted(conversationId, user.id, conversationRole, userMessage);
        } catch (error) {
            log.error({ err: error, conversationId }, 'Failed to persist system prompt');
        }

        const confirmationContext: ConfirmationContext = {
            requestConfirmation: createConfirmationCallback(bus, conversationId, runHandle, confirmationPersistence),
            preferences: confirmationPreferences,
        };
        runHandle.confirmationContext = confirmationContext;

        let preemptedToQueuedRun = false;
        let shouldStartNextFromQueueAfterComplete = false;
        let queuedAfterComplete: QueuedMessage[] = [];

        try {
            if (isNonEmptyString(userMessage)) {
                runHandle.userStepId = await persistUserMessage(
                    bus, conversationId, runIdAuthoritative, runHandle.clientMessageId, userMessage, userMessageContext);
                // After the message: ahead of a conversation's first message, it would read as part of the system prompt
                if (voiceMode !== undefined) await recordVoiceMode(conversationId, voiceMode);
                userMessage = undefined;
                userMessageContext = undefined;
                voiceMode = undefined;
            }

            const runner = runResearchWithConversation({
                conversationId,
                user,
                maxIterations: defaultMaxIterations,
                abortSignal: runHandle.abortController.signal,
                confirmationContext,
                systemPrompt: systemPromptOverride,
                chatModelId: currentChatModelId,
                chatModelAlias: currentChatModelAlias,
                conversationRole,
                runId: runIdAuthoritative,
                // Claimed, not copied: what a run leaves unclaimed is what wakes the
                // conversation once it settles (see parent-inbox).
                drainInjectedSteps: () => claimInjectedSteps(conversationId, runHandle),
                onStreamEvent: (event) => {
                    if (!ownsBus()) return;
                    if (event.kind === 'tool_call') {
                        bus.publish({
                            type: 'tool_call_progress',
                            conversationId,
                            runId: runIdAuthoritative,
                            data: { callId: event.callId, name: event.name, argChars: event.argChars },
                        });
                        return;
                    }
                    bus.publish({
                        type: event.kind === 'reasoning' ? 'reasoning_delta' : 'text_delta',
                        conversationId,
                        runId: runIdAuthoritative,
                        data: { delta: event.delta },
                    });
                },
            });

            let iteratorResult = await runner.next();
            while (!iteratorResult.done) {
                const iteration = iteratorResult.value;

                // Still drained, so the stopped run settles its history as before
                if (!ownsBus()) {
                    iteratorResult = await runner.next();
                    continue;
                }

                if (iteration.isToolCallStart) {
                    if (iteration.compactionSummary) {
                        bus.publish({
                            type: 'compaction',
                            conversationId,
                            runId: runIdAuthoritative,
                            data: { summary: iteration.compactionSummary },
                        });
                    }
                    bus.publish({
                        type: 'step_start',
                        conversationId,
                        runId: runIdAuthoritative,
                        data: {
                            thought: iteration.thought,
                            message: iteration.message,
                            toolCalls: iteration.toolCalls,
                        },
                    });

                    const reasoning = iteration.message || iteration.thought;
                    if (reasoning) updateSessionReasoning(conversationId, reasoning);

                    iteratorResult = await runner.next();
                    continue;
                }

                if (iteration.toolCalls.length > 0) {
                    bus.publish({
                        type: 'step_end',
                        conversationId,
                        runId: runIdAuthoritative,
                        data: {
                            thought: iteration.thought,
                            message: iteration.message,
                            toolCalls: iteration.toolCalls,
                            toolResults: iteration.toolResults ?? [],
                            stepId: iteration.stepId!,
                            metrics: iteration.metrics,
                        },
                    });
                } else if (iteration.compactionSummary) {
                    bus.publish({
                        type: 'compaction',
                        conversationId,
                        runId: runIdAuthoritative,
                        data: { summary: iteration.compactionSummary },
                    });
                }

                // Check for mid run soft-interrupt
                if (iteration.toolCalls.length > 0 && runHandle.stopMode === 'soft' && runHandle.queuedMessages.length > 0) {
                    bus.publish({
                        type: 'run_stopped',
                        conversationId,
                        runId: runIdAuthoritative,
                        reason: 'soft_interrupt',
                    });

                    await runner.return(undefined as any);
                    preemptedToQueuedRun = true;
                    break;
                }

                iteratorResult = await runner.next();
            }

            if (preemptedToQueuedRun) {
                setSessionInactive(conversationId);
                const [next, ...rest] = runHandle.queuedMessages;
                if (next) {
                    runId = next.runId;
                    clientMessageId = next.clientMessageId;
                    userMessage = next.message;
                    [currentChatModelId, currentChatModelAlias] = resolveQueuedModel(currentChatModelId, next);
                    carryOverQueue = rest;
                    continue;
                }
                bus.onRunFinished();
                return;
            }

            if (!iteratorResult!.done) {
                continue;
            }

            if (!ownsBus()) return;

            const result = iteratorResult!.value;
            if (result) {
                // Someone at a screen is told by the app. Delegated tasks stay quiet: the
                // conversation they report into announces itself.
                const worthPushing = !someoneIsPresent() && conversationRole !== 'delegated';
                bus.publish({
                    type: 'run_complete',
                    conversationId,
                    runId: runIdAuthoritative,
                    data: {
                        response: result.response,
                        stepId: result.stepId,
                        billingError: result.billingError,
                    },
                });
                if (worthPushing && user) pushRunComplete(user.id, result.response, conversationId);
            }

            // Check if there are queued messages to process after completion
            queuedAfterComplete = runHandle.queuedMessages;
            shouldStartNextFromQueueAfterComplete = runHandle.stopMode === 'soft' && queuedAfterComplete.length > 0;

            setSessionInactive(conversationId);

            if (shouldStartNextFromQueueAfterComplete) {
                const [next, ...rest] = queuedAfterComplete;
                if (next) {
                    runId = next.runId;
                    clientMessageId = next.clientMessageId;
                    userMessage = next.message;
                    [currentChatModelId, currentChatModelAlias] = resolveQueuedModel(currentChatModelId, next);
                    carryOverQueue = rest;
                    continue;
                }
            }

            bus.onRunFinished();

            // A settled run is the moment new material exists and nobody is waiting on
            // the turn. Whether it is time to consolidate is the dream's own business, but
            // one started out of budget would only be refused.
            if (!result?.billingError) void maybeDream(user);
            return;
        } catch (error) {
            // The stop that ended this run has already reported it
            if (!ownsBus()) return;

            if (error instanceof PlatformBillingError) {
                bus.publish({
                    type: 'billing_error',
                    conversationId,
                    runId: runIdAuthoritative,
                    error: error.details,
                });
                setSessionInactive(conversationId);
                bus.onRunFinished();
                return;
            }

            if (error instanceof PlatformAuthError) {
                bus.publish({
                    type: 'auth_error',
                    conversationId,
                    runId: runIdAuthoritative,
                    error: { code: 'session_expired', message: error.message },
                });
                setSessionInactive(conversationId);
                bus.onRunFinished();
                return;
            }

            if (error instanceof ResearchPausedError) {
                const reason: StopReason = runHandle.stopMode === 'hard'
                    ? (runHandle.stopReason ?? 'user_stop')
                    : 'disconnect';

                bus.publish({
                    type: 'run_stopped',
                    conversationId,
                    runId: runIdAuthoritative,
                    reason,
                });

                const shouldAutoStart = reason === 'soft_interrupt'
                    && runHandle.queuedMessages.length > 0;

                setSessionInactive(conversationId);

                if (shouldAutoStart) {
                    const [next, ...rest] = runHandle.queuedMessages;
                    if (next) {
                        runId = next.runId;
                        clientMessageId = next.clientMessageId;
                        userMessage = next.message;
                        [currentChatModelId, currentChatModelAlias] = resolveQueuedModel(currentChatModelId, next);
                        carryOverQueue = rest;
                        continue;
                    }
                }

                bus.onRunFinished();
                return;
            }

            const refusal = error instanceof ModelRefusalError ? error.refusal : undefined;
            if (refusal) log.warn({ conversationId, refusal }, 'Model declined the request');
            else log.error({ err: error, conversationId }, 'Run error');
            bus.publish({
                type: 'run_stopped',
                conversationId,
                runId: runIdAuthoritative,
                reason: 'error',
                error: sanitizeErrorForClient(error),
                ...(refusal && { refusal }),
            });

            setSessionInactive(conversationId);
            bus.onRunFinished();
            return;
        } finally {
            runHandle.settle();
        }
    }
}
