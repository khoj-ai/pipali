// Minimal types for research director

import type { Responses } from 'openai/resources/responses/responses';
import type { ATIFMetrics, ATIFObservationResult, ATIFToolCall } from "../conversation/atif/atif.types";
import type { ConfirmationContext } from "../confirmation";
import type { McpCatalog } from "../actor/search_tools";
import type { User } from "../../db/schema";
import type { BillingErrorDetails } from "../../http/billing-errors";

export interface ToolCall {
    name: string;
    args: Record<string, any>;
    id: string;
}

export interface ToolResult {
    toolCall: ATIFToolCall;
    result: string | Array<{ type: string; [key: string]: any }>;
}

export interface ResearchIteration {
    toolCalls: ATIFToolCall[];
    toolResults?: ATIFObservationResult[];
    warning?: string;
    thought?: string;
    message?: string;
    /** Token usage metrics from the LLM API call for this iteration */
    metrics?: ATIFMetrics;
    /** Raw LLM response. Store in trajectory for multi-turn passthrough */
    raw?: Responses.ResponseOutputItem[];
    /** The model `raw` came from */
    rawModel?: string;
    /** Pending confirmation request that needs user response */
    pendingConfirmation?: {
        requestId: string;
        toolCallId: string;
    };
    /** True when yielding tool calls before execution (no results yet) */
    isToolCallStart?: boolean;
    /** System prompt used for this research session (only set on first iteration) */
    systemPrompt?: string;
    /** Step ID from ATIF trajectory (set after persistence to DB) */
    stepId?: number;
    /** Compaction summary if context was compacted by platform */
    compactionSummary?: string;
    /** System message the platform put after the conversation for this response */
    systemNotice?: string;
    /** Why this response is the last the platform allows, see ResponseWithThought.billingError */
    billingError?: BillingErrorDetails;
}

/**
 * Accumulator for aggregating LLM usage metrics from tool executions
 */
export interface MetricsAccumulator {
    prompt_tokens: number;
    completion_tokens: number;
    cached_tokens: number;
    cache_write_tokens: number;
    cost_usd: number;
}

/**
 * Context passed to tool execution for confirmation support
 */
export interface ToolExecutionContext {
    /** Confirmation context for requesting user approval */
    confirmation?: ConfirmationContext;
    /** Accumulator for LLM usage metrics from tool executions */
    metricsAccumulator?: MetricsAccumulator;
    /** Conversation ID for tools that need to reference the current conversation */
    conversationId?: string;
    /** Unique ID of current research run */
    runId?: string;
    /** Tracks one-time reminders shown during this research run (persists across iterations) */
    shownReminders?: Set<string>;
    /** External tools this conversation knows, for search_tools to search */
    mcpCatalog?: McpCatalog;
    /** Owner of this run, for tools that create or read other conversations */
    user?: typeof User.$inferSelect;
    /** Concrete model backing this run, used to derive delegated model policy */
    chatModelId?: number;
    /** Aborted when the run is stopped, so long-waiting tools can release and clean up */
    abortSignal?: AbortSignal;
}
