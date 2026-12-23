/** Addresses Pipali may email. The Pipali platform keeps the list, and refuses to send to any other. */

import { getPlatformUrl, isAnonMode } from '../auth';
import { platformFetch } from '../http/platform-fetch';
import type { EmailRecipient } from '../../shared';

export interface EmailAddresses {
    /** The address the user signed in with, which needs no approval */
    accountEmail: string;
    /** Others the user added, approved or not */
    recipients: EmailRecipient[];
}

let latest: EmailAddresses | undefined;

export async function fetchEmailAddresses(timeout?: number): Promise<EmailAddresses> {
    const { data } = await platformFetch<EmailAddresses>(`${getPlatformUrl()}/email-recipients`, { timeout });
    latest = data;
    return data;
}

/**
 * The addresses to tell the model about. Returns the last ones fetched and refreshes them in
 * the background for the next run, so only the first run waits for the platform.
 */
export async function knownEmailAddresses(): Promise<EmailAddresses | undefined> {
    if (isAnonMode()) return undefined;
    const refreshed = fetchEmailAddresses(3000).catch(() => undefined);
    return latest ?? await refreshed;
}

export function approvedRecipients({ recipients }: EmailAddresses): EmailRecipient[] {
    return recipients.filter(({ status }) => status === 'allowed');
}
