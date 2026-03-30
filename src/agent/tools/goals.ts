/**
 * Goal Tools — GCC-2
 *
 * Lets the agent explicitly manage goals and milestones in long-term memory.
 * Goals are always injected into the agent's context regardless of RRF scoring.
 *
 *   set_goal    — create or reopen a goal/milestone
 *   list_goals  — show all goals and milestones with current status
 *   close_goal  — mark a goal as completed or abandoned
 */

import { randomUUID } from 'crypto';
import {
  AgentMemory,
  getGoalsByUser,
  getMemoriesByUser,
  storeMemory,
  updateGoalStatus,
} from '../../db.js';
import { embed } from '../../memory/embeddings.js';
import { TIMEZONE } from '../../config.js';
import { logger } from '../../logger.js';
import { Tool, ToolContext } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

const TYPE_ICON: Record<string, string> = {
  goal:      '🎯',
  milestone: '🏁',
};

const STATUS_ICON: Record<string, string> = {
  active:    '🟢',
  completed: '✅',
  abandoned: '⬜',
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('ru-RU', {
    timeZone: TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  });
}

function fmtGoal(m: AgentMemory, idx: number): string {
  const typeIcon = TYPE_ICON[m.memory_type] ?? '🎯';
  const statusIcon = STATUS_ICON[m.goal_status ?? 'active'] ?? '🟢';
  const date = fmtDate(m.created_at);
  return `${idx}. ${typeIcon} ${statusIcon} [${m.id.slice(0, 8)}] ${date}  imp=${m.importance.toFixed(1)}\n   ${m.content}`;
}

// ============================================================================
// set_goal
// ============================================================================

export const setGoalTool: Tool = {
  name: 'set_goal',
  description: `Register a goal or milestone in long-term memory.
Goals are ALWAYS injected into the agent's context at the start of every session — 
they cannot be forgotten by normal retrieval filtering. Use this when the user 
states a clear intention, ongoing objective, or desired outcome they want tracked.
Use memory_type "milestone" for discrete checkpoints, "goal" for open-ended intentions.`,
  parameters: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description: 'The goal or milestone description (written in 3rd person: "User wants to...")',
      },
      memory_type: {
        type: 'string',
        enum: ['goal', 'milestone'],
        description: 'goal = open-ended intention, milestone = discrete checkpoint (default: goal)',
      },
      importance: {
        type: 'number',
        description: 'Priority 0.0–1.0 (default 0.8)',
      },
      fact_key: {
        type: 'string',
        description: 'Optional key to allow future updates (e.g. "current_main_project"). If an existing active goal has this key, its content is replaced.',
      },
    },
    required: ['content'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const content = String(args.content ?? '').trim();
    if (!content) return 'ERROR: content is required';

    const memoryType = (args.memory_type === 'milestone' ? 'milestone' : 'goal') as 'goal' | 'milestone';
    const importance = Math.min(1, Math.max(0, Number(args.importance ?? 0.8)));
    const factKey = args.fact_key ? String(args.fact_key).trim() : undefined;

    const existing = getMemoriesByUser(ctx.chatJid);

    // Check for existing goal with same fact_key — reuse ID so ON CONFLICT replaces
    let id = randomUUID();
    if (factKey) {
      const prev = existing.find(m => m.fact_key === factKey && m.memory_type !== 'fact');
      if (prev) {
        id = prev.id as ReturnType<typeof randomUUID>;
        logger.info({ id, factKey, chatJid: ctx.chatJid }, '[goals] Updating existing goal');
      }
    }

    const emb = await embed(content).catch(() => null);

    storeMemory(id, ctx.chatJid, content, 'goals', importance, {
      embedding: emb ?? undefined,
      tier: 'core',
      factKey,
      memoryType,
      goalStatus: 'active',
    });

    logger.info({ id, memoryType, chatJid: ctx.chatJid }, '[goals] Goal set');
    const icon = TYPE_ICON[memoryType] ?? '🎯';
    return `${icon} Goal registered [${id.slice(0, 8)}]: "${content.slice(0, 100)}${content.length > 100 ? '…' : ''}"`;
  },
};

// ============================================================================
// list_goals
// ============================================================================

export const listGoalsTool: Tool = {
  name: 'list_goals',
  description: `Show all tracked goals and milestones for this chat, grouped by status.
Use when the user asks "what are my goals", "what am I working towards", or 
"show my milestones". Returns active goals first, then completed/abandoned.`,
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['all', 'active', 'completed', 'abandoned'],
        description: 'Filter by status (default: all)',
      },
    },
    required: [],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const statusFilter = String(args.status ?? 'all');
    let goals = getGoalsByUser(ctx.chatJid);

    if (statusFilter !== 'all') {
      goals = goals.filter(g => g.goal_status === statusFilter);
    }

    if (goals.length === 0) {
      return statusFilter === 'all'
        ? 'No goals or milestones tracked yet. Use set_goal to register one.'
        : `No ${statusFilter} goals found.`;
    }

    const active    = goals.filter(g => g.goal_status === 'active');
    const completed = goals.filter(g => g.goal_status === 'completed');
    const abandoned = goals.filter(g => g.goal_status === 'abandoned');

    const sections: string[] = [];
    let idx = 1;

    if (active.length > 0 && (statusFilter === 'all' || statusFilter === 'active')) {
      sections.push(`🟢 Active (${active.length}):`);
      sections.push(...active.map(g => fmtGoal(g, idx++)));
    }
    if (completed.length > 0 && (statusFilter === 'all' || statusFilter === 'completed')) {
      sections.push(`\n✅ Completed (${completed.length}):`);
      sections.push(...completed.map(g => fmtGoal(g, idx++)));
    }
    if (abandoned.length > 0 && (statusFilter === 'all' || statusFilter === 'abandoned')) {
      sections.push(`\n⬜ Abandoned (${abandoned.length}):`);
      sections.push(...abandoned.map(g => fmtGoal(g, idx++)));
    }

    return `Goals & Milestones (${goals.length} total):\n\n${sections.join('\n')}`;
  },
};

// ============================================================================
// close_goal
// ============================================================================

export const closeGoalTool: Tool = {
  name: 'close_goal',
  description: `Mark a goal or milestone as completed or abandoned.
Get the goal ID from list_goals. Use "completed" when the objective was achieved, 
"abandoned" when it's no longer relevant.`,
  parameters: {
    type: 'object',
    properties: {
      goal_id: {
        type: 'string',
        description: 'Goal ID (first 8 chars from list_goals)',
      },
      status: {
        type: 'string',
        enum: ['completed', 'abandoned'],
        description: 'New status',
      },
    },
    required: ['goal_id', 'status'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const goalId = String(args.goal_id ?? '').trim();
    const status = args.status === 'abandoned' ? 'abandoned' : 'completed';

    if (!goalId) return 'ERROR: goal_id is required';

    const goals = getGoalsByUser(ctx.chatJid);
    const goal = goals.find(g => g.id === goalId || g.id.startsWith(goalId));
    if (!goal) return `ERROR: goal "${goalId}" not found. Use list_goals to see IDs.`;

    if (goal.goal_status === status) {
      return `Goal ${goal.id.slice(0, 8)} is already ${status}.`;
    }

    updateGoalStatus(goal.id, status);
    logger.info({ id: goal.id, status, chatJid: ctx.chatJid }, '[goals] Goal closed');

    const icon = status === 'completed' ? '✅' : '⬜';
    return `${icon} Goal marked as ${status}: "${goal.content.slice(0, 80)}${goal.content.length > 80 ? '…' : ''}"`;
  },
};
