/**
 * Background Command Tests
 *
 * A shell command marked run_in_background outlives the tool call that started it.
 * The turn ends immediately, the command's output goes to a log file, and the
 * conversation is told when it exits - the same inbox delegated tasks report through.
 */

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { Selectors } from '../helpers/selectors';
import { stopAllActiveConversations, stopAllActiveRunsFromHome } from '../helpers/cleanup';
import { carriesUpdate, requestsFor, type RequestRecord } from '../helpers/mock-requests';

type SystemStep = { source: string; message?: string; extra?: { kind?: string }; tool_calls?: { tool_call_id: string }[] };

async function historyOf(request: APIRequestContext, conversationId: string): Promise<SystemStep[]> {
    const res = await request.get(`/api/chat/${conversationId}/history`);
    return (await res.json() as { history: SystemStep[] }).history;
}

async function backgroundUpdates(request: APIRequestContext, conversationId: string): Promise<SystemStep[]> {
    return (await historyOf(request, conversationId))
        .filter(s => s.source === 'system' && s.extra?.kind === 'background_command_update');
}

/** Run ids in the order they first appear, so an extra one means an extra run. */
function runsIn(records: RequestRecord[]): string[] {
    return [...new Set(records.map(record => record.runId!))];
}

test.describe('Background commands', () => {
    test.afterEach(async ({ page, request }) => {
        await stopAllActiveConversations(page, request);
        await stopAllActiveRunsFromHome(page);
    });

    test('the turn ends before the command does, then its exit is reported', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('run something in the background');

        const conversationId = await chatPage.waitForConversationId();

        // Backgrounding does not skip approval - confirmation happens before the spawn.
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');

        // The turn does not block on a command that takes seconds.
        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('running in the background', { timeout: 15000 });
        await expect.poll(
            () => chatPage.isProcessing(),
            { timeout: 15000, message: 'expected the turn to end while the command runs' },
        ).toBe(false);

        // The command reports itself when it exits, without the user asking.
        await expect.poll(
            async () => (await backgroundUpdates(request, conversationId)).length,
            { timeout: 30000, message: 'expected the command to report its exit' },
        ).toBeGreaterThan(0);

        const [update] = await backgroundUpdates(request, conversationId);
        expect(update!.message).toContain('[Background command finished]');
        // Output written after the tool call returned still reaches the conversation.
        expect(update!.message).toContain('done-in-background');
    });

    test('stopping a command it started does not make it answer twice', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('start and stop something in the background');

        const conversationId = await chatPage.waitForConversationId();
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');

        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('stopped it again', { timeout: 20000 });
        await expect.poll(
            () => chatPage.isProcessing(),
            { timeout: 20000, message: 'expected the turn to end' },
        ).toBe(false);

        const responsesAfterAnswering = await chatPage.getMessageCount();

        // The kill produces an exit event of its own. Reporting it would wake the
        // conversation to announce a stop it had just carried out itself.
        await page.waitForTimeout(6000);
        expect(await chatPage.isProcessing()).toBe(false);
        expect(await chatPage.getMessageCount()).toEqual(responsesAfterAnswering);
        expect(await backgroundUpdates(request, conversationId)).toHaveLength(0);
    });

    test('a command finishing mid-turn is picked up by the turn in flight', async ({ page, request }) => {
        const prompt = 'report the background command while working';
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage(prompt);

        const conversationId = await chatPage.waitForConversationId();
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');

        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('while I was still working', { timeout: 30000 });
        await expect.poll(
            () => chatPage.isProcessing(),
            { timeout: 20000, message: 'expected the turn to end' },
        ).toBe(false);

        // The update reached the model within the run that was already going, rather
        // than sitting unread until a run of its own.
        const records = await requestsFor(prompt);
        expect(runsIn(records)).toHaveLength(1);
        expect(carriesUpdate(records, 'mid-run-marker')).toBe(true);

        // Saved where the model first read it, not where it arrived, so the next run
        // replays the conversation in the order this one sent it.
        const steps = await historyOf(request, conversationId);
        const callIndex = (id: string) => steps.findIndex(step => step.tool_calls?.some(call => call.tool_call_id === id));
        const updateIndex = steps.findIndex(step => step.extra?.kind === 'background_command_update');
        expect(updateIndex).toBe(callIndex('tc-bg-mid-run-list-1') + 1);
        expect(updateIndex).toBeLessThan(callIndex('tc-bg-mid-run-list-2'));

        // So nothing wakes the conversation afterwards to report it a second time.
        await page.waitForTimeout(6000);
        expect(await chatPage.isProcessing()).toBe(false);
        expect(runsIn(await requestsFor(prompt))).toHaveLength(1);
    });

    test('a command finishing mid-answer wakes a turn that ends on the update', async ({ page, request }) => {
        const prompt = 'report the background command after answering';
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage(prompt);

        const conversationId = await chatPage.waitForConversationId();
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');

        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('I will report back', { timeout: 30000 });

        // The update landed after the last iteration that could have picked it up, so the
        // conversation is woken - and answers, rather than being refused for resuming on
        // its own last message.
        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('finished while I was answering', { timeout: 40000 });

        const records = await requestsFor(prompt);
        const runs = runsIn(records);
        expect(runs).toHaveLength(2);
        // The woken turn is answering the update, so that is what its request ends on.
        const woken = records.filter(record => record.runId === runs[1]);
        expect(woken[0]!.tail.role).toBe('system');
        expect(woken[0]!.tail.text).toContain('late-marker');

        // The run answered past the update and buried it, so waking it moved the update
        // back out: after the answer that buried it, before the turn woken to report it.
        const steps = await historyOf(request, conversationId);
        const indexOf = (text: string) => steps.findIndex(step => step.message?.includes(text));
        expect(steps.filter(step => step.extra?.kind === 'background_command_update')).toHaveLength(1);
        expect(indexOf('[Background command finished]')).toBeGreaterThan(indexOf('Started it, I will report back'));
        expect(indexOf('[Background command finished]')).toBeLessThan(indexOf('finished while I was answering'));

        // Moved, not re-asked: waking the conversation invents no user message.
        expect(steps.filter(step => step.source === 'user')).toHaveLength(1);

        // Coming back rebuilds the chat from history, where the woken turn opens on the
        // update. It still answers apart from the turn before, which keeps its own steps.
        await chatPage.gotoConversation(conversationId);
        const answers = page.locator(Selectors.assistantMessage);
        await expect(answers).toHaveCount(2);
        await expect(answers.nth(0)).toContainText('Started it, I will report back');
        await expect(answers.nth(0).locator(Selectors.thoughtsSection)).toHaveCount(1);
        await expect(answers.nth(1)).toContainText('finished while I was answering');
        await expect(answers.nth(1).locator(Selectors.thoughtsSection)).toHaveCount(0);
    });
});

type BackgroundWork = { commands: { pid: number }[]; tasks: { conversationId: string }[] };

async function backgroundWorkOf(request: APIRequestContext, conversationId: string): Promise<BackgroundWork> {
    return await (await request.get(`/api/conversations/${conversationId}/background`)).json() as BackgroundWork;
}

async function stoppedNotes(request: APIRequestContext, conversationId: string): Promise<string[]> {
    return (await historyOf(request, conversationId))
        .filter(s => s.extra?.kind === 'background_stopped')
        .map(s => s.message!);
}

/**
 * A conversation's background work outlives its turns, so it is shown while the chat is
 * idle and can be stopped one piece at a time. The conversation is told, but not woken.
 */
test.describe('Background work indicator', () => {
    const started: string[] = [];

    test.afterEach(async ({ page, request }) => {
        // Deleting a conversation ends the commands it started
        for (const conversationId of started.splice(0)) await request.delete(`/api/conversations/${conversationId}`);
        await stopAllActiveConversations(page, request);
        await stopAllActiveRunsFromHome(page);
    });

    async function startLongJob(chatPage: ChatPage, page: Page): Promise<string> {
        await chatPage.goto();
        await chatPage.sendMessage('start a long background job');
        const conversationId = await chatPage.waitForConversationId();
        started.push(conversationId);
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');
        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('long job is running', { timeout: 15000 });
        await expect.poll(() => chatPage.isProcessing(), { timeout: 15000 }).toBe(false);
        return conversationId;
    }

    test('a hard stop leaves a command running until it is stopped from the indicator', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        const conversationId = await startLongJob(chatPage, page);
        const indicator = page.locator(Selectors.backgroundWorkButton);

        // Shown on an idle chat, with nothing to prompt a look
        await expect(indicator).toBeVisible({ timeout: 10000 });

        // The command is older than the turn that gets stopped
        await chatPage.sendMessage('run a pausable analysis');
        await chatPage.waitForProcessing();
        await chatPage.waitForThoughts();
        await chatPage.stopTask();
        await expect(indicator).toBeVisible();
        expect((await backgroundWorkOf(request, conversationId)).commands).toHaveLength(1);

        await indicator.click();
        const row = page.locator(Selectors.backgroundWorkRow);
        await expect(row).toContainText('Start the long job');
        await expect(row).not.toContainText('long-job-started');
        await row.getByRole('button', { name: 'Start the long job' }).click();
        await expect(page.locator(Selectors.backgroundWorkCommand)).toHaveText('echo long-job-started; sleep 120');
        const answers = await chatPage.getMessageCount();
        await row.getByRole('button', { name: 'Stop' }).click();

        await expect(indicator).toBeHidden();
        expect((await backgroundWorkOf(request, conversationId)).commands).toHaveLength(0);
        expect(await stoppedNotes(request, conversationId)).toEqual([expect.stringContaining('[Background command stopped by the user]')]);

        // Told on the next turn, not woken for it, and a stop it asked for is not news
        await page.waitForTimeout(4000);
        expect(await chatPage.isProcessing()).toBe(false);
        expect(await chatPage.getMessageCount()).toEqual(answers);
        expect(await backgroundUpdates(request, conversationId)).toHaveLength(0);

        // Work started later shows up as a closed chip, not a popover left open from before
        await chatPage.sendMessage('start a long background job');
        await chatPage.waitForConfirmationDialog();
        await chatPage.clickConfirmationButton('yes');
        await expect(indicator).toBeVisible({ timeout: 15000 });
        await expect(page.locator(Selectors.backgroundWorkRow)).toBeHidden();
    });

    test('deleting a conversation stops its commands', async ({ page, request }) => {
        const conversationId = await startLongJob(new ChatPage(page), page);
        expect((await backgroundWorkOf(request, conversationId)).commands).toHaveLength(1);

        await request.delete(`/api/conversations/${conversationId}`);

        await expect.poll(
            async () => (await backgroundWorkOf(request, conversationId)).commands,
            { timeout: 10000, message: 'expected the command to be stopped with its conversation' },
        ).toHaveLength(0);
    });

    test('a delegated chat is listed while its parent is idle, and can be opened or stopped', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('delegate a long task');
        const parentId = await chatPage.waitForConversationId();
        started.push(parentId);
        await expect(page.locator(Selectors.assistantMessage).last())
            .toContainText('task is under way', { timeout: 15000 });
        await expect.poll(() => chatPage.isProcessing(), { timeout: 15000 }).toBe(false);

        const indicator = page.locator(Selectors.backgroundWorkButton);
        await expect(indicator).toBeVisible({ timeout: 10000 });
        await indicator.click();
        const row = page.locator(Selectors.backgroundWorkRow);
        await expect(row).toContainText('Long delegated task');
        const [{ conversationId: childId }] = (await backgroundWorkOf(request, parentId)).tasks as [{ conversationId: string }];

        await row.getByRole('button', { name: 'Open chat' }).click();
        expect(await chatPage.waitForConversationId()).toBe(childId);

        await chatPage.gotoConversation(parentId);
        await indicator.click();
        const answers = await chatPage.getMessageCount();
        await row.getByRole('button', { name: 'Stop' }).click();

        await expect(indicator).toBeHidden();
        expect((await backgroundWorkOf(request, parentId)).tasks).toHaveLength(0);
        expect(await stoppedNotes(request, parentId)).toEqual([expect.stringContaining('[Delegated task stopped by the user]')]);

        // The task's own report that it did not finish would wake the parent to relay a stop it asked for
        await page.waitForTimeout(4000);
        expect(await chatPage.isProcessing()).toBe(false);
        expect(await chatPage.getMessageCount()).toEqual(answers);
        expect((await historyOf(request, parentId)).filter(s => s.extra?.kind === 'delegated_task_update')).toHaveLength(0);
    });
});
