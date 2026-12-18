/**
 * Approving browsers to answer Pipali's questions for the user.
 *
 * Every route but redeeming a code needs the credential it hands out, so approval only
 * spreads from a client that already has it.
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { describeDevice } from '../utils';
import {
    issueApprovalCode,
    listApprovers,
    redeemApprovalCode,
    removeApprover,
    requestMayApprove,
} from '../security/approvers';

const approvers = new Hono();

const NOT_APPROVED = { error: 'This client is not approved to answer for the user' };

approvers.post('/redeem', zValidator('json', z.object({ code: z.string().min(1).max(64) })), async (c) => {
    const label = describeDevice(c.req.header('User-Agent') ?? '');
    const token = await redeemApprovalCode(c.req.valid('json').code, label);
    if (!token) return c.json({ error: 'That code is wrong or no longer valid' }, 403);
    return c.json({ token });
});

approvers.post('/codes', async (c) => {
    if (!await requestMayApprove(c.req.raw)) return c.json(NOT_APPROVED, 403);
    return c.json(issueApprovalCode());
});

approvers.get('/', async (c) => {
    if (!await requestMayApprove(c.req.raw)) return c.json(NOT_APPROVED, 403);
    return c.json({ approvers: await listApprovers() });
});

approvers.delete('/:id', async (c) => {
    if (!await requestMayApprove(c.req.raw)) return c.json(NOT_APPROVED, 403);
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id)) return c.json({ error: 'Invalid approver id' }, 400);
    await removeApprover(id);
    return c.json({ ok: true });
});

export default approvers;
