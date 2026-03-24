/**
 * Reliability layer (7 guards):
 * 1. Tool call JSON validation
 * 2. Unknown tool detection
 * 3. Retry with error explanation
 * 4. Loop guard (max steps + time limit)
 * 5. Repeated pattern detection (prevents infinite tool loops)
 * 6. Output size guard
 * 7. Empty response recovery
 */

import { logger } from '../logger.js';
import { LLMResponse, Message, ToolCall } from './types.js';

// ============================================================================
// 1–2. Tool call validation
// ============================================================================

export interface ValidationResult {
  valid: boolean;
  toolName?: string;
  args?: Record<string, unknown>;
  error?: string;
}

export function validateToolCall(
  tc: ToolCall,
  knownTools: Set<string>,
): ValidationResult {
  const name = tc.function?.name?.trim();
  if (!name) {
    return { valid: false, error: 'Tool call missing function name' };
  }

  if (!knownTools.has(name)) {
    return {
      valid: false,
      error: `Unknown tool: "${name}". Available: ${[...knownTools].join(', ')}`,
    };
  }

  let args: Record<string, unknown>;
  try {
    const raw = tc.function.arguments;
    args = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch (e) {
    return {
      valid: false,
      error: `Invalid JSON in tool arguments for "${name}": ${e instanceof Error ? e.message : String(e)}`,
    };
  }

  return { valid: true, toolName: name, args };
}

// ============================================================================
// 3. Retry manager
// ============================================================================

export interface RetryState {
  attempts: number;
  maxAttempts: number;
  lastError?: string;
}

export function makeRetryState(maxAttempts = 3): RetryState {
  return { attempts: 0, maxAttempts };
}

export function shouldRetry(state: RetryState): boolean {
  return state.attempts < state.maxAttempts;
}

export function recordAttempt(state: RetryState, error?: string): void {
  state.attempts++;
  state.lastError = error;
}

/** Build an error explanation message to inject before the next LLM attempt */
export function buildRetryMessage(error: string): Message {
  return {
    role: 'user',
    content: `[System] The previous tool call failed with this error:\n${error}\n\nPlease fix the tool call and try again.`,
  };
}

// ============================================================================
// 4–5. Loop guard
// ============================================================================

export interface LoopGuard {
  maxSteps: number;
  timeoutMs: number;
  startTime: number;
  steps: number;
  recentOutputs: string[];
  maxRecentOutputs: number;
}

export function makeLoopGuard(maxSteps: number, timeoutMs: number): LoopGuard {
  return {
    maxSteps,
    timeoutMs,
    startTime: Date.now(),
    steps: 0,
    recentOutputs: [],
    maxRecentOutputs: 6,
  };
}

export type LoopStopReason = 'max_steps' | 'timeout' | 'repeated_pattern' | null;

export function checkLoopGuard(guard: LoopGuard, output: string): LoopStopReason {
  guard.steps++;

  if (guard.steps >= guard.maxSteps) {
    logger.warn({ steps: guard.steps }, '[reliability] max steps reached');
    return 'max_steps';
  }

  if (Date.now() - guard.startTime > guard.timeoutMs) {
    logger.warn({ elapsed: Date.now() - guard.startTime }, '[reliability] loop timeout');
    return 'timeout';
  }

  // Repeated pattern detection: if we see the same output 3 times recently, break
  const fingerprint = output.slice(0, 100);
  guard.recentOutputs.push(fingerprint);
  if (guard.recentOutputs.length > guard.maxRecentOutputs) {
    guard.recentOutputs.shift();
  }

  const occurrences = guard.recentOutputs.filter((o) => o === fingerprint).length;
  if (occurrences >= 3) {
    logger.warn({ fingerprint }, '[reliability] repeated pattern detected, stopping loop');
    return 'repeated_pattern';
  }

  return null;
}

// ============================================================================
// 6–7. Response guards
// ============================================================================

const MAX_CONTENT_TOKENS = 8000; // chars proxy

export function guardResponse(response: LLMResponse): LLMResponse {
  let content = response.content;

  // 6. Truncate huge responses before they fill context
  if (content && content.length > MAX_CONTENT_TOKENS) {
    content = content.slice(0, MAX_CONTENT_TOKENS) + '\n[... response truncated ...]';
    logger.debug({ originalLength: response.content?.length }, '[reliability] truncated long response');
  }

  // 7. Empty response recovery (set a placeholder so the loop can continue)
  if (!content && response.tool_calls.length === 0 && response.finishReason !== 'error') {
    logger.debug('[reliability] empty response — injecting placeholder');
    content = '(no response)';
  }

  return { ...response, content };
}
