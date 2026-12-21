/**
 * Pipali's commands reach its API from the same origin as the user's own UI. An answer that
 * approves what Pipali asks to do is therefore taken only from a client holding a credential
 * those commands cannot read: the desktop app's settings token, or the token of a browser
 * the user approved with a code. A decline is taken from anyone.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { Server } from 'bun';
import api from '../../src/server/routes/api';
import { Approver } from '../../src/server/db/schema';
import { handleChatUpgrade, websocketHandler, type WebSocketData } from '../../src/server/routes/ws';
import { clearAllBuses, createRunHandle, getOrCreateBus } from '../../src/server/events/conversation-event-bus';
import { settingsTokenForTesting } from '../../src/server/routes/settings-token';
import { announceStartupApprovalLink, resetApprovalCodesForTesting } from '../../src/server/security/approvers';
import { APPROVAL_CODE_PARAM, APPROVAL_TOKEN_HEADER } from '../../src/shared';
import type { ConfirmationRequest, ConfirmationResponse } from '../../src/server/processor/confirmation';

const ORIGIN = 'http://127.0.0.1:6464';
const CONVERSATION = 'conv-approvers';
const DESKTOP_APP = settingsTokenForTesting();

type Row = { id: number; tokenHash: string; label: string; createdAt: Date };
let approvers: Row[] = [];

async function call(path: string, init: { method?: string; credential?: string; body?: unknown } = {}): Promise<Response> {
    return await api.fetch(new Request(`${ORIGIN}/api${path}`, {
        method: init.method ?? 'GET',
        headers: {
            'Content-Type': 'application/json',
            ...(init.credential ? { [APPROVAL_TOKEN_HEADER]: init.credential } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
}

async function showCode(credential = DESKTOP_APP): Promise<string> {
    const response = await call('/approvers/codes', { method: 'POST', credential });
    return (await response.json() as { code: string }).code;
}

/** Enter a code in a browser, returning the token it is given, if any. */
async function enterCode(code: string): Promise<string | undefined> {
    const response = await call('/approvers/redeem', { method: 'POST', body: { code } });
    return (await response.json() as { token?: string }).token;
}

/** A run waiting on a yes/no question, recording what it is answered with. */
function waitingRun(): { answer: () => ConfirmationResponse | undefined } {
    const bus = getOrCreateBus(CONVERSATION);
    const run = createRunHandle('run-1', 'msg-1', CONVERSATION);
    bus.activeRun = run;
    const request = {
        requestId: 'req-1',
        operation: 'execute_command',
        title: 'Run command',
        message: 'rm -rf ./build',
        options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
    } as unknown as ConfirmationRequest;
    let answered: ConfirmationResponse | undefined;
    run.pendingConfirmations.set(request.requestId, {
        requestId: request.requestId,
        request,
        resolve: (response) => { answered = response; },
        reject: () => {},
    });
    return { answer: () => answered };
}

beforeEach(() => {
    approvers = [];
    globalThis.__pipaliUnitDb = {
        select: (table) => Promise.resolve(table === Approver ? approvers : []),
        insert: (table, values) => {
            if (table === Approver) {
                approvers.push({ id: approvers.length + 1, createdAt: new Date(), ...(values as Omit<Row, 'id' | 'createdAt'>) });
            }
            return Promise.resolve([]);
        },
        // One browser is approved in the test that removes one
        delete: (table) => {
            if (table === Approver) approvers = [];
            return Promise.resolve([]);
        },
    };
});

afterEach(() => {
    globalThis.__pipaliUnitDb = undefined;
    resetApprovalCodesForTesting();
    clearAllBuses();
    setSystemTime();
});

describe('answering a confirmation', () => {
    let server: Server<WebSocketData>;

    beforeAll(() => {
        server = Bun.serve<WebSocketData, any>({
            port: 0,
            fetch: (req, srv) => handleChatUpgrade(req, srv) ?? new Response(null),
            websocket: websocketHandler,
        });
    });

    afterAll(() => {
        server.stop(true);
    });

    /** Answer over the chat socket, yes unless told otherwise, returning what the server sent back to this client. */
    async function answerOverSocket(
        credential?: string,
        answer: Partial<ConfirmationResponse> = { selectedOptionId: 'yes' },
    ): Promise<Record<string, any>[]> {
        const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/chat`);
        const received: Record<string, any>[] = [];
        socket.onmessage = event => received.push(JSON.parse(String(event.data)));
        await new Promise(resolve => { socket.onopen = resolve; });
        socket.send(JSON.stringify({
            type: 'confirmation_response',
            conversationId: CONVERSATION,
            runId: 'run-1',
            data: { requestId: 'req-1', timestamp: new Date().toISOString(), ...answer },
            credential,
        }));
        await Bun.sleep(50);
        socket.close();
        return received;
    }

    test('the chat socket refuses an approval that carries no credential, and tells that client it still stands', async () => {
        const run = waitingRun();

        const received = await answerOverSocket();

        expect(run.answer()).toBeUndefined();
        // The client took its dialog down when it answered, so the question is put back
        expect(received.map(message => [message.type, message.data.requestId])).toEqual([
            ['confirmation_refused', 'req-1'],
            ['confirmation_request', 'req-1'],
        ]);
    });

    test('the chat socket takes a decline from a client with no credential', async () => {
        const run = waitingRun();

        const received = await answerOverSocket(undefined, { selectedOptionId: 'no' });

        expect(run.answer()?.selectedOptionId).toBe('no');
        expect(received.map(message => message.type)).not.toContain('confirmation_refused');
    });

    test('the chat socket takes one from the desktop app', async () => {
        const run = waitingRun();

        await answerOverSocket(DESKTOP_APP);

        expect(run.answer()?.selectedOptionId).toBe('yes');
    });

    test('the chat socket takes one from an approved browser, and from no other token', async () => {
        const browser = await enterCode(await showCode());
        const run = waitingRun();

        await answerOverSocket('x'.repeat(browser!.length));
        expect(run.answer()).toBeUndefined();

        await answerOverSocket(browser);
        expect(run.answer()?.selectedOptionId).toBe('yes');
    });

    test('the routines page approves only with a credential, and declines without one', async () => {
        const respond = (selectedOptionId: string, credential?: string) => call('/automations/confirmations/7f3c1c5e-8a55-4d0b-9c51-0a4f6f1f2b11/respond', {
            method: 'POST',
            credential,
            body: { selectedOptionId },
        });

        expect((await respond('yes')).status).toBe(403);
        expect((await respond('yes_dont_ask')).status).toBe(403);
        // Past the gate it looks the confirmation up, and this one was never recorded
        expect((await respond('yes', DESKTOP_APP)).status).toBe(404);
        expect((await respond('no')).status).toBe(404);
    });
});

describe('approving a browser', () => {
    test('only a client that can already answer gets a code to show', async () => {
        expect((await call('/approvers/codes', { method: 'POST' })).status).toBe(403);
        expect((await call('/approvers/codes', { method: 'POST', credential: 'not-a-credential' })).status).toBe(403);

        const browser = await enterCode(await showCode());
        expect((await call('/approvers/codes', { method: 'POST', credential: browser })).status).toBe(200);
    });

    test('a code approves one browser, however it is typed back', async () => {
        const code = await showCode();
        expect(code).toMatch(/^[A-Z2-9]{8}$/);
        const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();

        const browser = await enterCode(typed);
        expect(browser).toBeDefined();
        expect(await enterCode(code)).toBeUndefined();

        // The token itself is never stored
        expect(approvers).toHaveLength(1);
        expect(JSON.stringify(approvers)).not.toContain(browser!);
    });

    test('a code lapses after five minutes', async () => {
        const code = await showCode();
        setSystemTime(new Date(Date.now() + 5 * 60_000 + 1));

        expect(await enterCode(code)).toBeUndefined();
    });

    test('wrong codes withdraw the one on show, so it cannot be searched for', async () => {
        const code = await showCode();
        for (let attempt = 0; attempt < 5; attempt++) {
            expect(await enterCode('AAAAAAAA')).toBeUndefined();
        }

        expect(await enterCode(code)).toBeUndefined();
        // A fresh code works again
        expect(await enterCode(await showCode())).toBeDefined();
    });

    test('a browser the user removes can no longer answer', async () => {
        const browser = await enterCode(await showCode());
        const listed = await (await call('/approvers', { credential: DESKTOP_APP })).json() as { approvers: Row[] };
        expect(listed.approvers).toHaveLength(1);

        await call(`/approvers/${listed.approvers[0]!.id}`, { method: 'DELETE', credential: DESKTOP_APP });

        expect((await call('/approvers', { credential: browser })).status).toBe(403);
    });
});

describe('a server run without the desktop app', () => {
    const realWrite = process.stdout.write;
    let printed: string[];

    beforeEach(() => {
        printed = [];
        process.stdout.write = ((chunk: string | Uint8Array) => {
            printed.push(String(chunk));
            return true;
        }) as typeof process.stdout.write;
    });

    afterEach(() => {
        process.stdout.write = realWrite;
        delete process.env.PIPALI_ANNOUNCE_SETTINGS_TOKEN;
    });

    test('prints a link that approves a first browser, which wrong codes do not withdraw', async () => {
        announceStartupApprovalLink(ORIGIN);
        process.stdout.write = realWrite;

        expect(printed).toHaveLength(1);
        const code = new URL(printed[0]!.trim().split(' ').pop()!).searchParams.get(APPROVAL_CODE_PARAM)!;
        for (let attempt = 0; attempt < 5; attempt++) await enterCode('AAAAAAAA');
        setSystemTime(new Date(Date.now() + 24 * 60 * 60_000));

        expect(await enterCode(code)).toBeDefined();
        expect(await enterCode(code)).toBeUndefined();
    });

    /** The desktop app logs the server's output to a file, where a command could read the link. */
    test('prints nothing when the desktop app launched it', () => {
        process.env.PIPALI_ANNOUNCE_SETTINGS_TOKEN = '1';
        announceStartupApprovalLink(ORIGIN);

        expect(printed).toEqual([]);
    });
});
