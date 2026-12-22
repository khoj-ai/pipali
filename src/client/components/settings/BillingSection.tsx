import { useEffect, useState, useSyncExternalStore } from 'react';
import { AlertCircle, Check, CreditCard, ExternalLink, Gauge, Loader2, RefreshCw, Wallet } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { BillingSummary } from '../../../shared';
import { useBillingSummary, useTopUp } from '../../hooks/useBilling';
import { getApprovalCredential, subscribeToApproval } from '../../utils/approval';
import {
    AUTO_TOP_UP_THRESHOLDS_CENTS,
    DEFAULT_TOP_UP_CENTS,
    TOP_UP_AMOUNTS_CENTS,
    formatCents,
    saveAutoTopUp,
    saveSpendLimits,
} from '../../utils/billing';
import { PLATFORM_PAGES, openPlatformPage } from '../../utils/pipali-platform';
import { isTauri } from '../../utils/tauri';
import { ApprovalCodeForm } from '../approval';

type SectionProps = { summary: BillingSummary; onChanged: () => Promise<void> };

/** Card brand and last digits, as the card shows them: Visa •••• 4242 */
export function describeCard(card: { brand: string; last4: string }): string {
    return `${card.brand.charAt(0).toUpperCase()}${card.brand.slice(1)} •••• ${card.last4}`;
}

function PlatformLink({ page, children }: { page: string; children: React.ReactNode }) {
    return (
        <button type="button" className="billing-link" onClick={() => void openPlatformPage(page)}>
            {children}
            <ExternalLink size={12} />
        </button>
    );
}

function ErrorLine({ message }: { message: string }) {
    return (
        <div className="settings-error">
            <AlertCircle size={14} />
            <span>{message}</span>
        </div>
    );
}

/**
 * The organization's billing, for its admins: credits and the card they are bought with,
 * auto top-up and spend limits. Adding a card, receipts and usage stay on the platform.
 */
export function BillingSection() {
    const { t } = useTranslation();
    const hasCredential = useSyncExternalStore(subscribeToApproval, () => getApprovalCredential() !== undefined);
    // The desktop app always can, even in the moment before it has read its token
    const canManage = hasCredential || isTauri();
    const { summary, error, refresh } = useBillingSummary(canManage);

    if (!canManage) {
        return (
            <div className="settings-section">
                <p className="settings-section-description">{t('billingSettings.approveBrowser')}</p>
                <ApprovalCodeForm hint={t('billingSettings.approveBrowserHint')} />
            </div>
        );
    }
    if (!summary) {
        return error
            ? <ErrorLine message={t('billingSettings.loadFailed', { error })} />
            : <div className="settings-loading">{t('settings.loading')}</div>;
    }
    return (
        <>
            <CreditsSection summary={summary} onChanged={refresh} />
            <AutoTopUpSection summary={summary} onChanged={refresh} />
            <SpendLimitsSection summary={summary} onChanged={refresh} />
        </>
    );
}

function CreditsSection({ summary, onChanged }: SectionProps) {
    const { t } = useTranslation();
    const [amountCents, setAmountCents] = useState(DEFAULT_TOP_UP_CENTS);
    const [paidCents, setPaidCents] = useState<number | null>(null);
    const { state, error, pay } = useTopUp();
    const { card } = summary;

    const buy = async () => {
        setPaidCents(null);
        if (await pay(amountCents)) {
            setPaidCents(amountCents);
            await onChanged();
        }
    };

    return (
        <div className="settings-section">
            <h3 className="settings-section-title">
                <Wallet size={18} />
                {t('billingSettings.credits.title')}
            </h3>
            <p className="settings-section-description">{t('billingSettings.credits.description')}</p>

            <div className="billing-balance">
                <span className="billing-balance-amount">{formatCents(summary.balanceCents)}</span>
                <span className="settings-field-hint">
                    {t('billingSettings.credits.spentThisPeriod', { amount: formatCents(summary.periodSpentCents) })}
                </span>
            </div>

            <div className="settings-section-body">
                {card ? (
                    <>
                        <div className="billing-top-up">
                            <div className="billing-amounts" role="radiogroup" aria-label={t('billingSettings.credits.addCredits')}>
                                {TOP_UP_AMOUNTS_CENTS.map((cents) => (
                                    <button
                                        key={cents}
                                        type="button"
                                        role="radio"
                                        aria-checked={cents === amountCents}
                                        className={`billing-amount ${cents === amountCents ? 'selected' : ''}`}
                                        onClick={() => setAmountCents(cents)}
                                        disabled={state === 'paying'}
                                    >
                                        {formatCents(cents)}
                                    </button>
                                ))}
                            </div>
                            <button
                                type="button"
                                className="settings-save-btn"
                                onClick={() => void buy()}
                                disabled={state === 'paying'}
                            >
                                {state === 'paying' && <Loader2 size={14} className="spinning" />}
                                {t('billingSettings.credits.add', { amount: formatCents(amountCents) })}
                            </button>
                        </div>
                        <p className="settings-field-hint billing-card-line">
                            <CreditCard size={14} />
                            {t('billingSettings.credits.chargedTo', { card: describeCard(card) })}
                            <PlatformLink page={PLATFORM_PAGES.paymentMethods}>{t('billingSettings.credits.changeCard')}</PlatformLink>
                        </p>
                    </>
                ) : (
                    <div className="billing-no-card">
                        <p className="settings-field-hint">
                            {summary.cardBonusUsd
                                ? t('billing.cardBonus.message', { amount: formatCents(summary.cardBonusUsd * 100) })
                                : t('billingSettings.credits.needsCard')}
                        </p>
                        <button type="button" className="settings-save-btn" onClick={() => void openPlatformPage(PLATFORM_PAGES.addCard)}>
                            {t('billingSettings.credits.addCard')}
                            <ExternalLink size={14} />
                        </button>
                    </div>
                )}

                {state === 'paid' && paidCents !== null && (
                    <p className="billing-success">
                        <Check size={14} />
                        {t('billingSettings.credits.added', { amount: formatCents(paidCents) })}
                    </p>
                )}
                {state === 'needs_confirmation' && (
                    <div className="settings-notice">
                        <AlertCircle size={14} />
                        <span>
                            {t('billingSettings.credits.needsConfirmation')}{' '}
                            <PlatformLink page={PLATFORM_PAGES.buyCredits}>{t('billingSettings.credits.confirmInBrowser')}</PlatformLink>
                        </span>
                    </div>
                )}
                {error && <ErrorLine message={error} />}

                <div className="billing-links">
                    <PlatformLink page={PLATFORM_PAGES.receipts}>{t('billingSettings.credits.receipts')}</PlatformLink>
                    <PlatformLink page={PLATFORM_PAGES.usage}>{t('billingSettings.credits.usage')}</PlatformLink>
                </div>
            </div>
        </div>
    );
}

/** A preset amount, or the one already set when it is not a preset */
function AmountSelect({ id, value, presets, onChange, disabled }: {
    id: string;
    value: number;
    presets: number[];
    onChange: (cents: number) => void;
    disabled?: boolean;
}) {
    const options = presets.includes(value) ? presets : [...presets, value].sort((a, b) => a - b);
    return (
        <select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))} disabled={disabled}>
            {options.map((cents) => <option key={cents} value={cents}>{formatCents(cents)}</option>)}
        </select>
    );
}

function AutoTopUpSection({ summary, onChanged }: SectionProps) {
    const { t } = useTranslation();
    const { autoTopup, card } = summary;
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const thresholdCents = autoTopup.thresholdCents ?? AUTO_TOP_UP_THRESHOLDS_CENTS[0]!;
    const amountCents = autoTopup.amountCents ?? DEFAULT_TOP_UP_CENTS;

    const save = async (enabled: boolean, threshold: number, amount: number) => {
        setSaving(true);
        setError(null);
        try {
            await saveAutoTopUp(enabled
                ? { enabled, thresholdCents: threshold, amountCents: amount }
                : { enabled, thresholdCents: null, amountCents: null });
            await onChanged();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="settings-section">
            <div className="settings-section-header">
                <div>
                    <h3 className="settings-section-title">
                        <RefreshCw size={18} />
                        {t('billingSettings.autoTopUp.title')}
                    </h3>
                    <p className="settings-section-description">{t('billingSettings.autoTopUp.description')}</p>
                </div>
                <label className="toggle-switch">
                    <input
                        type="checkbox"
                        aria-label={t('billingSettings.autoTopUp.title')}
                        checked={autoTopup.enabled}
                        disabled={saving || (!card && !autoTopup.enabled)}
                        onChange={(e) => void save(e.target.checked, thresholdCents, amountCents)}
                    />
                    <span className="toggle-slider"></span>
                </label>
            </div>
            {(!card || autoTopup.enabled || autoTopup.failureReason || error) && (
                <div className="settings-section-body">
                    {!card && (
                        <div className="settings-notice">
                            <CreditCard size={14} />
                            <span>
                                {t('billingSettings.autoTopUp.needsCard')}{' '}
                                <PlatformLink page={PLATFORM_PAGES.addCard}>{t('billingSettings.credits.addCard')}</PlatformLink>
                            </span>
                        </div>
                    )}
                    {autoTopup.enabled && (
                        <>
                            <div className="settings-field settings-field-inline">
                                <label htmlFor="auto-top-up-threshold">{t('billingSettings.autoTopUp.below')}</label>
                                <AmountSelect
                                    id="auto-top-up-threshold"
                                    value={thresholdCents}
                                    presets={AUTO_TOP_UP_THRESHOLDS_CENTS}
                                    onChange={(cents) => void save(true, cents, amountCents)}
                                    disabled={saving}
                                />
                            </div>
                            <div className="settings-field settings-field-inline">
                                <label htmlFor="auto-top-up-amount">{t('billingSettings.autoTopUp.amount')}</label>
                                <AmountSelect
                                    id="auto-top-up-amount"
                                    value={amountCents}
                                    presets={TOP_UP_AMOUNTS_CENTS}
                                    onChange={(cents) => void save(true, thresholdCents, cents)}
                                    disabled={saving}
                                />
                            </div>
                        </>
                    )}
                    {autoTopup.failureReason && (
                        <div className="settings-notice">
                            <AlertCircle size={14} />
                            <span>{t('billingSettings.autoTopUp.failed', { reason: autoTopup.failureReason })}</span>
                        </div>
                    )}
                    {error && <ErrorLine message={error} />}
                </div>
            )}
        </div>
    );
}

/** Whole dollars as typed, for a limit in cents. Blank is no limit. */
function toCents(dollars: string): number | null {
    return dollars.trim() === '' ? null : Math.round(Number(dollars) * 100);
}

function toDollars(cents: number | null): string {
    return cents === null ? '' : String(cents / 100);
}

function SpendLimitsSection({ summary, onChanged }: SectionProps) {
    const { t } = useTranslation();
    const { spendLimits, periodSpentCents } = summary;
    const [hard, setHard] = useState(toDollars(spendLimits.hardCents));
    const [warning, setWarning] = useState(toDollars(spendLimits.warningCents));
    const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
    const [error, setError] = useState<string | null>(null);

    // Limits someone changed elsewhere show here once the app looks again
    useEffect(() => setHard(toDollars(spendLimits.hardCents)), [spendLimits.hardCents]);
    useEffect(() => setWarning(toDollars(spendLimits.warningCents)), [spendLimits.warningCents]);

    const hardCents = toCents(hard);
    const warningCents = toCents(warning);
    const invalid = [hardCents, warningCents].some((cents) => cents !== null && !(cents >= 0));
    const changed = hardCents !== spendLimits.hardCents || warningCents !== spendLimits.warningCents;

    const save = async () => {
        setStatus('saving');
        setError(null);
        try {
            await saveSpendLimits({ hardCents, warningCents });
            await onChanged();
            setStatus('saved');
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
            setStatus('idle');
        }
    };

    const limitInput = (id: string, value: string, onChange: (value: string) => void) => (
        <span className="billing-dollar-input">
            <span aria-hidden="true">$</span>
            <input
                id={id}
                type="number"
                inputMode="decimal"
                min="0"
                step="1"
                value={value}
                onChange={(e) => { onChange(e.target.value); setStatus('idle'); }}
            />
        </span>
    );

    return (
        <div className="settings-section">
            <h3 className="settings-section-title">
                <Gauge size={18} />
                {t('billingSettings.spendLimits.title')}
            </h3>
            <p className="settings-section-description">{t('billingSettings.spendLimits.description')}</p>

            {spendLimits.hardCents !== null && (
                <div className="billing-meter-block">
                    <div className="billing-meter" role="progressbar" aria-valuemin={0} aria-valuemax={spendLimits.hardCents} aria-valuenow={periodSpentCents}>
                        <div
                            className={`billing-meter-fill ${periodSpentCents >= spendLimits.hardCents ? 'full' : ''}`}
                            style={{ width: `${Math.min(100, spendLimits.hardCents ? (periodSpentCents / spendLimits.hardCents) * 100 : 100)}%` }}
                        />
                    </div>
                    <span className="settings-field-hint">
                        {t('billingSettings.spendLimits.progress', {
                            spent: formatCents(periodSpentCents),
                            limit: formatCents(spendLimits.hardCents),
                        })}
                    </span>
                </div>
            )}

            <div className="settings-form">
                <div className="settings-field settings-field-inline">
                    <div>
                        <label htmlFor="spend-hard-limit">{t('billingSettings.spendLimits.hard')}</label>
                        <p className="settings-field-hint">{t('billingSettings.spendLimits.hardHint')}</p>
                    </div>
                    {limitInput('spend-hard-limit', hard, setHard)}
                </div>
                <div className="settings-field settings-field-inline">
                    <div>
                        <label htmlFor="spend-warning-limit">{t('billingSettings.spendLimits.warning')}</label>
                        <p className="settings-field-hint">{t('billingSettings.spendLimits.warningHint')}</p>
                    </div>
                    {limitInput('spend-warning-limit', warning, setWarning)}
                </div>
                {error && <ErrorLine message={error} />}
                <div className="settings-actions">
                    <button
                        type="button"
                        className={`settings-save-btn ${status === 'saved' ? 'saved' : ''}`}
                        onClick={() => void save()}
                        disabled={!changed || invalid || status === 'saving'}
                    >
                        {status === 'saving' ? <Loader2 size={14} className="spinning" /> : status === 'saved' ? <Check size={14} /> : null}
                        {status === 'saved' ? t('billingSettings.spendLimits.saved') : t('billingSettings.spendLimits.save')}
                    </button>
                </div>
            </div>
        </div>
    );
}
