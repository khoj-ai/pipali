/**
 * Background Work Routes
 *
 * What a conversation started that is still running after its turn ended: shell
 * commands and delegated chats. Stopping one here records the stop in the conversation,
 * so the agent knows on its next turn, without waking it.
 */

import { Hono } from 'hono';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { zValidator } from './openapi';
import { db } from '../db';
import { Conversation, User } from '../db/schema';
import { getDefaultUser } from '../utils';
import {
    getBackgroundProcess,
    listRunningBackgroundProcesses,
    stopBackgroundProcess,
} from '../events/background-processes';
import { runningDelegatedChildren } from '../events/conversation-runs';
import { deliverToParent } from '../events/parent-inbox';
import { stopDelegatedRun } from '../processor/actor/delegate_task';
import { BACKGROUND_STOPPED_KIND } from '../../shared';

const backgroundWork = new Hono();

const conversationParam = z.object({ conversationId: z.uuid() });
const commandParams = conversationParam.extend({ pid: z.coerce.number().int().positive() });
const taskParams = conversationParam.extend({ taskId: z.uuid() });

async function noteStop(conversationId: string, message: string): Promise<void> {
    const [user] = await db.select().from(User).where(eq(User.email, getDefaultUser().email));
    if (!user) throw new Error('User not found');
    await deliverToParent({ parentConversationId: conversationId, user, message, kind: BACKGROUND_STOPPED_KIND });
}

backgroundWork.get('/', zValidator('param', conversationParam), async (c) => {
    const { conversationId } = c.req.valid('param');

    return c.json({
        commands: listRunningBackgroundProcesses(conversationId).map(record => ({
            pid: record.pid,
            command: record.command,
            justification: record.justification,
            logPath: record.logPath,
            startedAt: record.startedAt.toISOString(),
        })),
        tasks: (await runningDelegatedChildren(conversationId)).map(child => ({
            conversationId: child.id,
            title: child.title,
            startedAt: new Date(child.startedAt).toISOString(),
        })),
    });
});

backgroundWork.post('/commands/:pid/stop', zValidator('param', commandParams), async (c) => {
    const { conversationId, pid } = c.req.valid('param');

    const record = getBackgroundProcess(pid);
    if (record?.conversationId !== conversationId) return c.json({ error: 'Command not found' }, 404);
    if (!stopBackgroundProcess(pid)) return c.json({ stopped: false });

    await noteStop(conversationId, [
        `[Background command stopped by the user] pid ${pid}`,
        `Log: ${record.logPath}`,
    ].join('\n'));
    return c.json({ stopped: true });
});

backgroundWork.post('/tasks/:taskId/stop', zValidator('param', taskParams), async (c) => {
    const { conversationId, taskId } = c.req.valid('param');

    const [task] = await db.select().from(Conversation).where(eq(Conversation.id, taskId));
    if (task?.parentConversationId !== conversationId) return c.json({ error: 'Task not found' }, 404);
    if (!stopDelegatedRun(taskId)) return c.json({ stopped: false });

    await noteStop(conversationId, [
        `[Delegated task stopped by the user] ${task.title ?? ''}`.trimEnd(),
        `Conversation: ${taskId}`,
    ].join('\n'));
    return c.json({ stopped: true });
});

export default backgroundWork;
