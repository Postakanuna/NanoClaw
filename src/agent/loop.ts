/**
 * Agentic Loop (Этап 1)
 *
 * Runs the agent until it produces a final reply or hits a guard limit:
 *
 *   1. Load session history
 *   2. Recall relevant memories (from Этап 0 system)
 *   3. Append user message
 *   4. LOOP:
 *      a. Check if compaction needed → compact
 *      b. Call LLM with tools
 *      c. Guard response (reliability)
 *      d. If tool_calls → validate + execute → append results → continue
 *      e. If final text → auto-capture memory → append to session → return
 *   5. Graceful stop on guard limits
 *
 * Этап 7: emits structured events to agentBus for dashboard observability.
 */

import { randomUUID } from 'crypto';
import { logger } from '../logger.js';
import { taskFinished, taskStarted } from '../agent-manifest.js';
import {
  captureMemoriesAsync,
  readForPrompt,
  recallMemories,
} from '../memory/index.js';
import { findRelevantSkills } from './skills.js';
import { COORDINATOR_TOOL_GUIDE, makeSpawnTool } from './teams/index.js';
import {
  buildRetryMessage,
  checkLoopGuard,
  guardResponse,
  makeLoopGuard,
  makeRetryState,
  recordAttempt,
  shouldRetry,
  validateToolCall,
} from './reliability.js';
import { SessionManager } from './session.js';
import { getToolDefs } from './tools/registry.js';
import { AgentConfig, AgentResult, Message, Tool } from './types.js';
import { AgentEvent, AgentEventImportance, AgentEventType, agentBus } from './events.js';

const DEFAULT_MAX_STEPS = 20;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

// ============================================================================
// Event emitter helper (per-task seq counter)
// ============================================================================

function makeEmitter(task_id: string, group_id: string) {
  let seq = 0;
  let step = 0;

  function emit(
    type: AgentEventType,
    importance: AgentEventImportance,
    payload: Record<string, unknown>,
    useStep?: boolean,
  ): void {
    const event: AgentEvent = {
      type,
      task_id,
      group_id,
      seq: seq++,
      group_seq: `step_${step}`,
      ts: Date.now(),
      importance,
      payload,
    };
    agentBus.emit_event(event);
    if (useStep) step++;
  }

  function nextStep(): void { step++; }

  return { emit, nextStep };
}

// ============================================================================
// Goal preview extractor (Bug 2 fix)
// ============================================================================

/**
 * Extract a human-readable query preview from the user message.
 * For Telegram messages the full XML context is passed as userMessage:
 *   <context timezone="..."/><messages><message sender="Name">actual text</message></messages>
 * This helper pulls the text of the last <message> element, falling back to plain text.
 */
function extractGoalPreview(raw: string): string {
  const allTags = raw.match(/<message\b[^>]*>([\s\S]*?)<\/message>/g);
  if (allTags && allTags.length > 0) {
    const last = allTags[allTags.length - 1];
    const inner = last.match(/<message\b[^>]*>([\s\S]*?)<\/message>/);
    if (inner?.[1]) return inner[1].trim().slice(0, 200);
  }
  return raw.slice(0, 200);
}

// ============================================================================
// System prompt builder
// ============================================================================

function buildSystemPrompt(
  config: AgentConfig,
  memoryContext: string | null,
  selfImprovementContext: string | null,
  teamEnabled: boolean,
  skillsContext: string | null,
): string {
  const name = config.assistantName ?? 'Andy';
  const depth = config.depth ?? 0;

  const parts: string[] = [
    `You are ${name}, a helpful AI assistant with access to tools.`,
    `You can run shell commands, read/write files, and search the filesystem.`,
    `When you need to perform a task, use the available tools. Think step by step.`,
    `When you have completed the task and have a final answer for the user, respond with plain text (no tool calls).`,
    `Today's date: ${new Date().toISOString().split('T')[0]}`,
  ];

  if (teamEnabled && depth === 0) {
    parts.push('\n' + COORDINATOR_TOOL_GUIDE);
  }

  if (config.systemPrompt) {
    parts.push('\n' + config.systemPrompt);
  }

  if (memoryContext) {
    parts.push('\n' + memoryContext);
  }

  if (selfImprovementContext) {
    parts.push('\n' + selfImprovementContext);
  }

  if (skillsContext) {
    parts.push('\n' + skillsContext);
  }

  return parts.join('\n');
}

// ============================================================================
// Tool executor
// ============================================================================

async function executeTool(
  tool: Tool,
  args: Record<string, unknown>,
  config: AgentConfig,
): Promise<string> {
  const ctx = {
    workDir: config.workDir,
    groupFolder: config.groupFolder,
    chatJid: config.chatJid,
    sessionId: config.sessionId,
  };

  try {
    const result = await tool.execute(args, ctx);
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ tool: tool.name, err: msg }, '[loop] tool execution error');
    return `Error: ${msg}`;
  }
}

// ============================================================================
// Main loop
// ============================================================================

export async function runAgentLoop(
  config: AgentConfig,
  userMessage: string,
): Promise<AgentResult> {
  const task_id = randomUUID();
  const startTime = Date.now();
  const elapsed = () => Date.now() - startTime;

  const maxSteps = config.maxSteps ?? DEFAULT_MAX_STEPS;
  const { provider, groupFolder, chatJid } = config;
  const depth = config.depth ?? 0;
  const group_id = groupFolder ?? '';

  const { emit, nextStep } = makeEmitter(task_id, group_id);

  // ── Config snapshot for task_summaries ─────────────────────────────────────
  const configSnapshot = {
    model: provider.model,
    max_steps: maxSteps,
    depth,
    group_folder: groupFolder,
  };

  // ── task:start ─────────────────────────────────────────────────────────────
  const goalPreview = extractGoalPreview(userMessage);
  emit('task:start', 'notable', {
    query_preview: goalPreview,
    group_id,
    model: provider.model,
    max_steps: maxSteps,
    depth,
    parent_task_id: config.parentTaskId ?? null,
    config_snapshot: configSnapshot,
    // OTA
    observation: goalPreview,
  });

  taskStarted();

  // ── Team tools injection (coordinator only) ─────────────────────────────────
  const spawnTool = depth === 0
    ? makeSpawnTool(config, task_id, (msg, cfg) => runAgentLoop(cfg, msg))
    : null;
  const tools = spawnTool ? [...config.tools, spawnTool] : config.tools;
  const teamEnabled = spawnTool !== null;

  const toolMap = new Map<string, Tool>(tools.map((t) => [t.name, t]));
  const knownToolNames = new Set(toolMap.keys());
  const toolDefs = getToolDefs(tools);

  // ── Session memory ─────────────────────────────────────────────────────────
  const session = new SessionManager(groupFolder, provider.contextWindowTokens);
  let history = session.load();

  // ── Auto-Recall + Skills ───────────────────────────────────────────────────
  const [memoryContext, selfImprovementContext, skillsContext] = await Promise.all([
    recallMemories(chatJid, userMessage),
    Promise.resolve(groupFolder ? readForPrompt(groupFolder) : null),
    findRelevantSkills(userMessage, 2),
  ]);

  // ── memory:recall event ────────────────────────────────────────────────────
  // Format from recallMemories(): each fact starts with ★ ◈ or · (U+2605, U+25C8, U+00B7)
  const injectedCount = memoryContext
    ? (memoryContext.match(/\n[★◈·]/g) ?? []).length
    : 0;
  emit('memory:recall', 'normal', {
    injected_count: injectedCount,
    has_context: memoryContext !== null,
    preview: memoryContext?.slice(0, 200) ?? null,
    // OTA
    observation: injectedCount > 0
      ? `${injectedCount} memories recalled: ${memoryContext?.slice(0, 150) ?? ''}`
      : 'no relevant memories',
  });

  // ── skill:inject event ─────────────────────────────────────────────────────
  if (skillsContext) {
    emit('skill:inject', 'normal', {
      has_content: true,
      preview: skillsContext.slice(0, 150),
      // OTA
      observation: `skill injected: ${skillsContext.slice(0, 150)}`,
    });
  }

  // ── decision: model selection ──────────────────────────────────────────────
  const decisionReason = depth > 0 ? 'sub_agent_inherits_parent' : 'configured_by_router';
  emit('decision', 'notable', {
    decision_type: 'model_selection',
    chosen: provider.model,
    provider_name: provider.name,
    depth,
    reason: decisionReason,
    // OTA
    thought: `model selection: ${decisionReason}`,
    action: `use ${provider.model}`,
  });

  // ── System prompt ──────────────────────────────────────────────────────────
  const systemMsg: Message = {
    role: 'system',
    content: buildSystemPrompt(config, memoryContext, selfImprovementContext, teamEnabled, skillsContext),
  };

  // ── Append user message ────────────────────────────────────────────────────
  const userMsg: Message = { role: 'user', content: userMessage };
  session.append(userMsg);
  history.push(userMsg);

  // ── Guards ─────────────────────────────────────────────────────────────────
  const loopGuard = makeLoopGuard(maxSteps, DEFAULT_TIMEOUT_MS);
  const retryState = makeRetryState(3);

  logger.info(
    { groupFolder, historyLength: history.length, tools: tools.length, model: provider.model },
    '[loop] starting agent loop',
  );

  let lastAssistantText: string | null = null;
  // OTA: tracks the LLM's last reasoning text to attach as `thought` on subsequent events
  let lastThought: string | null = null;

  // ── Main loop ──────────────────────────────────────────────────────────────
  while (true) {
    // Compaction check
    if (session.needsCompaction([systemMsg, ...history])) {
      logger.info({ groupFolder }, '[loop] compaction triggered');
      history = await session.compact(history, provider);
    }

    // Build messages for this turn
    const messages: Message[] = [systemMsg, ...history];

    // ── llm:call event ─────────────────────────────────────────────────────
    const promptTokensEst = Math.round(
      messages.reduce((s, m) => s + (m.content?.length ?? 0), 0) / 4,
    );
    emit('llm:call', 'normal', {
      model: provider.model,
      step: loopGuard.steps + 1,
      prompt_tokens: promptTokensEst,
      // OTA
      action: `llm_call step=${loopGuard.steps + 1} model=${provider.model.split('/').pop()}`,
    });

    // Call LLM
    const raw = await provider.complete(messages, provider.supportsToolCalls ? toolDefs : []);
    const response = guardResponse(raw);

    // Capture intermediate reasoning as `thought` for next OTA events
    if (response.content) {
      lastThought = response.content.slice(0, 400);
    }

    logger.debug(
      {
        groupFolder,
        step: loopGuard.steps + 1,
        finish: response.finishReason,
        toolCalls: response.tool_calls.length,
        contentLength: response.content?.length ?? 0,
      },
      '[loop] LLM response received',
    );

    // ── Error / empty ──────────────────────────────────────────────────────
    if (response.finishReason === 'error') {
      emit('error', 'error', {
        error_type: 'llm_error',
        message: 'LLM API error',
        step: loopGuard.steps + 1,
        // OTA
        observation: 'LLM API returned an error response',
      });

      if (shouldRetry(retryState)) {
        recordAttempt(retryState, 'LLM API error');
        logger.warn({ attempt: retryState.attempts }, '[loop] LLM error, retrying');
        await new Promise((r) => setTimeout(r, 2000 * retryState.attempts));
        continue;
      }

      emit('task:finish', 'error', {
        status: 'error',
        steps: loopGuard.steps,
        duration_ms: elapsed(),
        error: 'LLM API error after retries',
        // OTA
        observation: 'LLM failed after all retries',
        action: 'task_aborted',
      });

      // Still capture any partial context — even a failed task may contain useful facts
      if (lastAssistantText) {
        captureMemoriesAsync(chatJid, userMessage, lastAssistantText, task_id);
      }

      taskFinished();
      return {
        status: 'error',
        reply: null,
        steps: loopGuard.steps,
        error: 'LLM API error after retries',
        task_id,
        duration_ms: elapsed(),
      };
    }

    // ── Tool calls ─────────────────────────────────────────────────────────
    if (response.tool_calls.length > 0) {
      const assistantMsg: Message = {
        role: 'assistant',
        content: response.content,
        tool_calls: response.tool_calls,
      };
      session.append(assistantMsg);
      history.push(assistantMsg);

      const toolResultMessages: Message[] = [];
      let hasValidationError = false;

      for (const tc of response.tool_calls) {
        const validation = validateToolCall(tc, knownToolNames);
        const toolName = tc.function?.name ?? 'unknown';

        if (!validation.valid || !validation.toolName || !validation.args) {
          logger.warn({ tc, error: validation.error }, '[loop] invalid tool call');

          emit('error', 'error', {
            error_type: 'validation_error',
            message: validation.error ?? 'invalid tool call',
            tool: toolName,
            step: loopGuard.steps + 1,
            // OTA
            observation: `tool call validation failed: ${validation.error ?? 'unknown'}`,
            thought: lastThought,
          });

          toolResultMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: `Error: ${validation.error}`,
            name: toolName,
          });
          hasValidationError = true;
          continue;
        }

        const tool = toolMap.get(validation.toolName)!;
        const argsPreview = JSON.stringify(validation.args).slice(0, 200);

        // ── tool:call event ──────────────────────────────────────────────
        emit('tool:call', 'notable', {
          tool: validation.toolName,
          args_preview: argsPreview,
          step: loopGuard.steps + 1,
          group_seq: `step_${loopGuard.steps + 1}`,
          // OTA
          thought: lastThought,
          action: `${validation.toolName}(${argsPreview.slice(0, 100)})`,
        }, true);

        logger.info(
          { tool: validation.toolName, step: loopGuard.steps + 1 },
          '[loop] executing tool',
        );

        const toolStart = Date.now();
        const result = await executeTool(tool, validation.args, config);
        const toolDuration = Date.now() - toolStart;

        const ok = !result.startsWith('Error:');
        const resultPreview = result.slice(0, 300);

        // ── tool:result event ────────────────────────────────────────────
        emit('tool:result', ok ? 'normal' : 'error', {
          tool: validation.toolName,
          result_preview: resultPreview,
          duration_ms: toolDuration,
          ok,
          // OTA
          observation: ok
            ? `${validation.toolName} → ${resultPreview}`
            : `${validation.toolName} failed: ${resultPreview}`,
        });

        if (!ok) {
          emit('error', 'error', {
            error_type: 'tool_failure',
            message: result.slice(0, 200),
            tool: validation.toolName,
            step: loopGuard.steps + 1,
            // OTA
            observation: `${validation.toolName} returned error: ${result.slice(0, 150)}`,
          });
        }

        // Reset lastThought after it's been attached to the tool:call event
        lastThought = null;

        nextStep();

        toolResultMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: result,
          name: validation.toolName,
        });
      }

      session.appendAll(toolResultMessages);
      history.push(...toolResultMessages);

      if (hasValidationError && shouldRetry(retryState)) {
        const retryMsg = buildRetryMessage('Some tool calls had errors. See the tool results above and try again.');
        session.append(retryMsg);
        history.push(retryMsg);
        recordAttempt(retryState, 'tool validation error');
      }

      const stopReason = checkLoopGuard(loopGuard, JSON.stringify(response.tool_calls));
      if (stopReason) {
        const isTimeout = stopReason === 'timeout';
        const isLoop = stopReason === 'repeated_pattern';

        emit('error', 'critical', {
          error_type: isTimeout ? 'timeout' : isLoop ? 'reasoning_loop' : 'reasoning_loop',
          message: `loop guard: ${stopReason}`,
          step: loopGuard.steps,
          // OTA
          observation: `loop guard triggered: ${stopReason}`,
        });

        const limitMsg =
          stopReason === 'max_steps'
            ? `I've reached the maximum number of steps (${maxSteps}). Here's what I have so far: ${lastAssistantText ?? 'No result yet.'}`
            : stopReason === 'timeout'
              ? 'I ran out of time. Here\'s what I have so far.'
              : 'I detected a repeated pattern and stopped to avoid an infinite loop.';

        emit('task:finish', 'error', {
          status: 'limit_reached',
          steps: loopGuard.steps,
          duration_ms: elapsed(),
          // OTA
          observation: `stopped by ${stopReason} after ${loopGuard.steps} steps`,
          action: 'task_limit_reached',
        });

        // Capture whatever we learned during the task — don't waste the conversation
        // Use lastAssistantText if the agent managed to produce any text, empty otherwise
        captureMemoriesAsync(chatJid, userMessage, lastAssistantText ?? '', task_id);

        taskFinished();
        return { status: 'limit_reached', reply: limitMsg, steps: loopGuard.steps, task_id, duration_ms: elapsed() };
      }

      continue;
    }

    // ── Final text response ────────────────────────────────────────────────
    const finalText = response.content ?? '(no response)';
    lastAssistantText = finalText;

    const assistantMsg: Message = { role: 'assistant', content: finalText };
    session.append(assistantMsg);

    captureMemoriesAsync(chatJid, userMessage, finalText, task_id);

    emit('task:finish', 'notable', {
      status: 'success',
      steps: loopGuard.steps + 1,
      duration_ms: elapsed(),
      reply_length: finalText.length,
      // OTA
      thought: finalText.slice(0, 300),
      action: 'sent_reply',
    });

    taskFinished();
    logger.info(
      { groupFolder, steps: loopGuard.steps + 1, replyLength: finalText.length, task_id, duration_ms: elapsed() },
      '[loop] agent finished',
    );

    return { status: 'success', reply: finalText, steps: loopGuard.steps + 1, task_id, duration_ms: elapsed() };
  }
}
