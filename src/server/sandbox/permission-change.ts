/**
 * Sandbox permissions are the user's boundary around what Pipali may do unsupervised, so
 * Pipali does not get to move that boundary quietly. A change asked for anywhere other
 * than the settings UI - Pipali calling its own API is how this happens - is put to the
 * user first and applies only if they approve it.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SandboxConfig } from './config';
import { getSandboxConfig } from './index';
import { previewSandboxSettings } from './settings';
import { createPermissionChangeConfirmation } from '../processor/confirmation';
import { askUserAboutOwnChange, type OwnChangeDecision } from '../events/own-change';

/** The path and domain lists, worded as the change to them. */
const LIST_CHANGES: ReadonlyArray<{
    field: 'allowedDomains' | 'allowedWritePaths' | 'deniedWritePaths' | 'deniedReadPaths';
    added: string;
    removed: string;
}> = [
    { field: 'allowedDomains', added: 'Let commands reach', removed: 'Stop commands reaching' },
    { field: 'allowedWritePaths', added: 'Write without asking in', removed: 'Ask again before writing in' },
    { field: 'deniedWritePaths', added: 'Never write in', removed: 'Drop the block on writing in' },
    { field: 'deniedReadPaths', added: 'Ask before reading', removed: 'Read without asking' },
];

function missingFrom(items: string[], other: string[]): string[] {
    const present = new Set(other);
    return items.filter(item => !present.has(item));
}

/**
 * Where a path entry leads, home shown as ~, when that is not plain from how it is written:
 * it climbs with .. or passes through a link. Undefined for name patterns such as .env.
 */
function whereItLeads(entry: string): string | undefined {
    const home = os.homedir();
    const expanded = entry === '~' || /^~[\\/]/.test(entry) ? path.join(home, entry.slice(1)) : entry;
    if (!path.isAbsolute(expanded)) return undefined;
    const normalized = path.resolve(expanded);
    let resolved = normalized;
    try {
        // Resolving opens the path, which blocks on a pipe
        const stats = fs.statSync(normalized);
        if (stats.isDirectory() || stats.isFile()) resolved = fs.realpathSync(normalized);
    } catch {
        // Not there yet, so it leads where it says
    }
    if (resolved === normalized && !/(^|[\\/])\.\.?([\\/]|$)/.test(entry)) return undefined;
    if (resolved === home) return '~';
    return resolved.startsWith(home + path.sep) ? `~${resolved.slice(home.length)}` : resolved;
}

/** A list entry as the user should read it before approving it */
function describeEntry(field: typeof LIST_CHANGES[number]['field'], entry: string): string {
    if (field === 'allowedDomains') return entry === '*' ? '* (every domain)' : entry;
    const leadsTo = whereItLeads(entry);
    return leadsTo ? `${entry} (which is ${leadsTo})` : entry;
}

/**
 * What changes between two sandbox configurations, in the words of the change.
 * An empty list means the two allow exactly the same things.
 */
export function describeSandboxChanges(current: SandboxConfig, next: SandboxConfig): string[] {
    const lines: string[] = [];

    if (next.enabled !== current.enabled) {
        lines.push(next.enabled
            ? 'Run commands in the sandbox again'
            : 'Turn the sandbox off, so commands run unconfined');
    }

    for (const { field, added, removed } of LIST_CHANGES) {
        const gained = missingFrom(next[field], current[field]).map(entry => describeEntry(field, entry));
        const lost = missingFrom(current[field], next[field]).map(entry => describeEntry(field, entry));
        if (gained.length > 0) lines.push(`${added}: ${gained.join(', ')}`);
        if (lost.length > 0) lines.push(`${removed}: ${lost.join(', ')}`);
    }

    if (next.allowLocalBinding !== current.allowLocalBinding) {
        lines.push(next.allowLocalBinding
            ? 'Let commands open local network ports'
            : 'Stop commands opening local network ports');
    }

    return lines;
}

export type SandboxChangeDecision =
    | OwnChangeDecision
    /** Approved, but the settings changed while the user decided. */
    | { verdict: 'outdated'; error: string };

/**
 * Put a sandbox settings change to the user and report what they said.
 * A request with nothing in it that changes what is allowed is approved without asking.
 *
 * @param signal Abort signal of the request asking for the change.
 */
export async function confirmSandboxChange(
    update: Partial<SandboxConfig>,
    options: { signal?: AbortSignal } = {},
): Promise<SandboxChangeDecision> {
    const current = getSandboxConfig();
    const changes = describeSandboxChanges(current, previewSandboxSettings(current, update));
    if (changes.length === 0) return { verdict: 'approved' };

    const decision = await askUserAboutOwnChange(
        createPermissionChangeConfirmation(changes),
        { changing: 'Changing sandbox permissions', unchanged: 'The sandbox permissions are unchanged.' },
        options,
    );
    // The request carries whole lists, so applying it over settings changed since the ask
    // would drop those changes
    if (decision.verdict === 'approved' && JSON.stringify(getSandboxConfig()) !== JSON.stringify(current)) {
        return {
            verdict: 'outdated',
            error: 'The sandbox settings changed while the user was deciding. The permissions are unchanged.',
        };
    }
    return decision;
}
