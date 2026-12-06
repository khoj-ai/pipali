/**
 * Whether someone is at a screen that shows Pipali's own notifications.
 *
 * A connected client counts once it reports its user present, as the desktop app does at an
 * unlocked, awake screen. Phone pushes are for when nobody is present, so a confirmation
 * already waiting when the last of them leaves is pushed then.
 */

import { pushConfirmationRequest } from '../push';
import { waitingConfirmations } from './conversation-event-bus';

const awayByClient = new Map<object, boolean>();

export function someoneIsPresent(): boolean {
    for (const away of awayByClient.values()) if (!away) return true;
    return false;
}

export function setClientAway(client: object, away: boolean): void {
    update(() => awayByClient.set(client, away));
}

export function removeClient(client: object): void {
    update(() => awayByClient.delete(client));
}

function update(change: () => void): void {
    const wasPresent = someoneIsPresent();
    change();
    if (!wasPresent || someoneIsPresent()) return;

    for (const { bus, pending } of waitingConfirmations()) {
        if (bus.user) pushConfirmationRequest(bus.user.id, pending.request, bus.conversationId);
    }
}
