/**
 * Who may approve what Pipali asks to do, for the user.
 *
 * Commands Pipali runs reach its API from the same origin as the user's own UI, so where a
 * request comes from cannot say the user sent it. Approving takes a credential those
 * commands have no way to read: the settings token the desktop app holds, or a token
 * issued to a browser the user approved. Declining takes none.
 *
 * A browser is approved with a code. Only a client that can already answer gets one to
 * show, so the code reaches the new browser through the user and nothing else.
 */

import { createHash, randomBytes } from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { Approver } from '../db/schema';
import { isSettingsToken } from '../routes/settings-token';
import { APPROVAL_CODE_PARAM, APPROVAL_TOKEN_HEADER } from '../../shared';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'approvers' });

const CODE_TTL_MS = 5 * 60_000;

/** Typed by hand off another screen, so nothing that reads as something else: no 0/O, 1/I */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

/** Past this many wrong codes the ones on show are withdrawn, so a short code cannot be searched for */
const MAX_WRONG_CODES = 5;

/** Codes waiting to be used, with when each lapses. The startup code never does. */
const codes = new Map<string, number>();
let wrongCodes = 0;

function randomCode(length: number): string {
    // 256 is a multiple of the alphabet's 32, so the remainder is unbiased
    return Array.from(randomBytes(length), byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** A code as it was issued, however it was typed back: lower case, spaced, hyphenated */
function normalizeCode(code: string): string {
    return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** A code to show the user, which approves the one browser they enter it in. */
export function issueApprovalCode(): { code: string; expiresAt: string } {
    const code = randomCode(CODE_LENGTH);
    const expiresAt = Date.now() + CODE_TTL_MS;
    codes.set(code, expiresAt);
    wrongCodes = 0;
    return { code, expiresAt: new Date(expiresAt).toISOString() };
}

/**
 * Print the link that approves a first browser, for a server the desktop app did not launch.
 *
 * Written straight to stdout like the settings token: the terminal is the one place the
 * person who started the server sees and its commands do not, and the logger also writes
 * to files.
 */
export function announceStartupApprovalLink(serverUrl: string): void {
    // The desktop app shows codes itself, and logs this output to a file commands can read
    if (process.env.PIPALI_ANNOUNCE_SETTINGS_TOKEN === '1') return;
    // Too long to search for, and nobody types it
    const code = randomCode(26);
    codes.set(code, Infinity);
    process.stdout.write(`Let a browser answer Pipali's questions: ${serverUrl}/?${APPROVAL_CODE_PARAM}=${code}\n`);
}

/**
 * Approve the browser presenting a code, returning the token it answers with from then on.
 * Undefined when the code is wrong, used or lapsed.
 */
export async function redeemApprovalCode(presented: string, label: string): Promise<string | undefined> {
    const code = normalizeCode(presented);
    const expiresAt = codes.get(code);
    if (expiresAt === undefined || expiresAt < Date.now()) {
        codes.delete(code);
        if (++wrongCodes === MAX_WRONG_CODES) {
            for (const [issued, lapses] of codes) {
                if (lapses !== Infinity) codes.delete(issued);
            }
            log.warn('Withdrew approval codes after repeated wrong ones');
        }
        return undefined;
    }
    codes.delete(code);

    const token = randomBytes(32).toString('base64url');
    await db.insert(Approver).values({ tokenHash: hashToken(token), label });
    log.info({ label }, 'Approved a browser to answer for the user');
    return token;
}

/** Whether a credential lets its bearer answer for the user. */
export async function mayApprove(credential: string | null | undefined): Promise<boolean> {
    if (!credential) return false;
    if (isSettingsToken(credential)) return true;
    const tokenHash = hashToken(credential);
    const approvers = await db.select({ tokenHash: Approver.tokenHash }).from(Approver);
    return approvers.some(approver => approver.tokenHash === tokenHash);
}

export function requestMayApprove(req: Request): Promise<boolean> {
    return mayApprove(req.headers.get(APPROVAL_TOKEN_HEADER));
}

export async function listApprovers() {
    return db
        .select({ id: Approver.id, label: Approver.label, createdAt: Approver.createdAt })
        .from(Approver);
}

export async function removeApprover(id: number): Promise<void> {
    await db.delete(Approver).where(eq(Approver.id, id));
}

/** Forget every code on show, so one test's cannot answer another's. */
export function resetApprovalCodesForTesting(): void {
    codes.clear();
    wrongCodes = 0;
}
