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
import { readRenders, resetRenders, trackRenders } from '../helpers/react-renders';

interface ListedConversation {
    id: string;
    title: string;
    preview: string;
    isActive: boolean;
    isAutomation: boolean;
    isPinned: boolean;
    parentConversationId: string | null;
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

    test('See all opens every chat grouped by day, from the list or the rail, and the arrow keys keep to the listed order', async ({ page }) => {
        for (let i = 0; i < 6; i++) await haveConversation(page, `quick errand number ${i}`);
        const dialog = page.getByRole('dialog', { name: 'All Chats' });

        // The rail hides the list, so its See all is an icon there
        await page.locator('.sidebar-collapse-btn').click();
        await page.getByRole('button', { name: 'See all', exact: true }).click();
        await expect(dialog.getByPlaceholder('Search chats')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await page.locator('.sidebar-collapse-btn').click();

        const seeAll = page.locator('.all-chats-btn');
        await expect(seeAll).toHaveText('See all');
        await seeAll.click();
        await expect(dialog.getByRole('group', { name: 'Today' })).toBeVisible();

        const [, second] = (await listConversations(page)).filter(c => !c.parentConversationId);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');

        await expect(dialog).toBeHidden();
        await expect.poll(() => new URL(page.url()).searchParams.get('conversationId')).toBe(second!.id);
    });
});

test.describe('All Chats beyond the rows it first renders', () => {
    test.beforeEach(async ({ page }) => {
        await trackRenders(page);
        for (let i = 0; i < 60; i++) await seedConversation(page, `Long list chat ${i}`, ['hi', 'Hello.']);
        await new ChatPage(page).goto();
        await page.waitForLoadState('networkidle');
        await page.keyboard.press('ControlOrMeta+o');
    });

    test('scrolling and the arrow keys reach every chat, in the listed order', async ({ page }) => {
        const list = page.locator('.chat-modal-list');
        const rows = list.locator('.conversation-item');
        const titles = (await listConversations(page)).filter(c => !c.parentConversationId).map(c => `Open conversation: ${c.title}`);

        for (let i = 0; i < 55; i++) await page.keyboard.press('ArrowDown');
        const selected = list.locator('.conversation-item.keyboard-selected');
        await expect(selected).toHaveAttribute('aria-label', titles[55]!);
        await expect(selected).toBeInViewport();

        await expect(async () => {
            await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
            expect(await rows.count()).toBe(titles.length);
        }).toPass();
        expect(await rows.evaluateAll(els => els.map(el => el.getAttribute('aria-label')))).toEqual(titles);
    });

    test('hovering or arrowing redraws only the rows the selection moves between', async ({ page }) => {
        const rows = page.locator('.chat-modal-list .conversation-item');
        await rows.nth(1).hover();

        await resetRenders(page);
        await rows.nth(2).hover();
        await expect(rows.nth(2)).toHaveClass(/keyboard-selected/);
        expect((await readRenders(page)).counts.ConversationItem).toBe(2);

        await resetRenders(page);
        await page.keyboard.press('ArrowDown');
        await expect(rows.nth(3)).toHaveClass(/keyboard-selected/);
        expect((await readRenders(page)).counts.ConversationItem).toBe(2);
    });
});

test.describe('Sidebar away from UTC', () => {
    test.use({ timezoneId: 'America/Los_Angeles' });

    test('a chat\'s age counts from when it was last active, whatever the browser\'s timezone', async ({ page }) => {
        await seedConversation(page, 'Harbour budget', ['hi', 'Hello.']);
        await page.clock.setFixedTime(Date.now() + 3 * 60 * 60_000);
        await page.goto('/');

        const row = page.locator('aside.sidebar .conversation-item', { hasText: 'Harbour budget' });
        await expect(row.locator('.conversation-status')).toHaveText('3h');
    });
});

test.describe('Sidebar on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: { cookies: [], origins: [] } });

    test('the drawer closes once a chat, a search result or a new chat is chosen in it', async ({ page }) => {
        await seedConversation(page, 'Ferry times', ['hi', 'Hello from the ferry times.']);
        // Enough newer chats that the list ends in See all
        for (let i = 0; i < 4; i++) await seedConversation(page, `Errand ${i}`, ['hi', 'Hello.']);
        await seedConversation(page, 'Tide tables', ['hi', 'Hello from the tide tables.']);
        await page.goto('/');
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
        const drawer = page.locator('aside.sidebar');
        const openDrawer = async () => {
            await page.locator('.header .sidebar-toggle').tap();
            await expect(drawer).toHaveClass(/\bopen\b/);
        };

        await openDrawer();
        await drawer.locator('.conversation-item', { hasText: 'Tide tables' }).tap();
        await expect(drawer).not.toHaveClass(/\bopen\b/);
        await expect(page.locator('.message-content', { hasText: 'Hello from the tide tables.' })).toBeVisible();

        await openDrawer();
        await drawer.locator('.all-chats-btn').tap();
        await page.locator('.chat-modal-search input').fill('ferry');
        await page.locator('.chat-modal-list .conversation-item', { hasText: 'Ferry times' }).tap();
        await expect(drawer).not.toHaveClass(/\bopen\b/);
        await expect(page.locator('.message-content', { hasText: 'Hello from the ferry times.' })).toBeVisible();

        await openDrawer();
        await drawer.getByRole('button', { name: 'Chat', exact: true }).tap();
        await expect(drawer).not.toHaveClass(/\bopen\b/);
        await expect(page.locator('.message-content')).toHaveCount(0);
    });
});

/** The active find match's text, and whether every scroller around it shows it */
function activeFindMatch(page: Page) {
    return page.evaluate(() => {
        const [range] = [...(CSS.highlights.get('page-find-active') ?? [])] as Range[];
        if (!range) return null;
        const rect = range.getBoundingClientRect();
        let visible = rect.width > 0;
        for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(el);
            if (!/auto|scroll|hidden/.test(overflowX + overflowY)) continue;
            const box = el.getBoundingClientRect();
            visible &&= rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && rect.left >= box.left - 1 && rect.right <= box.right + 1;
        }
        return { text: range.toString(), visible };
    });
}

/** Search the chats dialog and open the result titled `title`. */
async function openSearchResult(page: Page, query: string, title: string) {
    await page.keyboard.press('ControlOrMeta+o');
    await page.locator('.chat-modal-search input').fill(query);
    const result = page.locator('.chat-modal-list .conversation-item', { hasText: title });
    await result.click();
}

/** Turns long enough that the conversation opens scrolled away from its first messages */
const longTurns = (topic: string) => Array.from({ length: 16 }, (_, i) =>
    i % 2 ? `On ${topic}, ${'some lengthy detail. '.repeat(40)}` : `more on ${topic}`);

test.describe('Find from search', () => {
    test('opening a result carries the whole search into find and lands where its words meet', async ({ page }) => {
        const n = Date.now();
        const [alder, hawthorn] = [`alder${n}`, `hawthorn${n}`];
        await seedConversation(page, 'Garden', [
            `Is ${alder} hardy?`, 'Yes.', ...longTurns('soil'), `Plant ${alder} beside the ${hawthorn}.`, 'Done.', ...longTurns('water'),
        ]);
        await new ChatPage(page).goto();

        await openSearchResult(page, `${hawthorn} ${alder}`, 'Garden');

        await expect(page.locator('.find-input')).toHaveValue(`${hawthorn} ${alder}`);
        // Every word is a match; the one that opens their meeting is active
        await expect(page.locator('.find-count')).toHaveText('2 of 3');
        await expect.poll(() => activeFindMatch(page)).toEqual({ text: alder, visible: true });
    });

    test('each search opened replaces the find and lands again, even in the open conversation', async ({ page }) => {
        const n = Date.now();
        const [rowan, elm] = [`rowan${n}`, `elm${n}`];
        await seedConversation(page, 'Orchard', [`a ${rowan} question`, 'Sure.', ...longTurns('pruning')]);
        await seedConversation(page, 'Hedges', [`a ${rowan} hedge`, 'Sure.', ...longTurns('fencing'), `then ${elm}`, 'Sure.', ...longTurns('mulch')]);
        await new ChatPage(page).goto();

        await openSearchResult(page, rowan, 'Orchard');
        await expect.poll(() => activeFindMatch(page)).toEqual({ text: rowan, visible: true });

        await openSearchResult(page, rowan, 'Hedges');
        await expect(page.locator('.message-content', { hasText: `a ${rowan} hedge` })).toBeVisible();
        await expect.poll(() => activeFindMatch(page)).toEqual({ text: rowan, visible: true });

        await openSearchResult(page, elm, 'Hedges');
        await expect(page.locator('.find-input')).toHaveValue(elm);
        await expect.poll(() => activeFindMatch(page)).toEqual({ text: elm, visible: true });
    });

    test('reaches a match in a code block wider than the zoomed page', async ({ page }) => {
        const n = Date.now();
        const call = `pine${n}()`;
        await seedConversation(page, 'Snippets', [
            'show code', 'Sure.', ...longTurns('setup'), 'the long line?', `Here:\n\n\`\`\`\n${'x = 1; '.repeat(80)}${call}\n\`\`\`\n`, ...longTurns('teardown'),
        ]);
        await new ChatPage(page).goto();
        for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+=');

        await openSearchResult(page, `pine${n}`, 'Snippets');

        await expect.poll(() => activeFindMatch(page)).toEqual({ text: `pine${n}`, visible: true });
    });

    test('a title match opens without find, closing one a search left open', async ({ page }) => {
        const n = Date.now();
        await seedConversation(page, 'Orchard', ['hi', `a word on yew${n}`]);
        await seedConversation(page, `Quince notes ${n}`, ['hi', 'Hello.']);
        await new ChatPage(page).goto();

        await openSearchResult(page, `yew${n}`, 'Orchard');
        await expect(page.locator('.find-in-page-bar')).toBeVisible();

        await openSearchResult(page, `quince notes ${n}`, `Quince notes ${n}`);
        await expect(page.locator('.message-content', { hasText: 'Hello.' })).toBeVisible();
        await expect(page.locator('.find-in-page-bar')).toBeHidden();
    });

    test('Escape closes find from anywhere and returns to the composer before it stops a task', async ({ page }) => {
        const chatPage = new ChatPage(page);
        await chatPage.goto();
        await chatPage.sendMessage('run a pausable analysis');
        await chatPage.waitForProcessing();

        await page.keyboard.press('ControlOrMeta+f');
        await page.locator('.find-input').fill('analysis');
        // Focus leaves the bar; Cmd/Ctrl+F brings it back with the query selected
        await page.locator('.message-content').first().click();
        await page.keyboard.press('ControlOrMeta+f');
        await expect(page.locator('.find-input')).toBeFocused();
        await expect(page.locator('.find-input')).toHaveValue('analysis');

        await page.locator('.message-content').first().click();
        await page.keyboard.press('Escape');
        await expect(page.locator('.find-in-page-bar')).toBeHidden();
        await expect(chatPage.inputTextarea).toBeFocused();
        expect(await chatPage.isProcessing()).toBe(true);

        await page.keyboard.press('Escape');
        await expect(chatPage.inputTextarea).toHaveAttribute('placeholder', /stopped/i);
    });
});
