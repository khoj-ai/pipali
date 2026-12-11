import { test, expect, describe, afterEach } from 'bun:test';
import { sendMessageToGpt } from '../../src/server/processor/conversation/openai';
import type { LlmStreamEvent } from '../../src/server/processor/conversation/conversation';

/**
 * A model that declines to respond reaches the app in one of two shapes: the platform
 * reports a provider's policy stop as an incomplete response with reason content_filter,
 * and OpenAI reports a model's own refusal as a refusal part of a message. Both, and the
 * stream shapes of Open Responses servers, come through the SDK's SSE parser, so the
 * streams here are synthetic SSE it really parses.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

const sse = (events: Array<{ type: string; [field: string]: unknown }>) =>
    events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');

async function stream(events: Parameters<typeof sse>[0]) {
    const body = sse(events);
    globalThis.fetch = (async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as unknown as typeof fetch;
    const streamed: LlmStreamEvent[] = [];
    const result = await sendMessageToGpt([{ role: 'user', content: 'Hello' }], 'test-model', 'key', 'http://llm.test/v1',
        undefined, 'auto', undefined, undefined, undefined, event => streamed.push({ ...event }));
    return { result, streamed };
}

const response = (overrides: Record<string, unknown>) => ({
    id: 'resp_1', object: 'response', created_at: 1, model: 'test-model', status: 'completed',
    output: [], output_text: '', error: null, incomplete_details: null, instructions: null, metadata: null,
    parallel_tool_calls: true, temperature: 1, tool_choice: 'auto', tools: [], top_p: 1,
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
    ...overrides,
});

const message = (content: unknown[]) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content });

const created = { type: 'response.created', response: response({ status: 'in_progress', usage: undefined }) };

const ask = async (terminal: { type: string; response: Record<string, unknown> }) => (await stream([created, terminal])).result;

describe('a model declining to respond', () => {
    test('is a content_filter stop with the category and explanation the platform reports', async () => {
        const result = await ask({
            type: 'response.incomplete',
            response: response({
                status: 'incomplete',
                incomplete_details: { reason: 'content_filter' },
                metadata: { cost_usd: '0.000100', refusal_category: 'cyber', refusal_explanation: 'Looks like exploit development' },
            }),
        });

        expect(result.refusal).toEqual({ category: 'cyber', explanation: 'Looks like exploit development' });
        expect(result.usage?.completion_tokens).toBe(5);
    });

    test('keeps the explanation when the category is not one the app has copy for', async () => {
        const result = await ask({
            type: 'response.incomplete',
            response: response({
                status: 'incomplete',
                incomplete_details: { reason: 'content_filter' },
                metadata: { refusal_category: 'a_category_from_the_future', refusal_explanation: 'Flagged' },
            }),
        });

        expect(result.refusal).toEqual({ explanation: 'Flagged' });
    });

    test('is a refusal with nothing more to say when the provider gives no details', async () => {
        const result = await ask({
            type: 'response.incomplete',
            response: response({ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }),
        });

        expect(result.refusal).toEqual({});
    });

    test("is the model's own words when OpenAI reports a refusal part", async () => {
        const result = await ask({
            type: 'response.completed',
            response: response({ output: [message([{ type: 'refusal', refusal: 'I cannot help with that.' }])] }),
        });

        expect(result.refusal).toEqual({ explanation: 'I cannot help with that.' });
        expect(result.message).toBeUndefined();
    });
});

describe('a response that is not a refusal', () => {
    test('is not one when it ran out of output tokens', async () => {
        const result = await ask({
            type: 'response.incomplete',
            response: response({
                status: 'incomplete',
                incomplete_details: { reason: 'max_output_tokens' },
                output: [message([{ type: 'output_text', text: 'Cut off mid', annotations: [] }])],
            }),
        });

        expect(result.refusal).toBeUndefined();
        expect(result.message).toBe('Cut off mid');
    });

    test('is not one when it simply completed', async () => {
        const result = await ask({
            type: 'response.completed',
            response: response({ output: [message([{ type: 'output_text', text: 'Done.', annotations: [] }])] }),
        });

        expect(result.refusal).toBeUndefined();
        expect(result.message).toBe('Done.');
    });
});

describe('a streamed response', () => {
    test('streams reasoning from a server that never announces the summary part', async () => {
        // Ollama's shape: reasoning text deltas into an item opened with an empty summary
        const thought = { type: 'summary_text', text: 'Add them.' };
        const reasoning = { type: 'reasoning', id: 'rs_1', summary: [thought] };
        const answer = message([{ type: 'output_text', text: '5', annotations: [] }]);
        const { result, streamed } = await stream([
            created,
            { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, summary: [] } },
            { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, summary_index: 0, delta: 'Add ' },
            { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', output_index: 0, summary_index: 0, delta: 'them.' },
            { type: 'response.reasoning_summary_text.done', item_id: 'rs_1', output_index: 0, summary_index: 0, text: 'Add them.' },
            { type: 'response.output_item.done', output_index: 0, item: reasoning },
            { type: 'response.output_item.added', output_index: 1, item: { ...answer, content: [] } },
            { type: 'response.content_part.added', item_id: 'msg_1', output_index: 1, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
            { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 1, content_index: 0, delta: '5' },
            { type: 'response.output_item.done', output_index: 1, item: answer },
            { type: 'response.completed', response: response({ output: [reasoning, answer] }) },
        ]);

        expect(streamed).toEqual([
            { kind: 'reasoning', delta: 'Add ' },
            { kind: 'reasoning', delta: 'them.' },
            { kind: 'text', delta: '5' },
        ]);
        expect(result.thought).toBe('Add them.');
        expect(result.message).toBe('5');
        expect(result.usage?.completion_tokens).toBe(5);
    });

    test("streams a tool call's progress under its call id", async () => {
        const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', namespace: 'github', name: 'create_issue', arguments: '{"title":"Hi"}', status: 'completed' };
        const { result, streamed } = await stream([
            created,
            { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } },
            { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"title":' },
            { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '"Hi"}' },
            { type: 'response.output_item.done', output_index: 0, item: call },
            { type: 'response.completed', response: response({ output: [call] }) },
        ]);

        const progress = { kind: 'tool_call' as const, callId: 'call_1', name: 'github__create_issue' };
        expect(streamed).toEqual([
            { ...progress, argChars: 0 },
            { ...progress, argChars: 9 },
            { ...progress, argChars: 14 },
        ]);
        expect(result.raw as unknown[]).toEqual([call]);
    });

    test.each([
        ['a failed response', { type: 'response.failed', response: response({ status: 'failed', error: { code: 'server_error', message: 'The model crashed' } }) }],
        ['an error event', { type: 'error', code: 'server_error', message: 'The model crashed', param: null }],
    ])('fails with the reason %s gives', async (_, terminal) => {
        await expect(stream([created, terminal])).rejects.toThrow('The model crashed');
    });

    test('ends with an abort error when interrupted mid-stream', async () => {
        const controller = new AbortController();
        let closeBody!: (reason: unknown) => void;
        const body = new ReadableStream({
            start(stream) {
                closeBody = reason => stream.error(reason);
                stream.enqueue(new TextEncoder().encode(sse([
                    created,
                    { type: 'response.output_item.added', output_index: 0, item: message([{ type: 'output_text', text: '', annotations: [] }]) },
                    { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: 'Partial' },
                ])));
            },
        });
        globalThis.fetch = (async (_url: string, init: RequestInit) => {
            init.signal?.addEventListener('abort', () => closeBody(new DOMException('Aborted', 'AbortError')));
            return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }) as unknown as typeof fetch;

        const reply = sendMessageToGpt([{ role: 'user', content: 'Hello' }], 'test-model', 'key', 'http://llm.test/v1',
            undefined, 'auto', undefined, undefined, undefined, () => controller.abort(), controller.signal);

        await expect(reply).rejects.toThrow('Request was aborted');
    });
});
