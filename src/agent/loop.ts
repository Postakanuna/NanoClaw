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

const DEFAULT_MAX_STEPS = 20;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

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

  taskStarted();

  // ── Team tools injection (coordinator only) ─────────────────────────────────
  const spawnTool = depth === 0
    ? makeSpawnTool(config, (msg, cfg) => runAgentLoop(cfg, msg))
    : null;
  const tools = spawnTool ? [...config.tools, spawnTool] : config.tools;
  const teamEnabled = spawnTool !== null;

  const toolMap = new Map<string, Tool>(tools.map((t) => [t.name, t]));
  const knownToolNames = new Set(toolMap.keys());
  const toolDefs = getToolDefs(tools);

  // ── Session memory ─────────────────────────────────────────────────────────
  const session = new SessionManager(groupFolder, provider.contextWindowTokens);
  let history = session.load();

  // ── Auto-Recall (Этап 2 hybrid memory) + Skills ───────────────────────────
  const [memoryContext, selfImprovementContext, skillsContext] = await Promise.all([
    recallMemories(chatJid, userMessage),
    Promise.resolve(groupFolder ? readForPrompt(groupFolder) : null),
    findRelevantSkills(userMessage, 2),
  ]);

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

  // ── Main loop ──────────────────────────────────────────────────────────────
  while (true) {
    // Compaction check
    if (session.needsCompaction([systemMsg, ...history])) {
      logger.info({ groupFolder }, '[loop] compaction triggered');
      history = await session.compact(history, provider);
    }

    // Build messages for this turn
    const messages: Message[] = [systemMsg, ...history];

    // Call LLM
    const raw = await provider.complete(messages, provider.supportsToolCalls ? toolDefs : []);
    const response = guardResponse(raw);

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
      if (shouldRetry(retryState)) {
        recordAttempt(retryState, 'LLM API error');
        logger.warn({ attempt: retryState.attempts }, '[loop] LLM error, retrying');
        await new Promise((r) => setTimeout(r, 2000 * retryState.attempts));
        continue;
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
      // Append assistant message with tool calls to session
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

        if (!validation.valid || !validation.toolName || !validation.args) {
          logger.warn({ tc, error: validation.error }, '[loop] invalid tool call');
          toolResultMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: `Error: ${validation.error}`,
            name: tc.function?.name ?? 'unknown',
          });
          hasValidationError = true;
          continue;
        }

        const tool = toolMap.get(validation.toolName)!;
        logger.info(
          { tool: validation.toolName, step: loopGuard.steps + 1 },
          '[loop] executing tool',
        );

        const result = await executeTool(tool, validation.args, config);

        toolResultMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: result,
          name: validation.toolName,
        });
      }

      // Append tool results
      session.appendAll(toolResultMessages);
      history.push(...toolResultMessages);

      // If there were validation errors, add a retry message to guide the model
      if (hasValidationError && shouldRetry(retryState)) {
        const retryMsg = buildRetryMessage('Some tool calls had errors. See the tool results above and try again.');
        session.append(retryMsg);
        history.push(retryMsg);
        recordAttempt(retryState, 'tool validation error');
      }

      // Loop guard check
      const stopReason = checkLoopGuard(loopGuard, JSON.stringify(response.tool_calls));
      if (stopReason) {
        const limitMsg =
          stopReason === 'max_steps'
            ? `I've reached the maximum number of steps (${maxSteps}). Here's what I have so far: ${lastAssistantText ?? 'No result yet.'}`
            : stopReason === 'timeout'
              ? 'I ran out of time. Here\'s what I have so far.'
              : 'I detected a repeated pattern and stopped to avoid an infinite loop.';

        taskFinished();
        return { status: 'limit_reached', reply: limitMsg, steps: loopGuard.steps, task_id, duration_ms: elapsed() };
      }

      continue; // Next loop iteration with tool results in context
    }

    // ── Final text response ────────────────────────────────────────────────
    const finalText = response.content ?? '(no response)';
    lastAssistantText = finalText;

    // Append to session
    const assistantMsg: Message = { role: 'assistant', content: finalText };
    session.append(assistantMsg);

    // Auto-Capture memory (Этап 0 system, async, non-blocking)
    captureMemoriesAsync(chatJid, userMessage, finalText);

    taskFinished();
    logger.info(
      { groupFolder, steps: loopGuard.steps + 1, replyLength: finalText.length, task_id, duration_ms: elapsed() },
      '[loop] agent finished',
    );

    return { status: 'success', reply: finalText, steps: loopGuard.steps + 1, task_id, duration_ms: elapsed() };
  }
}
