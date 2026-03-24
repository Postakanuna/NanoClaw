/**
 * Agent Memory — Этап 0
 *
 * Persistent per-user memory with auto-recall and auto-capture.
 * Storage: SQLite (existing NanoClaw DB)
 * Extraction: GLM-5 via OpenAI-compatible API
 *
 * Pattern mirrors @mem0/openclaw-mem0:
 *   - Auto-Recall: inject relevant memories before agent responds
 *   - Auto-Capture: extract + store facts after agent responds (async, non-blocking)
 */

import { randomUUID } from 'crypto';
import { request as httpsRequest } from 'https';

import {
  AgentMemory,
  countMemoriesByUser,
  deleteMemory,
  getMemoriesByUser,
  storeMemory,
  touchMemory,
} from './db.js';
import { logger } from './logger.js';

// ============================================================================
// Noise filters — same heuristics as openclaw-mem0
// ============================================================================

const NOISE_PATTERNS = [
  /^HEARTBEAT_OK$/i,
  /^NO_REPLY$/i,
  /^ok\.?$/i,
  /^sure\.?$/i,
  /^done\.?$/i,
  /^got it\.?$/i,
  /^понял\.?$/i,
  /^хорошо\.?$/i,
  /^ок\.?$/i,
];

const MAX_CONTENT_LEN = 2000;

function isNoise(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 3) return true;
  return NOISE_PATTERNS.some((p) => p.test(trimmed));
}

function stripNoise(text: string): string {
  return text.slice(0, MAX_CONTENT_LEN).trim();
}

// ============================================================================
// Keyword-based relevance scoring (replaces vector similarity for Этап 0)
// In Этап 2 this will be replaced with LanceDB hybrid retrieval.
// ============================================================================

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2),
  );
}

function relevanceScore(queryTokens: Set<string>, memory: AgentMemory): number {
  const memTokens = tokenize(memory.content);
  let matches = 0;
  for (const t of queryTokens) {
    if (memTokens.has(t)) matches++;
  }
  const overlap = queryTokens.size > 0 ? matches / queryTokens.size : 0;
  // Boost by importance and access frequency
  return overlap * 0.7 + memory.importance * 0.2 + Math.min(memory.access_count / 20, 1) * 0.1;
}

// ============================================================================
// GLM-5 API call (fact extraction only — lightweight, max_tokens=500)
// ============================================================================

interface GlmMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

async function callGlm5(messages: GlmMessage[]): Promise<string | null> {
  const apiKey = process.env.GLM5_API_KEY || '';
  const baseUrl = process.env.GLM5_BASE_URL || 'https://api.us-west-2.modal.direct/v1';
  const model = process.env.GLM5_MODEL || 'zai-org/GLM-5-FP8';

  if (!apiKey) return null;

  const url = new URL(`${baseUrl}/chat/completions`);
  const body = JSON.stringify({ model, messages, max_tokens: 600, temperature: 0.1 });

  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
              choices?: Array<{
                message?: { content?: string | null; reasoning_content?: string | null };
              }>;
            };
            const msg = json.choices?.[0]?.message;
            resolve((msg?.content ?? msg?.reasoning_content ?? '').trim() || null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('error', () => resolve(null));
    req.setTimeout(30000, () => { req.destroy(); resolve(null); });
    req.write(body);
    req.end();
  });
}

// ============================================================================
// Fact extraction prompt
// ============================================================================

const EXTRACTION_SYSTEM = `You are a memory extraction assistant. Your job is to extract durable facts from a conversation that would be useful to remember in future sessions — days or weeks later.

Rules:
- Only extract facts that persist across sessions (not one-time commands or requests)
- Write in 3rd person: "User prefers...", "User is...", "User works on..."
- Include temporal context when relevant: "As of [date], ..."
- Return a JSON array: [{"content": "...", "category": "..."}]
- Category must be one of: identity, preferences, goals, technical, relationships, decisions, work, other
- Maximum 8 facts per conversation
- Skip trivial acknowledgments, greetings, single commands
- Preserve the original language of the conversation
- NEVER store passwords, API keys, or sensitive credentials
- Return ONLY the JSON array — no explanation, no markdown fences`;

function buildExtractionPrompt(userMsg: string, assistantMsg: string, date: string): string {
  return `Date: ${date}

Conversation:
User: ${userMsg.slice(0, 1500)}
Assistant: ${assistantMsg.slice(0, 1500)}

Extract durable facts. Return JSON array only.`;
}

interface ExtractedFact {
  content: string;
  category: string;
}

async function extractFacts(userMsg: string, assistantMsg: string): Promise<ExtractedFact[]> {
  const date = new Date().toISOString().split('T')[0];
  const prompt = buildExtractionPrompt(userMsg, assistantMsg, date);

  const raw = await callGlm5([
    { role: 'system', content: EXTRACTION_SYSTEM },
    { role: 'user', content: prompt },
  ]);

  if (!raw) return [];

  try {
    // Strip markdown fences if model added them despite instructions
    const cleaned = raw.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as ExtractedFact[]).filter(
      (f) => f && typeof f.content === 'string' && f.content.length > 5,
    );
  } catch {
    logger.debug({ raw }, '[memory] Failed to parse extraction response');
    return [];
  }
}

// ============================================================================
// Deduplication — keyword overlap check (Этап 0; vector similarity in Этап 2)
// ============================================================================

function isDuplicate(newFact: string, existing: AgentMemory[]): boolean {
  const newTokens = tokenize(newFact);
  for (const mem of existing) {
    const memTokens = tokenize(mem.content);
    let shared = 0;
    for (const t of newTokens) if (memTokens.has(t)) shared++;
    const overlap =
      newTokens.size > 0 ? shared / Math.max(newTokens.size, memTokens.size) : 0;
    if (overlap > 0.65) return true;
  }
  return false;
}

// ============================================================================
// Public API
// ============================================================================

const TOP_K = 5;
const MIN_SCORE = 0.05;
const MAX_MEMORIES_PER_USER = 500;

/**
 * Search memories relevant to `query` for `userId`.
 * Returns formatted string ready to inject into the system prompt, or null if nothing found.
 */
export function recallMemories(userId: string, query: string): string | null {
  if (!query || !userId) return null;

  let all: AgentMemory[];
  try {
    all = getMemoriesByUser(userId);
  } catch (err) {
    logger.warn({ err }, '[memory] recall: DB read failed');
    return null;
  }

  if (all.length === 0) return null;

  const queryTokens = tokenize(query);
  const scored = all
    .map((m) => ({ mem: m, score: relevanceScore(queryTokens, m) }))
    .filter((x) => x.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);

  if (scored.length === 0) return null;

  // Touch accessed memories (update access_count for tier promotion later)
  for (const { mem } of scored) {
    try { touchMemory(mem.id); } catch { /* non-critical */ }
  }

  const lines = scored.map(({ mem }) => `- [${mem.category}] ${mem.content}`).join('\n');
  return `<memory>\nRelevant facts about this user:\n${lines}\n</memory>`;
}

/**
 * Fire-and-forget: extract facts from the conversation and store them.
 * Never throws — failures are logged and silently swallowed.
 * Non-blocking: runs after response is already delivered to the user.
 */
export function captureMemoriesAsync(
  userId: string,
  userMsg: string,
  assistantMsg: string,
): void {
  // Skip non-interactive content
  if (isNoise(userMsg) || isNoise(assistantMsg)) return;
  if (!process.env.GLM5_API_KEY) return;

  const cleanUser = stripNoise(userMsg);
  const cleanAssistant = stripNoise(assistantMsg);

  // Run asynchronously — do not block the response path
  setImmediate(() => {
    void (async () => {
      try {
        const facts = await extractFacts(cleanUser, cleanAssistant);
        if (facts.length === 0) return;

        // Cap memory per user to avoid bloat
        const currentCount = countMemoriesByUser(userId);
        if (currentCount >= MAX_MEMORIES_PER_USER) {
          logger.debug({ userId, currentCount }, '[memory] capture: memory cap reached, skipping');
          return;
        }

        const existing = getMemoriesByUser(userId);

        let stored = 0;
        for (const fact of facts) {
          if (isDuplicate(fact.content, existing)) continue;
          const id = randomUUID();
          const category = fact.category || 'other';
          storeMemory(id, userId, fact.content, category, 0.5);
          stored++;
        }

        if (stored > 0) {
          logger.info({ userId, stored, total: facts.length }, '[memory] capture: stored new facts');
        }
      } catch (err) {
        logger.warn({ err, userId }, '[memory] capture: failed (non-fatal)');
      }
    })();
  });
}
