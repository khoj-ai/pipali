/**
 * Billing Tests
 *
 * What the chat shows when the platform refuses a run the account can't pay for. The test
 * server runs without a platform account, so each test says who the platform signed in.
 */

import { test, expect } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { Selectors } from '../helpers/selectors';
import { signedInAs } from '../helpers/signed-in';
import { runInDesktopApp } from '../helpers/desktop-app';
import { requestsFor } from '../helpers/mock-requests';
import type { BillingSummary, TopUpResult } from '../../../src/shared';

test.describe('Billing', () => {
    test('running out of starter credits offers an admin free credits for adding a card', async ({ page, context }) => {
        await signedInAs(page, 'admin');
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

    test('an admin with a saved card tops up and resumes in one click', async ({ page }) => {
        await signedInAs(page, 'admin');
        const summary: BillingSummary = {
            balanceCents: 0,
            card: { brand: 'visa', last4: '4242' },
            cardBonusUsd: null,
            periodSpentCents: 0,
            spendLimits: { hardCents: null, warningCents: null },
            autoTopup: { enabled: false, thresholdCents: null, amountCents: null, failureReason: null },
        };
        await page.route('**/api/billing', (route) => route.fulfill({ json: summary }));
        const charges: number[] = [];
        await page.route('**/api/billing/top-up', (route) => {
            charges.push(route.request().postDataJSON().amountCents);
            return route.fulfill({ json: { status: 'paid' } satisfies TopUpResult });
        });
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('spend my last credit');

        const offer = page.locator('.billing-message');
        const runningMessages = page.locator(Selectors.runningMessage);
        await expect(offer.getByRole('radio', { checked: true })).toHaveText('$40');
        await expect(runningMessages).toHaveCount(0);
        await offer.getByRole('button', { name: 'Add $40 & continue' }).click();

        await expect(offer).toHaveCount(0);
        await expect(chatPage.userMessages).toHaveText([/spend my last credit/, /Continue/]);
        await expect(runningMessages).toHaveCount(1);
        await expect(chatPage.assistantMessages.last()).toContainText('Picked up where we left off.');
        await expect(runningMessages).toHaveCount(0);
        expect(charges).toEqual([4000]);
    });

    test('a low credits notice stays in the conversation, ahead of the step that read it', async ({ page, request }) => {
        const prompt = 'work until credits run low';
        const notice = 'Mock notice: credits are low.';
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage(prompt);
        await expect(chatPage.assistantMessages.last()).toContainText('Wrapped up as credits are low.');

        const res = await request.get(`/api/chat/${await chatPage.waitForConversationId()}/history`);
        const { history } = await res.json() as { history: { message?: string; tool_calls?: { tool_call_id: string }[] }[] };
        const noticeIndex = history.findIndex(step => step.message === notice);
        expect(noticeIndex).toBeGreaterThan(0);
        expect(history[noticeIndex + 1]!.tool_calls?.[0]?.tool_call_id).toBe('tc-low-credits-1');

        // Sent back from then on, but not shown to the user
        expect((await requestsFor(prompt)).at(-1)!.systemUpdates).toContain(notice);
        await expect(page.getByText(notice)).toHaveCount(0);
    });

    test('the computer is kept awake only while a run is going', async ({ page }) => {
        await signedInAs(page, 'member');
        const { isKeptAwake } = await runInDesktopApp(page);
        const chatPage = new ChatPage(page);
        await chatPage.goto();

        await chatPage.sendMessage('spend my last free credit');
        const resume = page.getByRole('button', { name: 'Done, Continue' });
        await expect(resume).toBeVisible();
        await expect.poll(isKeptAwake).toBe(false);

        await resume.click();
        await expect.poll(isKeptAwake).toBe(true);
        await expect(chatPage.assistantMessages.last()).toContainText('Picked up where we left off.');
        await expect.poll(isKeptAwake).toBe(false);
    });

    test('a member who does not manage billing is asked to reach an admin', async ({ page }) => {
        await signedInAs(page, 'member');
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('spend my last free credit');

        const offer = page.locator('.billing-message');
        await expect(offer.locator('.billing-message-hint')).toHaveText(
            'Ask an admin of your team to add credits or raise its spend limit, then continue.'
        );
        await expect(offer.getByRole('button', { name: 'Add Card' })).toHaveCount(0);
        await expect(offer.getByRole('button', { name: 'Done, Continue' })).toBeVisible();
    });
});
