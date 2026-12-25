import { test, expect, describe } from 'bun:test';
import { truncateToolOutput, MAX_TOOL_OUTPUT_CHARS, buildSystemPrompt, research, ResearchPausedError, ModelRefusalError, FIRST_CONVERSATION_KEY } from '../../src/server/processor/director';
import { isFirstRunEasterEgg } from '../../src/server/utils';
import { buildMcpInventoryForPrompt } from '../../src/server/processor/actor/search_tools';
import { MEMORY_RECALL_KIND } from '../../src/server/memory';
import type { ATIFTrajectory, ATIFStep } from '../../src/server/processor/conversation/atif/atif.types';

type MultimodalContent = Array<{ type: string; [key: string]: string }>;

describe('truncateToolOutput', () => {
    describe('string content', () => {
        test('should not truncate strings under the limit', () => {
            const content = 'Short content';
            const result = truncateToolOutput(content);
            expect(result).toBe(content);
        });

        test('should not truncate strings exactly at the limit', () => {
            const content = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS);
            const result = truncateToolOutput(content);
            expect(result).toBe(content);
        });

        test('should truncate strings over the limit', () => {
            const content = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 1000);
            const result = truncateToolOutput(content);

            expect(typeof result).toBe('string');
            expect((result as string).length).toBeLessThan(content.length);
            expect(result).toContain('[Output truncated:');
            expect(result).toContain(`showing first ${MAX_TOOL_OUTPUT_CHARS.toLocaleString()}`);
            expect(result).toContain(`of ${content.length.toLocaleString()} characters]`);
        });

        test('should preserve beginning of truncated content', () => {
            const prefix = 'START_MARKER_';
            const content = prefix + 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 1000);
            const result = truncateToolOutput(content) as string;

            expect(result.startsWith(prefix)).toBe(true);
        });
    });

    describe('multimodal array content', () => {
        test('should not truncate text items under the limit', () => {
            const content: MultimodalContent = [
                { type: 'text', text: 'Short text' },
                { type: 'image', data: 'base64data', mimeType: 'image/png' },
            ];
            const result = truncateToolOutput(content);

            expect(Array.isArray(result)).toBe(true);
            expect(result).toEqual(content);
        });

        test('should truncate text items over the limit', () => {
            const longText = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 500);
            const content: MultimodalContent = [
                { type: 'text', text: longText },
            ];
            const result = truncateToolOutput(content) as MultimodalContent;

            expect(Array.isArray(result)).toBe(true);
            expect(result.length).toBe(1);
            expect(result[0]!.type).toBe('text');
            const text = result[0]!['text'];
            if (text === undefined) throw new Error('Expected text content');
            expect(text.length).toBeLessThan(longText.length);
            expect(text).toContain('[Output truncated:');
        });

        test('should preserve non-text items (images) unchanged', () => {
            const imageData = 'base64imagedata'.repeat(10000); // Large image data
            const content: MultimodalContent = [
                { type: 'text', text: 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 100) },
                { type: 'image', data: imageData, mimeType: 'image/png' },
            ];
            const result = truncateToolOutput(content) as MultimodalContent;

            expect(result.length).toBe(2);
            expect(result[1]!.type).toBe('image');
            expect(result[1]!.data).toBe(imageData); // Image data preserved exactly
        });

        test('should preserve non-text items (audio) unchanged', () => {
            const audioData = 'base64audiodata'.repeat(10000);
            const content: MultimodalContent = [
                { type: 'audio', data: audioData, mimeType: 'audio/mp3' },
            ];
            const result = truncateToolOutput(content) as MultimodalContent;

            expect(result.length).toBe(1);
            expect(result[0]!.type).toBe('audio');
            expect(result[0]!.data).toBe(audioData);
        });

        test('should handle mixed content with some text over limit', () => {
            const shortText = 'Short';
            const longText = 'y'.repeat(MAX_TOOL_OUTPUT_CHARS + 200);
            const content: MultimodalContent = [
                { type: 'text', text: shortText },
                { type: 'text', text: longText },
                { type: 'image', data: 'imgdata', mimeType: 'image/jpeg' },
            ];
            const result = truncateToolOutput(content) as MultimodalContent;

            // First text unchanged
            expect(result.length).toBe(3);
            expect(result[0]!['text']).toBe(shortText);
            // Second text truncated
            const truncated = result[1]!['text'];
            if (truncated === undefined) throw new Error('Expected text content');
            expect(truncated.length).toBeLessThan(longText.length);
            expect(truncated).toContain('[Output truncated:');
            // Image unchanged
            expect(result[2]!['data']).toBe('imgdata');
        });
    });
});

describe('buildSystemPrompt', () => {
    test('keeps memories on by default and removes the entire memory surface when disabled', async () => {
        const catalogue = 'prefers-short-answers.md (feedback): Prefer concise answers';
        const enabled = await buildSystemPrompt({ memoryCatalogue: catalogue });
        const disabled = await buildSystemPrompt({ memoryCatalogue: catalogue, memoriesEnabled: false });

        expect(enabled).toContain('persistent file-based memory');
        expect(enabled).toContain(catalogue);
        expect(enabled).toContain('write fact files');
        expect(disabled).not.toContain('persistent file-based memory');
        expect(disabled).not.toContain(catalogue);
        expect(disabled).not.toContain('write fact files');
        expect(disabled).not.toContain('<memory_catalogue>');
    });

    test('should include first conversation instructions when isFirstEverConversation is true', async () => {
        const prompt = await buildSystemPrompt({
            isFirstEverConversation: true,
            username: 'TestUser',
        });

        expect(prompt).toContain('First Conversation');
        expect(prompt).toContain('USER.md');
    });

    test('should not include first conversation instructions when isFirstEverConversation is false', async () => {
        const prompt = await buildSystemPrompt({
            isFirstEverConversation: false,
            username: 'TestUser',
        });

        expect(prompt).not.toContain('First Conversation');
    });

    test('should not include first conversation instructions when isFirstEverConversation is undefined', async () => {
        const prompt = await buildSystemPrompt({
            username: 'TestUser',
        });

        expect(prompt).not.toContain('First Conversation');
    });

    // The inventory is also gated on the deferral threshold; see shouldDeferMcpTools in search_tools.test.ts
    test('omits the external tool inventory when no MCP servers are connected', async () => {
        const prompt = await buildSystemPrompt({ username: 'TestUser' });

        expect(prompt).not.toContain('External Tools');
        expect(prompt).not.toContain('<connected_tools>');
        expect(prompt).not.toContain('{mcp_context}');
    });

    // Tool definitions carry only the label's two values, and a server can connect after the prompt is written
    test('says what a safe and an unsafe operation_type mean, even before any MCP server connects', async () => {
        const prompt = await buildSystemPrompt({ username: 'TestUser' });

        expect(prompt).toContain('takes an operation_type');
        expect(prompt).toContain('Filling a form is safe, submitting it is unsafe.');
    });
});

const trajectory = (steps: Array<Partial<ATIFStep>>): ATIFTrajectory => ({
    schema_version: 'ATIF-v1.4',
    session_id: 'session-1',
    agent: { name: 'pipali-agent', version: '1.0.0', model_name: 'mock' },
    steps: steps.map((step, i) => ({
        step_id: i + 1,
        timestamp: new Date().toISOString(),
        source: 'user',
        ...step,
    })) as ATIFStep[],
});

describe('research first iteration', () => {
    const firstIterationSystemPrompt = async (steps: Array<Partial<ATIFStep>>) => {
        const previousMock = globalThis.__pipaliMockLLM;
        globalThis.__pipaliMockLLM = () => ({ message: 'Done.', raw: [] });
        try {
            for await (const iteration of research({ chatHistory: trajectory(steps), maxIterations: 2 })) {
                if (iteration.isToolCallStart) continue;
                return iteration.systemPrompt;
            }
            return undefined;
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }
    };

    test('yields the system prompt when only auxiliary system steps precede it', async () => {
        // A recalled memory is a system step, but not the base system prompt - a new
        // conversation carrying one must still get its system prompt persisted
        await expect(firstIterationSystemPrompt([
            { source: 'user', message: 'hi' },
            { source: 'system', message: '# Memory recalled', extra: { kind: MEMORY_RECALL_KIND, memory_paths: ['a.md'] } },
        ])).resolves.toBeDefined();
    });

    test('yields no system prompt when the conversation already carries one', async () => {
        await expect(firstIterationSystemPrompt([
            { source: 'system', message: 'You are Pipali.' },
            { source: 'user', message: 'hi' },
        ])).resolves.toBeUndefined();
    });
});

describe('research system prompt clock', () => {
    // A continuing conversation rebuilds its prompt every iteration. Stating the start
    // rather than the current moment keeps that prompt a stable cache prefix; the time
    // since arrives as clock steps (see clock.test.ts).
    test('states the moment the conversation started, not the current one', async () => {
        const previousMock = globalThis.__pipaliMockLLM;
        let systemMessage: string | undefined;
        globalThis.__pipaliMockLLM = (_query, ctx) => {
            systemMessage = (ctx?.messages?.[0] as { content?: string } | undefined)?.content;
            return { message: 'Done.', raw: [] };
        };
        try {
            for await (const iteration of research({
                chatHistory: trajectory([
                    { source: 'system', message: 'You are Pipali.' },
                    { source: 'user', message: 'hi' },
                ]),
                startedAt: new Date(2026, 8, 18, 15),
                maxIterations: 2,
            })) {
                if (iteration.isToolCallStart) continue;
            }
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }

        expect(systemMessage).toContain('Conversation Started (in User Local Timezone): Friday, 2026-09-18 afternoon');
        expect(systemMessage).not.toContain('Current Date');
    });

    // The first run sends the prompt it persists and later runs rebuild it. Rebuilt from
    // unchanged settings it must match byte for byte, or every follow-up edits the
    // prefix and the provider drops the cache and the reasoning held against it.
    test('rebuilds the prompt a conversation was started with on a follow-up', async () => {
        const startedAt = new Date(2026, 10, 18, 9);
        // External tools that are all gone by the follow-up, as this test connects none
        const mcpInventory = buildMcpInventoryForPrompt(Array.from({ length: 20 }, (_, i) => ({ name: `browser__tool_${i}`, schema: {} })));
        const written = await buildSystemPrompt({
            startedAt,
            mcpInventory,
            language: 'fr',
            modelName: 'gpt-6.2-sol',
            isFirstEverConversation: true,
        });
        expect(written).toContain('Provide frequent, user-visible intermediary updates');
        expect(written).toContain('# First Conversation');
        expect(written).toContain('French');
        expect(written).toContain('browser: tool_0');

        const history = trajectory([
            { source: 'system', message: written, extra: { [FIRST_CONVERSATION_KEY]: true } },
            { source: 'user', message: 'Hi, what can you do?' },
            { source: 'agent', message: 'Hello! Tell me about your work.' },
            { source: 'user', message: 'I research birds.' },
        ]);
        history.agent.model_name = 'gpt-6.2-sol';

        const previousMock = globalThis.__pipaliMockLLM;
        let systemMessage: string | undefined;
        globalThis.__pipaliMockLLM = (_query, ctx) => {
            systemMessage = (ctx?.messages?.[0] as { content?: string } | undefined)?.content;
            return { message: 'Done.', raw: [] };
        };
        try {
            for await (const iteration of research({ chatHistory: history, startedAt, language: 'fr', maxIterations: 2 })) {
                if (iteration.isToolCallStart) continue;
            }
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }

        expect(systemMessage).toBe(written);
    });
});

describe('research request tracing', () => {
    // Requests are traced with the conversation row id, the handle that resolves
    // against /api/chat/:id/history. The ATIF session_id is a separate identifier.
    test('reports the conversation and run ids, not the ATIF session id', async () => {
        const previousMock = globalThis.__pipaliMockLLM;
        const traced: Array<Record<string, string | undefined>> = [];
        globalThis.__pipaliMockLLM = (_query, ctx) => {
            traced.push({ conversationId: ctx?.conversationId, sessionId: ctx?.sessionId, runId: ctx?.runId });
            return { message: 'Done.', raw: [] };
        };
        try {
            for await (const iteration of research({
                chatHistory: trajectory([{ source: 'user', message: 'hi' }]),
                conversationId: 'conversation-1',
                runId: 'run-1',
                maxIterations: 2,
            })) {
                if (iteration.isToolCallStart) continue;
            }
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }

        // Distinct sentinels, so a slip in the positional call reads as a swap here
        expect(traced).toEqual([{ conversationId: 'conversation-1', sessionId: 'session-1', runId: 'run-1' }]);
    });
});

describe('research stopped during a model call', () => {
    const lateToolCall = { raw: [{ type: 'function_call' as const, id: 'fc-1', call_id: 'call-1', name: 'list_files', arguments: '{}' }] };

    // The call ends after the stop: answered anyway, or cut off by the stop itself
    test.each([
        ['answers late', () => lateToolCall],
        ['is cut off', () => { throw new Error('Request was aborted.'); }],
    ])('yields nothing from a call that %s', async (_, respond) => {
        const previousMock = globalThis.__pipaliMockLLM;
        const stop = new AbortController();
        globalThis.__pipaliMockLLM = () => {
            stop.abort();
            return respond() as typeof lateToolCall;
        };
        const yielded: unknown[] = [];
        try {
            const run = async () => {
                for await (const iteration of research({
                    chatHistory: trajectory([{ source: 'user', message: 'hi' }]),
                    maxIterations: 2,
                    abortSignal: stop.signal,
                })) yielded.push(iteration);
            };
            await expect(run()).rejects.toBeInstanceOf(ResearchPausedError);
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }
        expect(yielded).toEqual([]);
    });
});

describe('research when the model refuses', () => {
    const refusal = { category: 'cyber' as const, explanation: 'Looks like exploit development' };

    const runResearch = async (respond: () => unknown) => {
        const previousMock = globalThis.__pipaliMockLLM;
        let modelCalls = 0;
        globalThis.__pipaliMockLLM = () => {
            modelCalls++;
            return respond() as never;
        };
        const yielded: unknown[] = [];
        let failure: unknown;
        try {
            for await (const iteration of research({
                chatHistory: trajectory([{ source: 'user', message: 'hi' }]),
                maxIterations: 5,
            })) yielded.push(iteration);
        } catch (error) {
            failure = error;
        } finally {
            globalThis.__pipaliMockLLM = previousMock;
        }
        return { modelCalls, yielded, failure };
    };

    test('stops at the refusal instead of asking the model again with the same context', async () => {
        const { modelCalls, yielded, failure } = await runResearch(() => ({ raw: [], refusal }));

        expect(modelCalls).toBe(1);
        expect(yielded).toEqual([]);
        expect(failure).toBeInstanceOf(ModelRefusalError);
        expect((failure as ModelRefusalError).refusal).toEqual(refusal);
        expect((failure as ModelRefusalError).message)
            .toBe('The model declined to respond (category: cyber): Looks like exploit development');
    });

    test('runs no tool that the refused response called', async () => {
        const { yielded, failure } = await runResearch(() => ({
            raw: [{ type: 'function_call', id: 'fc-1', call_id: 'call-1', name: 'list_files', arguments: '{}' }],
            refusal: {},
        }));

        expect(yielded).toEqual([]);
        expect(failure).toBeInstanceOf(ModelRefusalError);
    });

    test('still retries a response with no message, tool call or refusal, then ends without failing', async () => {
        const { modelCalls, failure } = await runResearch(() => ({ raw: [] }));

        expect(modelCalls).toBe(3);
        expect(failure).toBeUndefined();
    });
});

describe('easter egg onboarding trigger', () => {
    test('should match "we have not been properly introduced" variants', () => {
        expect(isFirstRunEasterEgg('we have not been properly introduced')).toBe(true);
        expect(isFirstRunEasterEgg('we have not been properly introduced!')).toBe(true);
        expect(isFirstRunEasterEgg("we haven't been properly introduced")).toBe(true);
        expect(isFirstRunEasterEgg("We havent been properly introduced")).toBe(true);
    });

    test('should match "i\'m new here"', () => {
        expect(isFirstRunEasterEgg("I'm new here")).toBe(true);
        expect(isFirstRunEasterEgg("im new here")).toBe(true);
        expect(isFirstRunEasterEgg("I am new here")).toBe(true);
        expect(isFirstRunEasterEgg("i am new here!")).toBe(true);
        expect(isFirstRunEasterEgg("Hi, I'm new here")).toBe(true);
        expect(isFirstRunEasterEgg("hi I am new here")).toBe(true);
    });

    test('should not match unrelated messages', () => {
        expect(isFirstRunEasterEgg('hello')).toBe(false);
        expect(isFirstRunEasterEgg('we have been introduced')).toBe(false);
        expect(isFirstRunEasterEgg('I think we have not been properly introduced yet')).toBe(false);
    });
});
