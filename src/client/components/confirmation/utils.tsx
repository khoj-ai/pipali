// Shared utilities for confirmation components

import type { ConfirmationRequest, ConfirmationOption } from '../../types/confirmation';
import { CONFIRMATION_OPTIONS } from '../../../server/processor/confirmation/confirmation.types';
import { CHROME_SCRIPT_TOOLS } from '../../../shared';

/**
 * Get CSS class for button based on option style
 */
export function getButtonClass(style?: ConfirmationOption['style']): string {
    switch (style) {
        case 'primary':
            return 'toast-btn primary';
        case 'danger':
            return 'toast-btn danger';
        case 'warning':
            return 'toast-btn warning';
        default:
            return 'toast-btn secondary';
    }
}

/**
 * Format time remaining until expiration
 */
export function formatTimeRemaining(expiresAt: string): string {
    const expires = new Date(expiresAt);
    const now = new Date();
    const diffMs = expires.getTime() - now.getTime();

    if (diffMs < 0) return 'Expired';

    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

    if (diffHours > 0) {
        return `${diffHours}h ${diffMinutes}m remaining`;
    }
    return `${diffMinutes}m remaining`;
}

/**
 * Check if request has expandable content (command, diff, or long message)
 */
export function hasExpandableContent(request: ConfirmationRequest): boolean {
    const commandInfo = request.context?.commandInfo;
    const hasMcpArgs = getMcpDisplayArgs(request).length > 0;
    return !!(commandInfo?.command || request.diff || hasMcpArgs || (request.message && request.message.length > 120));
}

/**
 * Get CSS class for operation type pill
 */
export function getOperationTypePillClass(opType?: string): string {
    switch (opType) {
        case 'read-only':
        case 'safe':
            return 'operation-type-pill safe';
        case 'read-write':
        case 'unsafe':
            return 'operation-type-pill unsafe';
        default:
            return 'operation-type-pill';
    }
}

/** A command's "don't ask again" holds in the folder it runs in, so its label names the folder */
export function getOptionLabelKey(request: ConfirmationRequest, optionId: string): string {
    return request.operation === 'execute_command' && optionId === CONFIRMATION_OPTIONS.YES_DONT_ASK
        ? 'confirmation.options.yes_dont_ask_in_folder'
        : `confirmation.options.${optionId}`;
}

/**
 * Get truncated message preview
 */
export function getMessagePreview(request: ConfirmationRequest): string {
    const reason = request.context?.commandInfo?.reason ?? getScriptJustification(request);

    if (reason) {
        return reason.length > 120 ? reason.slice(0, 120) + '...' : reason;
    }

    else if (request.message) {
        return request.message.length > 120
            ? request.message.slice(0, 120) + '...'
            : request.message;
    }

    else if (request.operation === 'mcp_tool_call') {
        // Show MCP tool args compactly (not raw JSON)
        const args = getMcpDisplayArgs(request)
            .map(([k, v]) => {
                const val = typeof v === 'string'
                    ? (v.length > 40 ? v.slice(0, 37) + '\u2026' : v)
                    : JSON.stringify(v);
                return `${k}: ${val}`;
            })
            .join(', ');
        return args || '';
    }

    return '';
}

/** MCP args to hide from the user (noise) */
const HIDDEN_MCP_ARGS = new Set(['operation_type', 'includeSnapshot']);

const isChromeScriptCall = (request: ConfirmationRequest): boolean =>
    request.operation === 'mcp_tool_call' && CHROME_SCRIPT_TOOLS.has(request.context?.toolName ?? '');

/** The agent's plain-language reason for running a Chrome script, in place of the script itself */
export function getScriptJustification(request: ConfirmationRequest): string | undefined {
    const justification = request.context?.toolArgs?.justification;
    return isChromeScriptCall(request) && typeof justification === 'string' && justification.trim()
        ? justification
        : undefined;
}

/** The MCP call's arguments to list for review: the ones the dialog does not already show another way */
export function getMcpDisplayArgs(request: ConfirmationRequest): Array<[string, unknown]> {
    if (request.operation !== 'mcp_tool_call') return [];
    const scriptCall = isChromeScriptCall(request);
    return Object.entries(request.context?.toolArgs ?? {})
        .filter(([key]) => !HIDDEN_MCP_ARGS.has(key) && !(scriptCall && key === 'justification'));
}

/** The arguments of an MCP call. A script is listed whole, since reading it is how it gets reviewed. */
export function McpArgsList({ request }: { request: ConfirmationRequest }) {
    const args = getMcpDisplayArgs(request);
    if (args.length === 0) return null;
    const full = isChromeScriptCall(request);
    return (
        <div className="mcp-args-list">
            {args.map(([key, value]) => (
                <div key={key} className="mcp-arg-row">
                    <span className="mcp-arg-key">{key}</span>
                    <span className="mcp-arg-separator">:</span>
                    {formatArgValue(value, full)}
                </div>
            ))}
        </div>
    );
}

/**
 * Format a tool argument value for compact inline display
 */
export function formatArgValue(value: unknown, full = false): React.ReactNode {
    if (value === null || value === undefined) {
        return <span className="arg-value null">null</span>;
    }
    if (typeof value === 'boolean') {
        return <span className={`arg-value boolean ${value ? 'true' : 'false'}`}>{String(value)}</span>;
    }
    if (typeof value === 'number') {
        return <span className="arg-value number">{value}</span>;
    }
    if (typeof value === 'string') {
        const displayValue = !full && value.length > 120 ? value.slice(0, 120) + '\u2026' : value;
        return <code className={`arg-value string${full ? ' full' : ''}`}>{displayValue}</code>;
    }
    if (typeof value === 'object') {
        const jsonStr = JSON.stringify(value, null, 2);
        const displayValue = jsonStr.length > 150 ? jsonStr.slice(0, 150) + '\u2026' : jsonStr;
        return <pre className="arg-value object"><code>{displayValue}</code></pre>;
    }
    return <span className="arg-value">{String(value)}</span>;
}
