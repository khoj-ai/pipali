import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
    getApprovalCredential,
    listApprovedBrowsers,
    removeApprovedBrowser,
    showApprovalCode,
    subscribeToApproval,
    type ApprovedBrowser,
} from '../../utils/approval';
import { isTauri } from '../../utils/tauri';
import { ApprovalCodeForm } from '../approval';

/**
 * Who may answer Pipali's questions. A client that can shows a code to approve another
 * browser with, and the browsers approved so far. One that cannot is asked for a code.
 */
export function ApprovalsSection() {
    const { t, i18n } = useTranslation();
    const hasCredential = useSyncExternalStore(subscribeToApproval, () => getApprovalCredential() !== undefined);
    const [shown, setShown] = useState<{ code: string; expiresAt: string } | null>(null);
    const [browsers, setBrowsers] = useState<ApprovedBrowser[]>([]);

    const refresh = useCallback(async () => {
        setBrowsers(hasCredential ? await listApprovedBrowsers() : []);
    }, [hasCredential]);

    useEffect(() => { void refresh(); }, [refresh]);

    const showCode = async () => {
        setShown(await showApprovalCode() ?? null);
    };

    const remove = async (id: number) => {
        await removeApprovedBrowser(id);
        await refresh();
    };

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <div>
                    <h3 className="settings-section-title">
                        <ShieldCheck size={18} />
                        {t('approvals.title')}
                    </h3>
                    <p className="settings-section-description">
                        {t('approvals.description')}
                    </p>
                </div>
                {hasCredential && (
                    <div className="settings-section-control">
                        <button type="button" className="settings-save-btn approval-show-code" onClick={() => void showCode()}>
                            {t('approvals.showCode')}
                        </button>
                    </div>
                )}
            </div>

            <div className="settings-section-body">
                {/* The desktop app always can, even in the moment before it has read its token */}
                {!hasCredential && !isTauri() && <ApprovalCodeForm />}

                {shown && (
                    <div className="approval-code-shown">
                        <output className="approval-code">{shown.code.slice(0, 4)}-{shown.code.slice(4)}</output>
                        <p className="settings-field-hint">
                            {t('approvals.codeHint', {
                                time: new Date(shown.expiresAt).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' }),
                            })}
                        </p>
                    </div>
                )}

                {browsers.length > 0 && (
                    <div>
                        <p className="settings-subhead">{t('approvals.browsers')}</p>
                        <ul className="settings-device-list">
                            {browsers.map((browser) => (
                                <li key={browser.id} className="settings-device">
                                    <span className="settings-device-labels">
                                        <span className="settings-device-label">{browser.label}</span>
                                        <span className="settings-device-meta">
                                            {t('approvals.approvedOn', { when: new Date(browser.createdAt).toLocaleString(i18n.language) })}
                                        </span>
                                    </span>
                                    <button
                                        type="button"
                                        className="settings-device-remove"
                                        title={t('approvals.remove')}
                                        aria-label={t('approvals.remove')}
                                        onClick={() => void remove(browser.id)}
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        </div>
    );
}
