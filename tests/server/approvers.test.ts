/**
 * A browser is approved to answer for the user with a code. Only a client that can already
 * answer gets one to show, so the code reaches the new browser through the user.
 */

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import api from '../../src/server/routes/api';
import { Approver } from '../../src/server/db/schema';
import { settingsTokenForTesting } from '../../src/server/routes/settings-token';
import { announceStartupApprovalLink, resetApprovalCodesForTesting } from '../../src/server/security/approvers';
import { APPROVAL_CODE_PARAM, APPROVAL_TOKEN_HEADER } from '../../src/shared';

const ORIGIN = 'http://127.0.0.1:6464';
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
    setSystemTime();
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
