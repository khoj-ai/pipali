import { apiFetch } from './api';
import { approvalHeaders } from './approval';
import { isTauri, openInBrowser } from './tauri';

/** Dashboard pages the app links to */
export const PLATFORM_PAGES = {
    addCard: '/dashboard/billing#add-card',
    buyCredits: '/dashboard/billing#purchase-credits',
    spendLimits: '/dashboard/billing#spend-limits',
    receipts: '/dashboard/billing?tab=receipts',
    paymentMethods: '/dashboard/billing?tab=payment-methods',
    usage: '/dashboard/usage',
} as const;

/**
 * Open a page of the Pipali dashboard in the browser, signed in as the app's user
 * whenever the server can arrange it.
 */
export async function openPlatformPage(path: string): Promise<void> {
    // A browser lets only a click open a tab, so take one before waiting on the link
    const tab = isTauri() ? null : window.open('', '_blank');
    let url: string;
    try {
        const res = await apiFetch('/api/auth/platform-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...approvalHeaders() },
            body: JSON.stringify({ path }),
        });
        if (!res.ok) throw new Error(`Platform link failed: ${res.status}`);
        url = (await res.json()).url;
    } catch (err) {
        tab?.close();
        throw err;
    }

    if (tab) {
        tab.opener = null;
        tab.location.href = url;
    } else {
        await openInBrowser(url);
    }
}
