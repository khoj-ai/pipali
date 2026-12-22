import React, { useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { redeemApprovalCode } from '../../utils/approval';

/**
 * Where the user enters the code another, already approved, Pipali is showing them.
 * The hint says where to find it, and by default that the browser can't answer questions yet.
 */
export function ApprovalCodeForm({ hint }: { hint?: string }) {
    const { t } = useTranslation();
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState(false);

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setRefused(false);
        const approved = await redeemApprovalCode(code).catch(() => false);
        setBusy(false);
        if (!approved) setRefused(true);
    };

    return (
        <form className="approval-code-form" onSubmit={submit}>
            <p className="settings-field-hint">{hint ?? t('approvals.enterCodeHint')}</p>
            <p className="settings-field-hint">{t('approvals.terminalHint')}</p>
            <div className="approval-code-row settings-field">
                <input
                    id="approval-code"
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="ABCD-EFGH"
                    aria-label={t('approvals.code')}
                    autoComplete="one-time-code"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                />
                <button type="submit" className="settings-save-btn" disabled={busy || !code.trim()}>
                    {busy && <Loader2 size={14} className="spinning" />}
                    <span>{t('approvals.allowThisBrowser')}</span>
                </button>
            </div>
            {refused && (
                <div className="settings-error">
                    <AlertCircle size={14} />
                    <span>{t('approvals.wrongCode')}</span>
                </div>
            )}
        </form>
    );
}
