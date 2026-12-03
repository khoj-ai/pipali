/**
 * Voice Mode
 *
 * Tells the model whether the user is in voice mode, as a `system` step appended
 * whenever that changes. These never start a turn: the next run reads them from
 * history, whether the user starts it or something else wakes the conversation.
 */

import { atifConversationService } from '../processor/conversation/atif/atif.service';
import type { ATIFStep } from '../processor/conversation/atif/atif.types';
import { findMostRecentCompactionIndex } from '../processor/conversation/utils';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'voice-mode' });

const VOICE_MODE_KIND = 'voice_mode';

const ENABLED_MESSAGE = 'Voice mode enabled. The user is talking with you by voice, and your replies are read aloud to them.';
const DISABLED_MESSAGE = 'Voice mode disabled.';

/** What the latest voice mode step the model can still see says. Conversations start out of it. */
function voiceModeState(steps: ATIFStep[]): boolean {
    const compactionIndex = findMostRecentCompactionIndex(steps);
    const inContext = compactionIndex >= 0 ? steps.slice(compactionIndex) : steps;
    return inContext.findLast(step => step.extra?.kind === VOICE_MODE_KIND)?.extra?.enabled === true;
}

async function appendIfChanged(conversationId: string, enabled: boolean): Promise<void> {
    const steps = (await atifConversationService.getConversation(conversationId))?.trajectory.steps;
    // Before the first user message, a system step would read as part of the system prompt
    if (!steps?.some(step => step.source === 'user')) return;
    if (voiceModeState(steps) === enabled) return;

    await atifConversationService.addStep(
        conversationId, 'system', enabled ? ENABLED_MESSAGE : DISABLED_MESSAGE,
        undefined, undefined, undefined, undefined, undefined,
        { kind: VOICE_MODE_KIND, enabled },
    );
}

/** Each change is read against the one before it, so a quick on-off must not read the same history. */
const pending = new Map<string, Promise<void>>();

/** Record that a conversation is or is not in voice mode, if that is news to the model. Never throws. */
export function recordVoiceMode(conversationId: string, enabled: boolean): Promise<void> {
    const recorded = (pending.get(conversationId) ?? Promise.resolve())
        .then(() => appendIfChanged(conversationId, enabled))
        .catch(error => log.warn({ err: error, conversationId, enabled }, 'Failed to record voice mode'))
        .finally(() => {
            if (pending.get(conversationId) === recorded) pending.delete(conversationId);
        });
    pending.set(conversationId, recorded);
    return recorded;
}
