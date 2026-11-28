import {
    CONFIRMATION_OPTIONS,
    createEmptyPreferences,
    type ConfirmationContext,
} from '../../src/server/processor/confirmation';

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
