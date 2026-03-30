# NanoClaw — Replit Dev Environment

## Project Overview

NanoClaw is a backend-only Node.js/TypeScript personal AI assistant.
Telegram messages are routed through a multi-step agentic loop (GLM-5 + OpenRouter).
Includes a web dashboard (3 modes: SYSTEM / INSPECT / EVOLVE) for real-time observability.

**Production**: Docker on Xubuntu laptop (`/opt/nanoclaw`).
**Dev/Replit**: `DEV_MODE=true` — runs agent loop directly in host process, no Docker needed.

---

## Architecture

- **Language**: TypeScript / Node.js (v20+)
- **Build**: `tsc && npm run dashboard:build` → `dist/` + `dashboard/dist/`
- **Package Manager**: npm
- **Database**: SQLite via `better-sqlite3` (`store/messages.db`)
- **Entry Point**: `src/index.ts`
- **Dashboard**: Vite + React, served on port 5000 (dev) and 3001 (production)

---

## Key Source Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Main orchestrator: state, message loop, agent invocation |
| `src/agent/loop.ts` | Agentic loop: recall → LLM → tools → capture (Этапы 1–7) |
| `src/agent/event-sink.ts` | Subscribes to agentBus, persists events to SQLite, builds task_summaries |
| `src/agent/events.ts` | agentBus (EventEmitter) + AgentEvent type |
| `src/agent/session.ts` | Per-group session history: load/append/compact |
| `src/agent/reliability.ts` | Loop guard, retry state, response validation |
| `src/agent/skills.ts` | Skill injection: finds relevant `.claude/skills/` for system prompt |
| `src/agent/llm/router.ts` | Model Router: fast (OpenRouter llama) or powerful (GLM-5) |
| `src/agent/tools/registry.ts` | Tool registry |
| `src/agent/tools/memory.ts` | search_memory / forget / memory_stats / promote_memory |
| `src/agent/tools/web.ts` | web_search (DuckDuckGo) + fetch_url (HTML→text) |
| `src/agent/tools/scheduler.ts` | schedule_task / list_tasks / cancel_task |
| `src/agent/teams/index.ts` | Agent Teams public API |
| `src/agent/teams/spawn-tool.ts` | spawn_agent tool — coordinator → specialist sub-agents |
| `src/agent/teams/profiles.ts` | Role definitions: researcher, coder, analyst, writer, shell |
| `src/memory/index.ts` | Public API: recallMemories (hybrid) + captureMemoriesAsync |
| `src/memory/retrieval.ts` | Hybrid search: cosine + BM25 + RRF + Weibull decay + tier boost |
| `src/memory/tiers.ts` | 3-tier system (peripheral→working→core) + Weibull freshness |
| `src/memory/extractor.ts` | GLM-5 fact extraction with importance + fact_key versioning |
| `src/memory/embeddings.ts` | Local all-MiniLM-L6-v2 embeddings (384-dim, no API key) |
| `src/memory/self-improvement.ts` | LEARNINGS.md + ERRORS.md per group — injected into system prompt |
| `src/dashboard/server.ts` | Express server: serves dashboard + API |
| `src/dashboard/api.ts` | REST API endpoints for dashboard |
| `src/dashboard/sse.ts` | SSE handler for real-time event streaming |
| `src/db.ts` | All SQLite operations |
| `src/channels/telegram.ts` | Telegram: MD→HTML, media, long-msg splitting |
| `src/config.ts` | Env vars, paths, constants |

---

## Database Schema

| Table | Purpose |
|-------|---------|
| `agent_memories` | Long-term facts: content, category, tier, embedding, fact_key, source_task_id |
| `agent_session_messages` | Per-group LLM message history (short-term) |
| `agent_session_meta` | Compaction summary per group |
| `task_events` | Full event log: type, seq, ts, importance, payload (JSON) |
| `task_summaries` | Per-task KPIs: goal, outcome, steps, tokens, memory_used, tools_used |
| `annotations` | Manual notes attached to tasks or events |
| `scheduled_tasks` | Scheduled agent tasks |
| `task_run_logs` | Execution log for scheduled tasks |
| `messages` | Raw Telegram messages |
| `chats` | Chat metadata |
| `registered_groups` | Known groups with folder + trigger config |

---

## Agent Memory System

**5 layers:**

1. **agent_memories** — long-term semantic facts per chatJid
   - Hybrid retrieval: cosine + BM25 + RRF fusion + Weibull decay + tier boost
   - 3 tiers: peripheral (new) → working (acc≥5) → core (acc≥20)
   - Extraction: GLM-5 async after each successful reply
   - Dedup: cosine > 0.88 or keyword overlap > 0.65 → skip

2. **agent_session_messages** — short-term session history
   - Persisted across restarts
   - Compaction: when tokens > 80% of context window → LLM summarizes old messages

3. **LEARNINGS.md / ERRORS.md** — behavioral self-improvement per group folder
   - Written manually by agent via `logLearning()` / `logError()`
   - Injected into system prompt (last 2000 chars each)

4. **Skills** — static instructions from `.claude/skills/`
   - `findRelevantSkills()` selects top-2 by semantic match

5. **task_summaries / task_events** — observability layer (not injected into prompts)

**Known state (2026-03-29):**
- 6 memories, all `working` tier (access_count 6-16)
- No `core` memories yet (need acc ≥ 20)
- `source_task_id` now written on capture (bug fixed)

---

## Dev Mode

Set `DEV_MODE=true` (Replit secret):
- Skips Docker check and credential proxy
- Runs agent loop directly in host process
- Dual listener: port 5000 (Replit preview) + 3001 (public URL)

LLM backends (priority order):
1. **GLM-5** — `GLM5_API_KEY` secret (configured). Endpoint: `https://api.us-west-2.modal.direct/v1`
2. **OpenRouter** — `OPENROUTER_API_KEY` secret (configured). Default: `meta-llama/llama-3.1-8b-instruct:free`

Model Router: complex tasks → GLM-5 (powerful), simple → llama (fast).

**Known Replit limitations:**
- `web_search` (DuckDuckGo) times out — outbound DNS blocked
- `fetch_url` works for GitHub, fails for many others (ECONNRESET)
- GLM-5 has occasional 502 errors (retry mechanism handles up to 3 attempts)

---

## Event Types (agentBus)

| Type | Importance | When |
|------|-----------|------|
| `task:start` | notable | Agent loop begins |
| `task:finish` | notable / error | Loop ends (success / limit_reached / error) |
| `llm:call` | normal | Before each LLM API call |
| `tool:call` | notable | Before each tool execution |
| `tool:result` | normal / error | After tool returns |
| `memory:recall` | normal | After recallMemories() |
| `skill:inject` | normal | When skills injected |
| `decision` | notable | Model selection or routing choice |
| `error` | error / critical | Any recoverable or fatal error |

---

## Workflows

- **Development**: `npm run dev` → `tsx src/index.ts`
- **Build**: `npm run build` → `tsc && npm run dashboard:build`
- **Production**: `node dist/index.js`

---

## Implementation Roadmap

| Stage | What | Status |
|-------|------|--------|
| 0 | Persistent memory: auto-recall + auto-capture (SQLite + GLM-5) | ✅ Done |
| 1 | LLM abstraction + Tool Registry + Agentic Loop + Session Memory + Reliability | ✅ Done |
| 2 | Semantic memory: hybrid retrieval + 3-tier + LLM extraction + self-improvement | ✅ Done |
| 3 | Agent Teams: spawn_agent, role profiles, coordinator pattern | ✅ Done |
| 4 | Telegram Swarm + Model Router (fast/powerful) | ✅ Done |
| 5 | Memory Tools: search_memory / forget / memory_stats / promote_memory | ✅ Done |
| 6 | Telegram formatting: MD→HTML, media, long-msg splitting | ✅ Done |
| 7 | Dashboard Schema + Event Bus (agentBus + event-sink + task_summaries) | ✅ Done |
| 8 | Dashboard Backend API + SSE | ✅ Done |
| 9 | Dashboard Frontend: SYSTEM view (Vite + React) + theme toggle | ✅ Done |
| — | Bug fixes: injectedCount regex, goal XML extraction, source_task_id provenance | ✅ Done |
| **9.5** | **Post-task Analyzer** | **NEXT** |
| GCC-1 | OTA-structure in task_events (observation/thought/action payload fields) | Planned |
| GCC-2 | Goal/milestone store (memory_type + goal_status in agent_memories) | Planned |
| GCC-3 | Branch-merge for spawn_agent (structured sub-task result collection) | Planned |
| 10 | Dashboard INSPECT: Task Case view + Step Replay Player | Planned |
| 11 | Dashboard EVOLVE: Configure + Learn panel | Planned |
| 12 | Analyst Agent (needs 50+ completed tasks as training corpus) | Planned |

---

## Stage 9.5 — Post-task Analyzer (NEXT)

**What:** A deterministic module (not an agent loop) that runs after every `task:finish`
and produces a structured analysis report stored in SQLite.

**Design:**
- **Input**: task_id + all task_events + task_summary
- **Output**: `task_analyses` table row + optional dashboard notification
- **Trigger**: called from `event-sink.ts` inside `task:finish` handler (async, non-blocking)
- **NOT** a full agentic loop — no tools, no retries, single optional LLM call

**Two-phase pipeline:**

```
Phase 1 — Rule engine (deterministic, no LLM):
  Reads task_events, fires rules:
    llm_instability    → 2+ llm_error events
    tool_loop          → same tool called 3+ times with same args
    web_blocked        → all web_search / fetch_url failed
    memory_cold        → injected_count = 0 despite memories existing
    spawn_timeout      → spawn_agent followed by timeout
    model_mismatch     → powerful model used for 1-step simple task
    no_capture         → task success but captureMemoriesAsync not called (noise filter)
    high_token_waste   → tokens_est > 10000 with outcome != success

Phase 2 — LLM synthesis (optional, only for notable/error tasks):
  Single GLM-5 call (no tools):
    Input: rule findings + event timeline summary
    Output: natural language report (3-5 sentences) + score 1-10 + recommendations list
```

**New DB table:**
```sql
CREATE TABLE task_analyses (
  task_id        TEXT PRIMARY KEY,
  analyzed_at    INTEGER NOT NULL,
  rules_fired    TEXT DEFAULT '[]',    -- JSON array of rule names
  score          INTEGER,              -- 1-10 quality score
  report         TEXT,                 -- LLM-generated summary
  recommendations TEXT DEFAULT '[]',  -- JSON array of action items
  flagged        INTEGER DEFAULT 0     -- 1 if needs human review
);
```

**New files:**
- `src/agent/analyzer.ts` — rule engine + LLM synthesis
- `src/dashboard/api.ts` — GET `/api/analysis/:task_id` endpoint added

**Dashboard integration:**
- SYSTEM view: show score badge (1-10) next to each task row
- SYSTEM view: click → expand inline analysis panel
- Stage 10 INSPECT view: full analysis with timeline annotations

**Why not a full agent:**
- An observer agent has the same failure modes as the observed agent
- Deterministic rules catch 80% of issues instantly without LLM cost
- LLM synthesis is one call, not a loop — predictable latency (~5s)
- No tools = no network failures, no retries needed

---

## Dashboard Tooltip/Hint System (DONE)

**Files:** `dashboard/src/components/Tooltip.tsx`, `Tooltip.css`

**Exports:** `<Tooltip text="…" position="top|bottom|left|right">children</Tooltip>` and `<HintIcon text="…" position="…" />`

**Integrated into:**
- `AgentStatus` — model, deployment, hardware, uptime, active tasks, sse clients
- `StatsBar` — tasks, success, errors, avg time, avg steps, fast llm
- `LiveFeed` — title (`?` circle) + all 11 event-type badges on hover
- `TaskFeed` — title (`?` circle) + all outcome values (success / limit_reached / error)

---

## GCC Borrowings

From Git Context Controller analysis — 3 patterns:

**GCC-1: OTA-structure** — ✅ DONE. `observation`/`thought`/`action` fields added to task_events payload in loop.ts.
- `task:start` → `observation`: user query
- `memory:recall` → `observation`: recalled memories text
- `skill:inject` → `observation`: skill content preview
- `decision` → `thought` + `action`: model selection reasoning
- `llm:call` → `action`: "llm_call step=N model=X"
- After LLM response → `lastThought` captured (LLM's intermediate reasoning text)
- `tool:call` → `thought` (LLM reasoning) + `action` (tool(args))
- `tool:result` → `observation`: tool output preview
- `error` → `observation`: error details
- `task:finish` → `thought` (reply preview for success) + `action` (sent_reply / task_aborted / task_limit_reached)
- LiveFeed `shortPayload` updated to show OTA emojis (👁 thought 💭 action ⚡) when present

**GCC-2: Goal/milestone store** — ✅ DONE. new columns `memory_type` (`fact`|`goal`|`milestone`)
and `goal_status` (`active`|`completed`|`abandoned`) in agent_memories. Active goals always
injected into context (bypass RRF scoring). New tools: set_goal, list_goals, close_goal.

**GCC-3: Branch-merge for spawn_agent** — structured result collection from sub-agents.
New `branches` column in task_summaries. spawn-tool.ts emits `branch:result` events.
Enables multi-agent tree view in INSPECT.

---

## Deployment

Configured as always-running backend service:
- Build: `npm run build`
- Run: `node dist/index.js`
- Laptop production: `echo "update" > store/deploy.trigger` triggers OTA update

## Secrets Required

| Secret | Purpose |
|--------|---------|
| `GLM5_API_KEY` | GLM-5 model API (primary powerful LLM) |
| `OPENROUTER_API_KEY` | OpenRouter (fast llama model) |
| `TELEGRAM_BOT_TOKEN` | @MASsys_bot Telegram connection |
