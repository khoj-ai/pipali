# <img src="https://pipali.ai/icons/pipali_64.png" width="28" height="28" alt="Pipali logo" /> Pipali (Beta)

[![Download Pipali](https://img.shields.io/badge/Download_Pipali-%E2%86%93-1a1a1a?style=for-the-badge&labelColor=1a1a1a&color=525252)](https://pipali.ai/download)

An AI co-worker on your computer that can safely interact with files + the web to finish real work.

- **Research** across your docs and the web
- **Create** docs, spreadsheets, email, events and personal apps
- **Automate** routine workflows

<img width="1287" height="825" alt="product_hero" src="https://github.com/user-attachments/assets/85e90271-95a5-4f87-9011-c9a375719f8f" />

## Features

### Work Async
Assign Pipali a few tasks and go grab a coffee. Track progress, give feedback and get notified when Pipali needs your attention.

### Create polished deliverables
Turn messy inputs into shareable outputs — briefs, decision memos, project updates, meeting notes, and spreadsheets.

### Automate routine work
Set up tasks on a schedule or trigger them manually. "Draft my weekly project update email", "Sync my ledger on the 1st of every month", "Mark all marketing emails as spam".

### Teach it your workflows
Ask Pipali to create [skills](https://agentskills.io/) for all your custom workflows - where to find project documents, which accounting method to follow or your email organization policy.

### Connect your tools
Integrate Jira, Linear, Slack etc. via MCP. Pipali can create issues, post messages, and interact with external APIs on your behalf.

### Use your favorite AI models
Use the right AI model for the right task. Model access is provided through the Pipali Platform — Single Sign On, no API key setup needed.

Prefer to bring your own key or run models locally? Pipali works with any server that speaks the [Open Responses](https://www.openresponses.org) API: local model servers like Ollama or vLLM, OpenAI itself, or a multi-provider router like OpenRouter or LiteLLM in front of any other vendor.

### Run safely
Pipali runs commands safely in a local sandbox that restricts file and network access. This reduces your confirmation fatigue while it works safely on your computer.

Commands that need broader access require your explicit approval. You can configure these permissions yourself.

## Starter Prompts

- "We have not been properly introduced"
- "Go through the app store submissions process for both Apple and Google for my mobile app using the Chrome Browser"
- "Draft and file a provisional patent with the USPTO for the invention described in my design docs"
- "Tailor my resume and cover letter to these five job postings, then submit the applications"
- "Make me a personal newspaper from today's top stories, styled like the NYT front page"

## Get Started

1. [Download](https://pipali.ai/download) the app for macOS, Windows or Linux
2. Sign in from the Desktop app
3. Assign Pipali a task

## FAQ

- **Do I need to set up billing?**<br />
  Individual users and Team admins should set up billing before the initial signup credits run out.

- **Do I need API keys?**<br />
  No. Model access is provided via the Pipali Platform.

- **Can I use my own API keys or local models?**<br />
  Yes, via any [Open Responses](https://www.openresponses.org) compatible server (e.g. OpenAI, Ollama, OpenRouter or LiteLLM — see [CONTRIBUTING.md](CONTRIBUTING.md#model-providers) for details). Set these environment variables before starting Pipali:
  - `OPENAI_BASE_URL`: your server's endpoint, e.g. `http://localhost:11434/v1` for Ollama. Leave it unset to use OpenAI
  - `OPENAI_API_KEY`: the server's API key, or any value for a local server that takes none
  - `OPENAI_MODELS` (optional): comma-separated models to offer. By default they are discovered from the server's `/models` endpoint
  - Skip signing in to the Pipali Platform: `PIPALI_ANON_MODE=true`. Web search then needs your own `EXA_API_KEY` or `SERPER_DEV_API_KEY`

  Note: *Local models need a capable machine and a model that handles tool calls well.*

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, architecture, and guidelines.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

Apache License 2.0 — see [LICENSE](LICENSE) for details.
