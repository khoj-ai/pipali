/** The phone notifications section in settings, in a browser and in the desktop app. */

import { test, expect } from '@playwright/test';
import { runInDesktopApp } from '../helpers/desktop-app';

test('the desktop app lists notified devices or how to add one, without the toggle a browser has', async ({ page }) => {
    // Pairing a real device needs a browser's push service
    let devices = [{ id: 1, label: 'iPhone', createdAt: new Date().toISOString(), lastNotifiedAt: null }];
    await page.route('**/api/push/devices{,/*}', (route) => {
        if (route.request().method() === 'DELETE') devices = [];
        return route.fulfill({ json: { devices } });
    });
    const section = page.locator('.settings-section', { hasText: 'Phone notifications' });

    await page.goto('/settings');
    await expect(section.getByRole('listitem')).toContainText('iPhone');
    await expect(section.locator('#push-enabled')).toBeAttached();

    await runInDesktopApp(page);
    await page.reload();
    await expect(section.getByRole('listitem')).toContainText('iPhone');
    await expect(section.locator('#push-enabled')).toHaveCount(0);

    await section.getByRole('button', { name: 'Stop notifying this device' }).click();
    await expect(section).toContainText('You can use Pipali from your phone and other devices too');
    await expect(section.locator('.settings-notice')).toHaveCount(0);
});
