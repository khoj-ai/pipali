import { getDefaultChatModel, getChatModelById } from '../../db';
import { User, type ChatModelWithApi } from '../../db/schema';
import { type ToolDefinition, type ChatMessage, type LlmStreamEvent, type ResponseWithThought } from './conversation';
import { generateChatmlMessagesWithContext } from './utils';
import type { Responses } from 'openai/resources/responses/responses';
import { sendMessageToGpt } from './openai';
import type { ATIFTrajectory } from './atif/atif.types';
import { withTokenRefresh, PlatformAuthError } from '../../http/platform-fetch';
import { isAuthenticated, getPlatformUrl } from '../../auth';
import { createChildLogger } from '../../logger';

const log = createChildLogger({ component: 'llm' });

// Test mock interface - set by E2E test preload scripts via globalThis.
// `history` lets a scenario react to earlier tool results, e.g. feeding an id returned
// by one tool call into the next. `messages` is the request as a provider would receive
// it, so a scenario can stand in for provider-side validation of it.
declare global {
    var __pipaliMockLLM:
        | ((query: string, ctx?: {
            conversationId?: string;
            sessionId?: string;
            runId?: string;
            history?: ATIFTrajectory;
            messages?: ChatMessage[];
        }) => ResponseWithThought | Promise<ResponseWithThought>)
        | undefined;
}

export async function sendMessageToModel(
    // Context
    query: string | string[],
    history?: ATIFTrajectory,
    systemMessage?: string,
    // Model Config
    tools?: ToolDefinition[],
    toolChoice: string = 'auto',
    deepThought: boolean = false,
    fastMode: boolean = false,
    user?: typeof User.$inferSelect,
    chatModelId?: number,
    conversationId?: string,
    runId?: string,
    onStreamEvent?: (event: LlmStreamEvent) => void,
    chatModelAlias?: string,
    abortSignal?: AbortSignal,
) {
    // Check for test mock (E2E tests inject this via preload)
    if (globalThis.__pipaliMockLLM) {
        const actualQuery = (typeof query === 'string' ? query : query.join('\n\n'))
            || history?.steps?.findLast(s => s.source === 'user')?.message || '';
        log.debug({ query: actualQuery.substring(0, 50) }, 'Using mock LLM');
        return globalThis.__pipaliMockLLM(actualQuery, {
            conversationId,
            sessionId: history?.session_id,
            runId,
            history,
            messages: generateChatmlMessagesWithContext(query, history?.steps, systemMessage),
        });
    }

    // Resolve model: use conversation's chatModelId if provided, otherwise user's default
    let chatModelWithApi: ChatModelWithApi | undefined;
    if (chatModelId) {
        chatModelWithApi = await getChatModelById(chatModelId) ?? await getDefaultChatModel(user);
    } else {
        chatModelWithApi = await getDefaultChatModel(user);
    }

    if (!chatModelWithApi) {
        log.error('No chat model configured');
        throw new Error('No chat model configured.');
    }

    const requestedModelName = chatModelAlias ?? chatModelWithApi.chatModel.name;
    const modelName = chatModelAlias ?? chatModelWithApi.chatModel.friendlyName ?? chatModelWithApi.chatModel.name;
    const aiModelApiName = chatModelWithApi.aiModelApi?.name || 'Device';
    const rawModel = `${chatModelWithApi.chatModel.aiModelApiId}/${requestedModelName}`;
    log.info({ model: modelName, provider: aiModelApiName }, 'Using model');

    const messages: ChatMessage[] = generateChatmlMessagesWithContext(
        query,
        history?.steps,
        systemMessage,
        rawModel,
        deepThought,
        fastMode,
    );

    log.debug({ messageCount: messages.length, toolCount: tools?.length || 0 }, 'Prepared messages');

    // Extract pricing from chat model for cost calculation
    const pricing = {
        inputCostPerMillion: chatModelWithApi.chatModel.inputCostPerMillion,
        outputCostPerMillion: chatModelWithApi.chatModel.outputCostPerMillion,
        cacheReadCostPerMillion: chatModelWithApi.chatModel.cacheReadCostPerMillion,
        cacheWriteCostPerMillion: chatModelWithApi.chatModel.cacheWriteCostPerMillion,
    };

    const startTime = Date.now();

    // Every provider speaks the Responses API. The platform serves all model
    // families through it; a direct provider is any Open Responses server.
    const aiModelApi = chatModelWithApi.aiModelApi;
    const isPlatform = aiModelApi?.kind === 'platform';
    const send = (apiKey?: string) => sendMessageToGpt(
        messages,
        requestedModelName,
        apiKey,
        aiModelApi?.apiBaseUrl,
        tools,
        toolChoice,
        pricing,
        conversationId,
        runId,
        onStreamEvent,
        abortSignal,
        isPlatform ? undefined : DIRECT_PROVIDER_STORAGE,
    );
    try {
        const response = isPlatform ? await withTokenRefresh(send) : await send(aiModelApi?.apiKey);
        log.info({ model: modelName, durationMs: Date.now() - startTime }, 'Response received');
        return { ...response, rawModel };
    } catch (error) {
        if (abortSignal?.aborted) throw error;
        if (error instanceof PlatformAuthError) {
            log.error({ model: modelName, provider: aiModelApiName }, 'Platform authentication expired');
        }
        log.error({ err: error, model: modelName, provider: aiModelApiName }, 'LLM request failed');
        throw error;
    }
}

/**
 * Direct providers keep no response state. Reasoning comes back encrypted instead,
 * so the next request can replay it, as the platform does for its upstreams.
 */
const DIRECT_PROVIDER_STORAGE = {
    store: false,
    include: ['reasoning.encrypted_content'],
} satisfies Pick<Responses.ResponseCreateParams, 'store' | 'include'>;

/**
 * Logical platform model: 'pipali:fast' is not a chat_models row — the
 * platform's /responses endpoint resolves it to the operator's configured
 * fast model (else the platform default). Kept row-less on purpose: a row
 * would need fake pricing, sync special-casing, and selector filtering.
 */
export const PLATFORM_FAST_MODEL = 'pipali:fast';

export type PlatformModelTier = 'flagship' | 'balanced' | 'lite';

/** Model tier aliases resolved by the platform. */
export const PLATFORM_TIER_MODELS = {
    flagship: 'pipali:flagship',
    balanced: 'pipali:balanced',
    lite: 'pipali:lite',
} as const satisfies Record<PlatformModelTier, string>;

/**
 * One-shot utility call to the fastest model available: the platform's fast
 * model when signed in, else whichever model the user configured in the app.
 * For small internal jobs — spoken summaries, chat titles, etc.
 */
export async function sendMessageToFastModel(
    /** One message, or several sent as messages of their own */
    query: string | string[],
    systemMessage?: string,
): Promise<ResponseWithThought | undefined> {
    if (globalThis.__pipaliMockLLM) {
        return globalThis.__pipaliMockLLM(typeof query === 'string' ? query : query.join('\n\n'));
    }

    if (await isAuthenticated()) {
        const messages = generateChatmlMessagesWithContext(query, undefined, systemMessage);
        return withTokenRefresh((token) =>
            sendMessageToGpt(messages, PLATFORM_FAST_MODEL, token, `${getPlatformUrl()}/openai/v1`));
    }

    return sendMessageToModel(query, undefined, systemMessage);
}
