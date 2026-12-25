import { test, expect, describe } from 'bun:test';
import {
    searchTools,
    buildSearchToolsDefinition,
    buildMcpInventoryForPrompt,
    persistedMcpInventory,
    advertisedMcpTools,
    extendMcpCatalog,
    mcpCatalogExtra,
    readMcpCatalog,
    resolveMcpInventoryContext,
    MCP_TOOL_DEFER_THRESHOLD,
    SEARCH_TOOLS_TOOL_NAME,
    type McpCatalog,
} from '../../src/server/processor/actor/search_tools';
import { toOpenaiTools, getFunctionCallName } from '../../src/server/processor/conversation/openai/utils';
import type { ATIFStep } from '../../src/server/processor/conversation/atif/atif.types';
import type { ToolDefinition } from '../../src/server/processor/conversation/conversation';

function makeTool(server: string, name: string, description: string): ToolDefinition {
    return {
        name: `${server}__${name}`,
        description: `[MCP: ${server}] ${description}`,
        schema: { type: 'object', properties: {} },
    };
}

const TOOLS: ToolDefinition[] = [
    makeTool('github', 'create_issue', 'Create a new issue in a GitHub repository'),
    makeTool('github', 'list_pull_requests', 'List pull requests in a repository'),
    makeTool('github', 'merge_pull_request', 'Merge an open pull request'),
    makeTool('linear', 'create_issue', 'Create a new issue in Linear'),
    makeTool('linear', 'search_issues', 'Search Linear issues by keyword'),
    makeTool('slack', 'send_message', 'Send a message to a Slack channel'),
];

/** TOOLS padded just past MCP_TOOL_DEFER_THRESHOLD, where deferral engages */
const DEFERRING_TOOLS: ToolDefinition[] = [
    ...TOOLS,
    ...Array.from({ length: MCP_TOOL_DEFER_THRESHOLD - TOOLS.length + 1 }, (_, i) =>
        makeTool('notion', `page_action_${i}`, `Notion page action ${i}`)
    ),
];

describe('searchTools', () => {
    test('matches tools by substring pattern in name', () => {
        const result = searchTools({ query: 'issue' }, TOOLS);
        const names = result.matches.map(t => t.name);
        expect(names).toContain('github__create_issue');
        expect(names).toContain('linear__create_issue');
        expect(names).toContain('linear__search_issues');
        expect(names).not.toContain('slack__send_message');
        expect(result.compiled).toContain('github__create_issue');
    });

    test('matches tools by pattern in description', () => {
        const result = searchTools({ query: 'channel' }, TOOLS);
        expect(result.matches.map(t => t.name)).toEqual(['slack__send_message']);
    });

    test('supports regex wildcards', () => {
        const result = searchTools({ query: 'merge.*request' }, TOOLS);
        expect(result.matches.map(t => t.name)).toEqual(['github__merge_pull_request']);
    });

    test('supports regex alternation', () => {
        const result = searchTools({ query: 'channel|merge' }, TOOLS);
        const names = result.matches.map(t => t.name);
        expect(names).toContain('slack__send_message');
        expect(names).toContain('github__merge_pull_request');
        expect(names).toHaveLength(2);
    });

    test('restricts search to a server when specified', () => {
        const result = searchTools({ query: 'issue', server: 'linear' }, TOOLS);
        const names = result.matches.map(t => t.name);
        expect(names).toContain('linear__create_issue');
        expect(names.every(n => n.startsWith('linear__'))).toBe(true);
    });

    test('is case-insensitive', () => {
        const result = searchTools({ query: 'SLACK' }, TOOLS);
        expect(result.matches.map(t => t.name)).toContain('slack__send_message');
    });

    test('reports invalid regex with the parse error', () => {
        const result = searchTools({ query: '(unclosed' }, TOOLS);
        expect(result.matches).toEqual([]);
        expect(result.compiled).toContain('Invalid regular expression');
    });

    test('rejects patterns over the length limit', () => {
        const result = searchTools({ query: 'a'.repeat(201) }, TOOLS);
        expect(result.matches).toEqual([]);
        expect(result.compiled).toContain('exceeds 200 characters');
    });

    test('reports no matches gracefully', () => {
        const result = searchTools({ query: 'quantum_teleportation' }, TOOLS);
        expect(result.matches).toEqual([]);
        expect(result.compiled).toContain('No tools matched');
    });

    test('handles empty query gracefully', () => {
        const result = searchTools({ query: '   ' }, TOOLS);
        expect(result.matches).toEqual([]);
        expect(result.compiled).toContain('No search pattern');
    });

    test.each([[null], [{ query: ['issue', 'pull'] }]])('treats malformed arguments as an empty query: %j', (args) => {
        expect(searchTools(args as never, TOOLS).matches).toEqual([]);
    });

    test('tells the model matched tools are now available', () => {
        const result = searchTools({ query: 'slack' }, TOOLS);
        expect(result.compiled).toContain('now loaded');
    });
});

describe('searchTools ranking', () => {
    function makeToolWithSchema(server: string, name: string, description: string, schema: object): ToolDefinition {
        return { name: `${server}__${name}`, description: `[MCP: ${server}] ${description}`, schema };
    }

    /**
     * The shape that makes ranking fail: two servers whose *parameter schemas*
     * mention a query word, outnumbering the one server whose name matches it.
     * That server is registered last, so order cannot be what rescues it.
     */
    const INCIDENT_TOOLS: ToolDefinition[] = [
        ...Array.from({ length: 17 }, (_, i) => makeToolWithSchema(
            'chrome-browser', `browser_action_${i}`,
            'Type text into a input, text area or content editable element',
            { type: 'object', properties: { text: { type: 'string', description: 'Request message for BrowserAction' } } },
        )),
        ...Array.from({ length: 8 }, (_, i) => makeToolWithSchema(
            'calendar', `calendar_action_${i}`,
            'Manage calendar events',
            { type: 'object', properties: { request: { type: 'string', description: 'Request message for CreateEvent' } } },
        )),
        ...['search_threads', 'get_thread', 'create_draft', 'list_drafts', 'list_labels',
            'label_thread', 'unlabel_thread', 'label_message', 'unlabel_message'
        ].map(name => makeToolWithSchema('mailbox', name, 'Work with mail threads and labels', { type: 'object', properties: {} })),
    ];

    test('ranks a server-name match above schema-text noise that outnumbers it', () => {
        const result = searchTools({ query: 'email|mail|inbox|message' }, INCIDENT_TOOLS);
        const names = result.matches.map(t => t.name);
        expect(names).toContain('mailbox__search_threads');
        expect(names).toContain('mailbox__create_draft');
        // Every mailbox tool ranks above the schema-text matches that displaced them
        expect(names.slice(0, 9).every(n => n.startsWith('mailbox__'))).toBe(true);
    });

    test('returns a whole server for a bare server-name query', () => {
        const result = searchTools({ query: 'mailbox' }, INCIDENT_TOOLS);
        expect(result.matches).toHaveLength(9);
        expect(result.matches.every(t => t.name.startsWith('mailbox__'))).toBe(true);
        expect(result.truncated).toBe(false);
    });

    test('reports the total, the number shown, and which servers were cut off', () => {
        const result = searchTools({ query: 'email|mail|inbox|message' }, INCIDENT_TOOLS);
        expect(result.totalMatches).toBe(34);
        expect(result.matches).toHaveLength(20);
        expect(result.truncated).toBe(true);
        expect(result.compiled).toContain('Found 34 matching tool(s), showing the 20 most relevant');
        expect(result.compiled).toContain('14 more matched but were not shown');
        expect(result.compiled).toContain('chrome-browser');
        expect(result.compiled).toContain('Narrow the pattern');
    });

    test('reports no truncation when every match fits', () => {
        const result = searchTools({ query: 'issue' }, TOOLS);
        expect(result.truncated).toBe(false);
        expect(result.totalMatches).toBe(result.matches.length);
        expect(result.compiled).not.toContain('not shown');
    });

    test('exact tool name outranks a description mentioning it', () => {
        const tools = [
            makeTool('wiki', 'search_docs', 'Prefer create_issue for filing bugs'),
            makeTool('github', 'create_issue', 'File a bug'),
        ];
        const result = searchTools({ query: 'create_issue' }, tools);
        expect(result.matches.map(t => t.name)).toEqual(['github__create_issue', 'wiki__search_docs']);
    });

    test('tool name outranks description text', () => {
        const tools = [
            makeTool('wiki', 'read_page', 'Read a page about pull requests'),
            makeTool('github', 'list_pull_requests', 'List them'),
        ];
        const result = searchTools({ query: 'pull_request' }, tools);
        expect(result.matches[0]?.name).toBe('github__list_pull_requests');
    });

    test('matches parameter schema text but ranks it last', () => {
        const tools = [
            makeToolWithSchema('calendar', 'create_event', 'Create an event',
                { type: 'object', properties: { body: { type: 'string', description: 'Request message for CreateEvent' } } }),
            makeTool('slack', 'send_message', 'Post to a channel'),
        ];
        const result = searchTools({ query: 'message' }, tools);
        // Schema-only match is found (recall) but never displaces the name match
        expect(result.matches.map(t => t.name)).toEqual(['slack__send_message', 'calendar__create_event']);
    });
});

describe('buildSearchToolsDefinition', () => {
    test('points at the inventory instead of duplicating it', () => {
        const definition = buildSearchToolsDefinition();
        expect(definition.name).toBe(SEARCH_TOOLS_TOOL_NAME);
        expect(definition.description).toContain('External Tools');
        expect(definition.description).not.toContain('- github:');
        expect(definition.schema.required).toEqual(['query']);
    });
});

describe('buildMcpInventoryForPrompt', () => {
    test('indexes tool names grouped by server', () => {
        const inventory = buildMcpInventoryForPrompt(DEFERRING_TOOLS);
        expect(inventory).toContain('- github: create_issue, list_pull_requests, merge_pull_request');
        expect(inventory).toContain('- linear: create_issue, search_issues');
        expect(inventory).toContain('- slack: send_message');
    });

    test('is empty at the threshold, where every tool is sent in full instead', () => {
        const few = DEFERRING_TOOLS.slice(0, MCP_TOOL_DEFER_THRESHOLD);

        expect(buildMcpInventoryForPrompt(few)).toBe('');
        expect(extendMcpCatalog(undefined, few).upfront).toBe(MCP_TOOL_DEFER_THRESHOLD);
        expect(extendMcpCatalog(undefined, DEFERRING_TOOLS).upfront).toBe(0);
    });

    test('is carried unchanged into a rebuilt prompt', () => {
        const inventory = buildMcpInventoryForPrompt(DEFERRING_TOOLS);

        expect(persistedMcpInventory(`You are Pipali.\n${inventory}\n\n# Next section`)).toBe(inventory);
        expect(persistedMcpInventory('You are Pipali.')).toBe('');
    });

    test('carries names only, never schemas or descriptions', () => {
        const inventory = buildMcpInventoryForPrompt(DEFERRING_TOOLS);
        expect(inventory).not.toContain('Create a new issue in a GitHub repository');
        expect(inventory).not.toContain('properties');
    });

    /**
     * Guards the token cost of the inventory, which every request above the
     * threshold pays. Measured with o200k_base: a ~40-token fixed preamble plus
     * ~3.5 tokens per tool at realistic name lengths, so ~320 tokens for an
     * 80-tool install. The marginal cost below is in characters, which tracks
     * tokens closely here and needs no tokenizer dependency.
     */
    test('stays compact as installs grow', () => {
        const install = (count: number) => Array.from({ length: count }, (_, i) =>
            makeTool(`server-${i % 4}`, `list_calendar_events_${i}`, `Description of tool ${i} that must not be indexed`)
        );
        const perTool = (buildMcpInventoryForPrompt(install(120)).length - buildMcpInventoryForPrompt(install(60)).length) / 60;
        expect(perTool).toBeLessThan(30);
    });
});

/** A conversation whose persisted system prompt was written with these tools connected */
function startedWith(mcpTools: ToolDefinition[]): { steps: ATIFStep[]; catalog: McpCatalog } {
    return {
        steps: [step({ source: 'system', message: `You are Pipali.\n\n${buildMcpInventoryForPrompt(mcpTools)}` })],
        catalog: extendMcpCatalog(undefined, mcpTools),
    };
}

const step = (fields: Partial<ATIFStep>): ATIFStep => ({ step_id: 1, timestamp: '2026-01-01T00:00:00.000Z', source: 'user', message: '', ...fields });

const searched = (query: string, catalog: McpCatalog) => step({
    source: 'agent',
    tool_calls: [{ tool_call_id: 'c1', function_name: SEARCH_TOOLS_TOOL_NAME, arguments: { query } }],
    observation: { results: [{ source_call_id: 'c1', content: searchTools({ query }, catalog.tools.slice(catalog.upfront)).compiled }] },
});

const added = (server: string, count: number) =>
    Array.from({ length: count }, (_, i) => makeTool(server, `action_${i}`, `${server} action ${i}`));

const names = (tools: ToolDefinition[]) => tools.map(tool => tool.name);

describe('the external tools a conversation sends', () => {
    /** Any changed byte here makes the provider read the whole conversation again uncached */
    test.each([
        { start: 'every tool in full', tools: TOOLS },
        { start: 'the tools behind search', tools: DEFERRING_TOOLS },
    ])('stay the same as servers connect, drop and return, across a reload, starting with $start', ({ tools }) => {
        const { steps, catalog } = startedWith(tools);
        const history = [...steps, searched('notion', catalog)];
        const sent = JSON.stringify(advertisedMcpTools(catalog, history));

        let current = catalog;
        for (const connected of [[...tools, ...added('posthog', 4)], [], tools.slice(1), [...tools].reverse()]) {
            const saved = JSON.parse(JSON.stringify({ routine: 'kept', ...mcpCatalogExtra(extendMcpCatalog(current, connected)) }));
            current = readMcpCatalog(saved)!;
            expect(JSON.stringify(advertisedMcpTools(current, history))).toBe(sent);
        }
    });

    test('grow by the tools a search lists, in the order they were loaded', () => {
        const { steps, catalog } = startedWith(DEFERRING_TOOLS);
        const grown = extendMcpCatalog(catalog, [...DEFERRING_TOOLS, ...added('aha', 2)]);
        const history = [...steps, searched('send_message', grown), searched('aha', grown), searched('merge', grown)];

        expect(names(advertisedMcpTools(grown, history))).toEqual([
            SEARCH_TOOLS_TOOL_NAME, 'slack__send_message', 'aha__action_0', 'aha__action_1', 'github__merge_pull_request',
        ]);
    });

    test('take a later tool through search, even in a chat that started with none', () => {
        const { steps, catalog } = startedWith([]);
        expect(names(advertisedMcpTools(catalog, steps))).toEqual([SEARCH_TOOLS_TOOL_NAME]);

        const grown = extendMcpCatalog(catalog, TOOLS);
        expect(advertisedMcpTools(grown, steps)).toEqual(advertisedMcpTools(catalog, steps));
        expect(names(advertisedMcpTools(grown, [...steps, searched('linear', grown)]))).toContain('linear__create_issue');
    });

    test('leave out a tool called by name without a search', () => {
        const { steps, catalog } = startedWith(DEFERRING_TOOLS);
        const called = step({ source: 'agent', tool_calls: [{ tool_call_id: 'c1', function_name: 'slack__send_message', arguments: {} }] });

        expect(names(advertisedMcpTools(catalog, [...steps, called]))).toEqual([SEARCH_TOOLS_TOOL_NAME]);
    });

    test('take new parameters from a server that changed them, but not a new description', () => {
        const catalog = extendMcpCatalog(undefined, TOOLS);
        const [first, second, ...rest] = TOOLS as [ToolDefinition, ToolDefinition, ...ToolDefinition[]];
        const reparameterized = { ...first, schema: { type: 'object', properties: { repo: { type: 'string' } } } };

        expect(extendMcpCatalog(catalog, [first, { ...second, description: 'Reworded' }, ...rest])).toBe(catalog);
        expect(extendMcpCatalog(catalog, [reparameterized, second, ...rest]).tools).toEqual([reparameterized, second, ...rest]);
    });
});

describe('resolveMcpInventoryContext', () => {
    /** One turn of the research runner: grow the catalog, then append what changed */
    function runTurn(
        chat: { steps: ATIFStep[]; catalog: McpCatalog },
        connected: ToolDefinition[],
        isConnecting: (server: string) => boolean = () => false,
    ) {
        const catalog = extendMcpCatalog(chat.catalog, connected);
        const { systemSteps } = resolveMcpInventoryContext({ steps: chat.steps, catalog, connected, isConnecting });
        return {
            catalog,
            announced: systemSteps.map(({ message }) => message).join(),
            steps: [...chat.steps, ...systemSteps.map(({ message, extra }) => step({ source: 'system', message, extra }))],
        };
    }

    test.each([
        { start: 'every tool in full', tools: TOOLS },
        { start: 'the tools behind search', tools: DEFERRING_TOOLS },
    ])('announces what connected and what dropped, once each, starting with $start', ({ tools }) => {
        const connected = runTurn(startedWith(tools), [...tools, ...added('posthog', 2)]);
        expect(connected.announced).toBe('# External Tools changed\n\nConnected:\n- posthog: action_0, action_1\nUse tool search to load the ones you need.');

        const unchanged = runTurn(connected, [...added('posthog', 2), ...tools]);
        expect(unchanged.announced).toBe('');

        const dropped = runTurn(unchanged, tools);
        expect(dropped.announced).toBe('# External Tools changed\n\nDisconnected:\n- posthog: action_0, action_1');
    });

    test('lists every tool to a chat that was told of none', () => {
        const turn = runTurn(startedWith([]), TOOLS);

        expect(turn.announced).toContain('- slack: send_message\nUse tool search to load the ones you need.');
        expect(runTurn(turn, TOOLS).announced).toBe('');
    });

    test('does not point at search for returning tools the chat already has', () => {
        const back = runTurn(runTurn(startedWith(TOOLS), []), TOOLS);

        expect(back.announced).toContain('- slack: send_message');
        expect(back.announced).not.toContain('tool search');
    });

    test('says nothing of a server that is still connecting, as after an app restart', () => {
        const chat = startedWith(DEFERRING_TOOLS);

        expect(runTurn(chat, [], () => true).announced).toBe('');
        expect(runTurn(chat, [], server => server !== 'slack').announced).toBe('# External Tools changed\n\nDisconnected:\n- slack: send_message');
    });

    test('announces again what a compaction dropped from context', () => {
        const chat = runTurn(startedWith(DEFERRING_TOOLS), [...DEFERRING_TOOLS, ...added('posthog', 1)]);
        const compacted = { ...chat, steps: [...chat.steps, step({ message: 'Summary', extra: { is_compaction: true } })] };

        expect(runTurn(compacted, [...DEFERRING_TOOLS, ...added('posthog', 1)]).announced).toContain('- posthog: action_0');
    });
});

describe('toOpenaiTools', () => {
    test('sends MCP tools non-strict, as their schemas use formats strict mode refuses', () => {
        const schema = { type: 'object', properties: { data: { type: 'string', format: 'byte' } } };
        const [mapped] = toOpenaiTools([{ ...makeTool('files', 'upload', 'Upload a file'), schema }]) ?? [];

        expect(mapped).toMatchObject({ type: 'function', name: 'files__upload', parameters: schema, strict: false });
    });
});

describe('getFunctionCallName', () => {
    test('rejoins namespaced calls into the server__tool convention', () => {
        expect(getFunctionCallName({ name: 'create_issue', namespace: 'github' })).toBe('github__create_issue');
    });

    test('passes plain calls through unchanged', () => {
        expect(getFunctionCallName({ name: 'search_web' })).toBe('search_web');
        expect(getFunctionCallName({ name: 'github__create_issue', namespace: null })).toBe('github__create_issue');
    });
});
