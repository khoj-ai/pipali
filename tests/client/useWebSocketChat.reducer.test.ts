import { test, expect, describe } from 'bun:test';
import { __test__, type ChatState } from '../../src/client/hooks/useWebSocketChat';
import { getCollapsedPreviewThoughts } from '../../src/client/components/thoughts/ThoughtsSection';
import type { ConversationState, Message } from '../../src/client/types';
import { generateDeterministicId } from '../../src/client/utils/formatting';
import { buildChatHistory } from '../../src/client/utils/chat-messages';
import type { ATIFStep } from '../../src/server/processor/conversation/atif/atif.types';

function makeState(params: {
    conversationId: string;
    messages: Message[];
    conversationState: ConversationState;
}) {
    return {
        ...__test__.initialState,
        conversationId: params.conversationId,
        messages: params.messages,
        conversationStates: new Map([[params.conversationId, params.conversationState]]),
        pendingConfirmations: new Map(__test__.initialState.pendingConfirmations),
    };
}

test('RUN_COMPLETE preserves assistant stableId but updates persisted id', () => {
    const conversationId = 'c1';
    const runId = 'run-1';

    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const next = __test__.chatReducer(state, {
        type: 'RUN_COMPLETE',
        conversationId,
        runId,
        response: 'done',
        stepId: 42,
    });

    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]?.id).toBe('42');
    expect(next.messages[0]?.stableId).toBe(runId);
    expect(next.conversationStates.get(conversationId)?.messages[0]?.stableId).toBe(runId);
});

test('RUN_COMPLETE appends assistant with stepId stableId when missing', () => {
    const conversationId = 'c1';
    const runId = 'run-1';

    const state = makeState({
        conversationId,
        messages: [],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [],
        },
    });

    const next = __test__.chatReducer(state, {
        type: 'RUN_COMPLETE',
        conversationId,
        runId,
        response: 'done',
        stepId: 7,
    });

    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]?.id).toBe('7');
    expect(next.messages[0]?.stableId).toBe('7');
});

test('SET_CONVERSATION_ID switches visible messages to target conversation', () => {
    const state: ChatState = {
        ...__test__.initialState,
        conversationId: 'a',
        messages: [{ id: 'm1', stableId: 'm1', role: 'assistant', content: 'from a' }],
        conversationStates: new Map([
            ['a', { isProcessing: false, isStopped: false, isCompleted: false, messages: [{ id: 'm1', stableId: 'm1', role: 'assistant', content: 'from a' }] }],
            ['b', { isProcessing: false, isStopped: false, isCompleted: false, messages: [{ id: 'm2', stableId: 'm2', role: 'assistant', content: 'from b' }] }],
        ]),
        pendingConfirmations: new Map(__test__.initialState.pendingConfirmations),
    };

    const next = __test__.chatReducer(state, { type: 'SET_CONVERSATION_ID', id: 'b' });
    expect(next.conversationId).toBe('b');
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]?.content).toBe('from b');
});

test('SET_CONVERSATION_ID clears visible messages when target has no cached state', () => {
    const state: ChatState = {
        ...__test__.initialState,
        conversationId: 'a',
        messages: [{ id: 'm1', stableId: 'm1', role: 'assistant', content: 'from a' }],
        conversationStates: new Map([
            ['a', { isProcessing: true, isStopped: false, isCompleted: false, messages: [{ id: 'm1', stableId: 'm1', role: 'assistant', content: 'from a' }] }],
        ]),
        pendingConfirmations: new Map(__test__.initialState.pendingConfirmations),
        runStatus: 'running' as const,
        currentRunId: 'run-a',
    };

    const next = __test__.chatReducer(state, { type: 'SET_CONVERSATION_ID', id: 'b' });
    expect(next.conversationId).toBe('b');
    expect(next.messages).toHaveLength(0);
    expect(next.runStatus).toBe('idle');
});

test('STEP_START and COMPACTION use deterministic IDs to dedupe events replayed on reconnection', () => {
    const conversationId = 'c1';
    const runId = 'run-1';

    // 1. Setup the initial state as if the page just hydrated from LocalStorage
    // It already has a "reasoning" thought and a "compaction" thought.
    const reasoningText = "Step 1: I need to search the codebase";
    const compactionText = "**Compact Context.**\nCompacted 50 messages.";

    // We intentionally build the initial state using the deterministic ID to prove
    // that the test fails if the reducer uses `generateUUID()` (since they won't match),
    // and passes if the reducer uses `generateDeterministicId()`.
    const expectedReasoningId = generateDeterministicId('thought', reasoningText);
    const expectedCompactionId = generateDeterministicId('compaction', compactionText);

    const hydratedAssistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [
            {
                id: expectedReasoningId,
                type: 'thought',
                content: reasoningText,
                isInternalThought: true,
            },
            {
                id: expectedCompactionId,
                type: 'thought',
                content: compactionText,
                isInternalThought: true,
            }
        ],
    };

    const state: ChatState = {
        ...__test__.initialState,
        conversationId,
        messages: [hydratedAssistant],
        conversationStates: new Map([[conversationId, {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [hydratedAssistant],
        }]]),
        pendingConfirmations: new Map(),
    };

    // 2. Simulate the WebSocket reconnecting and replaying the exact same STEP_START event
    const afterStepStart = __test__.chatReducer(state, {
        type: 'STEP_START',
        conversationId,
        runId,
        thought: reasoningText,
        message: '',
        toolCalls: [],
    });

    // 3. Simulate the WebSocket replaying the exact same COMPACTION event
    const afterCompaction = __test__.chatReducer(afterStepStart, {
        type: 'COMPACTION',
        conversationId,
        runId,
        summary: "Compacted 50 messages.",
    });

    // 4. Verification
    const finalAssistant = afterCompaction.messages[0];

    // If the reducer uses generateUUID(), it will blindly append new thoughts with random IDs, resulting in 4 thoughts.
    // If it uses deterministic IDs, it will see the exact same ID (expectedReasoningId/expectedCompactionId)
    // already exists in the Set and skip appending them, keeping the length at 2.
    expect(finalAssistant?.thoughts).toHaveLength(2);
    expect(finalAssistant?.thoughts?.[0]?.content).toBe(reasoningText);
    expect(finalAssistant?.thoughts?.[1]?.content).toBe(compactionText);
});

test('STEP_START with tool calls reclassifies streamed text as thought text', () => {
    const conversationId = 'c1';
    const runId = 'run-1';
    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const afterDelta1 = __test__.chatReducer(state, {
        type: 'TEXT_DELTA',
        conversationId,
        runId,
        delta: 'I need ',
    });
    const afterDelta2 = __test__.chatReducer(afterDelta1, {
        type: 'TEXT_DELTA',
        conversationId,
        runId,
        delta: 'to search.',
    });

    expect(afterDelta2.messages[0]?.content).toBe('I need to search.');
    expect(afterDelta2.messages[0]?.thoughts).toEqual([]);

    const afterStepStart = __test__.chatReducer(afterDelta2, {
        type: 'STEP_START',
        conversationId,
        runId,
        message: 'I need to search.',
        toolCalls: [{ function_name: 'grep_files', arguments: {}, tool_call_id: 'tool-1' }],
    });

    expect(afterStepStart.messages[0]?.content).toBe('');
    expect(afterStepStart.messages[0]?.thoughts?.map(t => t.type)).toEqual(['thought', 'tool_call']);
    expect(afterStepStart.messages[0]?.thoughts?.[0]?.id).toBe(generateDeterministicId('thought', 'I need to search.'));
});

test('TEXT_DELTA streams final content until RUN_COMPLETE finalizes it', () => {
    const conversationId = 'c1';
    const runId = 'run-1';
    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const afterDelta = __test__.chatReducer(state, {
        type: 'TEXT_DELTA',
        conversationId,
        runId,
        delta: 'Draft final answer',
    });
    expect(afterDelta.messages[0]?.content).toBe('Draft final answer');

    const afterComplete = __test__.chatReducer(afterDelta, {
        type: 'RUN_COMPLETE',
        conversationId,
        runId,
        response: 'Final answer',
        stepId: 42,
    });

    expect(afterComplete.messages[0]?.content).toBe('Final answer');
    expect(afterComplete.messages[0]?.thoughts).toEqual([]);
});

test('OPTIMISTIC_RUN_STARTED during an in-flight run marks the user message queued and skips the assistant placeholder', () => {
    const conversationId = 'c1';
    const runningRunId = 'run-1';
    const queuedClientMessageId = 'cm-2';
    const queuedRunId = 'run-2';

    const runningAssistant: Message = {
        id: runningRunId,
        stableId: runningRunId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [{ id: 't1', type: 'thought', content: 'thinking...' }],
    };

    const queuedUser: Message = {
        id: queuedClientMessageId,
        stableId: queuedClientMessageId,
        role: 'user',
        content: 'second question',
    };

    const state: ChatState = {
        ...__test__.initialState,
        conversationId,
        messages: [runningAssistant, queuedUser],
        conversationStates: new Map([[conversationId, {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [runningAssistant, queuedUser],
        }]]),
        pendingConfirmations: new Map(),
        runStatus: 'running',
        currentRunId: runningRunId,
    };

    const next = __test__.chatReducer(state, {
        type: 'OPTIMISTIC_RUN_STARTED',
        conversationId,
        runId: queuedRunId,
        clientMessageId: queuedClientMessageId,
    });

    // No second assistant placeholder for queuedRunId — only the original streaming assistant remains.
    const assistants = next.messages.filter(m => m.role === 'assistant');
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.stableId).toBe(runningRunId);

    // The queued user message is flagged.
    const user = next.messages.find(m => m.stableId === queuedClientMessageId);
    expect(user?.isQueued).toBe(true);

    // currentRunId stays on the in-flight run (so stop targets the right run server-side).
    expect(next.currentRunId).toBe(runningRunId);
    expect(next.runStatus).toBe('running');
});

test('RUN_STARTED clears the isQueued flag on the matched user message and inserts the assistant placeholder', () => {
    const conversationId = 'c1';
    const queuedClientMessageId = 'cm-2';
    const queuedRunId = 'run-2';

    const queuedUser: Message = {
        id: queuedClientMessageId,
        stableId: queuedClientMessageId,
        role: 'user',
        content: 'second question',
        isQueued: true,
    };

    const state: ChatState = {
        ...__test__.initialState,
        conversationId,
        messages: [queuedUser],
        conversationStates: new Map([[conversationId, {
            isProcessing: false,
            isStopped: false,
            isCompleted: false,
            messages: [queuedUser],
        }]]),
        pendingConfirmations: new Map(),
    };

    const next = __test__.chatReducer(state, {
        type: 'RUN_STARTED',
        conversationId,
        runId: queuedRunId,
        clientMessageId: queuedClientMessageId,
    });

    const user = next.messages.find(m => m.stableId === queuedClientMessageId);
    expect(user?.isQueued).toBe(false);

    // Assistant placeholder for the queued run is inserted right after the user message.
    const userIdx = next.messages.findIndex(m => m.stableId === queuedClientMessageId);
    expect(next.messages[userIdx + 1]?.role).toBe('assistant');
    expect(next.messages[userIdx + 1]?.stableId).toBe(queuedRunId);
});

// A soft interrupt or a wake by background work starts the next run, and a client that was
// away for the previous run's end hears of it live or by observing on reconnect. The user
// sending a message starts one too.
for (const type of ['RUN_STARTED', 'OBSERVE_ACTIVE_RUN', 'OPTIMISTIC_RUN_STARTED'] as const) {
    test(`${type} ends a previous run whose end the client missed`, () => {
        const conversationId = 'c1';
        const missedRun: Message = {
            id: 'run-1',
            stableId: 'run-1',
            role: 'assistant',
            content: '',
            isStreaming: true,
            thoughts: [{ id: 't1', type: 'thought', content: 'thinking...' }],
        };
        const state = makeState({
            conversationId,
            messages: [missedRun],
            conversationState: { isProcessing: true, isStopped: false, isCompleted: false, messages: [missedRun] },
        });

        const next = __test__.chatReducer(state, { type, conversationId, runId: 'run-2', clientMessageId: 'cm-2' });

        const streaming = next.messages.filter(m => m.isStreaming).map(m => m.stableId);
        expect(streaming).toEqual(['run-2']);
        // What the missed run showed stays on screen
        expect(next.messages.find(m => m.stableId === 'run-1')?.thoughts).toHaveLength(1);
    });
}

// The platform refuses a run, the chat shows a card for it, and continuing starts another run.
describe('BILLING_ERROR ends the run it refused', () => {
    const conversationId = 'c1';
    const user: Message = { id: '1', stableId: 'cm-1', role: 'user', content: 'plan my week' };
    const cardMessage: Message = { id: 'card', stableId: 'card', role: 'assistant', content: '', billingInfo: { code: 'insufficient_credits', message: 'Out of credits' } };
    const streamingIds = (state: ChatState) => state.messages.filter(m => m.isStreaming).map(m => m.stableId);

    function refuse(thoughts: Message['thoughts']): ChatState {
        const messages: Message[] = [user, { id: 'run-1', stableId: 'run-1', role: 'assistant', content: '', isStreaming: true, thoughts }];
        const running: ChatState = {
            ...makeState({ conversationId, messages, conversationState: { isProcessing: true, isStopped: false, isCompleted: false, messages } }),
            runStatus: 'running',
            currentRunId: 'run-1',
        };
        const refused = __test__.chatReducer(running, {
            type: 'BILLING_ERROR', conversationId, runId: 'run-1', error: { code: 'insufficient_credits', message: 'Out of credits' },
        });
        return __test__.chatReducer(refused, { type: 'ADD_MESSAGE', conversationId, message: cardMessage });
    }

    test('the card takes the place of an empty reply, and continuing streams only the new run', () => {
        let state = refuse([]);
        expect(state.messages).toEqual([user, cardMessage]);
        expect(state.conversationStates.get(conversationId)?.messages).toEqual([user, cardMessage]);
        expect(state.currentRunId).toBeUndefined();

        state = __test__.chatReducer(state, { type: 'ADD_MESSAGE', conversationId, message: { id: 'cm-2', stableId: 'cm-2', role: 'user', content: 'Continue' } });
        const started = { conversationId, runId: 'run-2', clientMessageId: 'cm-2' };
        state = __test__.chatReducer(state, { type: 'OPTIMISTIC_RUN_STARTED', ...started });
        expect(streamingIds(state)).toEqual(['run-2']);
        state = __test__.chatReducer(state, { type: 'RUN_STARTED', ...started });
        expect(streamingIds(state)).toEqual(['run-2']);
        expect(state.currentRunId).toBe('run-2');
    });

    test('steps already taken stay, with unfinished calls marked interrupted', () => {
        const state = refuse([{ id: 'call-1', type: 'tool_call', content: '', toolName: 'search_web', isPending: true }]);
        expect(streamingIds(state)).toEqual([]);
        expect(state.messages[1]?.thoughts).toMatchObject([{ id: 'call-1', isPending: false, toolResult: '[interrupted]' }]);
    });

    test('the card survives a history refresh until the turn is answered', () => {
        const refresh = (turnOpen: boolean) => __test__.chatReducer(refuse([]), {
            type: 'MERGE_HISTORY', conversationId, history: { messages: [user], turnOpen },
        }).messages;
        expect(refresh(true)).toEqual([user, cardMessage]);
        expect(refresh(false)).toEqual([user]);
    });

    test('a card under an answer that only wrapped up stands until the chat moves on, and only once', () => {
        const answer: Message = { id: '2', stableId: '2', role: 'assistant', content: 'Half of it is done.' };
        const complete = { type: 'RUN_COMPLETE', conversationId, runId: 'run-1', response: answer.content, stepId: 2 } as const;
        const add = (state: ChatState, id: string) => __test__.chatReducer(state, { type: 'ADD_MESSAGE', conversationId, message: { ...cardMessage, id } });
        const ids = (state: ChatState) => state.messages.map(m => m.id);

        const state = add(add(__test__.chatReducer(refuse([]), complete), 'card-1'), 'card-2');
        expect(ids(state)).toEqual(['1', '2', 'card-1']);

        const refresh = (messages: Message[]) => ids(__test__.chatReducer(state, {
            type: 'MERGE_HISTORY', conversationId, history: { messages, turnOpen: false },
        }));
        expect(refresh([user, answer])).toEqual(['1', '2', 'card-1']);
        const movedOn: Message[] = [{ id: '3', stableId: '3', role: 'user', content: 'Go on' }, { id: '4', stableId: '4', role: 'assistant', content: 'Done.' }];
        expect(refresh([user, answer, ...movedOn])).toEqual(['1', '2', '3', '4']);
    });
});

// Cover all reasons: error/disconnect leave the queue unrecoverable, same UX cleanup as user_stop.
for (const reason of ['user_stop', 'error', 'disconnect'] as const) {
    test(`RUN_STOPPED (${reason}) clears isQueued flags on user messages`, () => {
        const conversationId = 'c1';
        const runningRunId = 'run-1';

        const runningAssistant: Message = {
            id: runningRunId,
            stableId: runningRunId,
            role: 'assistant',
            content: '',
            isStreaming: true,
            thoughts: [{ id: 't1', type: 'thought', content: 'thinking...' }],
        };

        const queuedUser: Message = {
            id: 'cm-2',
            stableId: 'cm-2',
            role: 'user',
            content: 'queued message',
            isQueued: true,
        };

        const state: ChatState = {
            ...__test__.initialState,
            conversationId,
            messages: [runningAssistant, queuedUser],
            conversationStates: new Map([[conversationId, {
                isProcessing: true,
                isStopped: false,
                isCompleted: false,
                messages: [runningAssistant, queuedUser],
            }]]),
            pendingConfirmations: new Map(),
            runStatus: 'running',
            currentRunId: runningRunId,
        };

        const next = __test__.chatReducer(state, {
            type: 'RUN_STOPPED',
            conversationId,
            runId: runningRunId,
            reason,
        });

        const user = next.messages.find(m => m.stableId === 'cm-2');
        expect(user?.isQueued).toBe(false);
    });
}

test('RUN_STOPPED (error) replaces an empty streaming placeholder with a run error card', () => {
    const conversationId = 'c1';
    const runningRunId = 'run-1';

    const messages: Message[] = [
        { id: 'cm-1', stableId: 'cm-1', role: 'user', content: 'what is on my plan?' },
        { id: runningRunId, stableId: runningRunId, role: 'assistant', content: '', isStreaming: true },
    ];

    const state: ChatState = {
        ...makeState({
            conversationId,
            messages,
            conversationState: {
                isProcessing: true,
                isStopped: false,
                isCompleted: false,
                messages,
            },
        }),
        runStatus: 'running',
        currentRunId: runningRunId,
    };

    const next = __test__.chatReducer(state, {
        type: 'RUN_STOPPED',
        conversationId,
        runId: runningRunId,
        reason: 'error',
        error: '{"error":{"message":"provider failed"}}',
    });

    expect(next.runStatus).toBe('stopped');
    expect(next.currentRunId).toBeUndefined();
    expect(next.messages.some(m => m.isStreaming)).toBe(false);
    expect(next.messages.some(m => m.stableId === runningRunId)).toBe(false);
    expect(next.messages).toHaveLength(2);
    expect(next.messages[1]?.stableId).toBe(`run-error-${runningRunId}`);
    expect(next.messages[1]?.runErrorInfo?.message).toContain('provider failed');
});

test('RUN_STOPPED (error) carries the model refusal into the run error card', () => {
    const runId = 'run-1';
    const messages: Message[] = [
        { id: 'cm-1', stableId: 'cm-1', role: 'user', content: 'hi' },
        { id: runId, stableId: runId, role: 'assistant', content: '', isStreaming: true },
    ];
    const state: ChatState = {
        ...makeState({
            conversationId: 'c1',
            messages,
            conversationState: { isProcessing: true, isStopped: false, isCompleted: false, messages },
        }),
        runStatus: 'running',
        currentRunId: runId,
    };

    const next = __test__.chatReducer(state, {
        type: 'RUN_STOPPED',
        conversationId: 'c1',
        runId,
        reason: 'error',
        error: 'The model declined to respond (category: cyber)',
        refusal: { category: 'cyber' },
    });

    expect(next.messages[1]?.runErrorInfo).toEqual({
        message: 'The model declined to respond (category: cyber)',
        refusal: { category: 'cyber' },
    });
});

test('STEP_START replaces streamed reasoning and tool call previews', () => {
    const conversationId = 'c1';
    const runId = 'run-1';
    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const streamed = [
        { type: 'REASONING_DELTA', conversationId, runId, delta: 'Rewriting ' },
        { type: 'REASONING_DELTA', conversationId, runId, delta: 'the config.' },
        { type: 'TOOL_CALL_PROGRESS', conversationId, runId, callId: 'tool-1', name: 'write_file', argChars: 0 },
        { type: 'TOOL_CALL_PROGRESS', conversationId, runId, callId: 'tool-1', name: 'write_file', argChars: 4800 },
    ].reduce((acc, action) => __test__.chatReducer(acc, action as any), state as ChatState);

    expect(streamed.messages[0]?.thoughts?.map(t => [t.type, t.isStreaming])).toEqual([
        ['thought', true],
        ['tool_call', true],
    ]);
    expect(streamed.messages[0]?.thoughts?.[1]?.argChars).toBe(4800);

    const afterStepStart = __test__.chatReducer(streamed, {
        type: 'STEP_START',
        conversationId,
        runId,
        thought: 'Rewriting the config.',
        toolCalls: [{ function_name: 'write_file', arguments: { path: '/tmp/a' }, tool_call_id: 'tool-1' }],
    });

    // The preview shares the call id with the real step, so it must be replaced, not deduped away
    const thoughts = afterStepStart.messages[0]?.thoughts ?? [];
    expect(thoughts.map(t => t.type)).toEqual(['thought', 'tool_call']);
    expect(thoughts.every(t => !t.isStreaming)).toBe(true);
    expect(thoughts[0]?.id).toBe(generateDeterministicId('thought', 'Rewriting the config.'));
    expect(thoughts[1]?.toolArgs).toEqual({ path: '/tmp/a' });
});

test('RUN_COMPLETE keeps streamed reasoning and drops an unfinished tool call', () => {
    const conversationId = 'c1';
    const runId = 'run-1';
    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const streamed = [
        { type: 'REASONING_DELTA', conversationId, runId, delta: 'That covers it.' },
        { type: 'TOOL_CALL_PROGRESS', conversationId, runId, callId: 'tool-1', name: 'write_file', argChars: 300 },
    ].reduce((acc, action) => __test__.chatReducer(acc, action as any), state as ChatState);

    const afterComplete = __test__.chatReducer(streamed, {
        type: 'RUN_COMPLETE',
        conversationId,
        runId,
        response: 'done',
        stepId: 42,
    });

    // Reasoning settles into an ordinary thought; the call the model never finished writing goes away
    const thoughts = afterComplete.messages[0]?.thoughts ?? [];
    expect(thoughts.map(t => t.type)).toEqual(['thought']);
    expect(thoughts[0]?.content).toBe('That covers it.');
    expect(thoughts[0]?.isStreaming).toBe(false);
});

test('a starting tool call moves streamed text into the trajectory', () => {
    const conversationId = 'c1';
    const runId = 'run-1';
    const assistant: Message = {
        id: runId,
        stableId: runId,
        role: 'assistant',
        content: '',
        isStreaming: true,
        thoughts: [],
    };

    const state = makeState({
        conversationId,
        messages: [assistant],
        conversationState: {
            isProcessing: true,
            isStopped: false,
            isCompleted: false,
            messages: [assistant],
        },
    });

    const apply = (from: ChatState, actions: unknown[]) =>
        actions.reduce<ChatState>((acc, action) => __test__.chatReducer(acc, action as any), from);

    // Reasoning, then prose: indistinguishable from a final answer until a tool call appears
    const beforeToolCall = apply(state, [
        { type: 'REASONING_DELTA', conversationId, runId, delta: 'The config needs a new key.' },
        { type: 'TEXT_DELTA', conversationId, runId, delta: 'Rewriting ' },
        { type: 'TEXT_DELTA', conversationId, runId, delta: 'the config.' },
    ]);
    expect(beforeToolCall.messages[0]?.content).toBe('Rewriting the config.');

    // The first tool call settles it as a mid-run message, so it moves before the row
    const afterToolCall = __test__.chatReducer(beforeToolCall, {
        type: 'TOOL_CALL_PROGRESS',
        conversationId,
        runId,
        callId: 'tool-1',
        name: 'write_file',
        argChars: 0,
    });
    expect(afterToolCall.messages[0]?.content).toBe('');
    expect(afterToolCall.messages[0]?.thoughts?.map(t => [t.type, t.content])).toEqual([
        ['thought', 'The config needs a new key.'],
        ['thought', 'Rewriting the config.'],
        ['tool_call', ''],
    ]);

    // Text still draining from the client's paced buffer follows it there
    const afterTrailingText = __test__.chatReducer(afterToolCall, {
        type: 'TEXT_DELTA',
        conversationId,
        runId,
        delta: ' Then reloading.',
    });
    expect(afterTrailingText.messages[0]?.content).toBe('');
    expect(afterTrailingText.messages[0]?.thoughts?.[1]?.content).toBe('Rewriting the config. Then reloading.');

    // Collapsed views select a step by its last tool call's group, so the previews must
    // share one or the message is dropped from the default view until the step lands
    expect(getCollapsedPreviewThoughts(afterTrailingText.messages[0]?.thoughts ?? []).map(t => t.id))
        .toEqual([`message-stream-${runId}`, 'tool-1']);

    const afterStepStart = __test__.chatReducer(afterTrailingText, {
        type: 'STEP_START',
        conversationId,
        runId,
        thought: 'The config needs a new key.',
        message: 'Rewriting the config. Then reloading.',
        toolCalls: [{ function_name: 'write_file', arguments: { path: '/tmp/a' }, tool_call_id: 'tool-1' }],
    });

    // Same shape as before the step landed, so nothing moves when it does
    expect(afterStepStart.messages[0]?.content).toBe('');
    expect(afterStepStart.messages[0]?.thoughts?.map(t => [t.type, t.content, !!t.isInternalThought])).toEqual([
        ['thought', 'The config needs a new key.', true],
        ['thought', 'Rewriting the config. Then reloading.', false],
        ['tool_call', '', false],
    ]);
});

test('MESSAGE_DELETED with rewind drops the edited message and everything after it', () => {
    const conversationId = 'c1';
    const messages: Message[] = [
        { id: '1', stableId: '1', role: 'user', content: 'First question' },
        { id: '2', stableId: '2', role: 'assistant', content: 'First answer' },
        { id: '3', stableId: '3', role: 'user', content: 'Second question' },
        { id: '4', stableId: '4', role: 'assistant', content: 'Second answer' },
        { id: '5', stableId: '5', role: 'user', content: 'Third question' },
        { id: '6', stableId: '6', role: 'assistant', content: 'Third answer' },
    ];
    const state = makeState({
        conversationId,
        messages,
        conversationState: { isProcessing: false, isStopped: false, isCompleted: false, messages },
    });

    const rewound = __test__.chatReducer(state, {
        type: 'MESSAGE_DELETED',
        conversationId,
        role: 'user',
        stepId: 3,
        rewind: true,
    });
    expect(rewound.messages.map(m => m.id)).toEqual(['1', '2']);
    expect(rewound.conversationStates.get(conversationId)?.messages.map(m => m.id)).toEqual(['1', '2']);

    // Without the flag the same step takes only its own turn
    const deleted = __test__.chatReducer(state, {
        type: 'MESSAGE_DELETED',
        conversationId,
        role: 'user',
        stepId: 3,
    });
    expect(deleted.messages.map(m => m.id)).toEqual(['1', '2', '5', '6']);
});

test('OBSERVE_ACTIVE_RUN dates the placeholder from when the run began, not from now', () => {
    const conversationId = 'c1';
    const messages: Message[] = [
        { id: '1', stableId: '1', role: 'user', content: 'Take your time', createdAt: '2026-03-15T09:05:00.000Z' },
        { id: '2', stableId: '2', role: 'assistant', content: 'Started it, I will report back.' },
    ];
    const state = makeState({
        conversationId,
        messages,
        conversationState: { isProcessing: true, isStopped: false, isCompleted: false, messages },
    });

    // Background work reporting back woke the conversation hours after the user asked
    const wokenAt = '2026-03-15T14:00:00.000Z';
    const observing = __test__.chatReducer(state, {
        type: 'OBSERVE_ACTIVE_RUN',
        conversationId,
        runId: 'run-2',
        clientMessageId: 'wake-1',
        startedAt: wokenAt,
    });

    // Watching from halfway through must not restart the clock at zero
    const assistant = observing.messages.at(-1);
    expect(assistant?.isStreaming).toBe(true);
    expect(assistant?.startedAt).toBe(wokenAt);
});

describe('history loaded while background work has woken the conversation', () => {
    const conversationId = 'c1';
    const at = (step_id: number) => `2026-10-26T18:${String(step_id).padStart(2, '0')}:00.000Z`;
    const toolStep = (step_id: number, name: string): ATIFStep => ({
        step_id,
        timestamp: at(step_id),
        source: 'agent',
        message: '',
        tool_calls: [{ tool_call_id: `call-${step_id}`, function_name: name, arguments: {} }],
        observation: { results: [{ source_call_id: `call-${step_id}`, content: 'ok' }] },
    });
    const woken: ATIFStep[] = [
        { step_id: 1, timestamp: at(1), source: 'user', message: 'Fix the dependabot alerts' },
        toolStep(2, 'shell_command'),
        { step_id: 3, timestamp: at(3), source: 'agent', message: 'Started it, I will report back.' },
        { step_id: 4, timestamp: at(4), source: 'system', message: '[Background command finished]', extra: { kind: 'background_command_update' } },
    ];
    const label = (count: number) => `Recalled ${count}`;

    test('the live run survives the merge, so its steps keep landing on it', () => {
        // Its first tool call waits on the user, so the run has persisted no step yet
        const messages: Message[] = [
            { id: '1', stableId: '1', role: 'user', content: 'Fix the dependabot alerts' },
            { id: '3', stableId: 'run-1', role: 'assistant', content: 'Started it, I will report back.' },
            { id: 'run-2', stableId: 'run-2', role: 'assistant', content: '', isStreaming: true, thoughts: [{ id: 'call-5', type: 'tool_call', content: '', toolName: 'shell_command', isPending: true }] },
        ];
        const state = makeState({
            conversationId,
            messages,
            conversationState: { isProcessing: true, isStopped: false, isCompleted: false, messages },
        });

        const merged = __test__.chatReducer(state, { type: 'MERGE_HISTORY', conversationId, history: buildChatHistory(woken, label) });
        expect(merged.messages.map(m => m.id)).toEqual(['1', '3', 'run-2']);

        const stepped = __test__.chatReducer(merged, {
            type: 'STEP_START',
            conversationId,
            runId: 'run-2',
            toolCalls: [{ tool_call_id: 'call-6', function_name: 'grep_files', arguments: {} }],
        });
        expect(stepped.messages.at(-1)?.thoughts?.map(t => t.id)).toEqual(['call-5', 'call-6']);
    });

    test('observing after the merge keeps the run\'s steps off the answer before it', () => {
        const state = makeState({
            conversationId,
            messages: [],
            conversationState: { isProcessing: false, isStopped: false, isCompleted: false, messages: [] },
        });

        const history = buildChatHistory([...woken, toolStep(5, 'view_file')], label);
        const merged = __test__.chatReducer(state, { type: 'MERGE_HISTORY', conversationId, history });
        // A woken run answers no user message, so its client message id matches nothing
        const observing = __test__.chatReducer(merged, {
            type: 'OBSERVE_ACTIVE_RUN',
            conversationId,
            runId: 'run-2',
            clientMessageId: 'wake-1',
        });

        // Replay refills the placeholder, so history's copy of the run in flight goes
        expect(observing.messages.map(m => [m.id, m.content, m.thoughts?.map(t => t.id)])).toEqual([
            ['1', 'Fix the dependabot alerts', undefined],
            ['3', 'Started it, I will report back.', ['call-2']],
            ['run-2', '', []],
        ]);
    });

    test('observing keeps the reply before it even when that run answered with nothing', () => {
        const state = makeState({
            conversationId,
            messages: [],
            conversationState: { isProcessing: false, isStopped: false, isCompleted: false, messages: [] },
        });

        // A run that got no message from the model after retries records an empty answer
        const emptyAnswer = woken.map(step => step.step_id === 3 ? { ...step, message: '' } : step);
        const history = buildChatHistory([...emptyAnswer, toolStep(5, 'view_file')], label);
        const merged = __test__.chatReducer(state, { type: 'MERGE_HISTORY', conversationId, history });
        const observing = __test__.chatReducer(merged, {
            type: 'OBSERVE_ACTIVE_RUN',
            conversationId,
            runId: 'run-2',
            clientMessageId: 'wake-1',
        });

        expect(observing.messages.map(m => [m.id, m.thoughts?.map(t => t.id)])).toEqual([
            ['1', undefined],
            ['2', ['call-2']],
            ['run-2', []],
        ]);
    });
});
