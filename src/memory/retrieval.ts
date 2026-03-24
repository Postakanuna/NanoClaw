/**
 * Hybrid Retrieval — Этап 2
 *
 * Pipeline:
 *   1. Cosine similarity (vector search)  — semantic matching
 *   2. BM25 (full-text)                   — keyword matching
 *   3. RRF fusion                          — combines both ranked lists
 *   4. Weibull decay modifier              — freshness weight
 *   5. Tier boost                          — peripheral < working < core
 *
 * Falls back to pure BM25 when embeddings are unavailable.
 */

import { AgentMemory, touchMemory } from '../db.js';
import { cosine, embed } from './embeddings.js';
import { TIER_BOOST, Tier, checkAndPromote, weibullFreshness } from './tiers.js';
import { logger } from '../logger.js';

const TOP_K = 6;
const RRF_K = 60;
const MIN_FINAL_SCORE = 0.02;

// ============================================================================
// BM25 — pure JS implementation over in-memory array
// ============================================================================

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

function bm25Scores(query: string, docs: string[]): number[] {
  const k1 = 1.5;
  const b = 0.75;
  const qTokens = tokenize(query);
  if (qTokens.length === 0 || docs.length === 0) return docs.map(() => 0);

  const docTokens = docs.map(tokenize);
  const avgDl = docTokens.reduce((s, t) => s + t.length, 0) / docs.length;

  return docTokens.map((tokens) => {
    const dl = tokens.length;
    let score = 0;
    for (const term of qTokens) {
      const tf = tokens.filter((t) => t === term).length;
      if (tf === 0) continue;
      const docsWithTerm = docTokens.filter((t) => t.includes(term)).length;
      const idf = Math.log(
        (docs.length - docsWithTerm + 0.5) / (docsWithTerm + 0.5) + 1,
      );
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgDl)));
    }
    return score;
  });
}

// ============================================================================
// RRF — Reciprocal Rank Fusion
// ============================================================================

function rrfFuse(
  lists: Array<Array<{ idx: number; score: number }>>,
): Map<number, number> {
  const fused = new Map<number, number>();
  for (const list of lists) {
    const sorted = [...list].sort((a, b) => b.score - a.score);
    sorted.forEach(({ idx }, rank) => {
      fused.set(idx, (fused.get(idx) ?? 0) + 1 / (RRF_K + rank + 1));
    });
  }
  return fused;
}

// ============================================================================
// Main retrieval
// ============================================================================

export interface ScoredMemory {
  mem: AgentMemory;
  score: number;
}

export async function hybridSearch(
  userId: string,
  query: string,
  memories: AgentMemory[],
): Promise<ScoredMemory[]> {
  if (memories.length === 0) return [];

  const docs = memories.map((m) => m.content);

  // --- BM25 ---
  const bm25Raw = bm25Scores(query, docs);
  const bm25List = memories.map((_, i) => ({ idx: i, score: bm25Raw[i] }));

  // --- Vector search ---
  let vectorList: Array<{ idx: number; score: number }> = [];
  try {
    const qEmb = await embed(query);
    if (qEmb) {
      const cosines = memories.map((m, i) => {
        if (!m.embedding) return { idx: i, score: 0 };
        try {
          const memEmb = JSON.parse(m.embedding) as number[];
          return { idx: i, score: cosine(qEmb, memEmb) };
        } catch {
          return { idx: i, score: 0 };
        }
      });
      vectorList = cosines;
    }
  } catch (err) {
    logger.debug({ err }, '[retrieval] vector search failed, using BM25 only');
  }

  // --- RRF fusion ---
  const listsToFuse = vectorList.length > 0
    ? [bm25List, vectorList]
    : [bm25List];
  const rrfScores = rrfFuse(listsToFuse);

  // --- Apply decay + tier boost ---
  const results: ScoredMemory[] = [];
  for (const [idx, rrfScore] of rrfScores) {
    const mem = memories[idx];
    const tier = (mem.tier ?? 'peripheral') as Tier;
    const freshness = weibullFreshness(mem);
    const tierBoost = TIER_BOOST[tier];
    const finalScore = rrfScore * freshness * tierBoost;
    if (finalScore >= MIN_FINAL_SCORE) {
      results.push({ mem, score: finalScore });
    }
  }

  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, TOP_K);

  // Touch + auto-promote accessed memories
  for (const { mem } of top) {
    try {
      touchMemory(mem.id);
      // Refresh access_count in-memory so checkAndPromote sees updated value
      checkAndPromote({ ...mem, access_count: mem.access_count + 1 });
    } catch { /* non-critical */ }
  }

  return top;
}
