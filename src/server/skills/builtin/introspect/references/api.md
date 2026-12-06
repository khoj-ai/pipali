# Pipali Self-Query API
Default Base URL: `http://127.0.0.1:6464/api`. If not running there, find where the bun server is running yourself.

Query these with `shell_command`, using the bundled `bun` or `uv` runtimes (both are always on PATH). Use `execution_mode: "direct"` if hit sandbox restrictions and to perform unsafe/modifying operations.

## Conversations
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/conversations` | List all conversations. Supports `?q=<term>` for full-text search |
| GET | `/chat/:conversationId/history` | Full message history and metadata like cost, tokens |

Delegated conversations have `parentConversationId` set to the conversation that
started them. Read one with `inspect_task`, or pull just the parts you need from
`/chat/:conversationId/history`.

## Models
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/models` | All available chat models |
| GET | `/user/model` | User's currently selected model |

## Skills
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/skills` | All currently loaded skills, including hidden skills and visibility state |

## Automations
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/automations` | List all automations with trigger configs and status |
| GET | `/automations/:id` | Get automation details |
| POST | `/automations` | Create automation (see schema below) |
| PUT | `/automations/:id` | Update automation (see schema below) |
| DELETE | `/automations/:id` | Delete automation |
| POST | `/automations/:id/pause` | Pause automation |
| POST | `/automations/:id/resume` | Resume automation |
| POST | `/automations/:id/trigger` | Manually trigger automation |
| GET | `/automations/:id/executions` | Get execution history |

### Create/Update Automation Schema
```json
{
  "name": "Weekly report",
  "prompt": "Draft my weekly project update email",
  "triggerType": "cron",
  "triggerConfig": { "type": "cron", "schedule": "0 9 * * 1", "timezone": "America/New_York" }
}
```

- `triggerType`: `"cron"` or `null` (manual-only)
- `triggerConfig`: must match `triggerType`. Omit or set `null` for manual-only routines
- `triggerConfig.startDate`: optional `"YYYY-MM-DD"`. The schedule fires only from that date on, read in `timezone` (else system local time). Omit to start right away
- PUT replaces `triggerConfig` whole, so send every field it should keep
- A schedule with both day of month and day of week set fires when either matches: `0 10 1-7 * 1` runs on the 1st to 7th and every Monday. The first Monday of each month is `0 10 * * 1#1`
- `historyMode`: what a run is given of the routine's earlier runs. `"all"` (every run), `"summarized"` (one rolling summary of older runs plus the latest `historyRuns` runs whole) or `"fresh"` (none). The conversation keeps every run either way. New routines default to `"summarized"` with `historyRuns` 3
- `historyRuns`: 0 to 20, used by `"summarized"`. 0 keeps the summary alone
- GET `/automations` lists each routine's `upcomingRuns`, the next three times its schedule fires

## MCP Servers (Tool Integrations)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/mcp/servers` | List all MCP servers with connection status |
| GET | `/mcp/servers/:id` | Get server details |
| POST | `/mcp/servers` | Add MCP server (see schema below). The user sees what it runs and approves it before it is added |
| PUT | `/mcp/servers/:id` | Update server config (partial schema). The user sees the change and approves it before it applies |
| DELETE | `/mcp/servers/:id` | Remove MCP server |
| POST | `/mcp/servers/:id/test` | Test server connection |
| GET | `/mcp/servers/:id/tools` | List tools provided by a server |

### Create MCP Server Schema
```json
{
  "name": "github",
  "transportType": "stdio",
  "path": "@modelcontextprotocol/server-github",
  "description": "Interact with GitHub",
  "env": { "GITHUB_TOKEN": "ghp_..." },
  "confirmationMode": "unsafe_only",
  "enabled": true,
  "enabledTools": ["create_issue", "list_issues"]
}
```

- `name`: lowercase alphanumeric with dashes/underscores
- `transportType`: `"stdio"` or `"http"`
- `path`: command to run (stdio) or URL (http). The command is called with bunx/uvx/no prefix, auto-inferred
- `confirmationMode`: `"always"` (default), `"unsafe_only"`, or `"never"`
- `enabledTools`: optional whitelist of tool names. Omit to enable all
- Responses never carry secret values: `hasApiKey` and `hasOAuthClientSecret` say whether each is set, and `env` maps each variable name to null
- In `PUT /api/mcp/servers/{id}`, a secret left out is kept, a string replaces it and null clears it. An `env` value of null keeps that variable's stored value, and a variable left out of `env` is removed

An addition or change the user declines answers 403, one they leave unanswered 408, and 409
means there was no live task to ask them from, or the server changed while they decided.
The MCP servers are unchanged in each case. A change to `description` alone applies without
asking. The same changes from the Tools page are theirs to make and apply without asking.

## Sandbox
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/user/sandbox` | Sandbox config (allowed/denied paths, domains) |
| PUT | `/user/sandbox` | Change the sandbox config. The user sees the change and approves it before it applies |

PUT fields, all optional: `enabled`, `allowedWritePaths`, `deniedWritePaths`,
`deniedReadPaths`, `allowedDomains`, `allowLocalBinding`. A list you send replaces the
stored one; the built-in defaults stay either way. A change the user declines answers 403,
one they leave unanswered 408, and 409 means there was no live task to ask them from, or
the settings changed while they decided. Permissions are unchanged in each case. The same change from the Settings > Permissions
page is theirs to make and applies without asking.

## Memory
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/memory/settings` | Get memory settings, including `memoriesEnabled` |
| PUT | `/memory/settings` | Update memory settings |
