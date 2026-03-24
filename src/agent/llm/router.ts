/**
 * Model Router — Этап 4B
 *
 * Routes LLM requests between two providers based on message complexity:
 *   simple  → fast provider (OpenRouter free LLaMA — ~2 sec)
 *   complex → powerful provider (GLM-5 — full reasoning, ~3 min)
 *
 * Routing rules:
 *   1. Already in agentic loop (has tool calls/results) → powerful
 *   2. First call: classify first user message → fast or powerful
 *   3. If fast model makes tool calls → escalate to powerful for rest of session
 *   4. If fast provider errors → fallback to powerful
 */

import { LLMProvider, LLMResponse, Message, ToolDef } from '../types.js';
import { logger } from '../../logger.js';

// ============================================================================
// Complexity classifier — rule-based, instant, no API call needed
// ============================================================================

const COMPLEX_ACTIONS = /\b(write|create|implement|build|generate|develop|deploy|analyze|analyse|debug|fix|refactor|optimize|review|research|compare|summarize|translate|convert|search|fetch|download|напиши|создай|реализуй|разработай|проанализируй|исправь|отладь|оптимизируй|исследуй|найди|сравни|переведи|скачай)\b/i;

const TOOL_SIGNALS = /\b(file|файл|directory|папка|folder|code|код|script|скрипт|web|url|сайт|ссылка|terminal|bash|shell|команда|database|база)\b/i;

const MULTI_STEP = /\b(then|finally|сначала|затем|потом|план|plan)\b|\bafter\s+that\b|\bnext\s+step\b|\bпосле\s+этого\b|\bstep\s*\d|\bшаг\s*\d/i;

export function classifyComplexity(message: string): 'simple' | 'complex' {
  const len = message.trim().length;

  // Trivially simple: very short messages or pure greetings
  if (len < 60) return 'simple';
  if (/^(hi|hey|hello|привет|ок|ok|спасибо|thanks|да|yes|нет|no)[\s!?.]*$/i.test(message.trim())) {
    return 'simple';
  }

  let score = 0;

  // Length signals
  if (len > 250) score++;
  if (len > 600) score++;

  // Code blocks
  if (message.includes('```')) score += 3;

  // Action keywords that imply multi-step or tool use
  if (COMPLEX_ACTIONS.test(message)) score += 2;
  if (TOOL_SIGNALS.test(message)) score++;
  if (MULTI_STEP.test(message)) score++;

  // Questions that are complex but short (e.g. "Как исправить XSS?")
  if (len > 80 && /\b(как|почему|чем|объясни|explain|why|how to)\b/i.test(message)) score++;

  return score >= 3 ? 'complex' : 'simple';
}

// ============================================================================
// RouterProvider
// ============================================================================

export class RouterProvider implements LLMProvider {
  readonly name = 'router';
  readonly supportsToolCalls = true;
  readonly contextWindowTokens: number;
  readonly model: string;

  // Session cache: first-user-message-prefix → decision
  private readonly decisions = new Map<string, 'simple' | 'complex'>();

  constructor(
    private readonly fast: LLMProvider,
    private readonly powerful: LLMProvider,
  ) {
    this.contextWindowTokens = powerful.contextWindowTokens;
    this.model = `router(fast=${fast.model} | powerful=${powerful.model})`;
  }

  async complete(messages: Message[], tools?: ToolDef[]): Promise<LLMResponse> {
    const sessionKey = this.sessionKey(messages);

    // ── Already escalated in a prior turn ───────────────────────────────────
    if (this.decisions.get(sessionKey) === 'complex') {
      return this.call(this.powerful, 'powerful', messages, tools);
    }

    // ── Already in agentic mode (tool calls in progress) ────────────────────
    const isAgentic =
      messages.some((m) => m.role === 'tool') ||
      messages.some((m) => m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0);

    if (isAgentic) {
      this.decisions.set(sessionKey, 'complex');
      return this.call(this.powerful, 'powerful', messages, tools);
    }

    // ── First call: classify ─────────────────────────────────────────────────
    const firstUser = messages.find((m) => m.role === 'user');
    const query = typeof firstUser?.content === 'string' ? firstUser.content : '';
    const decision = this.decisions.get(sessionKey) ?? classifyComplexity(query);
    this.decisions.set(sessionKey, decision);

    if (decision === 'complex') {
      return this.call(this.powerful, 'powerful', messages, tools);
    }

    // ── Simple: try fast provider ────────────────────────────────────────────
    try {
      const result = await this.call(this.fast, 'fast', messages, tools);
      // If fast model escalated itself via tool calls → mark session complex
      if (result.tool_calls.length > 0) {
        this.decisions.set(sessionKey, 'complex');
      }
      return result;
    } catch (err) {
      logger.warn({ err }, '[router] fast provider failed, falling back to powerful');
      this.decisions.set(sessionKey, 'complex');
      return this.call(this.powerful, 'powerful', messages, tools);
    }
  }

  private sessionKey(messages: Message[]): string {
    const first = messages.find((m) => m.role === 'user');
    return typeof first?.content === 'string' ? first.content.slice(0, 80) : 'unknown';
  }

  private call(
    provider: LLMProvider,
    label: string,
    messages: Message[],
    tools?: ToolDef[],
  ): Promise<LLMResponse> {
    logger.info(
      { label, model: provider.model, messages: messages.length },
      '[router] → provider selected',
    );
    return provider.complete(messages, tools);
  }
}
