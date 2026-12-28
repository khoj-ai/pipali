import { test, expect, describe, beforeAll, afterAll, afterEach } from 'bun:test';
import type { Responses } from 'openai/resources/responses/responses';
import { research } from '../../src/server/processor/director';
import { sendMessageToModel } from '../../src/server/processor/conversation';
import { PlatformAuthError } from '../../src/server/http/platform-fetch';
import { RAW_OUTPUT_MODEL_KEY } from '../../src/server/processor/conversation/utils';
import type { ATIFStep, ATIFTrajectory } from '../../src/server/processor/conversation/atif/atif.types';

/**
 * Two Responses API providers that, like OpenAI, issue encrypted reasoning only
 * they can decrypt and reject a request replaying another provider's.
 */
function startProviders() {
    const received: Record<'vertex' | 'openai', Responses.ResponseInputItem[][]> = { vertex: [], openai: [] };
    const storage: Array<Pick<Responses.ResponseCreateParams, 'store' | 'include'>> = [];
    let issued = 0;
    const server = Bun.serve({
        port: 0,
        async fetch(req) {
            const account = new URL(req.url).pathname.split('/')[1] as keyof typeof received;
            const body = await req.json() as Responses.ResponseCreateParams & { input: Responses.ResponseInputItem[] };
            received[account]!.push(body.input);
            storage.push({ store: body.store, include: body.include });

            const foreign = body.input.find(item =>
                item.type === 'reasoning' && item.encrypted_content && !item.encrypted_content.startsWith(`${account}:`));
            if (foreign) {
                return Response.json({ error: {
                    message: `The encrypted content ${(foreign as Responses.ResponseReasoningItem).encrypted_content} could not be verified. Reason: Encrypted content could not be decrypted or parsed.`,
                    type: 'invalid_request_error', param: null, code: 'invalid_encrypted_content',
                } }, { status: 400 });
            }

            issued++;
            const response = {
                id: `resp_${issued}`, object: 'response', created_at: 0, model: account, status: 'completed',
                output: [
                    { type: 'reasoning', id: `rs_${issued}`, summary: [{ type: 'summary_text', text: `${account} thinking` }], encrypted_content: `${account}:${issued}` },
                    { type: 'message', id: `msg_${issued}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `${account} answer`, annotations: [] }] },
                ],
                usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
                metadata: {
                    system_notice: `${account} notice`,
                    billing_error: JSON.stringify({ error: { type: 'billing_error', code: 'spend_limit_reached', message: 'Spend limit reached.' } }),
                },
            };
            const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
            return new Response(
                event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
                + event('response.completed', { response }),
                { headers: { 'Content-Type': 'text/event-stream' } },
            );
        },
    });
    return { server, received, storage };
}

const MUSE_EMBER = 1;
const GPT = 2;
const NAMED_PIPALI = 3;
const PLATFORM = 4;

describe('reasoning replay across a model switch', () => {
    let providers: ReturnType<typeof startProviders>;
    const previousMock = globalThis.__pipaliMockLLM;

    beforeAll(() => {
        providers = startProviders();
        const chatModel = (id: number, name: string, account: string, provider = { name: account, kind: 'open_responses' }) => [id, {
            chatModel: { id, name, modelType: 'openai', aiModelApiId: id },
            aiModelApi: { id, ...provider, apiKey: 'test', apiBaseUrl: `http://127.0.0.1:${providers.server.port}/${account}` },
        }] as const;
        globalThis.__pipaliUnitDb = {
            select: () => [],
            chatModels: new Map([
                chatModel(MUSE_EMBER, 'muse-ember', 'vertex'),
                chatModel(GPT, 'gpt-6.2-sol', 'openai'),
                chatModel(NAMED_PIPALI, 'gpt-6.2-sol', 'openai', { name: 'Pipali', kind: 'open_responses' }),
                chatModel(PLATFORM, 'gpt-6.2-sol', 'openai', { name: 'Team gateway', kind: 'platform' }),
            ]),
        };
        globalThis.__pipaliMockLLM = undefined;
    });

    afterEach(() => {
        providers.received.vertex = [];
        providers.received.openai = [];
        providers.storage.length = 0;
    });

    afterAll(() => {
        providers.server.stop(true);
        globalThis.__pipaliUnitDb = undefined;
        globalThis.__pipaliMockLLM = previousMock;
    });

    /** Run a turn on a model, returning the agent step the research runner would persist */
    const turn = async (steps: Array<Partial<ATIFStep>>, chatModelId: number): Promise<Partial<ATIFStep>> => {
        const chatHistory: ATIFTrajectory = {
            schema_version: 'ATIF-v1.4',
            session_id: 'session-1',
            agent: { name: 'pipali-agent', version: '1.0.0', model_name: 'muse-ember' },
            steps: steps.map((step, i) => ({ step_id: i + 1, timestamp: new Date().toISOString(), source: 'user', ...step })) as ATIFStep[],
        };
        for await (const iteration of research({ chatHistory, chatModelId, maxIterations: 2 })) {
            if (iteration.isToolCallStart) continue;
            expect(iteration.warning).toBeUndefined();
            return {
                source: 'agent',
                message: iteration.message,
                extra: { raw_output: iteration.raw, [RAW_OUTPUT_MODEL_KEY]: iteration.rawModel },
            };
        }
        throw new Error('research yielded no iteration');
    };

    const replayed = (input: Responses.ResponseInputItem[]) => ({
        reasoning: input.filter(item => item.type === 'reasoning').map(item => (item as Responses.ResponseReasoningItem).encrypted_content),
        messages: input.filter(item => item.type === 'message').map(item => {
            const content = (item as Responses.EasyInputMessage).content;
            return typeof content === 'string' ? content : content.map(part => 'text' in part ? part.text : '').join('');
        }),
    });

    test('replays reasoning only to the model that produced it', async () => {
        const steps: Array<Partial<ATIFStep>> = [{ source: 'user', message: 'first' }];
        steps.push(await turn(steps, MUSE_EMBER), { source: 'user', message: 'second' });

        // Switching to another provider keeps the conversation, not the foreign reasoning
        const gptStep = await turn(steps, GPT);
        expect(gptStep.message).toBe('openai answer');
        expect(replayed(providers.received.openai[0]!)).toMatchObject({
            reasoning: [],
            messages: expect.arrayContaining(['first', 'vertex answer', 'second']),
        });

        // Switching back replays the original model's reasoning, and only that
        steps.push(gptStep, { source: 'user', message: 'third' });
        await turn(steps, MUSE_EMBER);
        expect(replayed(providers.received.vertex.at(-1)!)).toMatchObject({
            reasoning: ['vertex:1'],
            messages: expect.arrayContaining(['first', 'vertex answer', 'second', 'openai answer', 'third']),
        });
    });

    test('asks a direct provider to keep no state, and for reasoning the app can replay', async () => {
        await turn([{ source: 'user', message: 'first' }], GPT);
        expect(providers.storage).toEqual([{ store: false, include: ['reasoning.encrypted_content'] }]);
    });

    test("a provider's kind, not its name, decides whether it is the platform", async () => {
        const reply = await sendMessageToModel('hello', undefined, undefined, undefined, 'auto', false, false, undefined, NAMED_PIPALI);
        expect(reply.message).toBe('openai answer');
        expect(reply.systemNotice).toBe('openai notice');
        expect(reply.billingError).toMatchObject({ code: 'spend_limit_reached', message: 'Spend limit reached.' });
        expect(providers.storage).toEqual([{ store: false, include: ['reasoning.encrypted_content'] }]);

        // The platform's key is a signed-in access token, never the stored one
        await expect(sendMessageToModel('hello', undefined, undefined, undefined, 'auto', false, false, undefined, PLATFORM))
            .rejects.toBeInstanceOf(PlatformAuthError);
        expect(providers.storage).toHaveLength(1);
    });

    test('continues a conversation saved before steps recorded their model', async () => {
        const step = await turn([{ source: 'user', message: 'first' }], MUSE_EMBER);
        const legacyStep = { ...step, extra: { raw_output: step.extra!.raw_output } };

        const gptStep = await turn([{ source: 'user', message: 'first' }, legacyStep, { source: 'user', message: 'second' }], GPT);
        expect(gptStep.message).toBe('openai answer');
        expect(replayed(providers.received.openai[0]!).messages).toContain('vertex answer');
    });
});
