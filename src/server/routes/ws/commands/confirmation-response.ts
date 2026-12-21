/**
 * Confirmation Response Handler
 *
 * Takes a confirmation response, routed through the ConversationEventBus. An answer that
 * lets the operation go ahead is taken only from a client approved to answer for the user.
 */

import type { Command, CommandContext } from './index';
import type { ClientMessage, ConfirmationResponseCommand } from '../message-types';
import { getBus } from '../../../events/conversation-event-bus';
import { resolveConfirmationOnBus } from '../confirmation-manager';
import { mayApprove } from '../../../security/approvers';
import { approvesOperation } from '../../../../shared';
import { createChildLogger } from '../../../logger';

const log = createChildLogger({ component: 'confirmation-response' });

export const ConfirmationResponseHandler: Command<ConfirmationResponseCommand> = {
    matches(message: ClientMessage): message is ConfirmationResponseCommand {
        return message.type === 'confirmation_response';
    },

    async execute(ctx: CommandContext, message: ConfirmationResponseCommand): Promise<void> {
        const { conversationId, runId, data: response } = message;
        if (typeof response?.requestId !== 'string' || typeof response.selectedOptionId !== 'string') {
            log.warn({ conversationId }, 'Malformed confirmation response');
            return;
        }

        if (approvesOperation(response.selectedOptionId) && !await mayApprove(message.credential)) {
            log.warn({ conversationId, requestId: response.requestId }, 'Refused an approval from a client not approved to give one');
            ctx.send({ type: 'confirmation_refused', data: { requestId: response.requestId } }, conversationId);
            // The client took its dialog down when it answered, and the question still stands
            const run = getBus(conversationId)?.activeRun;
            const pending = run?.pendingConfirmations.get(response.requestId);
            if (run && pending) {
                ctx.send({ type: 'confirmation_request', runId: run.runId, data: pending.request }, conversationId);
            }
            return;
        }

        const bus = getBus(conversationId);
        if (!bus?.activeRun) {
            log.warn({ conversationId }, 'Confirmation for unknown or inactive run');
            return;
        }

        const runHandle = bus.activeRun;

        if (runId && runHandle.runId !== runId) {
            log.warn({
                conversationId,
                expectedRunId: runId,
                actualRunId: runHandle.runId,
            }, 'Confirmation for wrong run');
            return;
        }

        resolveConfirmationOnBus(bus, runHandle, response);
    },
};
