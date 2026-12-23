// Billing message component for chat thread display

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CreditCard, AlertTriangle, ExternalLink as ExternalLinkIcon, Loader2, X } from 'lucide-react';
import type { BillingAlertCode } from '../../types/billing';
import { getBillingActionLabel, getBillingTitle } from './billing-messages';
import { useBillingSummary, useManageBilling, useTopUp } from '../../hooks/useBilling';
import { DEFAULT_TOP_UP_CENTS, TOP_UP_AMOUNTS_CENTS, describeCard, formatCents } from '../../utils/billing';
import { PLATFORM_PAGES, openPlatformPage } from '../../utils/pipali-platform';

/** Fewer amounts than settings offers, to fit beside the button in a chat message */
const QUICK_TOP_UP_AMOUNTS_CENTS = TOP_UP_AMOUNTS_CENTS.slice(0, 3);

interface BillingMessageProps {
    code: BillingAlertCode;
    message: string;
    cardBonusUsd?: number;
    onContinue?: () => void;
    onDismiss?: () => void;
}

/**
 * A billing interruption in the chat thread, with the quickest way past it for this user.
 * An admin with a saved card tops up and resumes the task in one click. An admin without
 * one adds it on the dashboard, and one at a spend limit raises it in settings. Members
 * who don't manage billing are told to ask an admin.
 */
export function BillingMessage({ code, message, cardBonusUsd, onContinue, onDismiss }: BillingMessageProps) {
    const { t } = useTranslation();
    const manageBilling = useManageBilling();
    const isCreditsError = code === 'insufficient_credits';
    const needsCard = cardBonusUsd !== undefined;
    // Whether a card is saved decides how an admin out of credits gets more
    const { summary, error: summaryError } = useBillingSummary(!!manageBilling && isCreditsError && !needsCard);
    const { state, error: topUpError, pay } = useTopUp();
    const [amountCents, setAmountCents] = useState(DEFAULT_TOP_UP_CENTS);

    const payAndContinue = async () => {
        if (await pay(amountCents)) onContinue?.();
    };

    const continueButton = onContinue && (
        <button className="billing-message-continue" onClick={onContinue}>
            {t('billing.doneContinue')}
        </button>
    );

    const renderActions = () => {
        if (!manageBilling) {
            return (
                <>
                    <p className="billing-message-hint">{t('billing.askAdmin')}</p>
                    <div className="billing-message-actions">{continueButton}</div>
                </>
            );
        }
        if (needsCard || summary?.card === null) {
            return (
                <div className="billing-message-actions">
                    <button className="billing-message-action" onClick={() => void openPlatformPage(PLATFORM_PAGES.addCard)}>
                        {needsCard ? getBillingActionLabel(code, cardBonusUsd) : t('billingSettings.credits.addCard')}
                        <ExternalLinkIcon size={14} />
                    </button>
                    {continueButton}
                </div>
            );
        }
        if (summary?.card) {
            const paying = state === 'paying';
            return (
                <>
                    <div className="billing-message-actions">
                        <div className="billing-amounts" role="radiogroup" aria-label={t('billingSettings.credits.addCredits')}>
                            {QUICK_TOP_UP_AMOUNTS_CENTS.map((cents) => (
                                <button
                                    key={cents}
                                    type="button"
                                    role="radio"
                                    aria-checked={cents === amountCents}
                                    className={`billing-amount ${cents === amountCents ? 'selected' : ''}`}
                                    onClick={() => setAmountCents(cents)}
                                    disabled={paying}
                                >
                                    {formatCents(cents)}
                                </button>
                            ))}
                        </div>
                        <button className="billing-message-action" onClick={() => void payAndContinue()} disabled={paying}>
                            {paying && <Loader2 size={14} className="spinning" />}
                            {t('billing.topUpAndContinue', { amount: formatCents(amountCents) })}
                        </button>
                    </div>
                    <p className="billing-message-hint">
                        {t('billingSettings.credits.chargedTo', { card: describeCard(summary.card) })}
                    </p>
                    {state === 'needs_confirmation' && (
                        <div className="billing-message-actions">
                            <p className="billing-message-hint">{t('billingSettings.credits.needsConfirmation')}</p>
                            <button className="billing-message-continue" onClick={() => void openPlatformPage(PLATFORM_PAGES.buyCredits)}>
                                {t('billingSettings.credits.confirmInBrowser')}
                                <ExternalLinkIcon size={14} />
                            </button>
                            {continueButton}
                        </div>
                    )}
                    {topUpError && <p className="billing-message-hint billing-message-error">{topUpError}</p>}
                </>
            );
        }
        if (isCreditsError && !summaryError) {
            return <Loader2 size={16} className="spinning" aria-label={t('settings.loading')} />;
        }
        return (
            <div className="billing-message-actions">
                <button className="billing-message-action" onClick={manageBilling}>
                    {getBillingActionLabel(code)}
                </button>
                {continueButton}
            </div>
        );
    };

    return (
        <div className={`billing-message ${isCreditsError ? 'billing-message--credits' : 'billing-message--limit'}`}>
            <div className="billing-message-header">
                <span className="billing-message-icon">
                    {isCreditsError ? <CreditCard size={18} /> : <AlertTriangle size={18} />}
                </span>
                <span className="billing-message-title">{getBillingTitle(code, cardBonusUsd)}</span>
                {onDismiss && (
                    <button className="billing-message-dismiss" onClick={onDismiss} title={t('common.dismiss')}>
                        <X size={16} />
                    </button>
                )}
            </div>
            <p className="billing-message-text">{message}</p>
            {renderActions()}
        </div>
    );
}
