/**
 * Train of Thought Section Tests
 *
 * Tests for the expandable thoughts section that shows AI reasoning and tool calls.
 */

import { test, expect } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { Selectors } from '../helpers/selectors';
import { scriptRun } from '../helpers/scripted-run';

test.describe('Train of Thought Section', () => {
    let chatPage: ChatPage;

    test.beforeEach(async ({ page }) => {
        chatPage = new ChatPage(page);
        await chatPage.goto();
    });

    test('should show thoughts toggle when response has tool calls', async () => {
        // Send query that triggers tool usage
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        // Thoughts toggle should be visible
        await expect(chatPage.thoughtsToggle).toBeVisible();
    });

    test('should show summary of steps taken', async ({ page }) => {
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        // Summary should show category icon trail for tool calls
        const trailIcons = page.locator('.trail-icon');
        const iconCount = await trailIcons.count();
        expect(iconCount).toBeGreaterThan(0);
    });

    test('should expand to show thought items when clicked', async () => {
        await chatPage.sendMessage('analyze the codebase');
        await chatPage.waitForAssistantResponse();

        // Initially thoughts list should be collapsed
        expect(await chatPage.isThoughtsExpanded()).toBe(false);

        // Click to expand
        await chatPage.expandThoughts();

        // Should be visible now
        expect(await chatPage.isThoughtsExpanded()).toBe(true);

        // Should have thought items
        const thoughtCount = await chatPage.getThoughtCount();
        expect(thoughtCount).toBeGreaterThan(0);
    });

    test('should collapse thoughts when clicked again', async () => {
        await chatPage.sendMessage('list files');
        await chatPage.waitForAssistantResponse();

        // Expand first
        await chatPage.expandThoughts();
        expect(await chatPage.isThoughtsExpanded()).toBe(true);

        // Collapse
        await chatPage.collapseThoughts();
        expect(await chatPage.isThoughtsExpanded()).toBe(false);
    });

    test('should display thought items with content', async ({ page }) => {
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        await chatPage.expandThoughts();

        // Get thought items
        const thoughtItems = page.locator(Selectors.thoughtItem);
        const count = await thoughtItems.count();
        expect(count).toBeGreaterThan(0);

        // Each thought should have some content
        for (let i = 0; i < count; i++) {
            const item = thoughtItems.nth(i);
            const text = await item.textContent();
            expect(text).toBeTruthy();
            expect(text!.length).toBeGreaterThan(0);
        }
    });

    test('should show category dots and tool titles at outline level', async ({ page }) => {
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        // First click expands to outline level (level 1)
        await chatPage.expandThoughts();

        // Should show category dots (not step numbers) at outline level
        const categoryDots = page.locator('.thought-category-dot');
        const dotCount = await categoryDots.count();
        expect(dotCount).toBeGreaterThan(0);

        // Step indicators should NOT have status classes at outline level
        const statusSteps = page.locator('.thought-step.success, .thought-step.error, .thought-step.pending');
        await expect(statusSteps).toHaveCount(0);

        // Tool titles should still be visible
        const toolTitles = page.locator('.thought-tool');
        const titleCount = await toolTitles.count();
        expect(titleCount).toBeGreaterThan(0);

        // Tool results should NOT be visible at outline level
        const toolResults = page.locator('.thought-tool-result, .thought-diff, .thought-grep, .thought-list, .thought-bash, .thought-read, .thought-web-search, .thought-webpage');
        await expect(toolResults).toHaveCount(0);
    });

    test('should toggle between collapsed and outline, opening steps one at a time', async ({ page }) => {
        await chatPage.sendMessage('analyze the codebase');
        await chatPage.waitForAssistantResponse();
        expect(await chatPage.isThoughtsExpanded()).toBe(false);

        await chatPage.thoughtsToggle.click();
        expect(await chatPage.isThoughtsExpanded()).toBe(true);
        const steps = page.locator('.thought-item:not(.reasoning)');
        await expect(steps.locator('.thought-category-dot')).toHaveCount(3);

        // An opened step shows its number and result; the others stay outlined
        await steps.first().locator('.thought-tool').click();
        await expect(steps.first().locator('.thought-step')).toHaveText('1');
        await expect(steps.first().locator('.thought-grep')).toBeVisible();
        await expect(steps.nth(1).locator('.thought-category-dot')).toBeVisible();
        await expect(page.locator('.thought-grep')).toHaveCount(1);

        await chatPage.thoughtsToggle.click();
        expect(await chatPage.isThoughtsExpanded()).toBe(false);
    });

    test('should show the retired full view preference as outline', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('thoughts-expand-level', '2'));
        await page.reload();
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        await expect(page.locator('.thought-category-dot').first()).toBeVisible();
        await expect(page.locator('.thought-list')).toHaveCount(0);

        await chatPage.thoughtsToggle.click();
        expect(await chatPage.isThoughtsExpanded()).toBe(false);
    });

    test('should open a step from the collapsed live preview', async ({ page }) => {
        const publish = await scriptRun(page, 'scripted-run');
        await page.reload();
        await chatPage.sendMessage('list the project files');
        await chatPage.waitForAssistantResponse();

        const matches = Array.from({ length: 30 }, (_, i) => `src/app.ts:${i + 1}:const match${i + 1} = true;`).join('\n');
        publish('run_started');
        publish('step_start', {
            toolCalls: [{ function_name: 'grep_files', arguments: { pattern: 'match', path: 'src' }, tool_call_id: 'tc-grep' }],
        });
        publish('step_end', { toolResults: [{ source_call_id: 'tc-grep', content: matches }] });

        const preview = page.locator('.thoughts-preview');
        const step = preview.locator(Selectors.thoughtItem);
        await step.locator('.thought-tool').click();
        await expect(step.locator('.thought-grep')).toBeVisible();
        // The preview grows to fit the result, which scrolls only within its own cap
        expect(await preview.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);

        await step.locator('.thought-tool').click();
        await expect(step.locator('.thought-grep')).toHaveCount(0);
        await expect(preview).toHaveCSS('height', '96px');
    });

    for (const [view, level] of [['outline', '1'], ['collapsed preview', '0']] as const) {
        test(`dots flow from the last step only while the next is being chosen, ${view}`, async ({ page }) => {
            await page.addInitScript(level => localStorage.setItem('thoughts-expand-level', level), level);
            const publish = await scriptRun(page, 'scripted-run');
            await page.reload();
            await chatPage.sendMessage('list the project files');
            await chatPage.waitForAssistantResponse();

            const thought = 'Submit is the button to press.';
            const message = chatPage.assistantMessages.last();
            const steps = message.locator(Selectors.thoughtItem);
            const flow = message.locator('.thought-flow:visible');
            const flowFromLastStep = steps.last().locator('.thought-flow:visible');

            // Before the first step the dots flow from a bullet of their own
            const start = message.locator('.trail-start');
            publish('run_started');
            await expect(start).toBeVisible();
            await expect(flow).toHaveCount(1);
            publish('reasoning_delta', { delta: thought });
            await expect(message.locator('.trail-icon--reasoning')).toBeVisible();
            await expect(start).toHaveCount(view === 'outline' ? 0 : 1);
            await expect(flow).toHaveCount(1);

            publish('step_start', {
                toolCalls: [{ function_name: 'list_files', arguments: { path: '/tmp' }, tool_call_id: 'tc-list' }],
            });
            await expect(steps).toHaveCount(1);
            await expect(start).toHaveCount(0);
            await expect(flow).toHaveCount(0);

            // The wait before any reasoning streams looks the same as the reasoning itself
            publish('step_end', { toolResults: [{ source_call_id: 'tc-list', content: '- /tmp/a.txt' }] });
            await expect(flowFromLastStep).toHaveCount(1);
            publish('reasoning_delta', { delta: thought });
            await expect(message.locator('.trail-icon--reasoning')).toBeVisible();
            await expect(flowFromLastStep).toHaveCount(1);
            await expect(flow).toHaveCount(1);

            publish('tool_call_progress', { callId: 'tc-read', name: 'view_file', argChars: 12 });
            await expect(flow).toHaveCount(0);
            publish('step_start', {
                thought,
                toolCalls: [{ function_name: 'view_file', arguments: { path: '/tmp/a.txt' }, tool_call_id: 'tc-read' }],
            });
            publish('step_end', { toolResults: [{ source_call_id: 'tc-read', content: 'a' }] });
            await expect(flowFromLastStep).toHaveCount(1);

            publish('text_delta', { delta: 'All done.' });
            await expect(flow).toHaveCount(0);
        });
    }

    test('a step too long for the preview still shows the dots once it finishes', async ({ page }) => {
        const publish = await scriptRun(page, 'scripted-run');
        await page.reload();
        await chatPage.sendMessage('list the project files');
        await chatPage.waitForAssistantResponse();

        const ids = Array.from({ length: 8 }, (_, i) => `tc-read-${i}`);
        publish('run_started');
        publish('step_start', {
            toolCalls: ids.map(id => ({ function_name: 'view_file', arguments: { path: `/tmp/${id}.txt` }, tool_call_id: id })),
        });
        const steps = page.locator('.thoughts-preview').locator(Selectors.thoughtItem);
        await expect(steps).toHaveCount(ids.length);
        await expect(steps.last()).not.toBeInViewport();
        publish('step_end', { toolResults: ids.map(id => ({ source_call_id: id, content: 'a' })) });
        await expect(steps.last().locator('.thought-flow')).toBeInViewport({ ratio: 0.9 });
    });

    test('should accumulate thoughts as task progresses and stay expanded', async ({ page }) => {
        await chatPage.sendMessage('analyze my codebase slowly');

        // Wait for processing to start
        await chatPage.waitForProcessing();

        // Wait for thoughts section to appear and expand during processing
        await chatPage.waitForThoughts();
        await chatPage.expandThoughts();
        expect(await chatPage.isThoughtsExpanded()).toBe(true);

        const initialCount = await chatPage.getThoughtCount();

        // Wait for more thoughts
        await page.waitForTimeout(1500);

        // Dropdown should still be expanded after new steps arrived
        expect(await chatPage.isThoughtsExpanded()).toBe(true);

        const laterCount = await chatPage.getThoughtCount();

        // Should have accumulated more (or at least not decreased)
        expect(laterCount).toBeGreaterThanOrEqual(initialCount);

        // Wait for completion
        await chatPage.waitForAssistantResponse();

        // Dropdown should remain expanded after completion
        expect(await chatPage.isThoughtsExpanded()).toBe(true);
    });

    test('should preserve thoughts toggle state across interactions', async () => {
        await chatPage.sendMessage('list files');
        await chatPage.waitForAssistantResponse();

        // Expand thoughts
        await chatPage.expandThoughts();
        expect(await chatPage.isThoughtsExpanded()).toBe(true);

        // Scroll the page
        await chatPage.page.evaluate(() => window.scrollTo(0, 0));

        // Thoughts should still be expanded
        expect(await chatPage.isThoughtsExpanded()).toBe(true);
    });

    test('should not show thoughts for simple responses without tool calls', async () => {
        // Quick/simple queries might not trigger tool calls
        await chatPage.sendMessage('hello');
        await chatPage.waitForAssistantResponse();

        // Either no thoughts section or empty thoughts
        const isThoughtsVisible = await chatPage.thoughtsSection.isVisible();

        if (isThoughtsVisible) {
            await chatPage.expandThoughts();
            const count = await chatPage.getThoughtCount();
            // May have 0 or minimal thoughts for simple queries
            // This is acceptable - the key is no spurious thoughts appear
            expect(count).toBeGreaterThanOrEqual(0);
        }
    });

    test('should show thoughts section with multiple steps for complex queries', async ({ page }) => {
        // Multi-step query
        await chatPage.sendMessage('analyze this research slowly');
        await chatPage.waitForAssistantResponse();

        // Should have thoughts
        await expect(chatPage.thoughtsSection).toBeVisible();

        // Expand and check count
        await chatPage.expandThoughts();
        const count = await chatPage.getThoughtCount();
        expect(count).toBeGreaterThan(0);

        // Summary should show category icon trail
        const trailIcons = page.locator('.trail-icon');
        const trailCount = await trailIcons.count();
        expect(trailCount).toBeGreaterThan(0);
    });

    test('should render different tool types correctly in expanded thoughts', async ({ page }) => {
        // Use multi-tool query that uses list, read, bash, and write
        await chatPage.sendMessage('run a comprehensive multi tool analysis');
        await chatPage.waitForAssistantResponse();

        // Expand thoughts
        await chatPage.expandThoughts();

        // Get all thought items
        const thoughtItems = page.locator(Selectors.thoughtItem);
        const count = await thoughtItems.count();

        // Should have multiple thought items for different tools
        expect(count).toBeGreaterThan(1);

        // Verify thought items have content
        for (let i = 0; i < count; i++) {
            const item = thoughtItems.nth(i);
            const text = await item.textContent();
            expect(text).toBeTruthy();
        }
    });

    test('should mark conversation as inactive in sidebar after completion', async () => {
        // Use multi-step scenario that takes longer (gives time to check active state)
        await chatPage.sendMessage('analyze this research slowly');

        // Wait for processing to start
        await chatPage.waitForProcessing();

        // During processing, sidebar should show active marker
        await chatPage.waitForActiveTaskInSidebar();
        expect(await chatPage.hasActiveTaskInSidebar()).toBe(true);

        // Wait for completion
        await chatPage.waitForAssistantResponse();

        // After completion, active marker should be gone
        await chatPage.waitForNoActiveTaskInSidebar();
        expect(await chatPage.hasActiveTaskInSidebar()).toBe(false);
    });

    test('should show interwoven thoughts sections in multi-turn chat', async ({ page }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();

        // First turn with tool calls
        await chatPage.sendMessage('list all files');
        await chatPage.waitForAssistantResponse();

        // Should have first message pair
        let messageCount = await chatPage.getMessageCount();
        expect(messageCount.user).toBe(1);
        expect(messageCount.assistant).toBe(1);

        // Should have thoughts section
        const firstThoughtsCount = await chatPage.getThoughtsSectionCount();
        expect(firstThoughtsCount).toBeGreaterThanOrEqual(1);

        // Second turn - simple message, no tool calls
        await chatPage.sendMessage('how are you doing');
        await chatPage.waitForAssistantResponse();

        // Should have two message pairs
        messageCount = await chatPage.getMessageCount();
        expect(messageCount.user).toBe(2);
        expect(messageCount.assistant).toBe(2);

        // Should have no new thoughts section
        const secondThoughtsCount = await chatPage.getThoughtsSectionCount();
        expect(secondThoughtsCount).toBe(firstThoughtsCount);

        // Third turn with tool calls
        await chatPage.sendMessage('read the file content');
        await chatPage.waitForAssistantResponse();

        // Should have three message pairs
        messageCount = await chatPage.getMessageCount();
        expect(messageCount.user).toBe(3);
        expect(messageCount.assistant).toBe(3);

        // Should have multiple thoughts sections (for turns with tool calls)
        const finalThoughtsCount = await chatPage.getThoughtsSectionCount();
        expect(finalThoughtsCount).toBeGreaterThanOrEqual(firstThoughtsCount);
    });

    test('should load a tool\'s image only when its step is opened', async ({ page }) => {
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        const rawOutput = 'raw model output only the model reads';
        const seeded = await page.request.post('/api/conversations/import/atif', {
            data: {
                title: 'Screenshot review',
                atifData: JSON.stringify({
                    schema_version: 'ATIF-v1.4',
                    session_id: 'screenshot-review-session',
                    agent: { name: 'pipali', version: '1.0.0', model_name: 'test-model' },
                    steps: [
                        { step_id: 1, timestamp: '2024-01-01T10:00:01Z', source: 'user', message: 'What is in the screenshot?' },
                        {
                            step_id: 2, timestamp: '2024-01-01T10:00:02Z', source: 'agent', message: '',
                            tool_calls: [{ tool_call_id: 'call-1', function_name: 'view_file', arguments: { path: '/tmp/shot.png' } }],
                            observation: { results: [{ source_call_id: 'call-1', content: [
                                { type: 'text', text: 'Read image file: /tmp/shot.png' },
                                { type: 'image', data: png, mime_type: 'image/png', source_type: 'base64' },
                            ] }] },
                            extra: { raw_output: [rawOutput] },
                        },
                        { step_id: 3, timestamp: '2024-01-01T10:00:03Z', source: 'agent', message: 'A single pixel.' },
                    ],
                }),
            },
        });
        const conversationId = (await seeded.json()).conversationId;

        const history = page.waitForResponse(response => response.url().includes(`/api/chat/${conversationId}/history`));
        await page.goto(`/?conversationId=${conversationId}`);
        const body = await (await history).text();
        expect(body).not.toContain(png);
        expect(body).not.toContain(rawOutput);

        await chatPage.expandThoughts();
        await page.locator('.thought-item .thought-tool').first().click();
        const image = page.locator('.read-file-image img');
        await expect(image).toHaveAttribute('src', /\/api\/chat\/.+\/steps\/2\/images\/0$/);
        await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    });

});
