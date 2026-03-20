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

## Important: Docker Dependency

NanoClaw **requires Docker** to run Claude agents in isolated containers. In Replit's sandbox environment, Docker is not available, so the service will start but fail at the container runtime check.

To run NanoClaw fully:
- Docker must be installed and running on the host
- Or use the macOS Apple Container runtime (for Apple Silicon)
- Run `/setup` in Claude Code after cloning to install dependencies and configure channels

## Workflow

- **Development**: `npm run dev` (runs `tsx src/index.ts`)
- **Build**: `npm run build` (compiles TypeScript)
- **Production**: `node dist/index.js`

## Configuration

- `.env` file for `ASSISTANT_NAME` and other non-secret settings
- Secrets (API keys, tokens) are managed by the credential proxy (`src/credential-proxy.ts`) and never exposed to containers
- Allowlists stored in `~/.config/nanoclaw/`

## Channel System

Channels (WhatsApp, Telegram, Slack, Discord, Gmail) are installed as Claude Code skills (e.g. `/add-whatsapp`, `/add-telegram`). They self-register at startup via `src/channels/index.ts`.

## Deployment

Configured as a VM deployment (always-running backend service):
- Build: `npm run build`
- Run: `node dist/index.js`
