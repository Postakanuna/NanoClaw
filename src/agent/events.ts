/**
 * Agent Event Bus — Этап 7
 *
 * Central typed event emitter for all agent lifecycle events.
 * Subscribers:
 *   - event-sink.ts  → persists to SQLite (task_events, task_summaries)
 *   - dashboard SSE  → streams to browser clients (LIVE view)
 *   - agent-manifest → updates status (active_tasks, busy)
 */

import { EventEmitter } from 'events';

// ============================================================================
// Types
// ============================================================================

export type AgentEventImportance = 'normal' | 'notable' | 'error' | 'critical';

export type AgentEventType =
  | 'task:start'    // { query_preview, group_id, model, max_steps, depth, config_snapshot }
  | 'task:finish'   // { status, steps, duration_ms, tokens_est, error? }
  | 'llm:call'      // { model, step, prompt_tokens? }
  | 'tool:call'     // { tool, args_preview, step, group_seq }
  | 'tool:result'   // { tool, result_preview, duration_ms, ok }
  | 'memory:recall' // { injected_count, has_context }
  | 'skill:inject'  // { skill_name, has_content }
  | 'decision'      // { decision_type, options, chosen, score, reason }
  | 'agent:spawn'   // { role, task_preview, child_task_id }
  | 'agent:result'  // { role, child_task_id, status, steps, duration_ms }
  | 'error';        // { error_type, message, step }

export type ErrorType =
  | 'tool_failure'
  | 'reasoning_loop'
  | 'timeout'
  | 'bad_routing'
  | 'memory_miss'
  | 'llm_error'
  | 'validation_error';

export interface AgentEvent {
  type: AgentEventType;
  task_id: string;
  group_id: string;
  seq: number;             // monotonically increasing within this task
  group_seq: string;       // "step_N" — groups tool:call + tool:result for UI collapsing
  ts: number;              // UNIX ms
  importance: AgentEventImportance;
  payload: Record<string, unknown>;
}

// ============================================================================
// Bus
// ============================================================================

class AgentEventBus extends EventEmitter {
  emit_event(event: AgentEvent): boolean {
    return this.emit('event', event);
  }
}

export const agentBus = new AgentEventBus();
agentBus.setMaxListeners(100); // support many SSE clients

// ============================================================================
// Helper: classify error_type from context
// ============================================================================

export function classifyError(
  finishReason?: string,
  toolName?: string,
  isTimeout?: boolean,
  isLoop?: boolean,
): ErrorType {
  if (isTimeout) return 'timeout';
  if (isLoop) return 'reasoning_loop';
  if (finishReason === 'error') return 'llm_error';
  if (toolName) return 'tool_failure';
  return 'bad_routing';
}
