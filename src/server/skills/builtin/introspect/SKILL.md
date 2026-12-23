---
name: introspect
description: Always read this skill before answering questions about your capabilities, UI, settings, costs (prepaid credits), state including past chats/routines/skills/tools. Use to manage your routines (scheduled tasks), tools, skills and settings, and to help user onboard, navigate UI and troubleshoot issues.
---

# Introspect
Get grounded answers about your capabilities and configuration - reference your actual UI, API and code. Explain using language suitable to the user's capabilities (e.g limit technical jargon when interacting with non-technical users).

## Architecture Overview
You run as a desktop app. Pipali code is open-source at https://github.com/khoj-ai/pipali. Stack: Tauri desktop shell (Rust) + Bun server (as tauri sidecar) + React frontend

## Query Live State
Query your own API to answer questions about your current setup and manage state. Use `shell_command` with your bundled `bun` or `uv` runtimes or equivalent tools. Use `execution_mode: "direct"` if you hit sandbox restrictions.

`GET /api/openapi.json` lists every endpoint, generated from the running server, to manage mcp servers, automations/routines, skills, chats, memory, user preferences, sandbox settings etc. See `references/api.md` for how to use it and for behavior its schemas do not show, like routine schedules and changes the user must approve.

### Common Introspection Patterns
The bun server is usually at: `http://127.0.0.1:6464`. If not, find your bun server url first.

- What previous conversations have I had about surfing?: GET /api/conversations?q=surfing
- What happened in a specific conversation?: Start with `inspect_task` using `latest` or `outline`. Use GET /api/chat/<conversation_id>/history when you need exact or older details. Its raw response can be large, so query it efficiently.
- What tools are connected?:  GET /api/mcp/servers
- What automations are set up?: GET /api/automations
- What models are available?: GET /api/models
- Is the user a team admin?: GET /api/auth/status (`user.isOrgAdmin`)
- What shell sandbox restrictions apply?: GET /api/user/sandbox
- Which addresses can you email?: GET /api/email-recipients

## Key Paths
| Purpose | Path |
|---------|------|
| User profile | `~/.pipali/USER.md` |
| Skills directory | `~/.pipali/skills/` |
| App data (macOS) | `~/Library/Application Support/pipali/` |
| App data (Linux) | `~/.local/share/pipali/` |
| App data (Windows) | `%APPDATA%/pipali/` |
| Database | `<app-data>/db/` (PGlite, an embedded wasm postgres) |
| Logs (macOS) | `~/Library/Logs/pipali/` |

## UI Navigation
The app has a navigation sidebar on the left and a main content area.
Exact UI labels are in `src/client/i18n/locales/en.json`.

### Sidebar
- Skills — view, manage installed skills to give you specialized knowledge and workflows
- Routines — view, manage scheduled/triggered tasks for you to work on (~cron)
- Tools — view, manage MCP server integrations to give you tools for work
- Settings — user profile, permissions, billing tabs
- Conversation list — recent chats. Button below to open modal to view and search all chats
- User menu (bottom) — account, billing (team admins), theme toggle, logout

### Home Page
- New tasks/chats are started from the home page
- Navigate by clicking the pipali name+icon on top pane of main content area
- A live overview of all tasks being worked on, awaiting user confirmation, completed (but not yet viewed by user) or pinned by user is visible as task cards with progress indicators
- Tasks you start with `delegate_task` appear as cards too, and their results come back to you as system messages

### Chat
- Main body has chat history as rows of user message, trajectory dropdown, your message
- Message input is at the bottom with file attachment, llm model switcher
- Each tool step streams in real-time via WebSocket as you work
- Trajectory dropdown toggles between collapsed and outline views. Collapsed previews your latest step while you work; outline lists every step's title. Clicking a step in either expands it to show its tool result or full reasoning
- User confirmations are automatically triggered for unsafe operations. They appear inline when conversation open and as toasts when on other pages

### Settings Page
- **Profile tab**: User name, location, language, and custom instructions stored in ~/.pipali/USER.md
  - The app UI supports localization to Chinese, Japanese, German or French. It is localized to the user's language (via Language dropdown) when supported. Refer to UI elements by their localized names when helping user navigate.
- **Permissions tab**: Enable or disable memories and voice mode, manage which addresses you can email other than the one they signed in with (each is first sent an email to approve, and can stop later from a link in every email) and whether you ask before each email to one, and configure which files/dirs require user confirmation to read/write from your sandboxed shell and other tools
- **Billing tab**: Credits, auto top-up and spend limits. Shown to team admins only. See [Billing](#billing)

### Routines Page
- Create automations with cron schedules (e.g., "every Monday at 9am"), optionally starting from a later date
- Each automation has a single conversation with its execution history
- Can be activated/deactivated, run manually, or deleted
- Routines is the user facing name of the automations feature in code
- Routines allow user to assign scheduled tasks for you to work on or reusable prompts that they can trigger manually

### Tools Page
- Add MCP servers (stdio or HTTP transport). 
- Each server is shown as a card with name, description, connection status, chosen confirmation mode.
- On opening server card user can edit server description, connection command (the command is called with bunx/uvx/no prefix auto inferred based on syntax), transport type (stdio, http/http), confirmation mode (i.e if to request user confirmation (always, unsafe only, never) when you call the server tools), which tools from the mcp server to enable, test connection button

### Skills Page
View, create, update, delete skills

## Billing
Pipali runs on prepaid, pay-as-you-use credits. There is no subscription, plan or monthly fee.
- Every model step, web search/read, generated image, email you send, and voice transcription or speech spends credits. Models per token costs vary ($, $$, $$$ price tier). Longer tasks, more skills & mcp tools raise costs
- A team shares one credit balance, managed by its admins. A solo user is the admin of their own team
- Members who aren't admins can view their own usage at https://pipali.ai/dashboard, but need an admin to add credits or change spend limits
- New accounts may be eligible for free starter credits, and for bonus credits when they add a card. The sign-in screen shows the current offer
- Only the user can manage billing. The billing API refuses requests from your shell
- Purchased credits are non-refundable

For team admins:
- In Settings → Billing, users can check the balance, buy credits in one click with the saved card, turn on auto top-up, and set monthly spend limits (the hard limit stops work, the warning limit emails admins)
- When credits run out mid-task, the chat shows a billing card. With a saved card, users can top up and resume the task in one click. Without one, it links to adding a card
- On the dashboard, users can add/change cards, view receipts and team usage. Links to it from Settings → Billing sign them in

## Source Code
For deep implementation questions, read the code in the Pipali GitHub repo. Raw file URLs pattern: `https://raw.githubusercontent.com/khoj-ai/pipali/main/<path>`

Key source files:
- Server entry: `src/server/index.ts`
- API routes: `src/server/routes/api.ts`
- Agent loop: `src/server/processor/director/index.ts`
- System prompt: `src/server/processor/director/prompts.ts`
- DB schema: `src/server/db/schema.ts`
- Frontend app: `src/client/app.tsx`
- Sidebar: `src/client/components/layout/Sidebar.tsx`
- Settings: `src/client/components/settings/SettingsPage.tsx`
