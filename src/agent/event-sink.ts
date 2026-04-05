/**
 * Event Sink — Этап 7
 *
 * Subscribes to agentBus and persists all events to SQLite.
 * Also accumulates per-task state to write task_summaries on task:finish.
 *
 * Call initEventSink() once at startup (after initDatabase).
 */

import {
  appendBranchResult,
  insertAnnotation,
  insertTaskEvent,
  insertTaskSummaryStart,
  updateTaskSummaryFinish,
} from '../db.js';
import { logger } from '../logger.js';
import { AgentEvent, agentBus } from './events.js';
import { runTaskAnalysis } from './analyzer.js';

// ============================================================================
// Per-task accumulator (lives in memory during the task, written on finish)
// ============================================================================

interface TaskAccumulator {
  group_id: string;
  parent_task_id: string | null;
  depth: number;
  started_at: number;
  goal: string;
  config_snapshot: Record<string, unknown>;
  seq: number;
  step: number;               // current step counter (increments on tool:call)
  tools_used: Set<string>;
  retries: number;
  errors: Array<{ type: string; step: number; message: string }>;
  tokens_est: number;
  model_fast: number;
  model_powerful: number;
  memory_used: number;
}

const accumulators = new Map<string, TaskAccumulator>();

// ============================================================================
// Init
// ============================================================================

export function initEventSink(): void {
  agentBus.on('event', (event: AgentEvent) => {
    try {
      handleEvent(event);
    } catch (err) {
      logger.warn({ err, type: event.type, task_id: event.task_id }, '[sink] error persisting event');
    }
  });

  logger.info('[sink] event sink initialized');
}

// ============================================================================
// Annotation helper (callable from API layer)
// ============================================================================

export function saveAnnotation(
  task_id: string,
  text: string,
  tag?: string,
  event_seq?: number,
): void {
  insertAnnotation(task_id, text, tag, event_seq);
}

// ============================================================================
// Core handler
// ============================================================================

function handleEvent(event: AgentEvent): void {
  const { type, task_id, group_id, seq, group_seq, ts, importance, payload } = event;

  // Persist raw event
  insertTaskEvent(task_id, group_id, seq, group_seq, ts, type, importance, payload);

  // Update accumulator
  switch (type) {
    case 'task:start': {
      accumulators.set(task_id, {
        group_id,
        parent_task_id: (payload.parent_task_id as string | null) ?? null,
        depth: (payload.depth as number) ?? 0,
        started_at: ts,
        goal: (payload.query_preview as string) ?? '',
        config_snapshot: (payload.config_snapshot as Record<string, unknown>) ?? {},
        seq: 0,
        step: 0,
        tools_used: new Set(),
        retries: 0,
        errors: [],
        tokens_est: 0,
        model_fast: 0,
        model_powerful: 0,
        memory_used: 0,
      });

      // Write initial summary row
      const acc = accumulators.get(task_id)!;
      insertTaskSummaryStart(
        task_id,
        acc.parent_task_id,
        group_id,
        acc.depth,
        ts,
        acc.goal,
        acc.config_snapshot,
      );
      break;
    }

    case 'llm:call': {
      const acc = accumulators.get(task_id);
      if (!acc) break;
      const model = (payload.model as string) ?? '';
      const promptTokens = (payload.prompt_tokens as number) ?? 0;
      acc.tokens_est += promptTokens;
      // Classify model tier — powerful = GLM-5 or similar long-context models
      if (model.includes('GLM') || model.includes('glm') || model.includes('claude') || model.includes('gpt-4')) {
        acc.model_powerful++;
      } else {
        acc.model_fast++;
      }
      break;
    }

    case 'tool:call': {
      const acc = accumulators.get(task_id);
      if (!acc) break;
      acc.step++;
      acc.tools_used.add((payload.tool as string) ?? 'unknown');
      break;
    }

    case 'memory:recall': {
      const acc = accumulators.get(task_id);
      if (!acc) break;
      acc.memory_used += (payload.injected_count as number) ?? 0;
      break;
    }

    case 'error': {
      const acc = accumulators.get(task_id);
      if (!acc) break;
      acc.errors.push({
        type: (payload.error_type as string) ?? 'unknown',
        step: acc.step,
        message: ((payload.message as string) ?? '').slice(0, 200),
      });
      if ((payload.error_type as string) === 'validation_error') {
        acc.retries++;
      }
      break;
    }

    // GCC-3: when a sub-agent finishes, record its branch result in the parent's summary
    case 'agent:result': {
      const parentTaskId = task_id; // agent:result is emitted on the parent task_id
      const role = (payload.role as string) ?? 'unknown';
      const childTaskId = (payload.child_task_id as string) ?? '';
      const status = (payload.status as 'success' | 'error' | 'timeout') ?? 'error';
      const steps = (payload.steps as number) ?? 0;
      const duration_ms = (payload.duration_ms as number) ?? 0;
      const result_preview = ((payload.result_preview as string) ?? '').slice(0, 300);

      if (childTaskId) {
        try {
          appendBranchResult(parentTaskId, { child_task_id: childTaskId, role, status, steps, duration_ms, result_preview });
        } catch (err) {
          logger.warn({ err, parentTaskId, childTaskId }, '[sink] appendBranchResult failed');
        }
      }
      break;
    }

    case 'task:finish': {
      const acc = accumulators.get(task_id);
      if (!acc) break;

      const outcome = (payload.status as string) ?? 'unknown';
      const duration_ms = (payload.duration_ms as number) ?? 0;
      const steps_count = (payload.steps as number) ?? acc.step;

      updateTaskSummaryFinish(
        task_id,
        ts,
        duration_ms,
        outcome,
        steps_count,
        Array.from(acc.tools_used),
        acc.retries,
        acc.errors,
        acc.tokens_est,
        acc.model_fast,
        acc.model_powerful,
        acc.memory_used,
      );

      accumulators.delete(task_id);

      // Kick off post-task analysis asynchronously (non-blocking)
      setImmediate(() => {
        runTaskAnalysis(task_id).catch(err => {
          logger.warn({ err, task_id }, '[sink] post-task analysis failed');
        });
      });

      break;
    }
  }
}
