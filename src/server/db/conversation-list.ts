import { sql, type SQL } from 'drizzle-orm';
import { db } from '.';
import { Conversation } from './schema';
import { containsTerm, matchSnippet, type ConversationSearch } from '../../shared/conversation-search';

/** How much of a chat's opening message stands in for the title it does not have */
const PREVIEW_LENGTH = 100;

export interface ConversationListRow {
    id: string;
    title: string | null;
    created_at: Date;
    updated_at: Date;
    chat_model_id: number | null;
    automation_id: string | null;
    parent_conversation_id: string | null;
    is_pinned: boolean;
    preview: string | null;
    /** The title the list shows: the stored one, else the opening message's preview */
    shown_title: string;
    reasoning: string | null;
    match_message?: string | null;
}

type DriverRow = Omit<ConversationListRow, 'created_at' | 'updated_at'> & { created_at: string; updated_at: string };

// A raw query skips the columns' mapping, so its timestamps arrive as bare UTC wall time
const asDate = (timestamp: string) => Conversation.updatedAt.mapFromDriverValue(timestamp) as Date;

const likePattern = (term: string) => `%${term.replace(/[\\%_]/g, '\\$&')}%`;

/** The listed columns of each conversation `where` holds, with its preview and shown title */
function listColumns(where: SQL, joins: SQL = sql``) {
    return sql`
        SELECT
            c.id, c.title, c.created_at, c.updated_at, c.chat_model_id, c.automation_id,
            c.parent_conversation_id, c.is_pinned,
            left(preview.message_preview, ${PREVIEW_LENGTH}) AS preview,
            coalesce(nullif(c.title, ''), left(preview.message_preview, ${PREVIEW_LENGTH}), '') AS shown_title
        FROM conversation c
        ${joins}
        LEFT JOIN LATERAL (
            SELECT s.message_preview
            FROM conversation_step s
            WHERE s.conversation_id = c.id
              AND s.source = 'user'
              AND NOT coalesce(s.step->'extra' ? 'is_compaction', false)
            ORDER BY s.step_id ASC
            LIMIT 1
        ) preview ON true
        WHERE ${where}`;
}

const reasoningLookup = sql`
    LEFT JOIN LATERAL (
        SELECT s.step->>'reasoning_content' AS reasoning
        FROM conversation_step s
        WHERE s.conversation_id = l.id
          AND s.source = 'agent'
          AND s.step->>'reasoning_content' <> ''
        ORDER BY s.step_id DESC
        LIMIT 1
    ) reasoning ON true`;

/**
 * One row per conversation, with the preview and reasoning line the sidebar shows, newest
 * first or ranked by `search`. The preview and reasoning are each a single step, found through
 * the primary key on (conversation_id, step_id) rather than by reading the conversation's steps.
 */
export function conversationListQuery(userId: number, search?: ConversationSearch): SQL {
    if (!search) {
        return sql`
            WITH l AS (${listColumns(sql`c.user_id = ${userId}`)})
            SELECT l.*, reasoning.reasoning
            FROM l ${reasoningLookup}
            ORDER BY l.updated_at DESC`;
    }

    const patterns = search.terms.map(likePattern);
    const each = (part: (pattern: string, index: number) => SQL, joiner: string) =>
        sql.join(patterns.map(part), sql.raw(joiner));
    const inShownTitle = (pattern: string) => sql`(l.shown_title ILIKE ${pattern})`;
    const titleScore = sql`(${each(p => sql`${inShownTitle(p)}::int`, ' + ')})`;
    const referenced = search.conversationId && sql`(l.id = ${search.conversationId})`;

    // One pass over the searchable text finds which terms each message holds. The rest reads
    // those flags, and goes back to the text only for each result's snippet message.
    return sql`
        WITH hits AS MATERIALIZED (
            SELECT conversation_id, step_id,
                ${each((p, i) => sql`folded LIKE lower(${p}) AS ${sql.raw(`h${i}`)}`, ', ')}
            FROM conversation_search
        ),
        found AS (
            SELECT conversation_id, ${each((_, i) => sql.raw(`bool_or(h${i}) AS f${i}`), ', ')}
            FROM hits
            WHERE ${each((_, i) => sql.raw(`h${i}`), ' OR ')}
            GROUP BY conversation_id
        ),
        l AS (${listColumns(
            sql`c.user_id = ${userId}
                AND (${search.conversationId ? sql`c.id = ${search.conversationId} OR` : sql``}
                     (${each((p, i) => sql`(coalesce(${sql.raw(`f.f${i}`)}, false) OR coalesce(c.title, '') ILIKE ${p})`, ' AND ')}))`,
            sql`LEFT JOIN found f ON f.conversation_id = c.id`,
        )}),
        -- The message that best explains the match beyond what the shown title does
        best AS (
            SELECT DISTINCT ON (h.conversation_id) h.conversation_id, h.step_id, score
            FROM hits h
            JOIN l ON l.id = h.conversation_id
            CROSS JOIN LATERAL (
                SELECT ${each((p, i) => sql`(${sql.raw(`h.h${i}`)} AND NOT ${inShownTitle(p)})::int`, ' + ')} AS score
            ) scored
            WHERE score > 0
            ORDER BY h.conversation_id, score DESC, h.step_id ASC
        )
        SELECT l.*, reasoning.reasoning, m.message AS match_message
        FROM l
        LEFT JOIN best b ON b.conversation_id = l.id
        LEFT JOIN conversation_search m ON m.conversation_id = b.conversation_id AND m.step_id = b.step_id
        ${reasoningLookup}
        -- The named conversation, then every term in the shown title, then the title and one
        -- message between them, then terms spread across the conversation
        ORDER BY
            ${referenced ? sql`${referenced} DESC,` : sql``}
            ${titleScore} = ${patterns.length} DESC,
            ${titleScore} + coalesce(b.score, 0) = ${patterns.length} DESC,
            l.updated_at DESC`;
}

// Searches run one at a time, and one whose request was abandoned while it waited never
// starts. A query cannot be stopped once it runs, so this keeps a burst of keystrokes from
// queueing scans in front of every other database call.
let searchLane: Promise<unknown> = Promise.resolve();

/** Run `search` once every search before it has finished, unless `signal` aborts first */
export function runInSearchLane<T>(search: () => Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
    const turn = searchLane
        // A query holds the thread while it runs, so the aborts of requests that queued behind
        // it are still waiting as events. Let them land before deciding.
        .then(() => new Promise(resolve => setTimeout(resolve, 0)))
        .then(() => signal?.aborted ? undefined : search());
    searchLane = turn.catch(() => undefined);
    return turn;
}

/** The listed conversations, or none when `signal` aborted before the search ran */
export async function listConversationRows(userId: number, search?: ConversationSearch, signal?: AbortSignal): Promise<ConversationListRow[] | undefined> {
    const run = async () => {
        const { rows } = await db.execute<DriverRow>(conversationListQuery(userId, search));
        return rows.map(row => ({ ...row, created_at: asDate(row.created_at), updated_at: asDate(row.updated_at) }));
    };
    return search ? runInSearchLane(run, signal) : run();
}

/** The title, preview and match snippet a row shows */
export function shownConversation(row: ConversationListRow, search?: ConversationSearch) {
    // A term in the title is already visible, so the snippet shows the rest
    const unseenTerms = search?.terms.filter(term => !containsTerm(row.shown_title, term)) ?? [];
    const matchSnippetText = row.match_message && unseenTerms.length > 0
        ? matchSnippet(row.match_message, unseenTerms)
        : undefined;
    return {
        title: row.shown_title || 'New conversation',
        preview: row.preview ?? '',
        ...(matchSnippetText !== undefined && { matchSnippet: matchSnippetText }),
    };
}
