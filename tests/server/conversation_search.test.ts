import { describe, expect, test } from 'bun:test';
import { matchSnippet, parseConversationSearch } from '../../src/shared/conversation-search';
import { runInSearchLane } from '../../src/server/db/conversation-list';

const ID = '9093ca2b-7f9d-43e0-998f-49dfbd7b6038';

describe('parseConversationSearch', () => {
    test('splits words, keeps quoted phrases whole and drops repeats', () => {
        expect(parseConversationSearch('  Harbour  "cold   FRAME" budget harbour ')).toEqual({
            terms: ['harbour', 'cold frame', 'budget'],
        });
    });

    test('reads a phrase still being typed, and the curly quotes macOS substitutes', () => {
        expect(parseConversationSearch('tide "harbour sur').terms).toEqual(['tide', 'harbour sur']);
        expect(parseConversationSearch('“tide tables” ferry').terms).toEqual(['tide tables', 'ferry']);
    });

    test('names a conversation by its id, deep link or app URL', () => {
        for (const query of [
            ID.toUpperCase(),
            `pipali://chat/${ID}`,
            ` pipali://chat/${ID}/ `,
            `http://localhost:6464/?conversationId=${ID}`,
        ]) {
            expect(parseConversationSearch(query)).toEqual({ terms: [ID], conversationId: ID });
        }
    });

    test('an id among other words is just another word', () => {
        expect(parseConversationSearch(`see ${ID}`)).toEqual({ terms: ['see', ID] });
        expect(parseConversationSearch(`pipali://chat/${ID}x`).conversationId).toBeUndefined();
    });
});

describe('matchSnippet', () => {
    const filler = (words: number) => Array.from({ length: words }, (_, i) => `word${i}`).join(' ');

    test('shows the stretch where the most distinct terms meet, cut at word boundaries', () => {
        // A lone "budget" early, then "budget" and "harbour" together much later
        const message = `budget ${filler(60)} the harbour\nbudget is ${filler(60)}`;

        const snippet = matchSnippet(message, ['harbour', 'budget'])!;

        expect(snippet).toContain('harbour budget is');
        expect(snippet.startsWith('…word')).toBe(true);
        expect(snippet.endsWith('…')).toBe(true);
        expect(snippet.length).toBeLessThanOrEqual(162);
    });

    test('a short message is shown whole', () => {
        expect(matchSnippet('Ask about the Harbour budget', ['harbour'])).toBe('Ask about the Harbour budget');
    });

    test('a match near the end fills the snippet with what led up to it', () => {
        const snippet = matchSnippet(`${filler(60)} harbour`, ['harbour'])!;

        expect(snippet.endsWith('harbour')).toBe(true);
        expect(snippet.length).toBeGreaterThan(120);
    });

    test('nothing to show when no term appears', () => {
        expect(matchSnippet('Ask about the ferry', ['harbour'])).toBeUndefined();
    });
});

describe('runInSearchLane', () => {
    test('runs one search at a time, skipping one abandoned while it waited', async () => {
        const started: string[] = [];
        let finishFirst!: () => void;
        const firstRunning = Promise.withResolvers<void>();
        const first = runInSearchLane(() => new Promise<string>(resolve => {
            started.push('first');
            finishFirst = () => resolve('first');
            firstRunning.resolve();
        }));
        const abandoned = new AbortController();
        const second = runInSearchLane(async () => { started.push('second'); return 'second'; }, abandoned.signal);
        const third = runInSearchLane(async () => { started.push('third'); return 'third'; });

        await firstRunning.promise;
        expect(started).toEqual(['first']);
        // A request's abort is an event still waiting when the query ahead of it finishes
        setTimeout(() => abandoned.abort(), 0);
        finishFirst();

        expect(await Promise.all([first, second, third])).toEqual(['first', undefined, 'third']);
        expect(started).toEqual(['first', 'third']);
    });

    test('a failed search leaves the lane open', async () => {
        const failed = runInSearchLane(async () => { throw new Error('query failed'); });
        const next = runInSearchLane(async () => 'next');

        await expect(failed).rejects.toThrow('query failed');
        expect(await next).toBe('next');
    });
});
