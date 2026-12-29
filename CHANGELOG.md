# Changelog

## 0.14.0

### 🎁 New
- Manage billing in app: buy credits, set spend limits and turn on auto top-up in Settings → Billing. Out of credits mid-task? Top up in the chat and carry on
- Pipali can email teammates and your other inboxes. Add an address in Settings → Permissions, and its owner approves it first

### 🧪 Improve
- Cleaner, quieter look with clearer live progress and sidebar status dots
- Simpler model choices: Auto, Flagship, Balanced or Lite. Your existing chats and routines move to the matching tier, or to Auto if they used a Flagship model
- Pipali loads browser and other MCP tools only when a chat needs them
- Dashboard links open with you already signed in
- Open file links anywhere Pipali can read, like a second drive
- Reading pages on your own network, like an internal wiki, is faster
- Pick a neutral voice for Pipali, as well as female or male, in Settings → Permissions
- Safer tools: MCP tools you switch off can no longer be used, and Pipali no longer opens Windows network share paths

### 🛠️ Fix
- Voice mode stops listening and shows why when out of credits or signed out
- Your computer can sleep again once Pipali finishes working
- MCP tool servers that stop unexpectedly restart on their own
- Home and new chats open even when hardware acceleration is off

## 0.13.0

### 🎁 New
- Search across chats by words, phrases, or links and jump straight to the match
- View and manage running background tasks right from the chat bar
- Pair another browser with a code to answer Pipali's approval prompts

### 🧪 Improve
- Cleaner sidebar with last-active times and date-grouped history
- Much faster loading for long chats and large chat histories
- Phone notifications arrive only when you're away from your computer
- Voice mode stays listening for up to an hour
- Stronger security: Pipali asks before changing your MCP tool servers, keeps saved secrets hidden, and explains browser scripts before running them

### 🛠️ Fix
- Message box stays above the keyboard on phones, and drafts survive reloads
- Local Ollama thinking models work, and switching models mid-chat no longer fails
- App waits until ready on launch instead of opening a blank window

## 0.12.0

### 🎁 New
- Choose how much of its past runs each routine remembers: all of it, a rolling summary, or none
- Find text in the file viewer, and open file links at the exact line or passage

### 🧪 Improve
- Smoother, more responsive chat, especially in long conversations
- Safer approvals: "don't ask again" for shell commands applies only to that folder, and Pipali asks before reading pages on your local network
- Easier MCP tool selection, and see why an MCP tool server failed to connect
- Questions Pipali asks you show as cards in its trajectory

### 🛠️ Fix
- Editing or deleting a message stops the reply it was getting
- See why a model declined to respond, instead of an empty reply
- Shell commands stop at their time limit instead of hanging
- Large images no longer break a conversation
- Creating and editing Word and Excel documents works again
- Sandboxed commands and file writes on Windows no longer fail or ask for approval in temp folders

## 0.11.0

### 🎁 New
- Sandbox shell commands on Windows, so they no longer need your approval each time
- View Word documents in the in-app file viewer
- Start routines from a future date

### 🧪 Improve
- Enable voice mode by default, with a much more reliable wake word
- Tasks can run much longer before hitting the step limit
- Harden sandboxing to ensure safer and more reliable work by Pipali
  - Pipali needs user approval to change its own sandbox permissions
  - Stricter checks before Pipali reads or writes files without asking
  - On macOS, sandboxed commands need your approval to reach your local network
  - On Linux, commands ask before running unsandboxed when bubblewrap, socat or ripgrep is missing

### 🛠️ Fix
- Fix Windows auto-updates, and show when one fails
- The file viewer and chat images work on Windows
- pipali:// links open the linked chat when clicked inside the app
- Double-clicking send no longer stops the reply it started
- Routines keep their timezone and schedule through edits, and don't show "Overdue" after running
- Background task answers display and delete correctly in chat

## 0.10.0

### 🎁 New
- View files directly in the app. Click file links to view them in chat right side panel.
- Copy, edit messages and fork conversations for more efficient workflow control.
- Get notified on your phone when Pipali finishes a task or needs approvals. Install Pipali PWA and Enable in Settings

### 🧪 Improve
- Make live chat UX more lively: Live stream each step and track time taken by each task
- Improve UX on phones: Pull to refresh, edge-to-edge display, roomier touch targets, screen awake while voice mode in listening
- Pick a model for each routine instead of always using your default
- Ensure app stays fast even with a long chat history
- Choose between a male or female voice for voice mode

### 🛠️ Fix
- Voice readouts no longer hiss or stutter, especially on phones
- Require explicitly saying "Pipali…" to cut in to avoid inadvertently interrupting Pipali mid-readout
- Routine confirmations appear immediately instead of up to 30 seconds late

## 0.9.0

### 🎁 New
- Memory — Pipali now remembers things across conversations, so it will tune itself to your preferences, use-cases and environment over time. Review, delete, or turn memories entirely off from Settings → Permissions.

### 🧪 Improve
- Built-in skills now stay up to date with new app releases (your own edits are kept)
- Shorter, more readable file paths shown on Windows

### 🛠️ Fix
- Fix blank app window on newer Linux distros (Arch, Fedora, Debian 13)
- Fix sign-in and browser links not opening from the Linux app on some desktops
- Access Pipali over Tailscale or a reverse proxy again (start app with `PIPALI_TRUSTED_HOSTS` env var set to server name)
- Chats sync after app reconnects (e.g. when your Pipali phone progressive web app wakes from sleep)

## 0.8.0

### 🎁 New
- Voice mode — Assign tasks and provide guidance with voice, so your hands, eyes stay free. Use earbuds to step away from your desk (go cook, read, caffeinate). In Ask first mode, Pipali will chime and wait when it needs your attention. Enable voice mode via Settings/Permissions.
- Background tasks - Pipali can now delegate tasks to background chats or terminals. So it stays available to chat while they work. Parallelize research or manage multiple coding sessions (e.g. claude, codex) from a single Pipali chat.

### 🧪 Improve
- Improve UX: Sidebar collapses to an icon rail, chat text can be resized and messages and images get more space

### 🛠️ Fix
- MCP tool servers will automatically reconnect on temporary connection issues

## 0.7.0

### 🎁 New
- Search inside PDFs, Word, Excel, PowerPoint, and OpenDocument files
- Connect Google Workspace MCP servers with OAuth

### 🧪 Improve
- Smarter MCP tool loading to keep responses fast with many servers connected
- Full markdown rendering in the reasoning trajectory
- App opens automatically after login in the browser

### 🛠️ Fix
- Inline math equations now render correctly from more AI models

## 0.6.0

### 🎁 New
- Use Ollama, OpenRouter and other OpenAI Responses compatible API by setting OPENAI_BASE_URL
- Connect OAuth-secured MCP servers like Slack, Google Workspace and Notion from the Tools page

### 🧪 Improve
- Stream chat responses for a faster, readable chat UX
- Error responses shown as dismissible cards with copyable details instead of raw text

### 🛠️ Fix
- Make Pipali app work on Ubuntu, Debian again
- Multiple, same turn edits to the same file no longer overwrite each other

## 0.5.2

### 🧪 Improve
- App loads faster and uses much less space
- Pause or resume a routine directly from its card on the Routines page
- Enable or disable an MCP server directly from its card on the Tools page
- Refreshed tool card layout with clearer titles, status, and color-coded risk on the Tools page
- Sharper trajectory preview that highlights the latest step's messages and tool calls
- GPT models share progress updates more consistently during long-running jobs

### 🛠️ Fix
- Shell commands no longer break on literal `$` characters

## 0.5.1

### 🎁 New
- Model selector now shows tier, tagline, and cost tier to help you choose the right model
- Clear finished tasks from home page in one click with new bulk dismiss action
- Attach files when answering confirmation questions and Pipali will receive them

### 🧪 Improve
- Home page no longer shows tasks you've already seen finish, only unseen completed tasks appear
- Visually distinguish queued messages when sent mid-run
- Pipali can fetch fresh webpage content for time-sensitive pages like news, prices, or status updates

### 🛠️ Fix
- Model shown in model selector always stays in sync when switch conversations

## 0.5.0

### 🎁 New
- Use the app in French, German, Japanese, or Simplified Chinese
- Schedule an automation on multiple days of the week

### 🧪 Improve
- Resize app icon to follow Apple styling guidelines on macOS
- Reveal app window when clicking the dock icon while hidden to tray
- Allow expanding tool call details before result arrives in trajectory outline view
- Make GPT models emit user-friendly progress updates while working
- Handle very long webpages consistently without truncating too early
- Continue or dismiss directly from the inline add-credit dialog in chat
- Show clear, actionable error when your access expires during a chat

### 🛠️ Fix
- Consistently scroll to last message and avoid sporadic blank screen when open conversation
- Fix shell tool escaping to run more inline scripts written by Pipali
- Fix duplicate rendering of shell command output on interrupt
- Fix duplicate rendering of math equations

## 0.4.0

### 🎁 New
- Copy link, messages, or raw trace of any chat from the sidebar menu
- Toggle which skills are visible to Pipali from the skills page

### 🧪 Improve
- Click Pipali OS notification to open the app to that conversation on Windows and Mac
- Show app version and what's new in app from user profile menu in sidebar

### 🛠️ Fix
- Enable Pipali to use Chrome browser on more machine setups
- Fix shell sandbox to allow reads from the temp directory

## 0.3.0

### 🎁 New
- Empower Pipali to help you onboard, navigate it and re-configure itself
  You can now just ask Pipali to find/refer to old chats, create routines and connect to mcp tools
- Pin conversations to home page for easy, quick access
- Stream task and automation runs in real-time across multiple devices

### 🧪 Improve
- Improve the routines page UX with sticky controls, better icons and concise schedules
- Add ability to jump through user/ai chat messages using new message navigator
- Reduce OS permission triggers on Mac by not touching sensitive directories
- Show full intermediate responses and cycle detail level of each item in train of thought

### 🛠️ Fix
- Show cause of failure to connect to MCP server on tools page
- Update user name in sidebar if changed in Google or settings page

## 0.2.3

### 🎁 New
- Search across all your chat messages from the chat switcher
- Set custom titles on conversations to make them easy to find

### 🧪 Improve
- Keep Device Awake preference now persists across app restarts
- Make task runs more robust by retrying on unexpected response
- Improve rendering of nested lists in messages

### 🛠️ Fix
- Auto scroll train of thought when near bottom and expanded
- Show guidance with confirmations instead of sending a new message

## 0.2.2

### 🎁 New
- Sign Windows desktop app so no more SmartScreen warnings on install

### 🧪 Improve
- Use platform recommended chat model by default until you pick one

### 🛠️ Fix
- Fix Linux AppImage builds

## 0.2.1

### 🧪 Improve
- Make confirmation dialogs and toasts more compact and readable
- Show Chrome browser usage steps in train of thought for easier understanding
- Simplify MCP server confirmation mode descriptions

### 🛠️ Fix
- Show actionable error page when something goes wrong in the app
- Fix compatibility with older Safari versions

## 0.2.0

### 🎁 New
- Attach files to chat via drag-and-drop, copy-paste or the attach button

### 🧪 Improve
- Three detail levels (outline, summary, detail) in train of thought dropdown
- Show tool count per category on home page task cards
- Make task overview on chat page more visually informative
- Improve image generation and file tool rendering in train of thought
- More personal home greeting with tips in chat input placeholder
- Add playful animation to empty state that reacts to your input

### 🛠️ Fix
- Prevent database corruption from partial migration failures
- Allow opening web links from train of thought on desktop app

## 0.1.1

### 🎁 New
- Use Pipali on Linux
- Interact with Claude models, like Opus, via the platform
- Ask Pipali to email you, especially useful with Routines (e.g. get a weekly report in your inbox)

### 🧪 Improve
- Better handling of dates near midnight for more accurate scheduling
- Fallback to default model if a previously used model is deleted

### 🛠️ Fix
- Fix opening links from chat on the desktop app

## 0.1.0

The first release of Pipali!

### 🏔️ Work Async
- Assign Pipali tasks and go grab a coffee. Track progress, give feedback and get notified when it needs your attention

### 📑 Create Polished Deliverables
- Turn messy inputs into shareable outputs — briefs, decision memos, project updates, meeting notes and spreadsheets

### ⏱️ Automate Routine Work
- Set up tasks on a schedule or trigger them manually. "Draft my weekly project update email", "Sync my ledger on the 1st of every month"

### 🎓 Teach It Your Workflows
- Create skills for all your custom workflows — where to find project documents, which accounting method to follow or your email organization policy

### 🛠️ Connect Your Tools
- Integrate Jira, Linear, Slack and more via MCP. Pipali can create issues, post messages and interact with external APIs on your behalf
- Use the right AI model for the right task. Model access provided through the Pipali Platform — Single Sign On, no API key setup needed

### 🦺 Run Safely
- Commands run in a local sandbox that restricts file and network access. Commands needing broader access require your explicit approval
- Desktop app for Mac and Windows with system tray
