/**
 * Values the server and the client must agree on.
 *
 * Anything one side writes and the other reads back belongs here, declared as the
 * writer and the reader together. Kept apart, a change to one leaves the other
 * quietly parsing a format nobody produces any more.
 */

/** Carries the settings token on requests that change what the sandbox allows. */
export const SETTINGS_TOKEN_HEADER = 'X-Pipali-Settings-Token';

/**
 * Carries what lets a client approve what Pipali asks to do: the settings token, or the
 * token issued to a browser the user approved.
 */
export const APPROVAL_TOKEN_HEADER = 'X-Pipali-Approval-Token';

/** The answers a confirmation offers for an operation Pipali asks to run */
export const CONFIRMATION_OPTIONS = {
    YES: 'yes',
    YES_DONT_ASK: 'yes_dont_ask',
    NO: 'no',
    /** Alternative instructions, which decline the operation */
    GUIDANCE: 'guidance',
} as const;

/**
 * Whether an answer lets the operation asked about go ahead. Only a client holding the
 * approval credential may give one. Any other answer leaves Pipali doing no more than a
 * chat message could ask of it.
 */
export function approvesOperation(optionId: string): boolean {
    return optionId === CONFIRMATION_OPTIONS.YES || optionId === CONFIRMATION_OPTIONS.YES_DONT_ASK;
}

/** The link Pipali prints for a server run without the desktop app carries its code here. */
export const APPROVAL_CODE_PARAM = 'approve';

/**
 * Where a browser leaves its approval token for its service worker, which answers from a
 * notification with no page open. sw.js is served as written, so it spells these out itself.
 */
export const APPROVAL_CACHE_NAME = 'pipali-approval';
export const APPROVAL_CACHE_KEY = '/approval-token';

/** Pipali's persistent memory directory, relative to the user's home directory. */
export const PIPALI_MEMORY_RELATIVE_DIR = '.pipali/memory';

/** Leads every task summary, and is how a delegate step finds the task it started */
export function formatConversationHeader(conversationId: string): string {
    return `Conversation: ${conversationId}`;
}

export const CONVERSATION_HEADER =
    /^Conversation: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/im;

/**
 * Kinds of `system` step reporting long-running work back to the conversation that
 * started it. One arriving between turns wakes the conversation into a turn of its own.
 */
export const PARENT_INBOX_KINDS = ['delegated_task_update', 'background_command_update'] as const;
export type ParentInboxKind = typeof PARENT_INBOX_KINDS[number];

/**
 * A `system` step noting that background work stopped and that a turn now would not help:
 * the user stopped it, or the account can't pay for more. It reaches the model on its next
 * turn but starts none, and the chat has nothing to show for it.
 */
export const BACKGROUND_STOPPED_KIND = 'background_stopped';

/**
 * Policy categories a model's refusal can name, whichever provider declined. The chat has
 * a message for each; a refusal with no category, or one not listed, gets a general one.
 */
export const REFUSAL_CATEGORIES = [
    'cyber',
    'bio',
    'frontier_llm',
    'reasoning_extraction',
    'general_harms',
    'recitation',
    'sensitive_personal_info',
] as const;
export type RefusalCategory = typeof REFUSAL_CATEGORIES[number];

export interface RefusalInfo {
    category?: RefusalCategory;
    /** The provider's own words, in whatever language it wrote them */
    explanation?: string;
}

/**
 * A run records one agent step without tool calls, its answer, last. That ends a reply
 * even with no user message after it, as when background work reporting in wakes the
 * conversation. The chat groups steps into replies by it, and deleting one removes the
 * same steps.
 */
export function isAgentAnswer(step: { source: string; tool_calls?: unknown[] } | undefined): boolean {
    return step?.source === 'agent' && !step.tool_calls?.length;
}

/** The platform model that picks a model for each new conversation */
export const PLATFORM_AUTO_MODEL = 'pipali:auto';

export type PlatformModelTier = 'flagship' | 'balanced' | 'lite';

/** Model tier aliases resolved by the platform */
export const PLATFORM_TIER_MODELS = {
    flagship: 'pipali:flagship',
    balanced: 'pipali:balanced',
    lite: 'pipali:lite',
} as const satisfies Record<PlatformModelTier, string>;

/**
 * How much of a routine's earlier runs its next run is given. Every mode keeps the
 * whole conversation on screen; only what the model is sent differs.
 * - all: every earlier run
 * - summarized: one rolling summary of older runs, plus the latest `historyRuns` runs whole
 * - fresh: none of them
 */
export const ROUTINE_HISTORY_MODES = ['all', 'summarized', 'fresh'] as const;
export type RoutineHistoryMode = typeof ROUTINE_HISTORY_MODES[number];
export const DEFAULT_ROUTINE_HISTORY_RUNS = 3;
export const MAX_ROUTINE_HISTORY_RUNS = 20;

/** Lines view_file reads from a text file when the call sets no limit */
export const DEFAULT_VIEW_FILE_LINES = 50;

/**
 * Chrome tools that run JavaScript in the user's browser. Each takes a `justification`
 * that the server withholds from Chrome and the client shows in place of the script.
 */
export const CHROME_SCRIPT_TOOLS: ReadonlySet<string> = new Set([
    'chrome-browser__evaluate_script',
    'chrome-browser__evaluate_script_file',
]);

/** The signed-in organization's billing, as the app's billing settings show it */
export interface BillingSummary {
    balanceCents: number;
    /** The card top-ups and auto top-ups charge. Null until one is added on the platform */
    card: { brand: string; last4: string } | null;
    /** Free credits adding a card unlocks, while on offer */
    cardBonusUsd: number | null;
    /** Spent since the billing period began */
    periodSpentCents: number;
    spendLimits: {
        /** Requests stop past this. Null for no limit */
        hardCents: number | null;
        /** Admins are emailed past this */
        warningCents: number | null;
    };
    autoTopup: {
        enabled: boolean;
        thresholdCents: number | null;
        amountCents: number | null;
        /** Why the last automatic charge failed, until it is turned on again */
        failureReason: string | null;
    };
}

/** What topping up with the saved card did */
export type TopUpResult =
    | { status: 'paid' }
    /** The card's bank asks the cardholder to confirm, which only the platform's page can do */
    | { status: 'needs_confirmation' };

/** An address the user added for Pipali to email, other than the one they signed in with */
export interface EmailRecipient {
    id: string;
    email: string;
    status: 'pending' | 'allowed' | 'stopped';
    /** Whether Pipali emails it without asking the user each time */
    autoApprove: boolean;
}

/** What a new Pipali platform account gets for free, as the platform offers it now */
export interface NewAccountOffer {
    starterCreditsUsd: number;
    /** More free credits, unlocked by adding a card */
    cardBonusUsd: number;
    /** How long the free credits last. Null when they never expire */
    expiryDays: number | null;
}
