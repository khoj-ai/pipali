/**
 * Addresses Pipali may email, besides the one the user signed in with. The Pipali platform
 * keeps the list.
 *
 * Only the user decides who gets email. A new address could be sent anything Pipali knows, and
 * a removed one would miss email the user expects it to get. A request without the user's
 * credential comes from Pipali, so the user is asked before the change is made.
 */

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { zValidator } from './openapi';
import { isAnonMode } from '../auth';
import { fetchEmailAddresses } from '../email/addresses';
import { createEmailRecipientChangeConfirmation } from '../processor/confirmation';
import { requestMayApprove } from '../security/approvers';
import { askBeforeChange } from './own-change';
import { callPlatform, relayPlatformError } from './platform-relay';
import type { EmailRecipient } from '../../shared';

const emailRecipients = new Hono();

emailRecipients.use('*', async (c, next) => {
    if (isAnonMode()) return c.json({ error: 'Email needs a Pipali platform account' }, 404);
    await next();
});

/** Makes a change if the request has the user's credential, or if they approve it when asked */
async function applyChange(c: Context, describe: () => string | Promise<string | undefined>, apply: () => Promise<object>) {
    try {
        if (!await requestMayApprove(c.req.raw)) {
            const change = await describe();
            if (!change) return c.json({ error: 'Recipient not found' }, 404);
            const refusal = await askBeforeChange(
                c,
                createEmailRecipientChangeConfirmation(change),
                { changing: 'Changing email addresses', unchanged: 'The addresses Pipali can email are unchanged.' },
            );
            if (refusal) return refusal;
        }
        return c.json(await apply());
    } catch (err) {
        return relayPlatformError(c, err);
    }
}

/** Describes a change to a recipient, to show the user. Undefined if the recipient doesn't exist */
async function describeFor(id: string, describe: (email: string) => string): Promise<string | undefined> {
    const recipient = (await fetchEmailAddresses()).recipients.find((r) => r.id === id);
    return recipient && describe(recipient.email);
}

emailRecipients.get('/', async (c) => {
    try {
        return c.json(await fetchEmailAddresses());
    } catch (err) {
        return relayPlatformError(c, err);
    }
});

const addSchema = z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) });

// Adding a pending address again resends its approval email
emailRecipients.post('/', zValidator('json', addSchema), (c) => {
    const { email } = c.req.valid('json');
    return applyChange(
        c,
        () => `Add ${email}, and email its owner to approve`,
        () => callPlatform<EmailRecipient>('/email-recipients', { method: 'POST', body: { email } }),
    );
});

emailRecipients.patch('/:id', zValidator('json', z.object({ autoApprove: z.boolean() })), (c) => {
    const id = c.req.param('id');
    const { autoApprove } = c.req.valid('json');
    return applyChange(
        c,
        () => describeFor(id, (email) => `${autoApprove ? 'Stop asking' : 'Ask'} you before each email to ${email}`),
        () => callPlatform<EmailRecipient>(`/email-recipients/${encodeURIComponent(id)}`, { method: 'PATCH', body: { autoApprove } }),
    );
});

emailRecipients.delete('/:id', (c) => {
    const id = c.req.param('id');
    return applyChange(
        c,
        () => describeFor(id, (email) => `Remove ${email}, and stop emailing it`),
        async () => {
            await callPlatform(`/email-recipients/${encodeURIComponent(id)}`, { method: 'DELETE' });
            return { ok: true };
        },
    );
});

export default emailRecipients;
