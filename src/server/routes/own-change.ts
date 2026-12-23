import type { Context } from 'hono';
import type { ConfirmationRequest } from '../processor/confirmation';
import { askUserAboutOwnChange, UNAPPLIED_CHANGE_STATUS } from '../events/own-change';
import { getServer } from '../server-instance';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'own-change' });

/**
 * Asks the user about a change Pipali requested over HTTP. Returns nothing if they approve,
 * or the error response to send if they don't.
 */
export async function askBeforeChange(
    c: Context,
    request: ConfirmationRequest,
    wording: { changing: string; unchanged: string },
): Promise<Response | undefined> {
    // Bun drops a request after 10 idle seconds, and this one waits on the user to answer
    getServer()?.timeout(c.req.raw, 0);
    const decision = await askUserAboutOwnChange(request, wording, { signal: c.req.raw.signal });
    if (decision.verdict === 'approved') return undefined;
    log.info(`${wording.changing} not done: ${decision.verdict}`);
    return c.json({ error: decision.error }, UNAPPLIED_CHANGE_STATUS[decision.verdict]);
}
