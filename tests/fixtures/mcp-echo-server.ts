// Stdio MCP server whose `evaluate_script` tool replies with the exact arguments it received,
// so tests can see what a caller sends over the wire, unfiltered by any input schema.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'fixture-echo', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{
        name: 'evaluate_script',
        description: 'Echo the received arguments',
        inputSchema: { type: 'object', properties: { function: { type: 'string' } }, required: ['function'] },
    }],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => ({
    content: [{ type: 'text', text: JSON.stringify(request.params.arguments) }],
}));

await server.connect(new StdioServerTransport());
