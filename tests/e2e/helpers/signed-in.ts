import type { Page } from '@playwright/test';

/** Makes the app think a platform user is signed in, as the test server has no platform account */
export async function signedInAs(page: Page, role: 'admin' | 'member') {
    await page.route('**/api/auth/status', (route) => route.fulfill({
        json: {
            anonMode: false,
            authenticated: true,
            user: { id: 'user-1', email: 'ada@example.test', name: 'Ada', isOrgAdmin: role === 'admin' },
        },
    }));
}
