/**
 * Billing for the signed-in user's organization, kept on the Pipali platform.
 *
 * A top-up charges the user's card and limits bound what Pipali may spend, so like
 * answers to Pipali's questions, these take a credential the commands it runs cannot read.
 */

import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { isAnonMode } from '../auth';
import { requestMayApprove } from '../security/approvers';
import { callPlatform, relayPlatformError } from './platform-relay';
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
            callPlatform<PlatformCredits>('/billing/credits'),
            callPlatform<PlatformAutoTopup>('/billing/auto-topup'),
            callPlatform<{ paymentMethods: PlatformCard[] }>('/billing/payment-methods'),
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
        return relayPlatformError(c, err);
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
        const result = await callPlatform<{ success: boolean; requiresAction?: boolean }>('/billing/purchase-inline', {
            method: 'POST',
            body: { amountCents, idempotencyKey },
        });
        log.info({ amountCents, paid: result.success }, 'Topped up credits with the saved card');
        return c.json<TopUpResult>(result.success ? { status: 'paid' } : { status: 'needs_confirmation' });
    } catch (err) {
        return relayPlatformError(c, err);
    }
});

const autoTopupSchema = z.object({
    enabled: z.boolean(),
    thresholdCents: z.number().int().nullable(),
    amountCents: z.number().int().nullable(),
});

billing.put('/auto-top-up', zValidator('json', autoTopupSchema), async (c) => {
    try {
        await callPlatform('/billing/auto-topup', { method: 'PATCH', body: c.req.valid('json') });
        return c.json({ ok: true });
    } catch (err) {
        return relayPlatformError(c, err);
    }
});

const spendLimitsSchema = z.object({
    hardCents: z.number().int().nonnegative().nullable(),
    warningCents: z.number().int().nonnegative().nullable(),
});

billing.put('/spend-limits', zValidator('json', spendLimitsSchema), async (c) => {
    const { hardCents, warningCents } = c.req.valid('json');
    try {
        await callPlatform('/team/spend-limits', {
            method: 'PATCH',
            body: { spendHardLimitCents: hardCents, spendWarningLimitCents: warningCents },
        });
        return c.json({ ok: true });
    } catch (err) {
        return relayPlatformError(c, err);
    }
});

export default billing;
