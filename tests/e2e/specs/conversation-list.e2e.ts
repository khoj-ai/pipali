/**
 * Conversation List Tests
 *
 * The sidebar's list and its search, read straight from the endpoint that serves them.
 * Each conversation contributes one preview and one search hit, both looked up per
 * conversation rather than by reading every step of every conversation. A search finds
 * every word of the query anywhere in a conversation, or the conversation a pasted id or
 * link names.
 */

import { test, expect, type Page } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';

interface ListedConversation {
    id: string;
    title: string;
    preview: string;
    isActive: boolean;
    isAutomation: boolean;
    isPinned: boolean;
    matchSnippet?: string;
}

async function listConversations(page: Page, q?: string): Promise<ListedConversation[]> {
    const response = await page.request.get(`/api/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).conversations;
}

/** Hold a conversation the mock answers immediately, and return its id. */
async function haveConversation(page: Page, message: string): Promise<string> {
    const chatPage = new ChatPage(page);
    await chatPage.goto();
    await say(page, message);

    const conversationId = await page.evaluate(() => new URL(window.location.href).searchParams.get('conversationId'));
    expect(conversationId).toBeTruthy();
    return conversationId!;
}

/** Seed a conversation where the user and agent take turns saying `messages`, and return its id. */
async function seedConversation(page: Page, title: string, messages: string[]): Promise<string> {
    const response = await page.request.post('/api/conversations/import/atif', {
        data: {
            title,
            atifData: JSON.stringify({
                schema_version: 'ATIF-v1.4',
                session_id: `search-${crypto.randomUUID()}`,
                agent: { name: 'pipali', version: '1.0.0', model_name: 'test-model' },
                steps: messages.map((message, i) => ({
                    step_id: i + 1,
                    timestamp: '2024-01-01T10:00:00Z',
                    source: i % 2 ? 'agent' : 'user',
                    message,
                })),
            }),
        },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).conversationId;
}

/** Say something more in the conversation already open. */
async function say(page: Page, message: string): Promise<void> {
    const chatPage = new ChatPage(page);
    await chatPage.inputTextarea.fill(message);
    await chatPage.sendButton.click();
    await chatPage.waitForAssistantResponse();
}

test.describe('Conversation List', () => {
    test('lists a conversation with the first thing the user said as its preview', async ({ page }) => {
        const message = 'quick question about the harbour survey';
        const conversationId = await haveConversation(page, message);

        const conversations = await listConversations(page);
        const listed = conversations.find(c => c.id === conversationId);

        expect(listed).toBeDefined();
        expect(listed!.preview).toBe(message);
        expect(listed!.title).toBeTruthy();
        expect(listed!.isAutomation).toBe(false);
        expect(listed!.isPinned).toBe(false);
        // Newest first, and this one was just spoken to.
        expect(conversations[0]!.id).toBe(conversationId);
    });

    test('search finds a conversation by what was said in it, with a snippet', async ({ page }) => {
        const needle = `zephyranthes${Date.now()}`;
        // Said after the opening message, so the hit is a step the preview never covers.
        const conversationId = await haveConversation(page, 'quick note on the greenhouse');
        await say(page, `quick follow up about ${needle} in the cold frame`);
        await haveConversation(page, 'quick unrelated errand');

        const found = await listConversations(page, needle);

        expect(found.map(c => c.id)).toEqual([conversationId]);
        expect(found[0]!.matchSnippet).toContain(needle);
    });

    test('search finds the assistant side of a conversation too', async ({ page }) => {
        // The mock answers anything "quick" with this, so it is only in agent steps.
        const conversationId = await haveConversation(page, 'quick check on the mooring lines');

        const found = await listConversations(page, 'Quick response completed');

        expect(found.map(c => c.id)).toContain(conversationId);
    });

    test('a match in the title alone needs no snippet', async ({ page }) => {
        const conversationId = await haveConversation(page, 'quick look at the tide tables');
        const [listed] = await listConversations(page);
        const titleWord = listed!.title.split(' ').find(word => word.length > 4);
        expect(titleWord).toBeTruthy();

        const found = await listConversations(page, titleWord!);
        const hit = found.find(c => c.id === conversationId);

        expect(hit).toBeDefined();
        expect(hit!.matchSnippet).toBeUndefined();
    });

    test('search that matches nothing comes back empty', async ({ page }) => {
        await haveConversation(page, 'quick word about the ferry');

        expect(await listConversations(page, `nothing-matches-${Date.now()}`)).toEqual([]);
    });

    test('finds every word wherever it was said, a quoted phrase only as written', async ({ page }) => {
        const n = Date.now();
        const [alder, birch] = [`alder${n}`, `birch${n}`];
        const conversationId = await seedConversation(page, 'Garden plans', [
            `planting ${alder} by the fence`, 'Sounds good.', `then ${birch} near the pond`,
        ]);

        const found = await listConversations(page, `${birch.toUpperCase()} ${alder}`);
        expect(found.map(c => c.id)).toEqual([conversationId]);
        expect(found[0]!.matchSnippet).toBe(`planting ${alder} by the fence`);

        expect(await listConversations(page, `"${alder} ${birch}"`)).toEqual([]);
        expect(await listConversations(page, `${alder} missing${Date.now()}`)).toEqual([]);
    });

    test('ranks every word in the title, then the title and one message, then words spread apart', async ({ page }) => {
        const n = Date.now();
        const [alder, birch] = [`alder${n}`, `birch${n}`];
        const titled = await seedConversation(page, `Plan for ${birch} and ${alder}`, ['hi', 'Hello.']);
        const titleAndMessage = await seedConversation(page, `Plan for ${alder}`, [
            `the ${alder} plan`, 'Noted.', `and the ${birch} too`,
        ]);
        const oneMessage = await seedConversation(page, 'Garden', ['hi', `Plant ${alder} beside the ${birch}.`]);
        const spread = await seedConversation(page, 'Garden', [`about ${alder}`, 'Sure.', `and ${birch}`]);

        const found = await listConversations(page, `${alder} ${birch}`);

        // Seeded oldest first, so only the ranking puts `titled` ahead; newest leads within a rank
        expect(found.map(c => c.id)).toEqual([titled, oneMessage, titleAndMessage, spread]);
        expect(found[0]!.matchSnippet).toBeUndefined();
        expect(found[1]!.matchSnippet).toBe(`Plant ${alder} beside the ${birch}.`);
        // The snippet shows the word the title does not
        expect(found[2]!.matchSnippet).toBe(`and the ${birch} too`);
    });

    test('an untitled chat ranks and picks its snippet by the title it shows, its opening message', async ({ page }) => {
        const n = Date.now();
        const [alder, hawthorn] = [`alder${n}`, `hawthorn${n}`];
        const opensWithBoth = await haveConversation(page, `quick note on ${alder} and ${hawthorn}`);
        const saysBothLater = await haveConversation(page, 'quick unrelated opener');
        await say(page, `quick follow up on ${alder} and ${hawthorn}`);
        const opensWithOne = await haveConversation(page, `quick note on ${alder}`);
        await say(page, `quick follow up on ${hawthorn}`);

        const found = await listConversations(page, `${alder} ${hawthorn}`);

        // Newest first would put the chat opening with both words last
        expect(found.map(c => c.id)).toEqual([opensWithBoth, opensWithOne, saysBothLater]);
        expect(found[0]!.title).toBe(`quick note on ${alder} and ${hawthorn}`);
        expect(found[0]!.matchSnippet).toBeUndefined();
        // The snippet shows the word its title lacks, from the message that has it
        expect(found[1]!.matchSnippet).toBe(`quick follow up on ${hawthorn}`);
        expect(found[2]!.matchSnippet).toBe(`quick follow up on ${alder} and ${hawthorn}`);
    });

    test('a deleted message no longer finds its chat', async ({ page }) => {
        const needle = `rowan${Date.now()}`;
        const conversationId = await seedConversation(page, 'Orchard', ['hi', 'Hello.', `a word on ${needle}`, 'Noted.']);
        expect((await listConversations(page, needle)).map(c => c.id)).toEqual([conversationId]);

        const response = await page.request.delete(`/api/conversations/${conversationId}/messages/3?role=user`);
        expect(response.ok()).toBe(true);

        expect(await listConversations(page, needle)).toEqual([]);
    });

    test('a conversation id or link finds that conversation, then those that mention it', async ({ page }) => {
        const target = await seedConversation(page, 'Survey results', ['hi', 'Hello.']);
        const mentioning = await seedConversation(page, 'Follow up', ['hi', `Continued in pipali://chat/${target}.`]);
        await seedConversation(page, 'Unrelated', ['hi', 'Hello.']);

        for (const query of [target, `pipali://chat/${target}`]) {
            const found = await listConversations(page, query);
            expect(found.map(c => c.id)).toEqual([target, mentioning]);
            expect(found[0]!.matchSnippet).toBeUndefined();
            expect(found[1]!.matchSnippet).toContain(target);
        }
    });

    test('pasting a chat link into the chats search opens that conversation', async ({ page }) => {
        const chatPage = new ChatPage(page);
        const target = await seedConversation(page, 'Linked survey', ['hi', 'Answering from the linked conversation.']);
        await seedConversation(page, 'Another chat', ['hi', 'Hello.']);
        await chatPage.goto();

        await page.keyboard.press('ControlOrMeta+o');
        await page.locator('.chat-modal-search input').fill(`pipali://chat/${target}`);
        await expect(page.locator('.chat-modal-list .conversation-item')).toHaveCount(1);
        await page.keyboard.press('Enter');

        await expect(page).toHaveURL(new RegExp(`conversationId=${target}`));
        await expect(page.locator('.message-content:has-text("Answering from the linked conversation.")')).toBeVisible();
    });

    test('a result highlights where its words were said', async ({ page }) => {
        const chatPage = new ChatPage(page);
        const n = Date.now();
        const [alder, hawthorn] = [`alder${n}`, `hawthorn${n}`];
        await seedConversation(page, 'Garden', ['hi', `Plant ${alder} beside the ${hawthorn}.`]);
        await chatPage.goto();

        await page.keyboard.press('ControlOrMeta+o');
        await page.locator('.chat-modal-search input').fill(`${hawthorn} ${alder}`);
        const snippet = page.locator('.chat-modal-list .conversation-match-snippet');
        await expect(snippet.locator('mark')).toHaveText([alder, hawthorn]);
    });

    test('a task finishing leaves the chats search where it is being typed', async ({ page }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('analyze the harbour data');
        await chatPage.waitForProcessing();

        await page.keyboard.press('ControlOrMeta+o');
        const search = page.locator('.chat-modal-search input');
        await search.pressSequentially('harb');
        await chatPage.waitForIdle();
        await page.keyboard.type('our');

        await expect(search).toBeFocused();
        await expect(search).toHaveValue('harbour');
        await expect(chatPage.inputTextarea).toHaveValue('');
    });

    test('the keyboard opens a chat from its row, and its actions from the actions button', async ({ page }) => {
        const target = await seedConversation(page, 'Keyboard target', ['hi', 'Hello from the keyboard target.']);
        await new ChatPage(page).goto();
        const row = page.locator('.conversations-list .conversation-item', { hasText: 'Keyboard target' });

        await row.locator('.menu-btn').focus();
        await page.keyboard.press('Enter');
        await expect(row.locator('.conversation-menu')).toBeVisible();
        expect(new URL(page.url()).searchParams.get('conversationId')).not.toBe(target);

        await row.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.message-content', { hasText: 'Hello from the keyboard target.' })).toBeVisible();
        await expect(row.locator('.conversation-menu')).toBeHidden();
    });
});
