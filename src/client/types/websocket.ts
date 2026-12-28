// WebSocket protocol types (run-based model)

import type { ConfirmationRequest } from './confirmation';
import type { RefusalInfo } from '../../shared';

export type BillingErrorCode = 'insufficient_credits' | 'spend_limit_reached';

export interface BillingError {
    code: BillingErrorCode;
    message: string;
    credits_balance_cents?: number;
    current_period_spent_cents?: number;
    spend_hard_limit_cents?: number;
    /** Free credits the account unlocks by adding a card */
    card_bonus_usd?: number;
}

export type ToolCall = {
    tool_call_id: string;
    function_name: string;
    arguments: unknown;
    operation_type?: string;
};

export type ToolResult = {
    source_call_id: string;
    content: unknown;
};

export type Metrics = {
    prompt_tokens: number;
    completion_tokens: number;
    cached_tokens?: number;
    cache_write_tokens?: number;
    cost_usd?: number;
};

export interface ConfirmationResponse {
    requestId: string;
    selectedOptionId: string;
    guidance?: string;
    inputData?: {
        selectedIds?: string[];
        numericValue?: number;
        textValue?: string;
    };
    persistPreference?: boolean;
    attachments?: ConfirmationResponseAttachment[];
    timestamp: string;
}

export interface ConfirmationResponseAttachment {
    path: string;
    name?: string;
}

// ============================================================================
// Client → Server
// ============================================================================

export type MessageCommand = {
    type: 'message';
    message: string;
    conversationId?: string;
    clientMessageId: string;
    runId: string;
};

export type StopCommand = {
    type: 'stop';
    conversationId: string;
    runId?: string;
};

export type ForkCommand = {
    type: 'fork';
    message: string;
    sourceConversationId: string;
    clientMessageId: string;
    runId: string;
};

export type ConfirmationResponseCommand = {
    type: 'confirmation_response';
    conversationId: string;
    runId: string;
    data: ConfirmationResponse;
    credential?: string;
};

export type ObserveCommand = {
    type: 'observe';
    conversationId: string;
};

export type ClientMessage =
    | MessageCommand
    | StopCommand
    | ForkCommand
    | ConfirmationResponseCommand
    | ObserveCommand;

// ============================================================================
// Server → Client
// ============================================================================

export type StopReason = 'user_stop' | 'soft_interrupt' | 'disconnect' | 'error';

export type ATIFHistoryStep = {
    step_id: number;
    source: 'system' | 'user' | 'assistant' | 'tool';
    message?: string;
    tool_calls?: ToolCall[];
    tool_results?: ToolResult[];
};

export type ConversationCreatedMessage = {
    type: 'conversation_created';
    conversationId: string;
    history?: ATIFHistoryStep[];
};

export type RunStartedMessage = {
    type: 'run_started';
    conversationId: string;
    runId: string;
    clientMessageId: string;
    suggestedRunId?: string;
};

export type RunStoppedMessage = {
    type: 'run_stopped';
    conversationId: string;
    runId: string;
    reason: StopReason;
    error?: string;
    refusal?: RefusalInfo;
};

export type RunCompleteMessage = {
    type: 'run_complete';
    conversationId: string;
    runId: string;
    data: { response: string; stepId: number; billingError?: BillingError };
};

export type TextDeltaMessage = {
    type: 'text_delta';
    conversationId: string;
    runId: string;
    data: { delta: string };
};

export type ReasoningDeltaMessage = {
    type: 'reasoning_delta';
    conversationId: string;
    runId: string;
    data: { delta: string };
};

/** A tool call the model is still writing out. `argChars` is cumulative. */
export type ToolCallProgressMessage = {
    type: 'tool_call_progress';
    conversationId: string;
    runId: string;
    data: { callId: string; name: string; argChars: number };
};

export type StepStartMessage = {
    type: 'step_start';
    conversationId: string;
    runId: string;
    data: { thought?: string; message?: string; toolCalls: ToolCall[] };
};

export type StepEndMessage = {
    type: 'step_end';
    conversationId: string;
    runId: string;
    data: {
        thought?: string;
        message?: string;
        toolCalls: ToolCall[];
        toolResults: ToolResult[];
        stepId: number;
        metrics?: Metrics;
    };
};

export type ConfirmationRequestMessage = {
    type: 'confirmation_request';
    conversationId: string;
    runId: string;
    data: ConfirmationRequest;
};

export type UserStepSavedMessage = {
    type: 'user_step_saved';
    conversationId: string;
    runId: string;
    clientMessageId: string;
    stepId: number;
    message?: string;
};

export type BillingErrorMessage = {
    type: 'billing_error';
    conversationId?: string;
    runId?: string;
    error: BillingError;
};

/** A task this conversation delegated was refused; its own run, if any, carries on */
export type TaskBillingErrorMessage = {
    type: 'task_billing_error';
    conversationId: string;
    taskConversationId: string;
    error: BillingError;
};

export type AuthErrorCode = 'session_expired';

export interface AuthError {
    code: AuthErrorCode;
    message: string;
}

export type AuthErrorMessage = {
    type: 'auth_error';
    conversationId?: string;
    runId?: string;
    error: AuthError;
};

export type CompactionMessage = {
    type: 'compaction';
    conversationId: string;
    runId: string;
    data: { summary: string };
};

export type ObserveStatusMessage = {
    type: 'observe_status';
    conversationId: string;
    hasActiveRun: boolean;
    runId?: string;
    clientMessageId?: string;
    startedAt?: string;
};

export type ServerMessage =
    | ConversationCreatedMessage
    | RunStartedMessage
    | RunStoppedMessage
    | RunCompleteMessage
    | TextDeltaMessage
    | ReasoningDeltaMessage
    | ToolCallProgressMessage
    | StepStartMessage
    | StepEndMessage
    | ConfirmationRequestMessage
    | UserStepSavedMessage
    | BillingErrorMessage
    | TaskBillingErrorMessage
    | AuthErrorMessage
    | CompactionMessage
    | ObserveStatusMessage;
