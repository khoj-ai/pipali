import React, { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { approvalSetupRequested, dismissApprovalSetup, subscribeToApproval } from '../../utils/approval';
import { ApprovalCodeForm } from './ApprovalCodeForm';

/**
 * Shown when the user approves something from a browser that may not yet. It closes itself
 * once the browser is approved. A question it interrupted is still there to answer either way.
 */
export function ApproveBrowserDialog() {
    const { t } = useTranslation();
    const setup = useSyncExternalStore(subscribeToApproval, approvalSetupRequested);
    if (!setup) return null;

    return (
        <div
            className="modal-backdrop"
            onClick={(e) => { if (e.target === e.currentTarget) dismissApprovalSetup(); }}
        >
            <div className="modal approval-modal" role="dialog" aria-modal="true" aria-labelledby="approval-modal-title">
                <div className="modal-header">
                    <h2 id="approval-modal-title">{t('approvals.dialogTitle')}</h2>
                    <button onClick={dismissApprovalSetup} className="modal-close" aria-label={t('common.close')}>
                        <X size={18} />
                    </button>
                </div>
                <div className="approval-modal-body">
                    <ApprovalCodeForm />
                    {setup === 'question' && <p className="settings-field-hint">{t('approvals.declineHint')}</p>}
                </div>
            </div>
        </div>
    );
}
