import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { BillingSummary } from '../../shared';
import { BillingRequestError, getBillingSummary, topUp } from '../utils/billing';
import { generateUUID } from '../utils/formatting';

/** Opens the app's billing settings. Null for those who do not manage their organization's billing */
export const ManageBillingContext = createContext<(() => void) | null>(null);

export function useManageBilling(): (() => void) | null {
    return useContext(ManageBillingContext);
}

/** The organization's billing, looked at again whenever the app regains focus */
export function useBillingSummary(enabled = true) {
    const [summary, setSummary] = useState<BillingSummary | null>(null);
    const [error, setError] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        try {
            setSummary(await getBillingSummary());
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    }, []);

    useEffect(() => {
        if (!enabled) return;
        void refresh();
        // Cards are added and credits bought in the browser, then the user comes back
        const onFocus = () => void refresh();
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
    }, [enabled, refresh]);

    return { summary, error, refresh };
}

export type TopUpState = 'idle' | 'paying' | 'paid' | 'needs_confirmation';

/** Buy credits with the saved card */
export function useTopUp() {
    const [state, setState] = useState<TopUpState>('idle');
    const [error, setError] = useState<string | null>(null);
    // A retry of a request that got no answer reuses its key, so it cannot charge twice.
    // Any answer, a decline too, ends that purchase.
    const purchaseRef = useRef(generateUUID());

    const pay = useCallback(async (amountCents: number): Promise<boolean> => {
        setState('paying');
        setError(null);
        try {
            const result = await topUp(amountCents, `${purchaseRef.current}-${amountCents}`);
            purchaseRef.current = generateUUID();
            setState(result.status);
            return result.status === 'paid';
        } catch (err) {
            if (err instanceof BillingRequestError && err.status < 500) purchaseRef.current = generateUUID();
            setError(err instanceof Error ? err.message : String(err));
            setState('idle');
            return false;
        }
    }, []);

    return { state, error, pay };
}
