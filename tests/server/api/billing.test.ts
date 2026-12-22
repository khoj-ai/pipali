/**
 * Billing goes through the platform with the app's own sign-in. Charging the user's card,
 * changing what Pipali may spend, and signing a browser in as the user all take a credential
 * the commands Pipali runs cannot read.
 */

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import api from '../../../src/server/routes/api';
import { PlatformAuth, User } from '../../../src/server/db/schema';
import { getPlatformFrontendUrl } from '../../../src/server/auth';
import { settingsTokenForTesting } from '../../../src/server/routes/settings-token';
import { APPROVAL_TOKEN_HEADER } from '../../../src/shared';

const DESKTOP_APP = settingsTokenForTesting();

/** Rows a stubbed query resolves to, whatever is chained onto it */
function rows(...values: unknown[]) {
    const query = {
        orderBy: () => query,
        limit: () => query,
        then: (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
            Promise.resolve(values).then(resolve, reject),
    };
    return query;
}

/** Requests to the platform, answered by `respond` */
let platformCalls: { path: string; method: string; body: unknown; authorization: string | null }[];
let respond: (path: string) => Response;

beforeEach(() => {
    globalThis.__pipaliUnitDb = {
        select: (table) => {
            if (table === User) return rows({ id: 1 });
            if (table === PlatformAuth) {
                return rows({ accessToken: 'app-access', refreshToken: 'app-refresh', expiresAt: new Date(Date.now() + 600_000) });
            }
            return rows();
        },
    };
    platformCalls = [];
    respond = () => Response.json({ error: 'Not found' }, { status: 404 });
    spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        platformCalls.push({
            path: url.pathname,
            method: init?.method ?? 'GET',
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            authorization: new Headers(init?.headers).get('Authorization'),
        });
        return respond(url.pathname);
    }) as typeof fetch);
});

afterEach(() => {
    globalThis.__pipaliUnitDb = undefined;
    mock.restore();
});

async function call(path: string, init: { method?: string; credential?: string; body?: unknown } = {}): Promise<Response> {
    return await api.fetch(new Request(`http://127.0.0.1:6464/api${path}`, {
        method: init.method ?? 'GET',
        headers: {
            'Content-Type': 'application/json',
            ...(init.credential ? { [APPROVAL_TOKEN_HEADER]: init.credential } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
}

describe('POST /api/auth/platform-link', () => {
    const link = (credential?: string) =>
        call('/auth/platform-link', { method: 'POST', credential, body: { path: '/dashboard/billing#add-card' } });

    test('signs the dashboard in as the app user for an approved client', async () => {
        const signedIn = `${getPlatformFrontendUrl()}/auth/handoff#code=one-time&next=%2Fdashboard%2Fbilling%23add-card`;
        respond = () => Response.json({ url: signedIn });

        expect(await (await link(DESKTOP_APP)).json()).toEqual({ url: signedIn });
        expect(platformCalls).toEqual([{
            path: '/auth/handoff',
            method: 'POST',
            body: { next: '/dashboard/billing#add-card' },
            authorization: 'Bearer app-access',
        }]);
    });

    test('links any other client to the page plainly, to sign in there', async () => {
        expect(await (await link()).json()).toEqual({ url: `${getPlatformFrontendUrl()}/dashboard/billing#add-card` });
        expect(platformCalls).toEqual([]);
    });

    test('links to the page plainly when the platform cannot sign it in', async () => {
        respond = () => Response.json({ error: 'Not found' }, { status: 404 });

        expect(await (await link(DESKTOP_APP)).json()).toEqual({ url: `${getPlatformFrontendUrl()}/dashboard/billing#add-card` });
    });
});
