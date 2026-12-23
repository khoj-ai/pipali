/**
 * Billing for the signed-in user's organization, kept on the Pipali platform.
 *
 * A top-up charges the user's card and limits bound what Pipali may spend, so like
 * answers to Pipali's questions, these take a credential the commands it runs cannot read.
 */

import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { getPlatformUrl, isAnonMode } from '../auth';
import { PlatformApiError, PlatformAuthError, platformFetch } from '../http/platform-fetch';
import { requestMayApprove } from '../security/approvers';
import { createChildLogger } from '../logger';
import type { BillingSummary, TopUpResult } from '../../shared';

const log = createChildLogger({ component: 'billing' });
const billing = new Hono();

billing.use('*', async (c, next) => {
    if (isAnonMode()) return c.json({ error: 'Billing needs a Pipali platform account' }, 404);
    if (!await requestMayApprove(c.req.raw)) {
        return c.json({ error: 'This client is not approved to manage billing' }, 403);
    }
    await next();
});

async function platform<T>(path: string, write?: { method: 'POST' | 'PATCH'; body: unknown }): Promise<T> {
    const { data } = await platformFetch<T>(`${getPlatformUrl()}${path}`, write && {
        method: write.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(write.body),
    });
    return data;
}

function relayError(c: Context, err: unknown) {
    if (err instanceof PlatformApiError) return c.json({ error: err.detail }, err.status as ContentfulStatusCode);
    if (err instanceof PlatformAuthError) return c.json({ error: err.message, code: 'auth_error' }, 401);
    log.error({ err }, 'Billing request to the platform failed');
    return c.json({ error: 'Could not reach the Pipali platform' }, 502);
}

interface PlatformCredits {
    credits: { balanceCents: number };
    spendLimits: { hardLimitCents: number | null; warningLimitCents: number | null; currentPeriodSpentCents: number };
    cardBonusUsd: number | null;
}

interface PlatformAutoTopup {
    enabled: boolean;
    thresholdCents: number | null;
    amountCents: number | null;
    lastFailure: { reason: string | null } | null;
}

interface PlatformCard {
    brand: string;
    last4: string;
    isDefault: boolean;
}

billing.get('/', async (c) => {
    try {
        const [credits, autoTopup, { paymentMethods }] = await Promise.all([
            platform<PlatformCredits>('/billing/credits'),
            platform<PlatformAutoTopup>('/billing/auto-topup'),
            platform<{ paymentMethods: PlatformCard[] }>('/billing/payment-methods'),
        ]);
        // Only the default card is charged
        const card = paymentMethods.find(pm => pm.isDefault);
        return c.json({
            balanceCents: credits.credits.balanceCents,
            card: card ? { brand: card.brand, last4: card.last4 } : null,
            cardBonusUsd: credits.cardBonusUsd,
            periodSpentCents: credits.spendLimits.currentPeriodSpentCents,
            spendLimits: {
                hardCents: credits.spendLimits.hardLimitCents,
                warningCents: credits.spendLimits.warningLimitCents,
            },
            autoTopup: {
                enabled: autoTopup.enabled,
                thresholdCents: autoTopup.thresholdCents,
                amountCents: autoTopup.amountCents,
                failureReason: autoTopup.lastFailure?.reason ?? null,
            },
        } satisfies BillingSummary);
    } catch (err) {
        return relayError(c, err);
    }
});

const topUpSchema = z.object({
    amountCents: z.number().int().positive(),
    // One per top-up the user asks for, so a retried request charges once
    idempotencyKey: z.string().min(16).max(100),
});

billing.post('/top-up', zValidator('json', topUpSchema), async (c) => {
    const { amountCents, idempotencyKey } = c.req.valid('json');
    try {
        const result = await platform<{ success: boolean; requiresAction?: boolean }>('/billing/purchase-inline', {
            method: 'POST',
            body: { amountCents, idempotencyKey },
        });
        log.info({ amountCents, paid: result.success }, 'Topped up credits with the saved card');
        return c.json<TopUpResult>(result.success ? { status: 'paid' } : { status: 'needs_confirmation' });
    } catch (err) {
        return relayError(c, err);
    }
});

const autoTopupSchema = z.object({
    enabled: z.boolean(),
    thresholdCents: z.number().int().nullable(),
    amountCents: z.number().int().nullable(),
});

billing.put('/auto-top-up', zValidator('json', autoTopupSchema), async (c) => {
    try {
        await platform('/billing/auto-topup', { method: 'PATCH', body: c.req.valid('json') });
        return c.json({ ok: true });
    } catch (err) {
        return relayError(c, err);
    }
});

const spendLimitsSchema = z.object({
    hardCents: z.number().int().nonnegative().nullable(),
    warningCents: z.number().int().nonnegative().nullable(),
});

billing.put('/spend-limits', zValidator('json', spendLimitsSchema), async (c) => {
    const { hardCents, warningCents } = c.req.valid('json');
    try {
        await platform('/team/spend-limits', {
            method: 'PATCH',
            body: { spendHardLimitCents: hardCents, spendWarningLimitCents: warningCents },
        });
        return c.json({ ok: true });
    } catch (err) {
        return relayError(c, err);
    }
});

export default billing;
