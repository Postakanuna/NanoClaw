/**
 * Scheduler Tools — Этап 4C
 *
 * Lets the coordinator agent create, list, and cancel scheduled tasks so
 * the user can ask things like:
 *
 *   "Напоминай мне каждое утро в 9:00 проверить задачи"
 *   "Раз в час проверяй логи и предупреждай об ошибках"
 *   "Завтра в 15:00 сделай X"
 *   "Покажи мои задачи" / "Отмени задачу #3"
 *
 * Tools:
 *   schedule_task  — create a new scheduled task
 *   list_tasks     — list active tasks for this chat
 *   cancel_task    — pause/delete a task by ID
 */

import { CronExpressionParser } from 'cron-parser';
import crypto from 'crypto';
import { createTask, deleteTask, getTasksForGroup, updateTask } from '../../db.js';
import { logger } from '../../logger.js';
import { ScheduledTask } from '../../types.js';
import { TIMEZONE } from '../../config.js';
import { Tool, ToolContext } from '../types.js';

// ============================================================================
// Helpers
// ============================================================================

function computeFirstRun(
  schedule_type: ScheduledTask['schedule_type'],
  schedule_value: string,
): string {
  const now = Date.now();

  if (schedule_type === 'once') {
    const ts = new Date(schedule_value).getTime();
    if (isNaN(ts)) throw new Error(`Invalid datetime for once-task: ${schedule_value}`);
    if (ts <= now) throw new Error('once task must be in the future');
    return new Date(ts).toISOString();
  }

  if (schedule_type === 'cron') {
    const interval = CronExpressionParser.parse(schedule_value, { tz: TIMEZONE });
    const next = interval.next().toISOString();
    if (!next) throw new Error('Could not compute next cron run');
    return next;
  }

  if (schedule_type === 'interval') {
    const ms = parseInt(schedule_value, 10);
    if (!ms || ms < 60_000) throw new Error('interval must be ≥ 60000 ms (1 minute)');
    return new Date(now + ms).toISOString();
  }

  throw new Error(`Unknown schedule_type: ${schedule_type}`);
}

function formatTask(t: ScheduledTask, idx: number): string {
  const nextRun = t.next_run ? new Date(t.next_run).toLocaleString('ru-RU', { timeZone: TIMEZONE }) : '—';
  const lastRun = t.last_run ? new Date(t.last_run).toLocaleString('ru-RU', { timeZone: TIMEZONE }) : 'никогда';
  const schedLabel =
    t.schedule_type === 'cron'     ? `cron(${t.schedule_value})`
    : t.schedule_type === 'interval' ? `каждые ${Math.round(parseInt(t.schedule_value) / 60_000)} мин`
    :                                  `однократно`;
  return `${idx}. [${t.id}] ${t.status === 'paused' ? '⏸ ' : ''}${schedLabel}\n   Следующий запуск: ${nextRun}\n   Последний: ${lastRun}\n   Задача: ${t.prompt.slice(0, 120)}${t.prompt.length > 120 ? '…' : ''}`;
}

// ============================================================================
// schedule_task
// ============================================================================

export const scheduleTaskTool: Tool = {
  name: 'schedule_task',
  description: `Create a scheduled task that Andy will run automatically.
Use this when the user asks for reminders, periodic actions, or timed tasks.

schedule_type options:
  "cron"     — standard cron expression, e.g. "0 9 * * *" for 09:00 every day
  "interval" — repeat every N milliseconds, e.g. 3600000 for every hour
  "once"     — run once at a specific ISO datetime, e.g. "2025-06-01T09:00:00"

The prompt is what Andy will do when the task fires — write it in first-person
imperative as if the user just sent it, e.g. "Check server logs for errors and
summarise them" or "Send a morning briefing with tasks from TASKS.md".`,
  parameters: {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'What to do when the task fires (written as a user message to Andy)',
      },
      schedule_type: {
        type: 'string',
        enum: ['cron', 'interval', 'once'],
        description: 'How to schedule: cron / interval / once',
      },
      schedule_value: {
        type: 'string',
        description:
          'For cron: a cron expression (e.g. "0 9 * * 1-5"). For interval: milliseconds as a string (e.g. "3600000"). For once: ISO 8601 datetime string.',
      },
      context_mode: {
        type: 'string',
        enum: ['group', 'isolated'],
        description:
          'group = task has access to the ongoing conversation history; isolated = fresh context. Default: isolated.',
      },
    },
    required: ['prompt', 'schedule_type', 'schedule_value'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const prompt = String(args.prompt ?? '').trim();
    const schedule_type = String(args.schedule_type ?? '') as ScheduledTask['schedule_type'];
    const schedule_value = String(args.schedule_value ?? '').trim();
    const context_mode = (args.context_mode === 'group' ? 'group' : 'isolated') as 'group' | 'isolated';

    if (!prompt) return 'ERROR: prompt is required';
    if (!['cron', 'interval', 'once'].includes(schedule_type)) {
      return `ERROR: schedule_type must be one of: cron, interval, once`;
    }
    if (!schedule_value) return 'ERROR: schedule_value is required';

    let next_run: string;
    try {
      next_run = computeFirstRun(schedule_type, schedule_value);
    } catch (err) {
      return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
    }

    const id = crypto.randomUUID().slice(0, 8);
    const task: Omit<ScheduledTask, 'last_run' | 'last_result'> = {
      id,
      group_folder: ctx.groupFolder,
      chat_jid: ctx.chatJid,
      prompt,
      schedule_type,
      schedule_value,
      context_mode,
      next_run,
      status: 'active',
      created_at: new Date().toISOString(),
    };

    try {
      createTask(task);
    } catch (err) {
      logger.error({ err, taskId: id }, '[scheduler] Failed to create task');
      return `ERROR: failed to save task — ${err instanceof Error ? err.message : String(err)}`;
    }

    const nextLabel = new Date(next_run).toLocaleString('ru-RU', { timeZone: TIMEZONE });
    logger.info({ taskId: id, schedule_type, schedule_value, next_run }, '[scheduler] Task created');
    return `Task created (id=${id}). First run: ${nextLabel}`;
  },
};

// ============================================================================
// list_tasks
// ============================================================================

export const listTasksTool: Tool = {
  name: 'list_tasks',
  description: 'List all scheduled tasks for the current chat/group. Use this when the user asks to see their tasks or reminders.',
  parameters: {
    type: 'object',
    properties: {
      include_paused: {
        type: 'boolean',
        description: 'If true, also include paused tasks (default: false)',
      },
    },
    required: [],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const includePaused = Boolean(args.include_paused);
    let tasks = getTasksForGroup(ctx.groupFolder);

    if (!includePaused) tasks = tasks.filter(t => t.status !== 'paused');
    tasks = tasks.filter(t => t.status !== 'completed');

    if (tasks.length === 0) {
      return includePaused
        ? 'No tasks found for this chat.'
        : 'No active tasks found. Use include_paused=true to see paused tasks.';
    }

    const lines = tasks.map((t, i) => formatTask(t, i + 1));
    return `Scheduled tasks (${tasks.length}):\n\n${lines.join('\n\n')}`;
  },
};

// ============================================================================
// cancel_task
// ============================================================================

export const cancelTaskTool: Tool = {
  name: 'cancel_task',
  description: `Pause or permanently delete a scheduled task by its ID.
Use action="pause" to stop temporarily (can be resumed), or action="delete" to remove permanently.
Get the task ID from list_tasks.`,
  parameters: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        description: 'The task ID to cancel (from list_tasks)',
      },
      action: {
        type: 'string',
        enum: ['pause', 'delete'],
        description: 'pause = keep the task but stop running it; delete = remove permanently',
      },
    },
    required: ['task_id'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const taskId = String(args.task_id ?? '').trim();
    const action = args.action === 'delete' ? 'delete' : 'pause';

    if (!taskId) return 'ERROR: task_id is required';

    const tasks = getTasksForGroup(ctx.groupFolder);
    const task = tasks.find(t => t.id === taskId || t.id.startsWith(taskId));
    if (!task) return `ERROR: task ${taskId} not found in this chat`;

    if (action === 'delete') {
      deleteTask(task.id);
      logger.info({ taskId: task.id }, '[scheduler] Task deleted');
      return `Task ${task.id} deleted permanently.`;
    } else {
      updateTask(task.id, { status: 'paused' });
      logger.info({ taskId: task.id }, '[scheduler] Task paused');
      return `Task ${task.id} paused. Use resume_task to restart it.`;
    }
  },
};

// ============================================================================
// resume_task
// ============================================================================

export const resumeTaskTool: Tool = {
  name: 'resume_task',
  description: 'Resume a previously paused scheduled task. The next run will be computed from now.',
  parameters: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        description: 'The task ID to resume (from list_tasks with include_paused=true)',
      },
    },
    required: ['task_id'],
  },

  async execute(args, ctx: ToolContext): Promise<string> {
    const taskId = String(args.task_id ?? '').trim();
    if (!taskId) return 'ERROR: task_id is required';

    const tasks = getTasksForGroup(ctx.groupFolder);
    const task = tasks.find(t => t.id === taskId || t.id.startsWith(taskId));
    if (!task) return `ERROR: task ${taskId} not found in this chat`;
    if (task.status !== 'paused') return `Task ${task.id} is not paused (status: ${task.status})`;

    let next_run: string;
    try {
      next_run = computeFirstRun(task.schedule_type, task.schedule_value);
    } catch {
      next_run = new Date(Date.now() + 60_000).toISOString();
    }

    updateTask(task.id, { status: 'active', next_run });
    const nextLabel = new Date(next_run).toLocaleString('ru-RU', { timeZone: TIMEZONE });
    logger.info({ taskId: task.id, next_run }, '[scheduler] Task resumed');
    return `Task ${task.id} resumed. Next run: ${nextLabel}`;
  },
};
