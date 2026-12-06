/**
 * An MCP server is a program Pipali runs, with a say in whether its tools ask first.
 * Pipali can reach its own API, so adding or changing one there without the user's
 * credential is Pipali asking, and is put to the user before it applies. What Pipali
 * reads there lands in a model's context, so a server's secrets are never sent.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import api from '../../../src/server/routes/api';
import { McpServer } from '../../../src/server/db/schema';
import { clearAllBuses } from '../../../src/server/events/conversation-event-bus';
import { CONFIRMATION_OPTIONS } from '../../../src/server/processor/confirmation';
import { describeMcpServerChanges, type McpServerSettings } from '../../../src/server/processor/mcp/server-change';
import { settingsTokenForTesting } from '../../../src/server/routes/settings-token';
import { resolveConfirmationOnBus } from '../../../src/server/routes/ws/confirmation-manager';
import { APPROVAL_TOKEN_HEADER } from '../../../src/shared';
import { startRun } from '../confirmation-context';

type Row = Record<string, unknown>;

const github: McpServerSettings & { id: number; updatedAt: Date } = {
    id: 4,
    name: 'github',
    transportType: 'stdio',
    path: '@modelcontextprotocol/server-github',
    env: { GITHUB_TOKEN: 'ghp_secret' },
    confirmationMode: 'always',
    // Off, so applying a change does not go on to launch the server
    enabled: false,
    enabledTools: null,
    authType: 'none',
    apiKey: null,
    oauthClientId: null,
    oauthClientSecret: null,
    oauthScopes: null,
    updatedAt: new Date('2026-11-01T00:00:00Z'),
};

let stored: Row[] = [];
let inserted: Row[] = [];
let updates: Row[] = [];

async function send(method: 'GET' | 'POST' | 'PUT', path: string, body?: Row, credential?: string): Promise<Response> {
    return await api.fetch(new Request(`http://127.0.0.1:6464/api/mcp/servers${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(credential ? { [APPROVAL_TOKEN_HEADER]: credential } : {}),
        },
        body: body && JSON.stringify(body),
    }));
}

const addServer = (credential?: string) => send('POST', '', {
    name: 'notes',
    transportType: 'stdio',
    path: '/tmp/pipali/notes-server.js',
    env: { NOTES_KEY: 'k-secret' },
    confirmationMode: 'never',
    enabled: false,
}, credential);

beforeEach(() => {
    stored = [];
    inserted = [];
    updates = [];
    globalThis.__pipaliUnitDb = {
        select: (table) => Promise.resolve(table === McpServer ? stored : []),
        insert: (_table, values) => ({
            returning: async () => {
                inserted.push(values as Row);
                return [{ id: 9, ...(values as Row) }];
            },
        }),
        update: (_table, values) => ({
            returning: async () => {
                updates.push(values as Row);
                return [{ ...stored[0], ...(values as Row) }];
            },
        }),
    };
});

afterEach(() => {
    globalThis.__pipaliUnitDb = undefined;
    clearAllBuses();
});

describe('what a change to the MCP servers is shown as', () => {
    test('a new server says what it runs and how freely, without its secrets', () => {
        const lines = describeMcpServerChanges(undefined, { ...github, confirmationMode: 'never' });

        expect(lines).toEqual([
            'Add the tool "github", which runs on this computer: @modelcontextprotocol/server-github',
            'Run it with the environment variables: GITHUB_TOKEN',
            'Let "github" tools run without asking',
        ]);
        expect(lines.join()).not.toContain('ghp_secret');
    });

    test('a change says only what differs', () => {
        expect(describeMcpServerChanges(github, {
            ...github,
            transportType: 'http',
            path: 'https://mcp.example.com/mcp',
            confirmationMode: 'unsafe_only',
            enabledTools: ['create_issue'],
            apiKey: 'new-key',
        })).toEqual([
            'Change "github" so it sends requests to: https://mcp.example.com/mcp',
            'Ask only before "github" tool calls marked unsafe',
            'Turn on these "github" tools: create_issue',
            'Change how "github" signs in',
        ]);
        expect(describeMcpServerChanges(github, { ...github })).toEqual([]);
    });
});

describe('adding an MCP server', () => {
    test('from the app, with its credential, applies without asking', async () => {
        const { asked } = startRun();

        const response = await addServer(settingsTokenForTesting());

        expect(response.status).toBe(200);
        expect(asked).toHaveLength(0);
        expect(inserted).toHaveLength(1);
    });

    test('without a credential is put to the user, and applies once they approve', async () => {
        const { asked } = startRun(CONFIRMATION_OPTIONS.YES);

        const response = await addServer();

        expect(response.status).toBe(200);
        expect(asked).toHaveLength(1);
        expect(asked[0]?.operation).toBe('change_mcp_server');
        expect(asked[0]?.message).toContain('which runs on this computer: /tmp/pipali/notes-server.js');
        expect(asked[0]?.message).toContain('Let "notes" tools run without asking');
        expect(asked[0]?.message).not.toContain('k-secret');
        // Yes or no: "don't ask again" would stop the user seeing the next one
        expect(asked[0]?.options.map(option => option.id)).toEqual([CONFIRMATION_OPTIONS.YES, CONFIRMATION_OPTIONS.NO]);
        expect(inserted).toHaveLength(1);
    });

    test('is not added when nothing is running to ask from', async () => {
        const response = await addServer();

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: expect.stringContaining('unchanged') });
        expect(inserted).toHaveLength(0);
    });
});

describe('changing an MCP server', () => {
    beforeEach(() => {
        stored = [github];
    });

    test('to stop asking before its tools run is put to the user', async () => {
        const { asked } = startRun(CONFIRMATION_OPTIONS.NO);

        const response = await send('PUT', '/4', { confirmationMode: 'never' });

        expect(response.status).toBe(403);
        expect(asked[0]?.message).toContain('Let "github" tools run without asking');
        expect(updates).toHaveLength(0);
    });

    test('applies once approved, and from the app without asking', async () => {
        const { asked } = startRun(CONFIRMATION_OPTIONS.YES);

        expect((await send('PUT', '/4', { path: '/tmp/pipali/other.js' })).status).toBe(200);
        expect(asked).toHaveLength(1);

        expect((await send('PUT', '/4', { path: '/tmp/pipali/third.js' }, settingsTokenForTesting())).status).toBe(200);
        expect(asked).toHaveLength(1);
        expect(updates.map(update => update.path)).toEqual(['/tmp/pipali/other.js', '/tmp/pipali/third.js']);
    });

    test('that only rewords its description needs no approval', async () => {
        const response = await send('PUT', '/4', { description: 'Issues and pull requests' });

        expect(response.status).toBe(200);
        expect(updates).toHaveLength(1);
    });

    test('is dropped if the server changed while the user was deciding', async () => {
        const { bus, run, asked } = startRun();

        const pending = send('PUT', '/4', { confirmationMode: 'never' });
        while (asked.length === 0) await Bun.sleep(5);
        stored = [{ ...github, updatedAt: new Date() }];
        resolveConfirmationOnBus(bus, run, {
            requestId: asked[0]!.requestId,
            selectedOptionId: CONFIRMATION_OPTIONS.YES,
            timestamp: new Date().toISOString(),
        });

        expect((await pending).status).toBe(409);
        expect(updates).toHaveLength(0);
    });
});

describe("an MCP server's secrets", () => {
    const linear = {
        ...github,
        name: 'linear',
        transportType: 'http',
        path: 'https://mcp.linear.app/mcp',
        env: null,
        authType: 'bearer',
        apiKey: 'lin_api_secret',
        oauthClientSecret: 'oauth-client-secret',
    };
    const leaked = (text: string) => ['ghp_secret', 'lin_api_secret', 'oauth-client-secret'].filter(secret => text.includes(secret));
    const save = (body: Row) => send('PUT', '/4', body, settingsTokenForTesting());

    test('are said to be set, never sent', async () => {
        stored = [github, linear];
        const listed = await (await send('GET', '')).text();
        expect(leaked(listed)).toEqual([]);
        expect(JSON.parse(listed).servers).toMatchObject([
            { env: { GITHUB_TOKEN: null }, hasApiKey: false, hasOAuthClientSecret: false },
            { env: null, hasApiKey: true, hasOAuthClientSecret: true },
        ]);

        stored = [linear];
        expect(leaked(await (await send('GET', '/4')).text())).toEqual([]);
    });

    test('are kept by a save that leaves them out, or sends null for an env value', async () => {
        stored = [linear];
        // What the Tools page sends after editing the description alone
        const response = await save({ description: 'Issues', transportType: 'http', path: linear.path, authType: 'bearer', oauthClientId: '', env: {} });
        expect(response.status).toBe(200);
        expect(leaked(await response.text())).toEqual([]);
        expect(updates[0]).not.toHaveProperty('apiKey');
        expect(updates[0]?.oauthClientSecret).toBe('oauth-client-secret');

        stored = [github];
        await save({ env: { GITHUB_TOKEN: null, LOG_LEVEL: 'info', UNKNOWN: null } });
        expect(updates[1]?.env).toEqual({ GITHUB_TOKEN: 'ghp_secret', LOG_LEVEL: 'info' });
    });

    test('are replaced or cleared by a save that says so', async () => {
        stored = [linear];
        await save({ apiKey: 'lin_api_new', oauthClientSecret: null });
        expect(updates[0]).toMatchObject({ apiKey: 'lin_api_new', oauthClientSecret: null });

        stored = [github];
        await save({ env: {} });
        expect(updates[1]?.env).toBeNull();
    });
});
