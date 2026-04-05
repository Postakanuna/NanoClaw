/**
 * Memory Tools — Этап 5
 *
 * Lets the user (and coordinator) explicitly inspect and manage Andy's memory:
 *
 *   search_memory  — semantic search through all stored memories
 *   forget         — delete memories matching a query (with dry_run preview)
 *   memory_stats   — counts by tier and category
 *   promote_memory — manually elevate a memory to 'core' tier
 *
 * userId is always derived from ToolContext.chatJid (same as capture/recall).
 */

import {
  AgentMemory,
  countMemoriesByUser,
  deleteMemory,
  getMemoriesByUser,
  setMemoryTier,
} from '../../db.js';
import { logger } from '../../logger.js';
import { hybridSearch } from '../../memory/retrieval.js';
import { TIMEZONE } from '../../config.js';
import { Tool, ToolContext } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

const TIER_ICON: Record<string, string> = {
  core: '⭐',
  working: '🔵',
  peripheral: '⚪',
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('ru-RU', { timeZone: TIMEZONE, day: '2-digit', month: '2-digit', year: '2-digit' });
}

function fmtMem(m: AgentMemory, idx: number): string {
  const icon = TIER_ICON[m.tier] ?? '?';
  const date = fmtDate(m.created_at);
  const accessed = m.access_count > 0 ? ` (accessed ${m.access_count}×)` : '';
  return `${idx}. ${icon} [${m.id.slice(0, 8)}] [${m.category}] ${date}${accessed}\n   ${m.content}`;
}

/** Simple keyword match for forget — no async needed for preview */
function keywordMatch(query: string, content: string): boolean {
  const q = query.toLowerCase();
  const c = content.toLowerCase();
  return q.split(/\s+/).filter(w => w.length > 2).every(w => c.includes(w));
}

// ============================================================================
// search_memory
// ============================================================================

export const searchMemoryTool: Tool = {
  name: 'search_memory',
  description: `Search Andy's long-term memory for facts related to a query.
Use this when the user asks "what do you remember about X", "do you know my Y", 
or wants to audit stored knowledge. Returns the most relevant memories ranked 
by semantic similarity + recency.`,
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'What to search for (natural language)',
      },
      limit: {
        type: 'number',
        description: 'Max results to return (default 10, max 30)',
      },
      tier: {
        type: 'string',
        enum: ['core', 'working', 'peripheral', 'all'],
        description: 'Filter by memory tier (default: all)',
      },
    },
    required: ['query'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const query = String(args.query ?? '').trim();
    const limit = Math.min(30, Math.max(1, Number(args.limit ?? 10)));
    const tierFilter = String(args.tier ?? 'all');

    if (!query) return 'ERROR: query is required';

    let memories = getMemoriesByUser(ctx.chatJid);
    if (tierFilter !== 'all') {
      memories = memories.filter(m => m.tier === tierFilter);
    }

    if (memories.length === 0) {
      return 'No memories found for this chat.';
    }

    const results = await hybridSearch(ctx.chatJid, query, memories);
    const top = results.slice(0, limit);

    if (top.length === 0) {
      return `No memories found matching "${query}".`;
    }

    const lines = top.map((r, i) => fmtMem(r.mem, i + 1));
    return `Memory search results for "${query}" (${top.length} found):\n\n${lines.join('\n\n')}`;
  },
};

// ============================================================================
// forget
// ============================================================================

export const forgetTool: Tool = {
  name: 'forget',
  description: `Delete memories from Andy's long-term memory.
Two modes:
1. By ID: provide memory_id (first 8 chars from search_memory results) → deletes that one.
2. By query: provide query + dry_run=true first to preview what would be deleted, 
   then dry_run=false to actually delete.

ALWAYS do a dry_run preview first before bulk deleting. Show the user what will be 
removed and ask for confirmation before setting dry_run=false.`,
  parameters: {
    type: 'object',
    properties: {
      memory_id: {
        type: 'string',
        description: 'Delete a specific memory by its ID (first 8 chars from search_memory)',
      },
      query: {
        type: 'string',
        description: 'Delete all memories matching this keyword query',
      },
      dry_run: {
        type: 'boolean',
        description: 'If true (default), only show what would be deleted without actually deleting',
      },
    },
    required: [],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const memoryId = String(args.memory_id ?? '').trim();
    const query = String(args.query ?? '').trim();
    const dryRun = args.dry_run !== false; // default true

    if (!memoryId && !query) {
      return 'ERROR: provide memory_id (specific) or query (bulk match)';
    }

    const memories = getMemoriesByUser(ctx.chatJid);

    // --- Delete by ID ---
    if (memoryId) {
      const mem = memories.find(m => m.id === memoryId || m.id.startsWith(memoryId));
      if (!mem) return `ERROR: memory "${memoryId}" not found`;

      if (dryRun) {
        return `Would delete:\n${fmtMem(mem, 1)}\n\nSet dry_run=false to confirm.`;
      }
      deleteMemory(mem.id);
      logger.info({ memId: mem.id, chatJid: ctx.chatJid }, '[memory] Memory deleted');
      return `Deleted memory ${mem.id.slice(0, 8)}.`;
    }

    // --- Bulk delete by keyword match ---
    const matches = memories.filter(m => keywordMatch(query, m.content));

    if (matches.length === 0) {
      return `No memories found matching "${query}".`;
    }

    if (dryRun) {
      const preview = matches.slice(0, 15).map((m, i) => fmtMem(m, i + 1));
      const more = matches.length > 15 ? `\n…and ${matches.length - 15} more` : '';
      return `Would delete ${matches.length} memor${matches.length === 1 ? 'y' : 'ies'} matching "${query}":\n\n${preview.join('\n\n')}${more}\n\nSet dry_run=false to confirm deletion.`;
    }

    let deleted = 0;
    for (const m of matches) {
      deleteMemory(m.id);
      deleted++;
    }
    logger.info({ count: deleted, query, chatJid: ctx.chatJid }, '[memory] Bulk delete');
    return `Deleted ${deleted} memor${deleted === 1 ? 'y' : 'ies'} matching "${query}".`;
  },
};

// ============================================================================
// memory_stats
// ============================================================================

export const memoryStatsTool: Tool = {
  name: 'memory_stats',
  description: `Show statistics about Andy's memory for this chat: 
total count, breakdown by tier (core/working/peripheral), top categories, 
oldest and newest memories. Use when the user asks "what do you know about me", 
"how much do you remember", or as a general health check.`,
  parameters: {
    type: 'object',
    properties: {},
    required: [],
  },

  async execute(_args, ctx: ToolContext): Promise<string> {
    const memories = getMemoriesByUser(ctx.chatJid);
    const total = memories.length;

    if (total === 0) {
      return 'No memories stored yet for this chat.';
    }

    // Tier breakdown
    const tiers: Record<string, number> = { core: 0, working: 0, peripheral: 0 };
    const catMap: Record<string, number> = {};
    let goalCount = 0; let milestoneCount = 0;
    for (const m of memories) {
      tiers[m.tier] = (tiers[m.tier] ?? 0) + 1;
      catMap[m.category] = (catMap[m.category] ?? 0) + 1;
      if (m.memory_type === 'goal') goalCount++;
      else if (m.memory_type === 'milestone') milestoneCount++;
    }

    // Top categories
    const topCats = Object.entries(catMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([cat, n]) => `${cat} (${n})`)
      .join(', ');

    // Oldest and newest
    const sorted = [...memories].sort((a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    const oldest = fmtDate(sorted[0].created_at);
    const newest = fmtDate(sorted[sorted.length - 1].created_at);

    // Most accessed
    const topAccessed = [...memories]
      .sort((a, b) => b.access_count - a.access_count)
      .slice(0, 3)
      .filter(m => m.access_count > 0)
      .map(m => `"${m.content.slice(0, 60)}…" (${m.access_count}×)`)
      .join('\n  ');

    const lines = [
      `Memory stats for ${ctx.chatJid}:`,
      `  Total: ${total}`,
      `  ${TIER_ICON.core} Core:       ${tiers.core}`,
      `  ${TIER_ICON.working} Working:    ${tiers.working}`,
      `  ${TIER_ICON.peripheral} Peripheral: ${tiers.peripheral}`,
      ...(goalCount + milestoneCount > 0
        ? [`  🎯 Goals: ${goalCount}  🏁 Milestones: ${milestoneCount}`]
        : []),
      `  Categories: ${topCats || '—'}`,
      `  Date range: ${oldest} – ${newest}`,
    ];

    if (topAccessed) {
      lines.push(`  Most recalled:\n  ${topAccessed}`);
    }

    return lines.join('\n');
  },
};

// ============================================================================
// promote_memory
// ============================================================================

export const promoteMemoryTool: Tool = {
  name: 'promote_memory',
  description: `Manually promote a memory to 'core' tier so it's always included in context.
Use when the user says "always remember this" or "this is important, don't forget".
Get the memory ID from search_memory results.`,
  parameters: {
    type: 'object',
    properties: {
      memory_id: {
        type: 'string',
        description: 'Memory ID to promote (first 8 chars from search_memory)',
      },
    },
    required: ['memory_id'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const memoryId = String(args.memory_id ?? '').trim();
    if (!memoryId) return 'ERROR: memory_id is required';

    const memories = getMemoriesByUser(ctx.chatJid);
    const mem = memories.find(m => m.id === memoryId || m.id.startsWith(memoryId));
    if (!mem) return `ERROR: memory "${memoryId}" not found`;

    if (mem.tier === 'core') {
      return `Memory ${mem.id.slice(0, 8)} is already core tier.`;
    }

    setMemoryTier(mem.id, 'core');
    logger.info({ memId: mem.id, chatJid: ctx.chatJid }, '[memory] Promoted to core');
    return `Promoted to ⭐ core: "${mem.content.slice(0, 80)}${mem.content.length > 80 ? '…' : ''}"`;
  },
};
