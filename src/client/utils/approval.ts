/**
 * What lets this client approve what Pipali asks to do, for the user.
 *
 * The server takes an approval only with a credential the commands Pipali runs cannot read.
 * The desktop app holds the settings token. A browser holds the token it was given when
 * the user entered a code in it, kept in storage only this origin can read.
 */

import { APPROVAL_CACHE_KEY, APPROVAL_CACHE_NAME, APPROVAL_CODE_PARAM, APPROVAL_TOKEN_HEADER, approvesOperation } from '../../shared';
import { apiFetch } from './api';
import { isTauri } from './tauri';

const STORAGE_KEY = 'pipali-approval-token';

export type ApprovedBrowser = { id: number; label: string; createdAt: string };

/** Approving one of Pipali's questions, or changing what Pipali may do */
export type ApprovalSetup = 'question' | 'change';

/** Held by the server we were launched with, so it changes whenever that server restarts */
let settingsToken: string | undefined;
/** What the user was doing when sent to approve this browser, if they were */
let setupRequested: ApprovalSetup | undefined;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

/** For useSyncExternalStore: told whenever this client's ability to approve may have changed. */
export function subscribeToApproval(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function readBrowserToken(): string | undefined {
    try {
        return localStorage.getItem(STORAGE_KEY) ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * Keep a browser's token, or drop it.
 *
 * The service worker answers from a notification with no page open and cannot read
 * localStorage, so it gets a copy in a cache of its own to read from.
 */
function storeBrowserToken(token: string | undefined): void {
    try {
        if (token) localStorage.setItem(STORAGE_KEY, token);
        else localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Storage is off; this browser stays unapproved
    }
    if (typeof caches !== 'undefined') {
        void caches.open(APPROVAL_CACHE_NAME)
            .then(async cache => {
                if (token) await cache.put(APPROVAL_CACHE_KEY, new Response(token));
                else await cache.delete(APPROVAL_CACHE_KEY);
            })
            .catch(() => {});
    }
    notify();
}

/** Read the desktop app's token again. Call when the server may have restarted. */
export async function refreshApprovalCredential(): Promise<void> {
    if (!isTauri()) return;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        settingsToken = await invoke<string | null>('get_settings_token') ?? undefined;
    } catch (err) {
        console.warn('[approval] Could not read the settings token:', err);
    }
    notify();
}

export function getApprovalCredential(): string | undefined {
    return isTauri() ? settingsToken : readBrowserToken();
}

export function approvalHeaders(): Record<string, string> {
    const credential = getApprovalCredential();
    return credential ? { [APPROVAL_TOKEN_HEADER]: credential } : {};
}

/**
 * Headers for a change the user makes here to what Pipali may do, such as its tools.
 * The server takes the same request without them as Pipali asking, and puts it to the user.
 * Undefined when this browser is not approved, with the user sent to approve it.
 */
export function approvedChangeHeaders(): Record<string, string> | undefined {
    if (getApprovalCredential()) return approvalHeaders();
    approvalRefused('change');
    return undefined;
}

/**
 * Whether this client may give an answer to one of Pipali's questions. Approving an
 * operation takes the credential, and without it the user is sent to approve this browser.
 * Declining, replying and answering a plain question need none.
 */
export function mayAnswer(optionId: string): boolean {
    if (getApprovalCredential() || !approvesOperation(optionId)) return true;
    approvalRefused('question');
    return false;
}

/** What the user was doing when sent to approve this browser, or undefined when they were not. */
export function approvalSetupRequested(): ApprovalSetup | undefined {
    return setupRequested;
}

export function dismissApprovalSetup(): void {
    setupRequested = undefined;
    notify();
}

/**
 * The server turned this client's credential down. The desktop app reads its token again,
 * since a restarted server issues a new one. A browser's token was removed by the user.
 */
function dropRejectedCredential(): void {
    if (isTauri()) void refreshApprovalCredential();
    else storeBrowserToken(undefined);
}

/**
 * The server would not take an approval from this client, or would not if asked.
 * A browser sends the user to approve it.
 */
export function approvalRefused(setup: ApprovalSetup): void {
    if (!isTauri()) setupRequested = setup;
    dropRejectedCredential();
}

/** Approve this browser with a code the user was shown. False when the code is not taken. */
export async function redeemApprovalCode(code: string): Promise<boolean> {
    const response = await apiFetch('/api/approvers/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
    });
    if (!response.ok) return false;
    const { token } = await response.json() as { token: string };
    setupRequested = undefined;
    storeBrowserToken(token);
    return true;
}

/**
 * Approve this browser from the link a server run without the desktop app prints.
 * The code is taken out of the address either way, so it is not left in history.
 */
export async function redeemApprovalLink(): Promise<void> {
    const url = new URL(window.location.href);
    const code = url.searchParams.get(APPROVAL_CODE_PARAM);
    if (!code) return;
    url.searchParams.delete(APPROVAL_CODE_PARAM);
    window.history.replaceState(window.history.state, '', url);
    await redeemApprovalCode(code).catch(() => false);
}

/** A code to show the user, for them to enter in the browser they want approved. */
export async function showApprovalCode(): Promise<{ code: string; expiresAt: string } | undefined> {
    const response = await apiFetch('/api/approvers/codes', { method: 'POST', headers: approvalHeaders() });
    if (response.status === 403) dropRejectedCredential();
    return response.ok ? response.json() : undefined;
}

export async function listApprovedBrowsers(): Promise<ApprovedBrowser[]> {
    const response = await apiFetch('/api/approvers', { headers: approvalHeaders() });
    if (response.status === 403) dropRejectedCredential();
    if (!response.ok) return [];
    return (await response.json() as { approvers: ApprovedBrowser[] }).approvers;
}

export async function removeApprovedBrowser(id: number): Promise<void> {
    await apiFetch(`/api/approvers/${id}`, { method: 'DELETE', headers: approvalHeaders() });
}
