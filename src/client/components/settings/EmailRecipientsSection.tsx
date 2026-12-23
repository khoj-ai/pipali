import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, Mail, Send, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { EmailRecipient } from '../../../shared';
import { approvedChangeHeaders } from '../../utils/approval';
import { addEmailRecipient, listEmailRecipients, removeEmailRecipient, setEmailAutoApprove } from '../../utils/email-recipients';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Lists the addresses Pipali can email, and lets the user add, remove and change them.
 * Hidden if the platform can't email added addresses.
 */
export function EmailRecipientsSection({ accountEmail }: { accountEmail: string }) {
    const { t } = useTranslation();
    const [recipients, setRecipients] = useState<EmailRecipient[] | undefined>([]);
    const [newEmail, setNewEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [resentTo, setResentTo] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        try {
            setRecipients(await listEmailRecipients());
        } catch (err) {
            setError(messageOf(err));
        }
    }, []);

    /** Makes a change if this browser is approved. If not, opens the dialog to approve it */
    const change = async (apply: (approval: Record<string, string>) => Promise<unknown>): Promise<boolean> => {
        const approval = approvedChangeHeaders();
        if (!approval) return false;
        setBusy(true);
        setError(null);
        setResentTo(null);
        try {
            await apply(approval);
            return true;
        } catch (err) {
            setError(messageOf(err));
            return false;
        } finally {
            await refresh();
            setBusy(false);
        }
    };

    useEffect(() => {
        void refresh();
        // An address may have been approved while the user was in another window
        window.addEventListener('focus', refresh);
        return () => window.removeEventListener('focus', refresh);
    }, [refresh]);

    const add = async (e: React.FormEvent) => {
        e.preventDefault();
        if (await change((approval) => addEmailRecipient(newEmail, approval))) setNewEmail('');
    };

    const resend = async ({ email }: EmailRecipient) => {
        if (await change((approval) => addEmailRecipient(email, approval))) setResentTo(email);
    };

    if (!recipients) return null;

    return (
        <div className="settings-section">
            <h3 className="settings-section-title">
                <Mail size={18} />
                {t('emailRecipients.title')}
            </h3>
            <p className="settings-section-description">{t('emailRecipients.description')}</p>

            <div className="settings-section-body">
                <ul className="settings-device-list">
                    <li className="settings-device">
                        <span className="settings-device-labels">
                            <span className="settings-device-label" title={accountEmail}>{accountEmail}</span>
                            <span className="settings-device-meta">{t('emailRecipients.you')}</span>
                        </span>
                    </li>
                    {recipients.map((recipient) => (
                        <li key={recipient.id} className="settings-device">
                            <span className="settings-device-labels">
                                <span className="settings-device-label" title={recipient.email}>{recipient.email}</span>
                                <span className="settings-device-meta">
                                    {recipient.status === 'pending' && resentTo === recipient.email
                                        ? t('emailRecipients.resent')
                                        : t(`emailRecipients.status.${recipient.status === 'allowed' && recipient.autoApprove ? 'autoApproved' : recipient.status}`)}
                                </span>
                            </span>
                            {recipient.status === 'pending' && (
                                <button
                                    type="button"
                                    className="settings-device-action"
                                    disabled={busy}
                                    title={t('emailRecipients.resend')}
                                    aria-label={t('emailRecipients.resend')}
                                    onClick={() => void resend(recipient)}
                                >
                                    <Send size={14} />
                                </button>
                            )}
                            {recipient.status === 'allowed' && (
                                <label className="toggle-switch" title={t('emailRecipients.autoApprove')}>
                                    <input
                                        type="checkbox"
                                        checked={recipient.autoApprove}
                                        disabled={busy}
                                        aria-label={t('emailRecipients.autoApprove')}
                                        onChange={(e) => {
                                            const autoApprove = e.target.checked;
                                            void change((approval) => setEmailAutoApprove(recipient.id, autoApprove, approval));
                                        }}
                                    />
                                    <span className="toggle-slider"></span>
                                </label>
                            )}
                            <button
                                type="button"
                                className="settings-device-remove"
                                disabled={busy}
                                title={t('emailRecipients.remove')}
                                aria-label={t('emailRecipients.remove')}
                                onClick={() => void change((approval) => removeEmailRecipient(recipient.id, approval))}
                            >
                                <Trash2 size={14} />
                            </button>
                        </li>
                    ))}
                </ul>

                <form className="path-add-row" onSubmit={(e) => void add(e)}>
                    <input
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder={t('emailRecipients.placeholder')}
                        aria-label={t('emailRecipients.address')}
                        className="path-input email-recipient-input"
                    />
                    <button type="submit" className="settings-save-btn" disabled={busy || !newEmail.trim()}>
                        {busy && newEmail && <Loader2 size={16} className="spinning" />}
                        {t('emailRecipients.add')}
                    </button>
                </form>

                {error && (
                    <div className="settings-error">
                        <AlertCircle size={14} />
                        <span>{error}</span>
                    </div>
                )}
            </div>
        </div>
    );
}
