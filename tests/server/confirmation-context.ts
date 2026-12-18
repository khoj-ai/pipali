import {
    CONFIRMATION_OPTIONS,
    createEmptyPreferences,
    type ConfirmationContext,
    type ConfirmationRequest,
} from '../../src/server/processor/confirmation';
import {
    createRunHandle,
    getOrCreateBus,
    type ConversationEventBus,
    type RunHandle,
} from '../../src/server/events/conversation-event-bus';
import { createConfirmationCallback, resolveConfirmationOnBus } from '../../src/server/routes/ws/confirmation-manager';

/**
 * A user who says yes to whatever a tool asks, for tests of what the tool then does.
 * A tool run with no context is refused anything it would have to ask about.
 */
export function approvingContext(): ConfirmationContext {
    return {
        preferences: createEmptyPreferences(),
        requestConfirmation: async request => ({
            requestId: request.requestId,
            selectedOptionId: CONFIRMATION_OPTIONS.YES,
            timestamp: new Date().toISOString(),
        }),
    };
}

/** A run in flight, answering any confirmation it is shown with `answer`. */
export function startRun(answer?: typeof CONFIRMATION_OPTIONS[keyof typeof CONFIRMATION_OPTIONS]): {
    bus: ConversationEventBus;
    run: RunHandle;
    asked: ConfirmationRequest[];
    resolved: string[];
} {
    const bus = getOrCreateBus('conversation-under-test');
    const run = createRunHandle('run-1', 'message-1', bus.conversationId);
    run.confirmationContext = {
        requestConfirmation: createConfirmationCallback(bus, bus.conversationId, run),
        preferences: createEmptyPreferences(),
    };
    bus.activeRun = run;

    const asked: ConfirmationRequest[] = [];
    const resolved: string[] = [];
    bus.subscribe(event => {
        if (event.type === 'confirmation_resolved') resolved.push(event.data.requestId);
        if (event.type !== 'confirmation_request') return;
        asked.push(event.data);
        if (!answer) return;
        resolveConfirmationOnBus(bus, run, {
            requestId: event.data.requestId,
            selectedOptionId: answer,
            timestamp: new Date().toISOString(),
        });
    });

    return { bus, run, asked, resolved };
}
