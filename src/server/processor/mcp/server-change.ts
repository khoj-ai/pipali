/**
 * An MCP server is a program Pipali runs on this computer, or a service it sends requests
 * to, with a say in whether its tools ask before each call. Adding or changing one changes
 * what Pipali can do unsupervised, so a change Pipali asks for is put to the user in these
 * words.
 */

import type { McpServer } from '../../db/schema';

/** The settings of a server that decide what it runs, reaches and asks about */
export type McpServerSettings = Pick<
    typeof McpServer.$inferSelect,
    | 'name' | 'transportType' | 'path' | 'env' | 'confirmationMode' | 'enabled' | 'enabledTools'
    | 'authType' | 'apiKey' | 'oauthClientId' | 'oauthClientSecret' | 'oauthScopes'
>;

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function where(server: McpServerSettings): string {
    return server.transportType === 'stdio'
        ? `runs on this computer: ${server.path}`
        : `sends requests to: ${server.path}`;
}

/** Variable names only: their values are often secrets, and these lines reach notifications */
function environment(server: McpServerSettings): string {
    const names = Object.keys(server.env ?? {});
    return names.length > 0 ? names.join(', ') : 'none';
}

function asking(server: McpServerSettings): string {
    if (server.confirmationMode === 'never') return `Let "${server.name}" tools run without asking`;
    if (server.confirmationMode === 'unsafe_only') return `Ask only before "${server.name}" tool calls marked unsafe`;
    return `Ask before every "${server.name}" tool call`;
}

/**
 * What adding a server, or changing one from `current` to `next`, does, in the words of
 * the change. An empty list means nothing about what Pipali can do would change.
 */
export function describeMcpServerChanges(current: McpServerSettings | undefined, next: McpServerSettings): string[] {
    if (!current) {
        const lines = [`Add the tool "${next.name}", which ${where(next)}`];
        if (Object.keys(next.env ?? {}).length > 0) lines.push(`Run it with the environment variables: ${environment(next)}`);
        if (next.confirmationMode !== 'always') lines.push(asking(next));
        return lines;
    }

    const lines: string[] = [];
    if (next.transportType !== current.transportType || next.path !== current.path) {
        lines.push(`Change "${next.name}" so it ${where(next)}`);
    }
    if (!same(next.env, current.env)) {
        lines.push(`Run "${next.name}" with the environment variables: ${environment(next)}`);
    }
    if (next.confirmationMode !== current.confirmationMode) lines.push(asking(next));
    if (next.enabled !== current.enabled) lines.push(`Turn "${next.name}" ${next.enabled ? 'on' : 'off'}`);
    if (!same(next.enabledTools, current.enabledTools)) {
        lines.push(`Turn on these "${next.name}" tools: ${next.enabledTools?.join(', ') || 'all of them'}`);
    }
    const signsInWith = (server: McpServerSettings) =>
        [server.authType, server.apiKey, server.oauthClientId, server.oauthClientSecret, server.oauthScopes];
    if (!same(signsInWith(next), signsInWith(current))) lines.push(`Change how "${next.name}" signs in`);
    return lines;
}
