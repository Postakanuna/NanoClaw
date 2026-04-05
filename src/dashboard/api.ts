/**
 * Dashboard REST API — Этап 8
 *
 * Routes:
 *   GET  /api/agent            — this agent's manifest + extended stats
 *   GET  /api/tasks            — list task summaries (?group=&outcome=&limit=&offset=)
 *   GET  /api/tasks/:id        — task case: summary + events + annotations
 *   GET  /api/tasks/:id/events — raw events for replay
 *   GET  /api/memories         — agent memories (?search=&tier=&limit=)
 *   GET  /api/stats            — aggregate metrics (?days=7)
 *   POST /api/annotations      — save operator annotation
 *
 * All responses: application/json, CORS *.
 * Read-only endpoints cached 5s in memory to reduce SQLite pressure.
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import http from 'http';
import {
  getAllMemories,
  getAllTaskSummaries,
  getAnnotations,
  getChildTaskSummaries,
  getMemoriesBySourceTask,
  getTaskAnalysis,
  getTaskAnalysisScores,
  getTaskEvents,
  getTaskSummaries,
  getTaskSummary,
  insertAnnotation,
  storeMemory,
  deleteMemory,
  updateGoalStatus,
  BranchResult,
  TaskSummaryRow,
} from '../db.js';
import { getManifest } from '../agent-manifest.js';
import { getSseClientCount } from './sse.js';
import { logger } from '../logger.js';
import { agentBus, AgentEvent } from '../agent/events.js';

const STORE_DIR = process.env.STORE_DIR ?? 'store';
const SYSTEM_PROMPT_PATH = path.join(STORE_DIR, 'system-prompt.md');
const DEFAULT_USER_ID = process.env.DEFAULT_USER_ID ?? 'tg:5364436559';

// ============================================================================
// Simple 5-second in-memory cache
// ============================================================================

interface CacheEntry {
  ts: number;
  data: unknown;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL = 5_000;

function cached<T>(key: string, fn: () => T): T {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL) return entry.data as T;
  const data = fn();
  cache.set(key, { ts: Date.now(), data });
  return data;
}

// ============================================================================
// Response helpers
// ============================================================================

function json(res: http.ServerResponse, data: unknown, status = 200): void {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function notFound(res: http.ServerResponse, msg = 'not found'): void {
  json(res, { error: msg }, 404);
}

function badRequest(res: http.ServerResponse, msg: string): void {
  json(res, { error: msg }, 400);
}

function parseBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

// ============================================================================
// Route matching
// ============================================================================

interface Route {
  method: string;
  pattern: RegExp;
  params: string[];
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    params: Record<string, string>,
    query: URLSearchParams,
  ) => Promise<void> | void;
}

const routes: Route[] = [];

function route(
  method: string,
  path: string,
  handler: Route['handler'],
): void {
  // Convert /api/tasks/:id/events → regex + param names
  const params: string[] = [];
  const pattern = new RegExp(
    '^' + path.replace(/:([^/]+)/g, (_, name) => { params.push(name); return '([^/]+)'; }) + '$',
  );
  routes.push({ method, pattern, params, handler });
}

// ============================================================================
// Route definitions
// ============================================================================

// GET /api/agent — this agent's manifest + live metrics
route('GET', '/api/agent', (_req, res) => {
  const manifest = getManifest();
  json(res, { ...manifest, sse_clients: getSseClientCount() });
});

// GET /api/tasks — list with pagination + optional search/outcome filter
route('GET', '/api/tasks', (_req, res, _params, query) => {
  const limit   = Math.min(parseInt(query.get('limit') ?? '50', 10), 200);
  const offset  = parseInt(query.get('offset') ?? '0', 10);
  const group   = query.get('group') ?? '';
  const outcome = query.get('outcome') ?? undefined;
  const search  = (query.get('search') ?? '').toLowerCase().trim();

  // Fetch a larger pool when searching so we can filter then paginate
  const fetchLimit = search ? 1000 : limit;
  const rows = cached(`tasks:${group}:${outcome}:${fetchLimit}`, () =>
    group
      ? getTaskSummaries(group, fetchLimit, 0, outcome)
      : getAllTaskSummaries(fetchLimit, 0),
  );

  const filtered = search
    ? rows.filter(r => (r.goal ?? '').toLowerCase().includes(search))
    : rows;

  const page = filtered.slice(offset, offset + limit);

  // Attach analysis scores (one DB query for the whole page)
  const scores = getTaskAnalysisScores(page.map(r => r.task_id));

  json(res, {
    total: filtered.length,
    offset,
    limit,
    items: page.map(r => ({ ...summarizeRow(r), analysis_score: scores[r.task_id] ?? null })),
  });
});

// GET /api/tasks/:id — full task case
route('GET', '/api/tasks/:id', (_req, res, params) => {
  const summary = getTaskSummary(params.id);
  if (!summary) return notFound(res, `task ${params.id} not found`);

  const events = cached(`events:${params.id}`, () => getTaskEvents(params.id));
  const annotations = getAnnotations(params.id);
  const children = getChildTaskSummaries(params.id).map(summarizeRow);

  json(res, {
    summary: summarizeRow(summary),
    events: events.map(parseEventRow),
    annotations,
    children,
  });
});

// GET /api/analysis/:id — full analysis for a task
route('GET', '/api/analysis/:id', (_req, res, params) => {
  const analysis = getTaskAnalysis(params.id);
  if (!analysis) {
    // Return empty analysis if not yet computed (task still running or very recent)
    const summary = getTaskSummary(params.id);
    if (!summary) return notFound(res, `task ${params.id} not found`);
    return json(res, { task_id: params.id, pending: true, score: null, rules_fired: [], report: null, recommendations: [], flagged: false });
  }
  json(res, {
    task_id: analysis.task_id,
    pending: false,
    analyzed_at: analysis.analyzed_at,
    score: analysis.score,
    rules_fired: tryParse<unknown[]>(analysis.rules_fired, []),
    report: analysis.report,
    recommendations: tryParse<string[]>(analysis.recommendations, []),
    flagged: analysis.flagged === 1,
  });
});

// GET /api/tasks/:id/events — just the events (for replay)
route('GET', '/api/tasks/:id/events', (_req, res, params) => {
  const events = cached(`events:${params.id}`, () => getTaskEvents(params.id));
  if (events.length === 0) {
    const summary = getTaskSummary(params.id);
    if (!summary) return notFound(res, `task ${params.id} not found`);
  }
  json(res, { task_id: params.id, events: events.map(parseEventRow) });
});

// GET /api/memories — memories with optional search + tier + source_task filter
route('GET', '/api/memories', (_req, res, _params, query) => {
  const search      = (query.get('search') ?? '').toLowerCase();
  const tier        = query.get('tier') ?? undefined;
  const limit       = Math.min(parseInt(query.get('limit') ?? '100', 10), 500);
  const sourceTask  = query.get('source_task') ?? '';

  // Fast path: filter by source_task (used by INSPECT view)
  if (sourceTask) {
    const items = getMemoriesBySourceTask(sourceTask);
    json(res, {
      total: items.length,
      items: items.map(memoryShape),
    });
    return;
  }

  const all = cached(`memories:all`, () => getAllMemories(limit * 5));

  let filtered = all;
  if (search) {
    filtered = filtered.filter(m => m.content.toLowerCase().includes(search));
  }
  if (tier) {
    filtered = filtered.filter(m => m.tier === tier);
  }

  json(res, {
    total: filtered.length,
    items: filtered.slice(0, limit).map(memoryShape),
  });
});

// GET /api/stats — aggregate metrics
route('GET', '/api/stats', (_req, res, _params, query) => {
  const days = parseInt(query.get('days') ?? '7', 10);
  const since = Date.now() - days * 24 * 3600 * 1000;

  const stats = cached(`stats:${days}`, () => {
    const all = getAllTaskSummaries(1000, 0);
    const recent = all.filter(r => r.started_at >= since);

    const total = recent.length;
    const success = recent.filter(r => r.outcome === 'success').length;
    const errors = recent.filter(r => r.outcome === 'error').length;
    const limits = recent.filter(r => r.outcome === 'limit_reached').length;

    const avgDuration = total > 0
      ? Math.round(recent.reduce((s, r) => s + (r.duration_ms ?? 0), 0) / total)
      : 0;
    const avgSteps = total > 0
      ? Math.round(recent.reduce((s, r) => s + r.steps_count, 0) / total)
      : 0;
    const avgTokens = total > 0
      ? Math.round(recent.reduce((s, r) => s + r.tokens_est, 0) / total)
      : 0;

    // Tool usage frequency
    const toolCounts: Record<string, number> = {};
    for (const r of recent) {
      try {
        const tools: string[] = JSON.parse(r.tools_used || '[]');
        for (const t of tools) { toolCounts[t] = (toolCounts[t] ?? 0) + 1; }
      } catch { /* skip malformed */ }
    }
    const topTools = Object.entries(toolCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tool, count]) => ({ tool, count }));

    // Error type breakdown
    const errorTypes: Record<string, number> = {};
    for (const r of recent) {
      try {
        const errs: Array<{ type: string }> = JSON.parse(r.errors || '[]');
        for (const e of errs) { errorTypes[e.type] = (errorTypes[e.type] ?? 0) + 1; }
      } catch { /* skip */ }
    }

    // Model routing
    const totalLlmCalls = recent.reduce((s, r) => s + r.model_fast + r.model_powerful, 0);
    const fastCalls = recent.reduce((s, r) => s + r.model_fast, 0);

    return {
      period_days: days,
      total_tasks: total,
      outcomes: { success, errors, limits },
      success_rate: total > 0 ? Math.round((success / total) * 1000) / 10 : 0,
      avg_duration_ms: avgDuration,
      avg_steps: avgSteps,
      avg_tokens: avgTokens,
      top_tools: topTools,
      error_types: errorTypes,
      model_routing: {
        total_llm_calls: totalLlmCalls,
        fast_pct: totalLlmCalls > 0
          ? Math.round((fastCalls / totalLlmCalls) * 1000) / 10
          : 0,
      },
    };
  });

  json(res, stats);
});

// POST /api/debug/emit — DEV_MODE only: emit a test event to the bus (for UI testing)
if (process.env.DEV_MODE === 'true') {
  route('POST', '/api/debug/emit', async (req, res) => {
    let body: Partial<AgentEvent>;
    try { body = await parseBody(req) as Partial<AgentEvent>; }
    catch { return badRequest(res, 'invalid JSON body'); }

    const event: AgentEvent = {
      type: (body.type as AgentEvent['type']) ?? 'decision',
      task_id: body.task_id ?? `debug-${Date.now()}`,
      group_id: body.group_id ?? 'debug',
      seq: body.seq ?? 0,
      group_seq: body.group_seq ?? 'step_0',
      ts: body.ts ?? Date.now(),
      importance: body.importance ?? 'normal',
      payload: body.payload ?? {},
    };

    agentBus.emit('event', event);
    logger.info({ type: event.type, task_id: event.task_id }, '[dashboard] debug event emitted');
    json(res, { ok: true, event });
  });
}

// POST /api/annotations — save an operator annotation
route('POST', '/api/annotations', async (req, res) => {
  let body: Record<string, unknown>;
  try {
    body = await parseBody(req);
  } catch {
    return badRequest(res, 'invalid JSON body');
  }

  const { task_id, text, tag, event_seq } = body;

  if (!task_id || typeof task_id !== 'string') return badRequest(res, 'task_id required');
  if (!text || typeof text !== 'string') return badRequest(res, 'text required');

  const summary = getTaskSummary(task_id);
  if (!summary) return notFound(res, `task ${task_id} not found`);

  insertAnnotation(
    task_id,
    text,
    typeof tag === 'string' ? tag : undefined,
    typeof event_seq === 'number' ? event_seq : undefined,
  );

  // Invalidate cache
  cache.delete(`events:${task_id}`);

  json(res, { ok: true, task_id });
});

// DELETE /api/memories/:id — remove a single memory
route('DELETE', '/api/memories/:id', (_req, res, params) => {
  deleteMemory(params.id);
  cache.delete('memories:all');
  json(res, { ok: true, id: params.id });
});

// POST /api/memories — manually add a fact / goal / milestone
route('POST', '/api/memories', async (req, res) => {
  let body: Record<string, unknown>;
  try { body = await parseBody(req); }
  catch { return badRequest(res, 'invalid JSON body'); }

  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) return badRequest(res, 'content required');

  const memoryType = (['fact', 'goal', 'milestone'] as const).includes(body.memory_type as 'fact')
    ? (body.memory_type as 'fact' | 'goal' | 'milestone')
    : 'fact';
  const category   = typeof body.category === 'string' && body.category ? body.category : 'general';
  const importance = typeof body.importance === 'number' ? Math.max(0, Math.min(1, body.importance)) : 0.5;
  const goalStatus = memoryType !== 'fact' ? 'active' as const : null;

  const id = randomUUID();
  storeMemory(id, DEFAULT_USER_ID, content, category, importance, {
    tier: 'peripheral',
    memoryType,
    goalStatus: goalStatus ?? undefined,
  });
  cache.delete('memories:all');
  json(res, { ok: true, id });
});

// PATCH /api/memories/:id — update goal_status (active | completed | abandoned)
route('PATCH', '/api/memories/:id', async (req, res, params) => {
  let body: Record<string, unknown>;
  try { body = await parseBody(req); }
  catch { return badRequest(res, 'invalid JSON body'); }

  const status = body.goal_status;
  if (!(['active', 'completed', 'abandoned'] as const).includes(status as 'active')) {
    return badRequest(res, 'goal_status must be active | completed | abandoned');
  }
  updateGoalStatus(params.id, status as 'active' | 'completed' | 'abandoned');
  cache.delete('memories:all');
  json(res, { ok: true, id: params.id });
});

// GET /api/config — runtime agent config snapshot
route('GET', '/api/config', (_req, res) => {
  const manifest = getManifest();
  let systemPrompt: string | null = null;
  try {
    if (fs.existsSync(SYSTEM_PROMPT_PATH)) {
      systemPrompt = fs.readFileSync(SYSTEM_PROMPT_PATH, 'utf-8');
    }
  } catch { /* ignore */ }

  json(res, {
    agent_id: manifest.agent_id,
    role: manifest.role,
    version: manifest.version,
    deployment_type: manifest.deployment_type,
    hardware_access: manifest.hardware_access,
    model: manifest.model,
    assistant_name: process.env.ASSISTANT_NAME ?? 'Andy',
    fast_model: process.env.OPENROUTER_FAST_MODEL ?? process.env.FAST_MODEL ?? '(not set)',
    powerful_model: process.env.GLM5_MODEL ?? '(not set)',
    max_steps: parseInt(process.env.MAX_STEPS ?? '20', 10),
    system_prompt: systemPrompt,
    system_prompt_path: SYSTEM_PROMPT_PATH,
  });
});

// PATCH /api/config — update editable fields (system_prompt only for now)
route('PATCH', '/api/config', async (req, res) => {
  let body: Record<string, unknown>;
  try { body = await parseBody(req); }
  catch { return badRequest(res, 'invalid JSON body'); }

  if ('system_prompt' in body) {
    const prompt = body.system_prompt;
    if (prompt === null || prompt === '') {
      // Clear the override
      try { fs.unlinkSync(SYSTEM_PROMPT_PATH); } catch { /* already gone */ }
    } else if (typeof prompt === 'string') {
      fs.mkdirSync(STORE_DIR, { recursive: true });
      fs.writeFileSync(SYSTEM_PROMPT_PATH, prompt, 'utf-8');
    } else {
      return badRequest(res, 'system_prompt must be a string or null');
    }
  }

  json(res, { ok: true });
});

// ============================================================================
// Data shape helpers
// ============================================================================

function memoryShape(m: { id: string; content: string; category: string; tier: string; importance: number; access_count: number; created_at: string; accessed_at: string | null; source_task_id: string | null; memory_type?: string | null; goal_status?: string | null }) {
  return {
    id: m.id,
    content: m.content,
    category: m.category,
    tier: m.tier,
    importance: m.importance,
    access_count: m.access_count,
    created_at: m.created_at,
    accessed_at: m.accessed_at,
    source_task_id: m.source_task_id,
    memory_type: (m.memory_type ?? 'fact') as 'fact' | 'goal' | 'milestone',
    goal_status: (m.goal_status ?? null) as 'active' | 'completed' | 'abandoned' | null,
  };
}

function summarizeRow(r: TaskSummaryRow) {
  return {
    task_id: r.task_id,
    parent_task_id: r.parent_task_id,
    group_id: r.group_id,
    depth: r.depth,
    started_at: r.started_at,
    finished_at: r.finished_at,
    duration_ms: r.duration_ms,
    goal: r.goal,
    outcome: r.outcome,
    steps_count: r.steps_count,
    tools_used: tryParse<string[]>(r.tools_used, []),
    retries: r.retries,
    errors: tryParse<unknown[]>(r.errors, []),
    tokens_est: r.tokens_est,
    model_fast: r.model_fast,
    model_powerful: r.model_powerful,
    memory_used: r.memory_used,
    config_snapshot: tryParse<Record<string, unknown>>(r.config_snapshot, {}),
    branches: tryParse<BranchResult[]>((r as TaskSummaryRow & { branches?: string }).branches ?? '[]', []),
  };
}

function parseEventRow(row: { id: number; task_id: string; group_id: string; seq: number; group_seq: string; ts: number; type: string; importance: string; payload: string }) {
  return {
    id: row.id,
    task_id: row.task_id,
    seq: row.seq,
    group_seq: row.group_seq,
    ts: row.ts,
    type: row.type,
    importance: row.importance,
    payload: tryParse<Record<string, unknown>>(row.payload, {}),
  };
}

function tryParse<T>(s: string, fallback: T): T {
  try { return JSON.parse(s) as T; }
  catch { return fallback; }
}

// ============================================================================
// Main request handler (called by server.ts)
// ============================================================================

export function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  // OPTIONS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return true;
  }

  const rawUrl = req.url ?? '/';
  const qPos = rawUrl.indexOf('?');
  const pathname = qPos >= 0 ? rawUrl.slice(0, qPos) : rawUrl;
  const query = new URLSearchParams(qPos >= 0 ? rawUrl.slice(qPos + 1) : '');

  if (!pathname.startsWith('/api/')) return false;

  const method = req.method ?? 'GET';

  for (const r of routes) {
    if (r.method !== method) continue;
    const match = pathname.match(r.pattern);
    if (!match) continue;

    const params: Record<string, string> = {};
    r.params.forEach((name, i) => { params[name] = decodeURIComponent(match[i + 1]); });

    Promise.resolve(r.handler(req, res, params, query)).catch((err) => {
      logger.warn({ err, pathname }, '[api] handler error');
      if (!res.headersSent) json(res, { error: 'internal error' }, 500);
    });
    return true;
  }

  json(res, { error: 'api route not found' }, 404);
  return true;
}
