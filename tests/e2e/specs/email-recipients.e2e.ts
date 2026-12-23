/**
 * The email section in settings: which addresses Pipali may email, and whether it asks first.
 * The platform keeps the list and sends the approval emails, so these tests fake its responses.
 */

import { test, expect } from '@playwright/test';
import { signedInAs } from '../helpers/signed-in';
import type { EmailRecipient } from '../../../src/shared';

test('an address is added, approved from its inbox, then emailed without asking', async ({ page }) => {
    let recipients: EmailRecipient[] = [];
    await signedInAs(page, 'member');
    await page.route('**/api/email-recipients{,/*}', (route) => {
        const method = route.request().method();
        if (method === 'PATCH') recipients = [{ ...recipients[0]!, ...route.request().postDataJSON() }];
        if (method === 'DELETE') recipients = [];
        if (method !== 'POST') return route.fulfill({ json: { recipients } });
        const { email } = route.request().postDataJSON() as { email: string };
        recipients = [{ id: 'recipient-1', email, status: 'pending', autoApprove: false }];
        return route.fulfill({ json: recipients[0] });
    });

    await page.goto('/settings');
    const rows = page.locator('.settings-section', { hasText: 'Addresses Pipali can send email to' }).getByRole('listitem');
    await expect(rows).toHaveText(['ada@example.testYou sign in with this address']);

    await page.getByLabel('Email address').fill('bob@example.test');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(rows.nth(1)).toContainText('Waiting for approval from this inbox');
    await expect(page.getByLabel('Email address')).toHaveValue('');

    await rows.nth(1).getByRole('button', { name: 'Send the approval email again' }).click();
    await expect(rows.nth(1)).toContainText('Approval email sent again');

    recipients = [{ ...recipients[0]!, status: 'allowed' }];
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(rows.nth(1)).toContainText('Asks you before each email');
    await rows.nth(1).locator('.toggle-slider').click();
    await expect(rows.nth(1)).toContainText('Sends without asking you');

    recipients = [{ ...recipients[0]!, status: 'stopped' }];
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(rows.nth(1)).toContainText('Stopped. Only this inbox can allow it again.');
    await rows.nth(1).getByRole('button', { name: 'Remove this address' }).click();
    await expect(rows).toHaveCount(1);
});

test('a browser that cannot approve changes is sent to be approved before it adds an address', async ({ page }) => {
    await signedInAs(page, 'member');
    const added: string[] = [];
    await page.route('**/api/email-recipients', (route) => {
        if (route.request().method() !== 'GET') added.push(route.request().url());
        return route.fulfill({ json: { recipients: [] } });
    });
    await page.goto('/settings');
    await page.evaluate(() => localStorage.removeItem('pipali-approval-token'));

    await page.getByLabel('Email address').fill('bob@example.test');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Approve this browser' })).toBeVisible();
    expect(added).toEqual([]);
});

test('the section is hidden only while the platform has no recipients endpoint', async ({ page }) => {
    await signedInAs(page, 'member');
    let status = 404;
    await page.route('**/api/email-recipients{,/*}', (route) => {
        if (route.request().method() === 'DELETE') return route.fulfill({ status: 404, json: { error: 'Recipient not found' } });
        if (status !== 200) return route.fulfill({ status, json: { error: status === 404 ? 'Not found' : 'Could not reach the Pipali platform' } });
        return route.fulfill({ json: { recipients: [{ id: 'recipient-1', email: 'bob@example.test', status: 'allowed', autoApprove: false }] } });
    });
    const section = page.locator('.settings-section', { hasText: 'Addresses Pipali can send email to' });

    const listed = page.waitForResponse('**/api/email-recipients');
    await page.goto('/settings');
    await listed;
    await expect(section).toHaveCount(0);

    status = 200;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await section.getByRole('button', { name: 'Remove this address' }).click();
    await expect(section.locator('.settings-error')).toHaveText('Recipient not found');

    status = 502;
    await page.reload();
    await expect(section.locator('.settings-error')).toHaveText('Could not reach the Pipali platform');
});
