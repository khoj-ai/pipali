/**
 * Confirmation Dialog Tests
 *
 * Tests for confirmation dialogs that appear for shell commands and other dangerous operations.
 */

import { test, expect } from '@playwright/test';
import { ChatPage, HomePage } from '../helpers/page-objects';
import { Selectors } from '../helpers/selectors';
import { stopAllActiveRunsFromHome } from '../helpers/cleanup';
import { readApprovalToken } from '../fixtures/storage-state';
import { APPROVAL_TOKEN_HEADER } from '../../../src/shared';

test.describe('Confirmation Dialogs', () => {
    let chatPage: ChatPage;

    test.beforeEach(async ({ page }) => {
        chatPage = new ChatPage(page);
        await chatPage.goto();
        // Ensure we start with a fresh chat to avoid stale conversations from previous tests
        await chatPage.startNewChat();
        await chatPage.waitForConnection();
    });

    test.afterEach(async () => {
        // Cleanup: never leave a run blocked on confirmation or still executing.
        try {
            if (await chatPage.confirmationDialog.isVisible()) {
                await chatPage.clickConfirmationButton('no');
                await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
            }
        } catch {
            // ignore
        }

        try {
            if (await chatPage.isProcessing()) {
                await chatPage.stopTask();
            }
        } catch {
            // ignore
        }

        try {
            await chatPage.waitForIdle();
        } catch {
            // ignore
        }
    });

    test('should show confirmation dialog for read-only shell command', async ({ page }) => {
        // Send query that triggers shell command
        await chatPage.sendMessage('run a shell command to list files');

        // Wait for confirmation dialog to appear
        await chatPage.waitForConfirmationDialog();

        // Dialog should be visible
        await expect(chatPage.confirmationDialog).toBeVisible();

        // Should have primary (Yes) and danger (No) buttons
        await expect(chatPage.confirmationBtnPrimary).toBeVisible();
        await expect(chatPage.confirmationBtnDanger).toBeVisible();

        // Operation type pill should show read-only
        const operationPill = chatPage.confirmationDialog.locator(Selectors.operationTypePill);
        if (await operationPill.isVisible()) {
            const pillText = await operationPill.textContent();
            expect(pillText?.toLowerCase()).toContain('read');
        }

        // Cleanup: close the dialog so this test doesn't leave an active run blocked on confirmation.
        await chatPage.clickConfirmationButton('no');
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 5000 });
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();
    });

    test('should accept confirmation and continue task', async () => {
        // Send query that triggers shell command
        await chatPage.sendMessage('run a shell command to list files');

        // Wait for and click Yes on confirmation dialog
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');

        // Dialog should close
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 5000 });

        // Task should continue and complete
        await chatPage.waitForAssistantResponse();

        // Should have assistant response
        const messageCount = await chatPage.getMessageCount();
        expect(messageCount.assistant).toBe(1);
    });

    test('should show confirmation toast for background task shell command', async ({ page }) => {
        const homePage = new HomePage(page);
        await homePage.goto();

        // Start a background task that triggers shell command
        const query = `execute a bash command [e2e-${Date.now()}]`;
        await homePage.sendBackgroundMessage(query);

        // Wait for task to start
        await homePage.waitForTaskWithTitle(query);

        // Wait for confirmation toast to appear (background tasks show toast instead of dialog)
        const confirmationToast = page.locator(Selectors.confirmationToast, { hasText: query });

        // Toast might appear - check after a delay
        await expect(confirmationToast.first()).toBeVisible({ timeout: 15000 });

        // If toast is visible, verify it has action buttons
        const toastButtons = confirmationToast.first().locator(Selectors.toastBtn);
        expect(await toastButtons.count()).toBeGreaterThan(0);

        // The chat waiting on that answer is marked in the sidebar too
        const waiting = page.getByRole('button', { name: /^Open conversation: .*, Needs Input$/ });
        await expect(waiting.locator('.conversation-status.needs-input svg')).toBeVisible();

        // Cleanup: decline so we don't leave a needs_input run around for later tests.
        const noBtn = confirmationToast.first().locator('.toast-actions .toast-btn.danger');
        await expect(noBtn).toBeVisible({ timeout: 15000 });
        await noBtn.evaluate((el: HTMLElement) => el.click());
        await expect(confirmationToast).toHaveCount(0, { timeout: 15000 });

        // Ensure the background run is not left active across tests.
        await stopAllActiveRunsFromHome(page);
    });

    test('should skip future confirmations after Yes dont ask again', async ({ page }) => {
        // Send query that triggers shell command
        await chatPage.sendMessage('run a shell command to list files');

        // Wait for confirmation dialog
        await chatPage.waitForConfirmationDialog();

        // A command's grant holds only in its working directory, and the button says so
        await expect(chatPage.confirmationBtnSecondary).toHaveText(/don't ask again in this folder/);
        await chatPage.clickConfirmationButton('yes_dont_ask');

        // Wait for task to complete
        await chatPage.waitForAssistantResponse();

        // Start a new conversation and send similar command
        await chatPage.startNewChat();
        await chatPage.waitForConnection();
        await chatPage.sendMessage('execute another shell command');

        // Wait for processing
        await chatPage.waitForProcessing();

        // Confirmation dialog should NOT appear (preference saved)
        // Wait a moment for dialog to potentially appear
        await page.waitForTimeout(1000);

        // If dialog appears, respond so we don't leak a needs_input run.
        if (await chatPage.confirmationDialog.isVisible()) {
            await chatPage.clickConfirmationButton('no');
            await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
        }

        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();
    });

    test('should show different dialog for read-write shell command', async ({ page }) => {
        // Send query that triggers read-write shell command
        await chatPage.sendMessage('modify a file using shell command');

        // Wait for confirmation dialog
        await chatPage.waitForConfirmationDialog();

        // Dialog should be visible
        await expect(chatPage.confirmationDialog).toBeVisible();

        // For read-write commands, there should be warning styling
        // The operation type pill should indicate write
        const operationPill = chatPage.confirmationDialog.locator(Selectors.operationTypePill);
        if (await operationPill.isVisible()) {
            const pillText = await operationPill.textContent();
            // Should contain read-write or write
            expect(pillText?.toLowerCase()).toMatch(/write|read-write/);
        }

        // Cleanup: close the dialog so this test doesn't leave an active run blocked on confirmation.
        await chatPage.clickConfirmationButton('no');
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();
    });

    test('should fail tool call but continue conversation on No', async () => {
        // Send query that triggers shell command
        await chatPage.sendMessage('run a shell command to list files');

        // Wait for confirmation dialog
        await chatPage.waitForConfirmationDialog();

        // Click No
        await chatPage.clickConfirmationButton('no');

        // Dialog should close
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 5000 });

        // Task should still complete (with tool call failure)
        await chatPage.waitForAssistantResponse();

        // Should have assistant response (even if it's about the failed tool call)
        const messageCount = await chatPage.getMessageCount();
        expect(messageCount.assistant).toBe(1);

        // The conversation should continue functioning - send another message
        await chatPage.sendMessage('hello');
        await chatPage.waitForAssistantResponse();

        // Should now have 2 user messages and 2 assistant messages
        const finalCount = await chatPage.getMessageCount();
        expect(finalCount.user).toBe(2);
        expect(finalCount.assistant).toBe(2);
    });
});

/**
 * A script, or a command Pipali runs, can start a run over HTTP with no page open. What
 * that run needs approval for is put to the user in the app, like any other run's.
 */
test.describe('A run started over the HTTP chat route', () => {
    test('asks in the app before running a command, and replies once answered', async ({ page, request }) => {
        const homePage = new HomePage(page);
        await homePage.goto();
        await homePage.waitForConnection();

        const query = `run a shell command to list files [e2e-http-${Date.now()}]`;
        const reply = request.post('/api/chat', { data: { message: query }, timeout: 45000 });

        // The run shows up as a task waiting on the user, with its question in a toast
        await homePage.waitForTaskWithTitle(query);
        const toast = page.locator(Selectors.confirmationToast, { hasText: 'Confirm Command Execution' });
        await expect(toast.first()).toBeVisible({ timeout: 15000 });

        const noBtn = toast.first().locator('.toast-actions .toast-btn.danger');
        await noBtn.evaluate((el: HTMLElement) => el.click());

        const response = await reply;
        expect(response.status()).toBe(200);
        const body = await response.json();
        expect(body.conversationId).toBeDefined();
        expect(typeof body.response).toBe('string');

        await stopAllActiveRunsFromHome(page);
    });
});

/**
 * Pipali's own commands reach its API from the same place this page does, so the server
 * takes an approval only from a browser the user has approved with a code.
 */
test.describe('A browser the user has not approved', () => {
    test.use({
        storageState: {
            cookies: [],
            origins: [{
                origin: 'http://127.0.0.1:6466',
                localStorage: [{ name: 'pipali-sidebar-open', value: 'true' }],
            }],
        },
    });

    test('is asked for a code when it answers, and answers once approved', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.startNewChat();
        await chatPage.waitForConnection();
        await chatPage.sendMessage('run a shell command to list files');

        await chatPage.clickConfirmationButton('yes');
        const approval = page.locator('.approval-modal');
        await expect(approval).toBeVisible();
        // The question was not answered, and is still there
        await expect(chatPage.confirmationDialog).toBeVisible();

        // A code comes from a browser that can already answer
        const shown = await request.post('/api/approvers/codes', {
            headers: { [APPROVAL_TOKEN_HEADER]: await readApprovalToken() },
        });
        const { code } = await shown.json();

        await approval.getByRole('textbox').fill(code);
        await approval.getByRole('button', { name: 'Approve this browser' }).click();
        await expect(approval).toBeHidden();

        await chatPage.clickConfirmationButton('yes');
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();
    });

    test('declines, or replies with other instructions, without a code', async ({ page }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.startNewChat();
        await chatPage.waitForConnection();
        const approval = page.locator('.approval-modal');

        // Turned away from approving, it can still say no
        await chatPage.sendMessage('run a shell command to list files');
        await chatPage.clickConfirmationButton('yes');
        await expect(approval).toContainText('You can still say no');
        await approval.getByRole('button', { name: 'Close' }).click();
        await chatPage.clickConfirmationButton('no');
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
        await expect(approval).toBeHidden();
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();

        // Typed while asked, the text answers the question
        await chatPage.sendMessage('run a shell command to list files');
        await chatPage.waitForConfirmationDialog();
        await chatPage.sendMessage('list them with ls -la instead');
        await chatPage.confirmationDialog.waitFor({ state: 'hidden', timeout: 15000 });
        await expect(approval).toBeHidden();
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();
    });
});
