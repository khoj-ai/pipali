# Pipali Self-Query API
Default Base URL: `http://127.0.0.1:6464/api`. If not running there, find where the bun server is running yourself.

`GET /api/openapi.json` lists every endpoint with its path parameters, query parameters and request body schema, generated from the running server's routes. Response bodies are not described. The document is large, so extract the paths or schemas you need from it, e.g. with bun.

Query with `shell_command`, using the bundled `bun` or `uv` runtimes (both are always on PATH). Use `execution_mode: "direct"` if hit sandbox restrictions and to perform unsafe/modifying operations.

What follows is behavior the schemas do not show.

## Conversations
- `GET /api/conversations?q=<query>`: words match in any order across turns (quote a phrase to match verbatim); an id or `pipali://chat/<id>` link returns that chat first, then chats mentioning it
- `GET /api/chat/{conversationId}/history` holds the full message history and metadata like cost and tokens. It can be large
- Delegated conversations have `parentConversationId` set to the conversation that started them. Read one with `inspect_task`, or pull just the parts you need from its history

## Automations (Routines)
Example body for `POST /api/automations`:
```json
{
  "name": "Weekly report",
  "prompt": "Draft my weekly project update email",
  "triggerType": "cron",
  "triggerConfig": { "type": "cron", "schedule": "0 9 * * 1", "timezone": "America/New_York" }
}
```

- `triggerConfig` must match `triggerType`. Omit both or set them `null` for a manual-only routine
- `triggerConfig.startDate`: the schedule fires only from that date on, read in `timezone` (else system local time). Omit to start right away
- `PUT /api/automations/{id}` replaces `triggerConfig` whole, so send every field it should keep
- A schedule with both day of month and day of week set fires when either matches: `0 10 1-7 * 1` runs on the 1st to 7th and every Monday. The first Monday of each month is `0 10 * * 1#1`
- `historyMode`: what a run is given of the routine's earlier runs. `"all"` (every run), `"summarized"` (one rolling summary of older runs plus the latest `historyRuns` runs whole) or `"fresh"` (none). The conversation keeps every run either way. New routines default to `"summarized"` with `historyRuns` 3. `historyRuns` 0 keeps the summary alone
- `GET /api/automations` lists each routine's `upcomingRuns`, the next three times its schedule fires

## MCP Servers (Tools)
- `path` is the command to run (stdio) or URL (http). The command is called with bunx/uvx/no prefix, auto-inferred
- `confirmationMode` defaults to `"always"`. `enabledTools` omitted enables every tool
- Responses never carry secret values: `hasApiKey` and `hasOAuthClientSecret` say whether each is set, and `env` maps each variable name to null
- In `PUT /api/mcp/servers/{id}`, a secret left out is kept, a string replaces it and null clears it. An `env` value of null keeps that variable's stored value, and a variable left out of `env` is removed
- `POST /api/mcp/servers` and `PUT /api/mcp/servers/{id}`: the user sees what the server runs or what changes and approves it first. A change to `description` alone applies without asking. The same changes from the Tools page are theirs to make and apply without asking

## Sandbox
- `PUT /api/user/sandbox`: a list you send replaces the stored one. The built-in defaults stay either way
- The user sees the change and approves it before it applies. The same change from the Settings > Permissions page is theirs to make and applies without asking

## Email recipients
- `accountEmail`, the address the user signed in with, needs no approval
- `POST /api/email-recipients` with `{"email": "name@example.com"}`: the address is sent an email to approve. `email_user` can send to it once its `status` is `allowed`. Posting a `pending` address again resends that email. The user can add up to 10
- A `stopped` address turned emails off. Only its owner can turn them back on, from the link in any email they got
- `PATCH /api/email-recipients/{id}` with `{"autoApprove": true}`: `email_user` sends to it without asking the user each time. Off for a new address
- `DELETE /api/email-recipients/{id}`: removes it

## Changes the user approves
For MCP server, sandbox and email recipient changes, a change the user declines answers 403, one they leave unanswered 408, and 409 means there was no live task to ask them from, or the setting changed while they decided. Nothing changes in each case.
