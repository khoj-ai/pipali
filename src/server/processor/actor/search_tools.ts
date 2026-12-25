/**
 * Tool Search Actor
 *
 * Lets the agent discover MCP tools on demand instead of loading every tool
 * schema into context upfront. When a conversation starts with more than
 * MCP_TOOL_DEFER_THRESHOLD tools, only a compact name index is advertised (in the
 * system prompt, see buildMcpInventoryForPrompt); the agent searches by regex to
 * load full tool definitions into its tool list.
 *
 * What a conversation sends ahead of its messages is fixed by its McpCatalog and
 * its own history, never by what is connected at the moment: changing any of it
 * makes the provider read the whole conversation again uncached. Servers that
 * connect, drop or are toggled are announced as system steps instead.
 * The app runs the search itself for every model, so a conversation can change
 * model at any point.
 */

import type { ToolDefinition } from '../conversation/conversation';
import { parseNamespacedToolName } from '../mcp';
import { systemPromptStep } from '../clock';
import { findMostRecentCompactionIndex } from '../conversation/utils';
import type { ATIFStep } from '../conversation/atif/atif.types';

/**
 * Defer MCP tool schemas behind search when more than this many are connected.
 * Set below the default install's tool count (chrome-browser seeds 18 enabled
 * tools), as most conversations never use the browser.
 */
export const MCP_TOOL_DEFER_THRESHOLD = 15;

/**
 * Whether a conversation starting with these tools leaves their schemas out of
 * context. The prompt inventory and the catalog both go by this, so that every
 * tool is either named in the prompt or sent in full.
 */
export function shouldDeferMcpTools(mcpTools: ToolDefinition[]): boolean {
    return mcpTools.length > MCP_TOOL_DEFER_THRESHOLD;
}

export const SEARCH_TOOLS_TOOL_NAME = 'search_tools';

/** A tool in search results. Loading reads the names back from here, so a conversation's history says what it loaded */
const LISTED_TOOL = /^- ([^\s:]+):/gm;

/** Fits every tool chrome-browser enables by default, so one search loads the whole server */
const MAX_SEARCH_RESULTS = 20;
const MAX_RESULT_DESCRIPTION_CHARS = 500;
const MAX_PATTERN_CHARS = 200;

export interface SearchToolsArgs {
    /** Regex pattern matched case-insensitively against tool names and descriptions */
    query: string;
    /** Restrict the search to tools from this MCP server */
    server?: string;
}

export interface SearchToolsResult {
    compiled: string;
    matches: ToolDefinition[];
    /** Matches before the result limit was applied */
    totalMatches: number;
    truncated: boolean;
}

/** Group namespaced tool names by server into a compact one-line-per-server index */
function buildToolIndex(mcpTools: Array<{ name: string }>): string {
    const byServer = new Map<string, string[]>();
    for (const tool of mcpTools) {
        const parsed = parseNamespacedToolName(tool.name);
        const server = parsed?.serverName ?? 'other';
        const names = byServer.get(server) ?? [];
        names.push(parsed?.toolName ?? tool.name);
        byServer.set(server, names);
    }
    return Array.from(byServer.entries())
        .map(([server, names]) => `- ${server}: ${names.join(', ')}`)
        .join('\n');
}

/** Recovers the tool index a persisted system prompt carried */
const CONNECTED_TOOLS_BLOCK = /<connected_tools>\n([\s\S]*?)\n<\/connected_tools>/;

/** Carried on an inventory step so the tool set it announced can be read back */
const MCP_TOOLS_KEY = 'mcp_tools';

export const MCP_INVENTORY_KIND = 'mcp_inventory';

const INVENTORY_GUIDANCE = 'Use tool search to load the ones you need.';

/**
 * Name-only inventory of every connected MCP tool, for the system prompt.
 *
 * Tool schemas are hidden from context once deferral engages. Without this the
 * model can search, get truncated results, and conclude from their absence that
 * a connected capability does not exist.
 *
 * Below the threshold it emits nothing, as every schema is already in context.
 */
export function buildMcpInventoryForPrompt(mcpTools: ToolDefinition[]): string {
    return shouldDeferMcpTools(mcpTools) ? renderPromptInventory(buildToolIndex(mcpTools)) : '';
}

/** The inventory in a persisted system prompt, for a rebuilt prompt to carry unchanged */
export function persistedMcpInventory(prompt: string): string {
    const index = extractToolIndex(prompt);
    return index === undefined ? '' : renderPromptInventory(index);
}

/** The <connected_tools> tags let the index be read back out of a persisted prompt, by extractToolIndex */
function renderPromptInventory(index: string): string {
    return `
# External Tools
These external (MCP) tools were connected on conversation start. ${INVENTORY_GUIDANCE}

<connected_tools>
${index}
</connected_tools>`;
}

/** The tool index in a system prompt, if it has one */
function extractToolIndex(text: string): string | undefined {
    return text.match(CONNECTED_TOOLS_BLOCK)?.[1];
}

/** Namespaced tool names in a rendered index, for diffing one index against another */
function parseToolIndex(index: string): string[] {
    return index.split('\n').flatMap(line => {
        const match = line.match(/^- ([^:]+): (.+)$/);
        if (!match) return [];
        const [, server, names] = match;
        return names!.split(', ').map(name => `${server}__${name}`);
    });
}

/**
 * The external tools a conversation knows. It starts as the tools connected at the
 * time and only grows: a tool whose server dropped or that was switched off stays,
 * and is refused when called.
 */
export interface McpCatalog {
    tools: ToolDefinition[];
    /** How many of the first tools are sent in full from the start. The rest load through search_tools */
    upfront: number;
}

/** Holds the catalog in a conversation's `extra` */
const MCP_CATALOG_KEY = 'mcp_catalog';

export function readMcpCatalog(extra: Record<string, unknown> | undefined): McpCatalog | undefined {
    const stored = extra?.[MCP_CATALOG_KEY] as { tools: string; upfront: number } | undefined;
    return stored && { tools: JSON.parse(stored.tools), upfront: stored.upfront };
}

/** The tools are kept as text. jsonb reorders object keys, which would change what is sent after a reload */
export function mcpCatalogExtra({ tools, upfront }: McpCatalog): Record<string, unknown> {
    return { [MCP_CATALOG_KEY]: { tools: JSON.stringify(tools), upfront } };
}

/**
 * A conversation's catalog with the connected tools it lacks added, or the same
 * catalog when it lacks none. A tool whose parameters changed is replaced, as calls
 * built from the old ones would fail.
 */
export function extendMcpCatalog(catalog: McpCatalog | undefined, connected: ToolDefinition[]): McpCatalog {
    if (!catalog) {
        return { tools: connected, upfront: shouldDeferMcpTools(connected) ? 0 : connected.length };
    }
    const byName = new Map(catalog.tools.map(tool => [tool.name, tool]));
    let changed = false;
    for (const tool of connected) {
        const known = byName.get(tool.name);
        if (known && JSON.stringify(known.schema) === JSON.stringify(tool.schema)) continue;
        byName.set(tool.name, tool);
        changed = true;
    }
    return changed ? { tools: [...byName.values()], upfront: catalog.upfront } : catalog;
}

/**
 * The external tools a request carries: search_tools, those sent from the start, then
 * the ones this conversation loaded, in the order it loaded them. search_tools is
 * there even with nothing to search, for tools that connect later.
 */
export function advertisedMcpTools(catalog: McpCatalog, steps: ATIFStep[]): ToolDefinition[] {
    const upfront = catalog.tools.slice(0, catalog.upfront);
    const loadable = new Map(catalog.tools.slice(catalog.upfront).map(tool => [tool.name, tool]));
    const loaded = new Set<ToolDefinition>();
    for (const name of steps.flatMap(loadedToolNames)) {
        const tool = loadable.get(name);
        if (tool) loaded.add(tool);
    }
    return [buildSearchToolsDefinition(), ...upfront, ...loaded];
}

/**
 * Tools a step's searches listed. A tool called by name without a search is left out,
 * as the call works without its definition and adding one would change what is sent.
 */
function loadedToolNames(step: ATIFStep): string[] {
    const searches = new Set(step.tool_calls?.filter(call => call.function_name === SEARCH_TOOLS_TOOL_NAME).map(call => call.tool_call_id));
    return (step.observation?.results ?? [])
        .filter(result => searches.has(result.source_call_id ?? '') && typeof result.content === 'string')
        .flatMap(result => [...(result.content as string).matchAll(LISTED_TOOL)].map(match => match[1]!));
}

/** Namespaced names of the tools this conversation was last told are connected */
function toldMcpTools(steps: ATIFStep[], catalog: McpCatalog): string[] {
    // Compaction drops the announcements before it, but not the system prompt
    const inContext = steps.slice(Math.max(0, findMostRecentCompactionIndex(steps)));
    const announced = inContext.findLast(step => step.extra?.kind === MCP_INVENTORY_KIND)?.extra?.[MCP_TOOLS_KEY];
    const index = typeof announced === 'string' ? announced : extractToolIndex(systemPromptStep(steps)?.message ?? '');
    return index === undefined
        ? catalog.tools.slice(0, catalog.upfront).map(tool => tool.name)
        : parseToolIndex(index);
}

/**
 * System step announcing how the connected tools changed since this conversation was
 * last told, if they did. Names are compared as sets, as servers are listed in the
 * order they connected.
 */
export function resolveMcpInventoryContext(args: {
    steps: ATIFStep[];
    catalog: McpCatalog;
    connected: ToolDefinition[];
    /** A server on its way back, as after an app restart, is not reported gone */
    isConnecting: (serverName: string) => boolean;
}): { systemSteps: Array<{ message: string; extra: Record<string, unknown> }> } {
    const { steps, catalog, connected, isConnecting } = args;

    const told = new Set(toldMcpTools(steps, catalog));
    const current = new Set([
        ...connected.map(tool => tool.name),
        ...[...told].filter(name => isConnecting(parseNamespacedToolName(name)?.serverName ?? '')),
    ]);
    const added = [...current].filter(name => !told.has(name));
    const removed = [...told].filter(name => !current.has(name));
    if (!added.length && !removed.length) return { systemSteps: [] };

    const indexOf = (names: Iterable<string>) => buildToolIndex([...names].map(name => ({ name })));
    const extra = { kind: MCP_INVENTORY_KIND, [MCP_TOOLS_KEY]: indexOf(current) };
    const sections = ['# External Tools changed'];
    if (added.length) {
        const usable = new Set(advertisedMcpTools(catalog, steps).map(tool => tool.name));
        const guidance = added.every(name => usable.has(name)) ? '' : `\n${INVENTORY_GUIDANCE}`;
        sections.push(`Connected:\n${indexOf(added)}${guidance}`);
    }
    if (removed.length) sections.push(`Disconnected:\n${indexOf(removed)}`);
    return { systemSteps: [{ message: sections.join('\n\n'), extra }] };
}

/**
 * Build the search_tools ToolDefinition. The tools to search are listed in the
 * system prompt and later announcements rather than here, so it never changes.
 */
export function buildSearchToolsDefinition(): ToolDefinition {
    return {
        name: SEARCH_TOOLS_TOOL_NAME,
        description: `Search the catalog of connected external (MCP) tools and load the ones you need.

Search by regular expression to load the full definitions of tools you have not been given; matched tools become available to call from your next step onwards.

The External Tools sections of your context list the tools by server. Search by server name to load a whole server's tools.`,
        schema: {
            type: 'object',
            properties: {
                query: {
                    type: 'string',
                    description: 'Regular expression matched case-insensitively against tool names and descriptions. Examples: "issue" substring, "create_.*_issue" wildcard, "issue|ticket|bug" alternation.',
                },
                server: {
                    type: 'string',
                    description: 'Optional. Restrict the search to tools from this server.',
                },
            },
            required: ['query'],
        },
    };
}

/**
 * Relevance tiers, most relevant first. A match on what a tool *is* (its server,
 * its name) outranks a match on prose about it. Parameter-schema text matches
 * last: it is where boilerplate like "Request message for CreateEvent" lives, so
 * it earns recall but must never displace an identity match.
 */
const enum Rank {
    ExactName,
    ServerName,
    ToolName,
    Description,
    SchemaText,
}

/** Rank a tool against the search pattern, or null when it does not match at all */
function rankTool(tool: ToolDefinition, regex: RegExp, exactRegex: RegExp): Rank | null {
    const parsed = parseNamespacedToolName(tool.name);
    const bareName = parsed?.toolName ?? tool.name;

    if (exactRegex.test(bareName) || exactRegex.test(tool.name)) return Rank.ExactName;
    if (parsed && regex.test(parsed.serverName)) return Rank.ServerName;
    if (regex.test(tool.name)) return Rank.ToolName;
    if (tool.description && regex.test(tool.description)) return Rank.Description;
    if (regex.test(JSON.stringify(tool.schema ?? {}))) return Rank.SchemaText;
    return null;
}

/** Count hidden matches per server, to name what the result limit cut off */
function summarizeHidden(hidden: ToolDefinition[]): string {
    const counts = new Map<string, number>();
    for (const tool of hidden) {
        const server = parseNamespacedToolName(tool.name)?.serverName ?? 'other';
        counts.set(server, (counts.get(server) ?? 0) + 1);
    }
    return Array.from(counts.entries())
        .map(([server, count]) => `${server} (${count})`)
        .join(', ');
}

/**
 * Regex search over MCP tool names, descriptions and parameter schemas, ranked
 * by relevance so the result limit drops the least relevant matches rather than
 * whichever tools happen to be registered last.
 */
export function searchTools(args: SearchToolsArgs, mcpTools: ToolDefinition[]): SearchToolsResult {
    const empty = { matches: [], totalMatches: 0, truncated: false };
    // Written by the model, so the arguments may not match the tool's schema
    const pattern = typeof args?.query === 'string' ? args.query.trim() : '';
    if (!pattern) {
        return { ...empty, compiled: 'No search pattern provided. Pass a regular expression to match against tool names and descriptions.' };
    }
    if (pattern.length > MAX_PATTERN_CHARS) {
        return { ...empty, compiled: `Search pattern exceeds ${MAX_PATTERN_CHARS} characters. Use a shorter regular expression.` };
    }

    let regex: RegExp;
    let exactRegex: RegExp;
    try {
        regex = new RegExp(pattern, 'i');
        exactRegex = new RegExp(`^(?:${pattern})$`, 'i');
    } catch (error) {
        return {
            ...empty,
            compiled: `Invalid regular expression "${pattern}": ${error instanceof Error ? error.message : String(error)}. Fix the pattern and search again.`,
        };
    }

    const candidates = args.server
        ? mcpTools.filter(t => parseNamespacedToolName(t.name)?.serverName === args.server)
        : mcpTools;

    // Stable sort keeps registration order within a tier
    const ranked = candidates
        .map(tool => ({ tool, rank: rankTool(tool, regex, exactRegex) }))
        .filter((entry): entry is { tool: ToolDefinition; rank: Rank } => entry.rank !== null)
        .sort((a, b) => a.rank - b.rank)
        .map(entry => entry.tool);

    if (ranked.length === 0) {
        const scope = args.server ? ` on server "${args.server}"` : '';
        return {
            ...empty,
            compiled: `No tools matched /${args.query}/i${scope}. Try a broader pattern, or search a server name from the External Tools section of your context.`,
        };
    }

    const matches = ranked.slice(0, MAX_SEARCH_RESULTS);
    const hidden = ranked.slice(MAX_SEARCH_RESULTS);

    const listing = matches
        .map(tool => {
            const description = (tool.description ?? '').slice(0, MAX_RESULT_DESCRIPTION_CHARS);
            return `- ${tool.name}: ${description}`;
        })
        .join('\n');

    const header = hidden.length > 0
        ? `Found ${ranked.length} matching tool(s), showing the ${matches.length} most relevant:`
        : `Found ${ranked.length} matching tool(s):`;
    const truncationNote = hidden.length > 0
        ? `\n\n${hidden.length} more matched but were not shown, on: ${summarizeHidden(hidden)}. Narrow the pattern or pass "server" to see them.`
        : '';

    return {
        compiled: `${header}\n${listing}${truncationNote}\n\nThese tools are now loaded and available to call from your next step.`,
        matches,
        totalMatches: ranked.length,
        truncated: hidden.length > 0,
    };
}
