/**
 * Billing Tests
 *
 * What the chat shows when the platform refuses a run the account can't pay for.
 */

import { test, expect } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';

test.describe('Billing', () => {
    test('running out of starter credits offers free credits for adding a card', async ({ page, context }) => {
        await context.route(/\/dashboard\/billing/, (route) => route.fulfill({ body: 'dashboard' }));
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('spend my last free credit');

        const offer = page.locator('.billing-message');
        await expect(offer).toBeVisible();
        await expect(offer.locator('.billing-message-title')).toHaveText('Free Credits Used Up');
        await expect(offer.locator('.billing-message-text')).toHaveText(
            "Add a card to get $20 more in free credits. Your card won't be charged."
        );

        // Card entry stays on the dashboard, opened at its add-card form
        const [dashboard] = await Promise.all([
            context.waitForEvent('page'),
            offer.getByRole('button', { name: 'Add Card' }).click(),
        ]);
        await expect(dashboard).toHaveURL(/\/dashboard\/billing#add-card$/);
    });
});
