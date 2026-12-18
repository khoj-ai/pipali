import React, { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { dismissApprovalSetup, isApprovalSetupRequested, subscribeToApproval } from '../../utils/approval';
import { ApprovalCodeForm } from './ApprovalCodeForm';

/**
 * Shown when the user answers one of Pipali's questions from a browser that may not yet.
 * It closes itself once the browser is approved, and the question is still there to answer.
 */
export function ApproveBrowserDialog() {
    const { t } = useTranslation();
    const requested = useSyncExternalStore(subscribeToApproval, isApprovalSetupRequested);
    if (!requested) return null;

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
                </div>
            </div>
        </div>
    );
}
