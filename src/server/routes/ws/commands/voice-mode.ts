/**
 * Voice Mode Command Handler
 *
 * Records voice mode turning on or off in the open conversation, without starting a turn.
 */

import type { Command } from './index';
import type { ClientMessage, VoiceModeCommand } from '../message-types';
import { recordVoiceMode } from '../../../events/voice-mode';

export const VoiceModeCommandHandler: Command<VoiceModeCommand> = {
    matches(message: ClientMessage): message is VoiceModeCommand {
        return message.type === 'voice_mode';
    },

    async execute(_ctx, { conversationId, enabled }): Promise<void> {
        if (typeof conversationId !== 'string' || typeof enabled !== 'boolean') return;
        await recordVoiceMode(conversationId, enabled);
    },
};
