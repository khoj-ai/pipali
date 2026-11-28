/**
 * Pipali can reach its own API, so a change there to what it may do unsupervised would
 * otherwise be its to make quietly. A request that carries no credential of the user's is
 * Pipali asking, and the change is put to the user first.
 *
 * The ask is raised on a run, so it travels the paths confirmations already travel:
 * inline in the conversation, as a toast elsewhere, as a push notification, and recorded
 * for a routine nobody is watching.
 */

import {
    CONFIRMATION_OPTIONS,
    processConfirmationResponse,
    type ConfirmationRequest,
} from '../processor/confirmation';
import { newestActiveRun } from './conversation-event-bus';
import { resolveConfirmationOnBus } from '../routes/ws/confirmation-manager';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'own-change' });

/**
 * How long the ask stays up when the caller is still connected.
 *
 * A confirmation answered after its run ends has nowhere to land, and this one does not
 * hold its run open the way a tool call does. Pipali's own deadline for a command is a
 * minute, so by then the answer has no one left to reach either way.
 */
const ANSWER_WINDOW_MS = 60_000;

export type OwnChangeDecision =
    | { verdict: 'approved' }
    /** The user said no. */
    | { verdict: 'declined'; error: string }
    /** The ask went up and came back unanswered, or its run ended under it. */
    | { verdict: 'unanswered'; error: string }
    /** Nothing was running to ask from. */
    | { verdict: 'unreachable'; error: string };

/** What a change the user did not approve answers with, over HTTP. */
export const UNAPPLIED_CHANGE_STATUS = {
    declined: 403,
    unanswered: 408,
    unreachable: 409,
    outdated: 409,
} as const;

/**
 * Put a change Pipali asked to make to itself to the user and report what they said.
 *
 * @param wording How the caller is told of a change that was not made: what was being
 *                changed, as in "Changing sandbox permissions", and a sentence saying it
 *                stays as it was.
 * @param signal Abort signal of the request asking for the change. When the caller gives
 *               up, the ask comes down with it rather than outliving what it was for.
 */
export async function askUserAboutOwnChange(
    request: ConfirmationRequest,
    wording: { changing: string; unchanged: string },
    options: { signal?: AbortSignal } = {},
): Promise<OwnChangeDecision> {
    const target = newestActiveRun();
    const confirmationContext = target?.run.confirmationContext;
    if (!target || !confirmationContext) {
        log.info({ summary: request.summary }, 'A change Pipali asked for had no run to ask from');
        return {
            verdict: 'unreachable',
            error: `${wording.changing} needs the user to approve the change. Nothing was running to ask them from. ${wording.unchanged}`,
        };
    }

    const { bus, run } = target;

    let withdrawn = false;
    const withdraw = (reason: string) => {
        if (!run.pendingConfirmations.has(request.requestId)) return;
        withdrawn = true;
        log.info({ requestId: request.requestId, reason }, 'Withdrew the ask for a change Pipali asked for');
        resolveConfirmationOnBus(bus, run, {
            requestId: request.requestId,
            selectedOptionId: CONFIRMATION_OPTIONS.NO,
            timestamp: new Date().toISOString(),
        });
    };

    const expiry = setTimeout(() => withdraw('unanswered'), ANSWER_WINDOW_MS);
    const abandon = () => withdraw('caller gave up');
    options.signal?.addEventListener('abort', abandon, { once: true });

    try {
        const response = await confirmationContext.requestConfirmation(request);
        const result = processConfirmationResponse(response);
        if (result.approved) {
            log.info({ conversationId: bus.conversationId, summary: request.summary }, 'The user approved a change Pipali asked for');
            return { verdict: 'approved' };
        }
        if (withdrawn) {
            return { verdict: 'unanswered', error: `The user did not answer. ${wording.unchanged}` };
        }
        return {
            verdict: 'declined',
            error: `${result.denialReason ?? 'The user declined the change.'} ${wording.unchanged}`,
        };
    } catch (error) {
        // The run was stopped or interrupted under the ask, taking the answer with it.
        log.info({ err: error, requestId: request.requestId }, 'An ask for a change ended without an answer');
        return { verdict: 'unanswered', error: `The ask ended without an answer. ${wording.unchanged}` };
    } finally {
        clearTimeout(expiry);
        options.signal?.removeEventListener('abort', abandon);
    }
}
