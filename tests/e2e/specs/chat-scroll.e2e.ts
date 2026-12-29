import { test, expect } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { Selectors } from '../helpers/selectors';
import { scriptRun } from '../helpers/scripted-run';

test.describe('Chat scrolling', () => {
    test('follows the latest trajectory step while an expanded run streams', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('thoughts-expand-level', '0'));
        await page.setViewportSize({ width: 900, height: 360 });

        const chatPage = new ChatPage(page);
        try {
            await chatPage.goto();
            await chatPage.sendMessage('live outline scroll');
            await chatPage.waitForProcessing();
            await chatPage.waitForThoughts();
            await chatPage.expandThoughts();

            await page.waitForFunction(
                (selector) => document.querySelectorAll(selector).length >= 14,
                Selectors.thoughtItem,
                { timeout: 20000 }
            );
            await expect(chatPage.stopButton).toBeVisible();

            // The newest trajectory step stays in view at the bottom of the viewport;
            // the run is not pinned to the assistant message start while streaming.
            await page.waitForFunction(
                (selectors) => {
                    const container = document.querySelector(selectors.mainContent);
                    const items = Array.from(document.querySelectorAll(selectors.thoughtItem));
                    const lastItem = items.at(-1);
                    if (!(container instanceof HTMLElement) || !(lastItem instanceof HTMLElement)) return false;

                    const containerRect = container.getBoundingClientRect();
                    const lastRect = lastItem.getBoundingClientRect();
                    return container.scrollHeight > container.clientHeight
                        && lastRect.top >= containerRect.top
                        && lastRect.bottom <= containerRect.bottom + 8;
                },
                Selectors,
                { timeout: 5000 }
            );
        } finally {
            if (await chatPage.isProcessing().catch(() => false)) {
                await chatPage.stopTask();
                await chatPage.waitForIdle();
            }
        }
    });

    test('keeps the end of a live run in view until the reader scrolls away, and once they return', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('thoughts-expand-level', '1'));
        await page.setViewportSize({ width: 900, height: 480 });
        const publish = await scriptRun(page, 'scripted-run');
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('list the project files');
        await chatPage.waitForAssistantResponse();

        /** How far the end of the run's message sits below the visible chat */
        const endBelowView = () => page.evaluate((selectors) => {
            const message = Array.from(document.querySelectorAll(selectors.assistantMessage)).at(-1)!;
            const container = document.querySelector(selectors.mainContent)!;
            return message.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom;
        }, Selectors);
        const steps = chatPage.assistantMessages.last().locator(Selectors.thoughtItem);
        let count = 0;
        const takeSteps = async (n: number) => {
            for (let i = 0; i < n; i++) {
                const id = `tc-${count++}`;
                publish('step_start', { toolCalls: [{ function_name: 'view_file', arguments: { path: `/tmp/${id}` }, tool_call_id: id }] });
                publish('step_end', { toolResults: [{ source_call_id: id, content: 'a' }] });
            }
            await expect(steps).toHaveCount(count);
        };

        publish('run_started');
        await takeSteps(10);
        await expect.poll(endBelowView).toBeLessThanOrEqual(0);

        // Scrolling down at the end is not leaving it
        await chatPage.mainContent.hover();
        await page.mouse.wheel(0, 200);
        await takeSteps(3);
        await expect.poll(endBelowView).toBeLessThanOrEqual(0);

        await page.mouse.wheel(0, -200);
        await expect.poll(endBelowView).toBeGreaterThan(100);
        await takeSteps(3);
        expect(await endBelowView()).toBeGreaterThan(200);
        await page.mouse.wheel(0, 5000);
        await expect.poll(endBelowView).toBeLessThanOrEqual(0);
        await takeSteps(3);
        await expect.poll(endBelowView).toBeLessThanOrEqual(0);

        // A step taller than the view is followed by its end, without going back to its start
        publish('reasoning_delta', { delta: 'First line.\n\nSecond line.' });
        await steps.last().locator('.thought-reasoning').click();
        await page.evaluate((selector) => {
            const container = document.querySelector(selector)!;
            const seen = window as unknown as { movedUp: boolean };
            let last = container.scrollTop;
            seen.movedUp = false;
            container.addEventListener('scroll', () => {
                if (container.scrollTop < last) seen.movedUp = true;
                last = container.scrollTop;
            });
        }, Selectors.mainContent);
        for (let i = 0; i < 40; i++) publish('reasoning_delta', { delta: `\n\nParagraph ${i}.` });
        await expect(steps.last()).toContainText('Paragraph 39.');
        await expect.poll(endBelowView).toBeLessThanOrEqual(0);
        expect(await page.evaluate(() => (window as unknown as { movedUp: boolean }).movedUp)).toBe(false);
    });

    test('frames follow-up turns as responses grow and keeps latest output reachable', async ({ page, context }) => {
        const chatPage = new ChatPage(page);
        await context.clearCookies();
        await page.setViewportSize({ width: 1200, height: 800 });

        await chatPage.goto();
        await chatPage.sendMessage('scroll behavior setup');
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();

        await page.waitForFunction(
            (selectors) => {
                const container = document.querySelector(selectors.mainContent);
                const assistant = document.querySelector(selectors.assistantMessage);
                return container instanceof HTMLElement
                    && assistant instanceof HTMLElement
                    && assistant.getBoundingClientRect().height > container.clientHeight;
            },
            Selectors,
            { timeout: 10000 }
        );

        await chatPage.mainContent.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
        });

        await chatPage.sendMessage('scroll behavior follow up');
        await expect(chatPage.userMessages).toHaveCount(2);
        await chatPage.waitForAssistantResponse();
        await chatPage.waitForIdle();

        await page.waitForFunction(
            (selectors) => {
                const container = document.querySelector(selectors.mainContent);
                const users = document.querySelectorAll(selectors.userMessage);
                const assistants = document.querySelectorAll(selectors.assistantMessage);
                if (!(container instanceof HTMLElement) || users.length < 2 || assistants.length < 1) return false;

                const containerRect = container.getBoundingClientRect();
                const lastUserRect = users[users.length - 1]!.getBoundingClientRect();
                const previousAssistantRect = assistants[0]!.getBoundingClientRect();
                const userTop = lastUserRect.top - containerRect.top;
                const previousAssistantBottom = previousAssistantRect.bottom - containerRect.top;

                return userTop >= 0 && userTop < 60 && previousAssistantBottom < 0;
            },
            Selectors,
            { timeout: 10000 }
        );

        const metrics = await page.evaluate((selectors) => {
            const container = document.querySelector(selectors.mainContent)!;
            const users = document.querySelectorAll(selectors.userMessage);
            const assistants = document.querySelectorAll(selectors.assistantMessage);
            const containerRect = container.getBoundingClientRect();
            const lastUserRect = users[users.length - 1]!.getBoundingClientRect();
            const previousAssistantRect = assistants[0]!.getBoundingClientRect();
            return {
                userTop: lastUserRect.top - containerRect.top,
                previousAssistantBottom: previousAssistantRect.bottom - containerRect.top,
            };
        }, Selectors);

        expect(metrics.userTop).toBeGreaterThanOrEqual(0);
        expect(metrics.userTop).toBeLessThan(60);
        expect(metrics.previousAssistantBottom).toBeLessThan(0);

        await chatPage.mainContent.evaluate((el) => {
            el.scrollTop = el.scrollHeight;
        });

        const bottomMetrics = await page.evaluate((selectors) => {
            const container = document.querySelector(selectors.mainContent)!;
            const assistants = document.querySelectorAll(selectors.assistantMessage);
            const containerRect = container.getBoundingClientRect();
            const lastAssistantRect = assistants[assistants.length - 1]!.getBoundingClientRect();
            return {
                bottomGap: containerRect.bottom - lastAssistantRect.bottom,
            };
        }, Selectors);

        expect(bottomMetrics.bottomGap).toBeLessThan(80);
    });
});
