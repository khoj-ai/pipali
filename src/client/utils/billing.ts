import i18n from '../i18n';
import { apiFetch } from './api';
import { approvalHeaders } from './approval';
import type { BillingSummary, TopUpResult } from '../../shared';

/** Amounts offered for buying credits and for each automatic top-up */
export const TOP_UP_AMOUNTS_CENTS = [1000, 4000, 10000, 20000];
export const DEFAULT_TOP_UP_CENTS = 4000;
/** Balances to top up automatically below */
export const AUTO_TOP_UP_THRESHOLDS_CENTS = [500, 2000, 5000, 10000];

export function formatUsd(amount: number): string {
    const fractionDigits = Number.isInteger(amount) ? 0 : 2;
    return new Intl.NumberFormat(i18n.language, {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
    }).format(amount);
}

export function formatCents(cents: number): string {
    return formatUsd(cents / 100);
}

/** Card brand and last digits, as the card shows them: Visa •••• 4242 */
export function describeCard(card: { brand: string; last4: string }): string {
    return `${card.brand.charAt(0).toUpperCase()}${card.brand.slice(1)} •••• ${card.last4}`;
}

/** A billing request the server answered with an error */
export class BillingRequestError extends Error {
    constructor(message: string, public readonly status: number) {
        super(message);
    }
}

async function billingRequest<T>(path: string, write?: { method: 'POST' | 'PUT'; body: unknown }): Promise<T> {
    const res = await apiFetch(`/api/billing${path}`, {
        method: write?.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...approvalHeaders() },
        body: write && JSON.stringify(write.body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new BillingRequestError(data.error ?? `Billing request failed: ${res.status}`, res.status);
    return data as T;
}

export function getBillingSummary(): Promise<BillingSummary> {
    return billingRequest('');
}

/** Buy credits with the saved card. Requests with the same key charge it at most once. */
export function topUp(amountCents: number, idempotencyKey: string): Promise<TopUpResult> {
    return billingRequest('/top-up', { method: 'POST', body: { amountCents, idempotencyKey } });
}

export function saveAutoTopUp(settings: { enabled: boolean; thresholdCents: number | null; amountCents: number | null }): Promise<void> {
    return billingRequest('/auto-top-up', { method: 'PUT', body: settings });
}

export function saveSpendLimits(limits: BillingSummary['spendLimits']): Promise<void> {
    return billingRequest('/spend-limits', { method: 'PUT', body: limits });
}
