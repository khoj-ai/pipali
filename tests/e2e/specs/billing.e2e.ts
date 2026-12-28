/**
 * Billing Tests
 *
 * What the chat shows when the account can't pay for a run, or for the rest of one. The test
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

    test('running out of credits mid-task ends with what got done, and the way past it under that', async ({ page, request }) => {
        await signedInAs(page, 'admin');
        const notice = 'Mock notice: out of credits.';
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('work until credits run out');

        const thread = page.locator('.messages > *');
        const offer = page.locator('.billing-message');
        await expect(offer.locator('.billing-message-title')).toHaveText('Free Credits Used Up');
        await expect(thread.nth(-2)).toContainText('Half of it is done.');
        await expect(thread.last().locator('.billing-message')).toBeVisible();
        await expect(page.locator('.billing-alert-banner')).toBeVisible();

        // It is still there on coming back to the chat
        const conversationId = await chatPage.waitForConversationId();
        await chatPage.goHome();
        await expect(offer).toHaveCount(0);
        await page.getByRole('button', { name: 'Open conversation: work until credits run out' }).first().click();
        await expect(thread.last().locator('.billing-message')).toBeVisible();

        await offer.getByRole('button', { name: 'Done, Continue' }).click();
        await expect(chatPage.assistantMessages.last()).toContainText('Picked up where we left off.');
        await expect(offer).toHaveCount(0);

        // What the platform told the agent is kept ahead of the reply that read it, but not shown to the user
        const res = await request.get(`/api/chat/${conversationId}/history`);
        const { history } = await res.json() as { history: { message?: string }[] };
        const noticeIndex = history.findIndex(step => step.message === notice);
        expect(history[noticeIndex + 1]!.message).toContain('Half of it is done.');
        expect((await requestsFor('Continue')).at(-1)!.systemUpdates).toContain(notice);
        await expect(page.getByText(notice)).toHaveCount(0);
    });

    for (const prompt of ['delegate more than I can afford', 'delegate more than I can afford and wait']) {
        test(`a task refused for want of credits is reported to the chat that started it: ${prompt}`, async ({ page, request }) => {
            await signedInAs(page, 'admin');
            const chatPage = new ChatPage(page);
            await chatPage.goto();
            await chatPage.sendMessage(prompt);

            // The card shows here, not only in the task's own chat, and outlasts the answer being written
            const thread = page.locator('.messages > *');
            await expect(chatPage.assistantMessages.filter({ hasText: 'That is as far as I got.' })).toHaveCount(1);
            await expect(thread.last().locator('.billing-message-title')).toHaveText('Free Credits Used Up');

            // The note of it starts no turn, which would only be refused
            await page.waitForTimeout(2_500);
            const conversationId = await chatPage.waitForConversationId();
            const { history } = await (await request.get(`/api/chat/${conversationId}/history`)).json() as { history: { source: string; extra?: { kind?: string } }[] };
            expect(history.filter(step => step.extra?.kind === 'background_stopped')).toHaveLength(1);
            expect(history.at(-1)!.source).toBe('agent');
            await expect(chatPage.assistantMessages.filter({ hasText: 'That is as far as I got.' })).toHaveCount(1);

            // Once the user has paid, the agent knows the task isn't running
            await page.locator('.billing-message').getByRole('button', { name: 'Done, Continue' }).click();
            await expect(chatPage.assistantMessages.last()).toContainText('Picked up where we left off.');
            const { systemUpdates } = (await requestsFor('Continue')).at(-1)!;
            expect(systemUpdates).toContainEqual(expect.stringMatching(/^\[Delegated task did not finish\] Unaffordable task\n.*\nReason: Insufficient credits/));
        });
    }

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
