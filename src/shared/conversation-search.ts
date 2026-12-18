/**
 * Conversation search queries. A query is words and "quoted phrases", each of which must
 * appear somewhere in a matching conversation, in any order. A conversation id or a link
 * to a conversation finds that conversation.
 */

export interface ConversationSearch {
    /** Lowercased words and phrases, all of which a matching conversation contains */
    terms: string[];
    /** The conversation the query names by id or link */
    conversationId?: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BARE_ID = new RegExp(`^${UUID}$`, 'i');
const CHAT_DEEP_LINK = new RegExp(`^pipali://chat/(${UUID})(?:[/?#]|$)`, 'i');

// A phrase may be left unclosed while it is being typed. macOS substitutes curly quotes.
const TOKEN = /["“”]([^"“”]*)["“”]?|(\S+)/g;

/** The conversation a pasted id, pipali://chat link or app URL names */
function referencedConversationId(query: string): string | undefined {
    if (BARE_ID.test(query)) return query.toLowerCase();

    const deepLinkId = query.match(CHAT_DEEP_LINK)?.[1];
    if (deepLinkId) return deepLinkId.toLowerCase();

    if (!/^https?:\/\//i.test(query)) return undefined;
    try {
        const urlId = new URL(query).searchParams.get('conversationId');
        return urlId && BARE_ID.test(urlId) ? urlId.toLowerCase() : undefined;
    } catch {
        return undefined;
    }
}

export function parseConversationSearch(query: string): ConversationSearch {
    const trimmed = query.trim();

    // Also find conversations that mention the referenced one, like the one that delegated to it
    const conversationId = referencedConversationId(trimmed);
    if (conversationId) return { terms: [conversationId], conversationId };

    const terms = new Set<string>();
    for (const [, phrase, word] of trimmed.matchAll(TOKEN)) {
        const term = (phrase ?? word ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
        if (term) terms.add(term);
    }
    return { terms: [...terms] };
}

export function containsTerm(text: string | null | undefined, term: string): boolean {
    return !!text && text.toLowerCase().includes(term);
}

/** Matches any of `terms`, longest first, as capture group 1, so `split` interleaves the matches */
export function termsPattern(terms: string[]): RegExp | undefined {
    if (terms.length === 0) return undefined;
    const alternatives = [...terms]
        .sort((a, b) => b.length - a.length)
        .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`(${alternatives.join('|')})`, 'gi');
}

const SNIPPET_LENGTH = 160;
const SNIPPET_LEAD = 40;

export interface TermHit {
    start: number;
    end: number;
    /** The matched text, lowercased, so repeats of one term compare equal */
    term: string;
}

/**
 * The run of `hits`, ordered by position, that names the most distinct terms within
 * `length` characters, counting each term once however often it repeats. The earliest
 * wins a tie, so a single term's run is its first hit.
 */
export function densestRun(hits: TermHit[], length = SNIPPET_LENGTH): { first: number; last: number } {
    let best = { first: 0, last: 0, distinct: 0 };
    const counts = new Map<string, number>();
    for (let first = 0, next = 0; first < hits.length; first++) {
        while (next < hits.length && (next === first || hits[next]!.end - hits[first]!.start <= length)) {
            counts.set(hits[next]!.term, (counts.get(hits[next]!.term) ?? 0) + 1);
            next++;
        }
        if (counts.size > best.distinct) best = { first, last: next - 1, distinct: counts.size };

        const term = hits[first]!.term;
        const remaining = counts.get(term)! - 1;
        if (remaining) counts.set(term, remaining); else counts.delete(term);
    }
    return best;
}

/**
 * The part of `message` showing the most distinct `terms` within one snippet's length,
 * opening a little before the first of them and cut at word boundaries.
 */
export function matchSnippet(message: string, terms: string[]): string | undefined {
    const pattern = termsPattern(terms);
    if (!pattern) return undefined;

    const text = message.replace(/\s+/g, ' ').trim();
    const hits = [...text.matchAll(pattern)].map(match => ({
        start: match.index,
        end: match.index + match[0].length,
        term: match[0].toLowerCase(),
    }));
    if (hits.length === 0) return undefined;

    const best = densestRun(hits);
    const hitStart = hits[best.first]!.start;
    const hitEnd = hits[best.last]!.end;
    let start = Math.max(0, hitStart - Math.min(SNIPPET_LEAD, Math.max(0, SNIPPET_LENGTH - (hitEnd - hitStart))));
    const end = Math.min(text.length, Math.max(start + SNIPPET_LENGTH, hitEnd));
    // A message ending early leaves room for more of what led up to the match
    start = Math.max(0, Math.min(start, end - SNIPPET_LENGTH));

    let from = start;
    if (from > 0 && text[from - 1] !== ' ') {
        const space = text.indexOf(' ', from);
        if (space !== -1 && space < hitStart) from = space + 1;
    }
    let to = end;
    if (to < text.length && text[to] !== ' ') {
        const space = text.lastIndexOf(' ', to);
        if (space >= hitEnd) to = space;
    }

    return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}
