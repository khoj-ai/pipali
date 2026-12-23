/**
 * Email User Actor Tool
 *
 * Sends an email to an approved address via the Pipali Platform's email service.
 * Useful for notifications, summaries, and reports from background tasks and automations.
 */

import { PlatformApiError, platformFetch } from '../../http/platform-fetch';
import { getPlatformUrl } from '../../auth';
import { approvedRecipients, fetchEmailAddresses } from '../../email/addresses';
import { createChildLogger } from '../../logger';
import { basename } from 'path';
import { expandPath } from '../../utils';
import { getSensitivePathReason, isNetworkPath } from '../../security';
import { isPathDeniedForRead } from '../../sandbox';
import { requestOperationConfirmation, type ConfirmationContext } from '../confirmation';
import { NETWORK_PATH_REFUSAL, resolveLinks } from './actor.utils';

const log = createChildLogger({ component: 'email_user' });

const MAX_ATTACHMENT_SIZE = 25 * 1024 * 1024; // 25MB

export interface EmailAttachment {
    filename?: string;
    path: string;
}

export interface EmailUserArgs {
    /** An approved address. Defaults to the one the user signed in with */
    to?: string;
    subject: string;
    body: string;
    conversation_id?: string;
    attachments?: EmailAttachment[];
}

interface LoadedAttachment {
    filename: string;
    path: string;
    /** Base64 encoded */
    content: string;
    /** Why the file is protected, if it is. Pipali needs the user's approval to read such a file */
    protectedBecause?: string;
}

interface EmailUserResult {
    compiled: string;
}

/**
 * Reads the files to attach. Throws if one is invalid or inaccessible. Call this before asking
 * the user, so that a file changed while they decide isn't what gets sent.
 */
async function loadAttachments(attachments: EmailAttachment[] = []): Promise<LoadedAttachment[]> {
    return Promise.all(attachments.map(async (attachment) => {
        if (!attachment.path?.trim()) {
            throw new Error('Invalid attachment: path is empty');
        }
        if (isNetworkPath(attachment.path)) {
            throw new Error(`${NETWORK_PATH_REFUSAL} Attachment: ${attachment.path}`);
        }

        const namedPath = expandPath(attachment.path);
        const resolvedPath = await resolveLinks(namedPath);
        const protectedPath = [resolvedPath, namedPath].find(p => isPathDeniedForRead(p));
        const file = Bun.file(resolvedPath);
        if (!(await file.exists())) {
            throw new Error(`Attachment file not found: ${resolvedPath}`);
        }

        if (file.size > MAX_ATTACHMENT_SIZE) {
            throw new Error(`Attachment too large (${(file.size / 1024 / 1024).toFixed(1)}MB, max ${MAX_ATTACHMENT_SIZE / 1024 / 1024}MB): ${resolvedPath}`);
        }

        return {
            filename: attachment.filename || basename(namedPath),
            path: resolvedPath,
            content: Buffer.from(await file.arrayBuffer()).toString('base64'),
            protectedBecause: protectedPath && (getSensitivePathReason(protectedPath) || 'protected file'),
        };
    }));
}

const HTML_ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };

/** Turns an email's HTML into text for the user to check, showing the URLs in its tags in brackets */
function readableBody(html: string): string {
    return html
        .replace(/<[a-z][^>]*>/gi, (tag) => tag + (tag.match(/(https?:|mailto:|\/\/)[^\s"'<>]+/gi) ?? []).map((url) => `[${url}] `).join(''))
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<br\b[^>]*>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<\/?[a-z][^>]*>/gi, '')
        .replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (_, name: string) => HTML_ENTITIES[name]!)
        .replace(/[ \t]*\n\s*/g, '\n')
        .trim();
}

/**
 * Asks the user before an email goes to an address they added. Throws if they decline.
 * - Doesn't ask if they turned the question off for the address
 * - Always asks about protected files, as attaching one skips the approval to read it
 * - Doesn't ask about addresses that aren't approved, as the platform refuses those
 */
async function confirmSend(
    to: string,
    { subject, body }: EmailUserArgs,
    attachments: LoadedAttachment[],
    confirmationContext?: ConfirmationContext,
): Promise<void> {
    const addresses = await fetchEmailAddresses();
    if (to === addresses.accountEmail.toLowerCase()) return;
    const recipient = approvedRecipients(addresses).find(({ email }) => email === to);
    const hasProtected = attachments.some(({ protectedBecause }) => protectedBecause);
    if (!recipient || (recipient.autoApprove && !hasProtected)) return;

    const files = attachments.map(({ path, protectedBecause }) => `Attached: ${path}${protectedBecause ? ` (contains ${protectedBecause})` : ''}`);
    const { approved, denialReason } = await requestOperationConfirmation('send_email', to, confirmationContext, {
        toolName: 'email_user',
        toolArgs: { to, subject },
        additionalMessage: [`To: ${to}`, `Subject: ${subject}`, ...files, '', readableBody(body)].join('\n'),
        summary: `${to}, ${subject}`,
        // "Don't ask again" for an address's emails doesn't extend to protected files
        operationSubType: hasProtected ? `protected files to ${to}` : to,
    });
    if (!approved) throw new Error(denialReason || 'User declined to send this email');
}

export async function emailUser(
    args: EmailUserArgs,
    conversationId?: string,
    confirmationContext?: ConfirmationContext,
): Promise<EmailUserResult> {
    const { subject, body } = args;
    const to = args.to?.trim().toLowerCase();

    if (!subject?.trim()) {
        return { compiled: 'Error: subject is required for sending email.' };
    }

    if (!body?.trim()) {
        return { compiled: 'Error: body is required for sending email.' };
    }

    const platformUrl = getPlatformUrl();
    const endpoint = `${platformUrl}/tools/email-user`;

    try {
        const attachments = await loadAttachments(args.attachments);
        if (to) await confirmSend(to, args, attachments, confirmationContext);

        log.info(`Sending email with subject: "${subject.slice(0, 100)}"${attachments.length ? ` and ${attachments.length} attachment(s)` : ''}`);

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (conversationId) headers['X-Pipali-Conversation-ID'] = conversationId;

        const result = await platformFetch<{ success: boolean; email: string }>(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                to: to || undefined,
                subject,
                body,
                conversation_id: args.conversation_id ?? conversationId,
                attachments: attachments.length ? attachments.map(({ filename, content }) => ({ filename, content })) : undefined,
            }),
        });

        if (result.wasRetried) {
            log.debug('Platform email send succeeded after token refresh');
        }

        const attachmentMsg = attachments.length ? ` with ${attachments.length} attachment(s)` : '';
        return { compiled: `Email sent successfully to ${result.data.email} with subject: "${subject}"${attachmentMsg}` };
    } catch (error) {
        const message = error instanceof PlatformApiError ? error.detail : error instanceof Error ? error.message : String(error);
        const howToAdd = error instanceof PlatformApiError && error.code === 'recipient_not_allowed'
            ? ' The user can add an address in Settings > Permissions. It can be emailed once its owner approves.'
            : '';
        log.error({ err: error }, 'Email send failed');
        return { compiled: `Error sending email: ${message}${howToAdd}` };
    }
}
