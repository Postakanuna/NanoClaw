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
| `src/container-runner.ts` | Spawns Claude agent containers; hooks auto-recall/auto-capture |
| `src/agent/tools/web.ts` | web_search (DuckDuckGo, no API key) + fetch_url (HTML→text extractor) |
| `src/agent/tools/scheduler.ts` | schedule_task / list_tasks / cancel_task / resume_task — Этап 4C |
| `src/agent/tools/memory.ts` | search_memory / forget / memory_stats / promote_memory — Этап 5 |
| `src/channels/telegram.ts` | Telegram: MD→HTML formatting, media download, long-msg splitting — Этап 6 |
| `src/agent/llm/router.ts` | Model Router: rule-based classifier → fast (OpenRouter) or powerful (GLM-5) |
| `src/agent/teams/profiles.ts` | Role definitions: researcher, coder, analyst, writer, shell |
| `src/agent/teams/spawn-tool.ts` | `spawn_agent` tool — coordinator delegates tasks to specialist sub-agents |
| `src/agent/teams/index.ts` | Agent Teams public API (Этап 3) |
| `src/memory.ts` | Memory façade — re-exports from `src/memory/` (Этап 2 hybrid system) |
| `src/memory/index.ts` | Public API: `recallMemories` (async, hybrid) + `captureMemoriesAsync` |
| `src/memory/embeddings.ts` | Transformers.js: local all-MiniLM-L6-v2 embeddings (384-dim, no API needed) |
| `src/memory/retrieval.ts` | Hybrid search: cosine + BM25 + RRF fusion + Weibull decay + tier boost |
| `src/memory/tiers.ts` | 3-tier system (peripheral→working→core) + Weibull freshness decay |
| `src/memory/extractor.ts` | LLM-based fact extraction with importance + fact_key (temporal versioning) |
| `src/memory/self-improvement.ts` | LEARNINGS.md + ERRORS.md per group — injected into system prompt |
| `src/task-scheduler.ts` | Runs scheduled tasks |
| `src/db.ts` | SQLite operations (includes `agent_memories` table) |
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

## Agent Memory (Этап 0)

Persistent per-user memory with auto-recall and auto-capture, implemented in `src/memory.ts`.

**Architecture:**
- **Storage**: SQLite `agent_memories` table (same DB as messages)
- **LLM extraction**: GLM-5 extracts durable facts from each conversation asynchronously
- **Auto-Recall**: Relevant memories injected as `<memory>` system context before each GLM-5 call
- **Auto-Capture**: Facts extracted and stored after each response (non-blocking, `setImmediate`)
- **Search**: Keyword-based scoring with importance + access-frequency boost (vector search in Этап 2)
- **Dedup**: Keyword overlap check prevents near-duplicate facts (≥65% token overlap → skip)
- **User isolation**: Each `chatJid` (e.g. `tg:5364436559`) is its own memory namespace
- **Noise filter**: Ignores heartbeats, single-word acks, scheduled task invocations

**Roadmap**: Upgraded to LanceDB hybrid retrieval (vector + BM25 + RRF fusion) in Этап 2 (Фаза 4).

## Implementation Roadmap

| Этап | What | Status |
|------|------|--------|
| 0 | Persistent memory: auto-recall + auto-capture (SQLite + GLM-5) | ✅ Done |
| 1 | LLM abstraction + Tool Registry + Agentic Loop + Session Memory + Reliability | ✅ Done |
| 2 | Semantic memory: LanceDB hybrid retrieval + 3-tier + LLM extraction + self-improvement | Planned |
| 3 | Agent Teams: Worker Threads + orchestrator + subagent isolation | Planned |
| 4 | Telegram Swarm + Model Router + auto-recall/capture hooks | Planned |

## Deployment

Configured as a VM deployment (always-running backend service):
- Build: `npm run build`
- Run: `node dist/index.js`
