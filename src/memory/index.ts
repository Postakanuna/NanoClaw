/**
 * Agent Memory — Этап 2
 *
 * Hybrid semantic memory system:
 *   - Recall: cosine similarity + BM25 + RRF fusion + Weibull decay + tier boost
 *   - Capture: LLM extraction + local embeddings + dedup (cosine + keyword fallback)
 *   - Tiers: peripheral → working → core (auto-promoted by access_count)
 *   - Self-improvement: LEARNINGS.md + ERRORS.md per group folder
 *
 * Public API (same surface as Этап 0, recallMemories is now async):
 *   recallMemories(userId, query) → Promise<string | null>
 *   captureMemoriesAsync(userId, userMsg, assistantMsg) → void
 */

import { randomUUID } from 'crypto';
import {
  AgentMemory,
  countMemoriesByUser,
  getActiveGoals,
  getMemoriesByUser,
  storeMemory,
  updateMemoryEmbedding,
} from '../db.js';
import { logger } from '../logger.js';
import { embed, warmup } from './embeddings.js';
import { extractFacts } from './extractor.js';
import { hybridSearch } from './retrieval.js';

// Kick off model loading in background on module load
warmup();

// ============================================================================
// Noise filters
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

function isNoise(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return true;
  return NOISE_PATTERNS.some((p) => p.test(t));
}

// ============================================================================
// Deduplication: cosine similarity for facts with embeddings, keyword fallback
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

function keywordOverlap(a: string, b: string): number {
  const aT = tokenize(a);
  const bT = tokenize(b);
  let shared = 0;
  for (const t of aT) if (bT.has(t)) shared++;
  return aT.size > 0 ? shared / Math.max(aT.size, bT.size) : 0;
}

function cosineSim(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function isDuplicate(
  content: string,
  newEmb: number[] | null,
  existing: AgentMemory[],
  factKey?: string,
): boolean {
  for (const mem of existing) {
    // Temporal versioning: same fact_key means update, not duplicate
    if (factKey && mem.fact_key === factKey) return true;

    // Cosine similarity check (when both have embeddings)
    if (newEmb && mem.embedding) {
      try {
        const memEmb = JSON.parse(mem.embedding) as number[];
        if (cosineSim(newEmb, memEmb) > 0.88) return true;
      } catch { /* fall through to keyword */ }
    }

    // Keyword fallback
    if (keywordOverlap(content, mem.content) > 0.65) return true;
  }
  return false;
}

// ============================================================================
// Public: recallMemories
// ============================================================================

const MAX_MEMORIES_PER_USER = 500;

/**
 * Search memories relevant to `query` for `userId`.
 * Uses hybrid retrieval (vector + BM25 + RRF + decay + tier).
 * Returns formatted string for system prompt injection, or null if nothing found.
 */
export async function recallMemories(
  userId: string,
  query: string,
): Promise<string | null> {
  if (!query || !userId) return null;

  let all: AgentMemory[];
  try {
    all = getMemoriesByUser(userId);
  } catch (err) {
    logger.warn({ err }, '[memory] recall: DB read failed');
    return null;
  }

  if (all.length === 0) return null;

  const tierLabel: Record<string, string> = {
    core: '★',
    working: '◈',
    peripheral: '·',
  };

  const sections: string[] = [];

  // GCC-2: Always inject active goals/milestones (bypass RRF scoring)
  try {
    const activeGoals = getActiveGoals(userId);
    if (activeGoals.length > 0) {
      const goalLines = activeGoals.map(g => {
        const icon = g.memory_type === 'milestone' ? '🏁' : '🎯';
        return `${icon} [${g.category}] ${g.content}`;
      }).join('\n');
      sections.push(`Active goals & milestones:\n${goalLines}`);
    }
  } catch (err) {
    logger.warn({ err }, '[memory] recall: failed to load active goals');
  }

  // Hybrid search for relevant facts (excluding goals already shown above)
  try {
    const factsOnly = all.filter(m => m.memory_type === 'fact' || !m.memory_type);
    const results = await hybridSearch(userId, query, factsOnly);
    if (results.length > 0) {
      const factLines = results.map(({ mem }) => {
        const t = tierLabel[mem.tier ?? 'peripheral'] ?? '·';
        return `${t} [${mem.category}] ${mem.content}`;
      }).join('\n');
      sections.push(`Relevant facts about this user:\n${factLines}`);
    }
  } catch (err) {
    logger.warn({ err }, '[memory] recall: hybrid search failed');
  }

  if (sections.length === 0) return null;
  return `<memory>\n${sections.join('\n\n')}\n</memory>`;
}

// ============================================================================
// Public: captureMemoriesAsync
// ============================================================================

/**
 * Fire-and-forget: extract facts from the conversation and store them with embeddings.
 * Never throws. Non-blocking.
 * @param sourceTaskId - task_id from the agent loop for provenance tracking
 */
export function captureMemoriesAsync(
  userId: string,
  userMsg: string,
  assistantMsg: string,
  sourceTaskId?: string,
): void {
  if (isNoise(userMsg) || isNoise(assistantMsg)) return;
  if (!process.env.GLM5_API_KEY) return;

  const cleanUser = userMsg.slice(0, 2000).trim();
  const cleanAssistant = assistantMsg.slice(0, 2000).trim();

  setImmediate(() => {
    void (async () => {
      try {
        const facts = await extractFacts(cleanUser, cleanAssistant);
        if (facts.length === 0) return;

        const currentCount = countMemoriesByUser(userId);
        if (currentCount >= MAX_MEMORIES_PER_USER) {
          logger.debug({ userId, currentCount }, '[memory] capture: cap reached, skipping');
          return;
        }

        const existing = getMemoriesByUser(userId);

        let stored = 0;
        for (const fact of facts) {
          // Embed the fact for semantic dedup + future retrieval
          const emb = await embed(fact.content);

          if (isDuplicate(fact.content, emb, existing, fact.fact_key)) continue;

          const id = randomUUID();
          const memType = fact.memory_type ?? 'fact';
          storeMemory(id, userId, fact.content, fact.category ?? 'other', fact.importance ?? 0.5, {
            embedding: emb ?? undefined,
            factKey: fact.fact_key,
            sourceTaskId,
            memoryType: memType,
            goalStatus: memType !== 'fact' ? 'active' : undefined,
            tier: memType !== 'fact' ? 'core' : undefined,
          });

          // If embedding is ready, also backfill any existing memories missing it (async)
          if (emb) {
            void (async () => {
              for (const m of existing.filter((x) => !x.embedding).slice(0, 10)) {
                const e = await embed(m.content);
                if (e) updateMemoryEmbedding(m.id, e);
              }
            })();
          }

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

// Re-export self-improvement helpers for use in loop.ts
export { readForPrompt, logLearning, logError } from './self-improvement.js';
