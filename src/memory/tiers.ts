/**
 * 3-Tier Memory System — Этап 2
 *
 * peripheral → working → core
 * Auto-promotion by access_count. Different decay rates per tier.
 */

import { AgentMemory, setMemoryTier } from '../db.js';
import { logger } from '../logger.js';

export type Tier = 'peripheral' | 'working' | 'core';

/** Minimum access_count to be promoted to each tier. */
const PROMOTION_THRESHOLD: Record<Tier, number> = {
  peripheral: 0,
  working: 5,
  core: 20,
};

/** Score multiplier per tier. */
export const TIER_BOOST: Record<Tier, number> = {
  peripheral: 1.0,
  working: 1.4,
  core: 2.0,
};

/**
 * Weibull survival function: exp(-(t/lambda)^k)
 * Returns value in [0, 1] — how "fresh" a memory still feels.
 * t = days since last access
 */
const WEIBULL_PARAMS: Record<Tier, { lambda: number; k: number }> = {
  peripheral: { lambda: 7, k: 0.8 },
  working: { lambda: 30, k: 1.0 },
  core: { lambda: 365, k: 0.5 },
};

export function weibullFreshness(mem: AgentMemory): number {
  const tier = (mem.tier ?? 'peripheral') as Tier;
  const { lambda, k } = WEIBULL_PARAMS[tier];
  const lastSeen = mem.accessed_at ?? mem.created_at;
  const ageMs = Date.now() - new Date(lastSeen).getTime();
  const ageDays = ageMs / (1000 * 60 * 60 * 24);
  return Math.exp(-Math.pow(ageDays / lambda, k));
}

/** Check if a memory should be promoted based on access_count and promote it. */
export function checkAndPromote(mem: AgentMemory): void {
  const current = (mem.tier ?? 'peripheral') as Tier;
  if (current === 'core') return;

  const next: Tier = current === 'peripheral' ? 'working' : 'core';
  if (mem.access_count >= PROMOTION_THRESHOLD[next]) {
    try {
      setMemoryTier(mem.id, next);
      logger.debug({ id: mem.id, from: current, to: next }, '[tiers] promoted');
    } catch (err) {
      logger.warn({ err }, '[tiers] checkAndPromote failed');
    }
  }
}
