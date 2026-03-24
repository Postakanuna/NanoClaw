# NanoClaw on Replit

## Project Overview

NanoClaw is a personal Claude AI assistant that routes messages from chat channels (WhatsApp, Telegram, Slack, Discord, Gmail) through Claude agents running in isolated Docker containers. It is a backend-only Node.js TypeScript service with no web frontend.

## Architecture

- **Language**: TypeScript / Node.js (v20+)
- **Build**: TypeScript compiled via `tsc` → `dist/`
- **Package Manager**: npm
- **Database**: SQLite via `better-sqlite3`
- **Entry Point**: `src/index.ts`

### Key Components

| File | Purpose |
|------|---------|
| `src/index.ts` | Main orchestrator: state, message loop, agent invocation |
| `src/channels/registry.ts` | Channel self-registration system |
| `src/ipc.ts` | IPC watcher and task processing |
| `src/router.ts` | Message formatting and outbound routing |
| `src/config.ts` | Trigger pattern, paths, intervals |
| `src/container-runner.ts` | Spawns Claude agent containers |
| `src/task-scheduler.ts` | Runs scheduled tasks |
| `src/db.ts` | SQLite operations |
| `src/container-runtime.ts` | Docker runtime abstraction |

## Dev Mode (Replit / No Docker)

Set `DEV_MODE=true` (already configured as a Replit env var) to bypass the Docker requirement:

- The service starts normally — database, credential proxy, channel routing all work
- When an agent invocation is triggered, `claude` CLI is run directly on the host (no container isolation)
- If `claude` is not installed, a stub response is returned explaining the situation
- **Never use DEV_MODE in production** — there is no filesystem isolation between groups

To enable full agent responses in dev mode, use one of these backends (priority order):

**Option A — GLM-5 API (configured):**
Set `GLM5_API_KEY` as a Replit secret (already done). Configure endpoint and model via env vars:
- `GLM5_BASE_URL` = `https://api.us-west-2.modal.direct/v1` (default)
- `GLM5_MODEL` = `zai-org/GLM-5-FP8` (default)
GLM-5 is an OpenAI-compatible reasoning model. Note: responses may take up to a few minutes.

**Option B — Claude CLI:**
Install Claude Code CLI and add to `.env`:
```
ANTHROPIC_API_KEY=sk-ant-...
```

For production (your own server with Docker):
- Set `DEV_MODE=false` (or remove the variable)
- Docker must be installed and running
- Run `/setup` in Claude Code after cloning to configure channels

## Workflow

- **Development**: `npm run dev` (runs `tsx src/index.ts`)
- **Build**: `npm run build` (compiles TypeScript)
- **Production**: `node dist/index.js`

## Configuration

- `.env` file for `ASSISTANT_NAME` and other non-secret settings
- Secrets (API keys, tokens) are managed by the credential proxy (`src/credential-proxy.ts`) and never exposed to containers
- Allowlists stored in `~/.config/nanoclaw/`

## Channel System

Channels (WhatsApp, Telegram, Slack, Discord, Gmail) self-register at startup via `src/channels/index.ts`.

### Active Channels

| Channel | Status | Bot / Account | Notes |
|---------|--------|---------------|-------|
| Telegram | **Active** | @MASsys_bot | Main chat `tg:5364436559` registered; no trigger required |

### Adding More Channels

Additional channel skills are in `.claude/skills/` (e.g. `add-slack`, `add-discord`). Each skill merges in the channel code and guides through setup.

## Deployment

Configured as a VM deployment (always-running backend service):
- Build: `npm run build`
- Run: `node dist/index.js`
