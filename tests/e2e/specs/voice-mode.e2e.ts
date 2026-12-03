/**
 * Voice Mode Tests
 *
 * Pipali is told when the user turns voice mode on or off, as a system step it
 * reads on its next turn. Telling it never starts a turn of its own.
 */

import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { requestsFor } from '../helpers/mock-requests';

type Step = { source: string; extra?: { kind?: string; enabled?: boolean } };

async function voiceModeSteps(request: APIRequestContext, conversationId: string): Promise<boolean[]> {
    const res = await request.get(`/api/chat/${conversationId}/history`);
    return ((await res.json()) as { history: Step[] }).history
        .filter(step => step.source === 'system' && step.extra?.kind === 'voice_mode')
        .map(step => step.extra!.enabled!);
}

function voiceUpdates(systemUpdates: string[]): string[] {
    return systemUpdates.filter(update => update.startsWith('Voice mode'));
}

async function enableVoice(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'Enable voice mode' }).click();
}

async function disableVoice(page: Page): Promise<void> {
    await page.locator('.voice-mode-trigger').click();
    await page.getByRole('menuitemradio', { name: /^Off/ }).click();
}

test.describe('Voice mode', () => {
    test('reaches the next turn without starting one', async ({ page, request }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();

        // A conversation started in voice mode knows from its first turn
        await enableVoice(page);
        await chatPage.sendMessage('voice mode first turn');
        await chatPage.waitForAssistantResponse();
        const conversationId = await chatPage.waitForConversationId();

        // Turning it off is recorded at once, but waits for the next turn
        await disableVoice(page);
        await expect.poll(() => voiceModeSteps(request, conversationId)).toEqual([true, false]);

        await chatPage.sendMessage('voice mode second turn');
        await chatPage.waitForAssistantResponse();

        // A turn woken by the change would have answered the first message again
        for (const firstTurn of await requestsFor('voice mode first turn')) {
            expect(voiceUpdates(firstTurn.systemUpdates)).toEqual([
                expect.stringContaining('Voice mode enabled'),
            ]);
        }
        const [secondTurn] = await requestsFor('voice mode second turn');
        expect(voiceUpdates(secondTurn!.systemUpdates)).toEqual([
            expect.stringContaining('Voice mode enabled'),
            'Voice mode disabled.',
        ]);
        // The second message said voice mode is off too, which was no news
        expect(await voiceModeSteps(request, conversationId)).toEqual([true, false]);
    });

    test('is not told to a background task, which voice does not follow', async ({ page }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();

        await enableVoice(page);
        await chatPage.sendBackgroundMessage('voice mode background task');

        await expect.poll(async () => (await requestsFor('voice mode background task')).length).toBeGreaterThan(0);
        const [backgroundTurn] = await requestsFor('voice mode background task');
        expect(voiceUpdates(backgroundTurn!.systemUpdates)).toEqual([]);
    });
});
