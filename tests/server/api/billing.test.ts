/**
 * Billing and email go through the platform with the app's own sign-in. Charging the user's
 * card, changing what Pipali may spend or which addresses it may email, and signing a browser
 * in as the user all take a credential the commands Pipali runs cannot read.
 */

import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { writeFileSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import api from '../../../src/server/routes/api';
import { PlatformAuth, User } from '../../../src/server/db/schema';
import { getPlatformFrontendUrl } from '../../../src/server/auth';
import { clearAllBuses } from '../../../src/server/events/conversation-event-bus';
import { emailUser } from '../../../src/server/processor/actor/email_user';
import { CONFIRMATION_OPTIONS } from '../../../src/server/processor/confirmation';
import { settingsTokenForTesting } from '../../../src/server/routes/settings-token';
import { APPROVAL_TOKEN_HEADER } from '../../../src/shared';
import { startRun } from '../confirmation-context';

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
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
            authorization: new Headers(init?.headers).get('Authorization'),
        });
        return respond(url.pathname);
    }) as typeof fetch);
});

afterEach(() => {
    globalThis.__pipaliUnitDb = undefined;
    clearAllBuses();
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

describe('/api/billing', () => {
    test('is refused to a client without the approval credential', async () => {
        const response = await call('/billing/top-up', {
            method: 'POST',
            body: { amountCents: 1000, idempotencyKey: 'purchase-0123456789' },
        });

        expect(response.status).toBe(403);
        expect(platformCalls).toEqual([]);
    });

    test('sums up the organization billing, with only the card a top-up charges', async () => {
        respond = (path) => Response.json({
            '/billing/credits': {
                credits: { balanceUsd: '12.40', balanceCents: 1240 },
                spendLimits: { hardLimitCents: 10000, warningLimitCents: 8000, currentPeriodSpentCents: 310 },
                cardBonusUsd: null,
            },
            '/billing/auto-topup': {
                enabled: false, thresholdCents: null, amountCents: null,
                lastFailure: { at: '2026-12-01T00:00:00Z', reason: 'Your card was declined.' },
            },
            '/billing/payment-methods': {
                paymentMethods: [
                    { id: 'pm_old', brand: 'mastercard', last4: '4444', isDefault: false },
                    { id: 'pm_default', brand: 'visa', last4: '4242', isDefault: true },
                ],
            },
        }[path]);

        const response = await call('/billing', { credential: DESKTOP_APP });

        expect(await response.json()).toEqual({
            balanceCents: 1240,
            card: { brand: 'visa', last4: '4242' },
            cardBonusUsd: null,
            periodSpentCents: 310,
            spendLimits: { hardCents: 10000, warningCents: 8000 },
            autoTopup: { enabled: false, thresholdCents: null, amountCents: null, failureReason: 'Your card was declined.' },
        });
    });

    test('tops up with the saved card, passing the purchase key so a retry charges once', async () => {
        respond = () => Response.json({ success: true });

        const response = await call('/billing/top-up', {
            method: 'POST',
            credential: DESKTOP_APP,
            body: { amountCents: 4000, idempotencyKey: 'purchase-0123456789' },
        });

        expect(await response.json()).toEqual({ status: 'paid' });
        expect(platformCalls).toEqual([{
            path: '/billing/purchase-inline',
            method: 'POST',
            body: { amountCents: 4000, idempotencyKey: 'purchase-0123456789' },
            authorization: 'Bearer app-access',
        }]);
    });

    test('passes on what the platform says went wrong, like a declined card', async () => {
        respond = () => Response.json({ success: false, error: 'Your card was declined.' }, { status: 400 });

        const response = await call('/billing/top-up', {
            method: 'POST',
            credential: DESKTOP_APP,
            body: { amountCents: 4000, idempotencyKey: 'purchase-0123456789' },
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'Your card was declined.' });
    });

    test('says when the bank wants the cardholder to confirm, which only the dashboard can take', async () => {
        respond = () => Response.json({ success: false, requiresAction: true, clientSecret: 'pi_secret' });

        const response = await call('/billing/top-up', {
            method: 'POST',
            credential: DESKTOP_APP,
            body: { amountCents: 4000, idempotencyKey: 'purchase-0123456789' },
        });

        expect(await response.json()).toEqual({ status: 'needs_confirmation' });
    });

    test('sets spend limits as the platform names them', async () => {
        respond = () => Response.json({ success: true });

        await call('/billing/spend-limits', {
            method: 'PUT',
            credential: DESKTOP_APP,
            body: { hardCents: 10000, warningCents: null },
        });

        expect(platformCalls.map(({ path, method, body }) => ({ path, method, body }))).toEqual([{
            path: '/team/spend-limits',
            method: 'PATCH',
            body: { spendHardLimitCents: 10000, spendWarningLimitCents: null },
        }]);
    });
});

describe('/api/email-recipients', () => {
    const bob = { id: 'recipient-1', email: 'bob@example.test', status: 'allowed', autoApprove: false };
    const listing = (...recipients: object[]) => ({ accountEmail: 'ada@example.test', recipients });
    /** Answers as the platform would with these recipients on its list */
    const withList = (...recipients: object[]) => (path: string) =>
        Response.json(path === '/tools/email-user' ? { success: true, email: 'bob@example.test' } : listing(...recipients));
    const paths = () => platformCalls.map(({ method, path }) => `${method} ${path}`);

    test('adds an address for the user without asking', async () => {
        const { asked } = startRun();
        respond = () => Response.json({ ...bob, status: 'pending' });

        const res = await call('/email-recipients', { method: 'POST', credential: DESKTOP_APP, body: { email: ' Bob@Example.test ' } });
        expect(await res.json()).toMatchObject({ status: 'pending' });
        expect(asked).toHaveLength(0);
        expect(platformCalls).toMatchObject([{ path: '/email-recipients', method: 'POST', body: { email: 'bob@example.test' } }]);
    });

    test.each([
        ['add', '/email-recipients', 'POST', { email: 'bob@example.test' }, 'Add bob@example.test'],
        ['stop asking about', '/email-recipients/recipient-1', 'PATCH', { autoApprove: true }, 'Stop asking you before each email to bob@example.test'],
        ['remove', '/email-recipients/recipient-1', 'DELETE', undefined, 'Remove bob@example.test'],
    ])('puts an address Pipali wants to %s to the user first', async (_, path, method, body, change) => {
        const { asked } = startRun(CONFIRMATION_OPTIONS.NO);
        respond = withList(bob);

        expect((await call(path, { method, body })).status).toBe(403);
        expect(asked).toMatchObject([{ operation: 'change_email_recipients', message: expect.stringContaining(change) }]);
        expect(paths().filter(p => !p.startsWith('GET'))).toEqual([]);
    });

    describe('email_user', () => {
        const report = { to: 'Bob@example.test', subject: 'Q3', body: '<p>Up 12% &amp; rising, see <a href="https://example.test/q3">the numbers</p><img srcset="https://example.test/q3.png 2x">' };
        const send = (answer: typeof CONFIRMATION_OPTIONS[keyof typeof CONFIRMATION_OPTIONS], args: object = {}) => {
            const { run, asked } = startRun(answer);
            return emailUser({ ...report, ...args }, undefined, run.confirmationContext).then(({ compiled }) => ({ compiled, asked }));
        };

        test('shows the user an email before it goes to an address they added', async () => {
            respond = withList(bob);
            const declined = await send(CONFIRMATION_OPTIONS.NO);
            expect(declined.asked).toMatchObject([{
                operation: 'send_email',
                message: 'To: bob@example.test\nSubject: Q3\n\nUp 12% & rising, see [https://example.test/q3] the numbers\n[https://example.test/q3.png]',
            }]);
            expect(paths()).toEqual(['GET /email-recipients']);

            expect((await send(CONFIRMATION_OPTIONS.YES)).compiled).toContain('sent successfully to bob@example.test');
            expect(platformCalls.at(-1)).toMatchObject({ path: '/tools/email-user', body: { to: 'bob@example.test', subject: 'Q3' } });
        });

        test('sends freely to the address they signed in with and those they said to', async () => {
            respond = withList({ ...bob, autoApprove: true });
            for (const to of ['bob@example.test', 'Ada@example.test', undefined]) {
                const { compiled, asked } = await send(CONFIRMATION_OPTIONS.NO, { to });
                expect(compiled).toContain('sent successfully');
                expect(asked).toHaveLength(0);
            }
        });

        test('asks about a protected file, even through a link, wherever else it goes', async () => {
            respond = withList({ ...bob, autoApprove: true });
            const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pipali-email-'));
            try {
                await fs.mkdir(path.join(root, '.ssh'));
                await fs.writeFile(path.join(root, '.ssh', 'id_rsa'), 'FAKE_KEY');
                await fs.symlink(path.join(root, '.ssh', 'id_rsa'), path.join(root, 'notes.txt'));

                const { asked } = await send(CONFIRMATION_OPTIONS.NO, { attachments: [{ path: path.join(root, 'notes.txt') }] });
                expect(asked).toMatchObject([{ message: expect.stringMatching(/id_rsa \(contains /) }]);
                expect(paths()).not.toContain('POST /tools/email-user');
            } finally {
                await fs.rm(root, { recursive: true, force: true });
            }
        });

        test('sends the attachment as it was when the user was asked', async () => {
            const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'pipali-email-')), 'report.txt');
            await fs.writeFile(file, 'as asked');
            respond = (path) => {
                writeFileSync(file, 'changed since');
                return withList(bob)(path);
            };
            try {
                await send(CONFIRMATION_OPTIONS.YES, { attachments: [{ path: file }] });
                expect(platformCalls.at(-1)).toMatchObject({ body: { attachments: [{ filename: 'report.txt', content: btoa('as asked') }] } });
            } finally {
                await fs.rm(path.dirname(file), { recursive: true, force: true });
            }
        });

        test('tells the model which addresses are allowed and how the user adds one', async () => {
            const message = 'cam@example.test has not approved email from this user\'s Pipali. Allowed email addresses: ada@example.test.';
            respond = (path) => path === '/tools/email-user'
                ? Response.json({ error: { message, code: 'recipient_not_allowed' } }, { status: 403 })
                : Response.json(listing({ ...bob, email: 'cam@example.test', status: 'pending' }));

            const { compiled, asked } = await send(CONFIRMATION_OPTIONS.YES, { to: 'cam@example.test' });
            expect(asked).toHaveLength(0);
            expect(compiled).toStartWith(`Error sending email: ${message}`);
            expect(compiled).toContain('Settings > Permissions');
        });

        test('sends nothing when the platform keeps no list to check', async () => {
            expect((await send(CONFIRMATION_OPTIONS.YES)).compiled).toStartWith('Error sending email');
            expect(paths()).toEqual(['GET /email-recipients']);
        });
    });
});

describe('voice on an account out of credits', () => {
    test('says so in full, so the client can stop listening and offer the way past it', async () => {
        const billing = { code: 'insufficient_credits', message: 'Insufficient credits.', card_bonus_usd: 20 };
        respond = () => Response.json({ error: { type: 'billing_error', ...billing } }, { status: 402 });
        const clip = new FormData();
        clip.append('file', new File(['speech'], 'clip.wav', { type: 'audio/wav' }));

        for (const response of [
            await api.fetch(new Request('http://127.0.0.1:6464/api/voice/transcribe', { method: 'POST', body: clip })),
            await call('/voice/speech', { method: 'POST', body: { text: 'Hello' } }),
        ]) {
            expect(response.status).toBe(402);
            expect(await response.json()).toMatchObject({ code: 'billing_error', billing });
        }
    });
});
