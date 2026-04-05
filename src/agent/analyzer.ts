/**
 * Post-task Analyzer — Stage 9.5
 *
 * Two-phase pipeline (non-blocking, called after task:finish):
 *   Phase 1 — Rule engine: deterministic pattern detection, no LLM needed.
 *   Phase 2 — LLM synthesis: single OpenRouter call for notable/error tasks.
 *
 * Stores result in task_analyses table. Never throws — all errors are logged.
 */

import { OpenAICompatProvider } from './llm/openai-compat.js';
import { getTaskEvents, getTaskSummary, insertTaskAnalysis } from '../db.js';
import { logger } from '../logger.js';

// ============================================================================
// Types
// ============================================================================

export type RuleName =
  | 'llm_instability'
  | 'tool_loop'
  | 'web_blocked'
  | 'memory_cold'
  | 'spawn_timeout'
  | 'model_mismatch'
  | 'high_token_waste'
  | 'no_output';

export interface RuleFinding {
  rule: RuleName;
  severity: 'warn' | 'error';
  detail: string;
}

// ============================================================================
// Phase 1 — Rule Engine
// ============================================================================

function runRules(
  events: ReturnType<typeof getTaskEvents>,
  summary: NonNullable<ReturnType<typeof getTaskSummary>>,
): RuleFinding[] {
  const findings: RuleFinding[] = [];
  const errEvents = events.filter(e => e.type === 'error');
  const toolCalls = events.filter(e => e.type === 'tool:call');
  const toolResults = events.filter(e => e.type === 'tool:result');

  // ── llm_instability: 2+ LLM errors ─────────────────────────────────────────
  const llmErrors = errEvents.filter(e => {
    try { return (JSON.parse(e.payload) as Record<string,unknown>).error_type === 'llm_error'; }
    catch { return false; }
  });
  if (llmErrors.length >= 2) {
    findings.push({ rule: 'llm_instability', severity: 'error',
      detail: `${llmErrors.length} LLM API errors — provider unstable or rate-limited` });
  }

  // ── tool_loop: same tool called 3+ times with same args ────────────────────
  const toolArgCounts: Record<string, number> = {};
  for (const e of toolCalls) {
    try {
      const p = JSON.parse(e.payload) as Record<string,unknown>;
      const key = `${p.tool}::${(p.args_preview as string ?? '').slice(0, 60)}`;
      toolArgCounts[key] = (toolArgCounts[key] ?? 0) + 1;
    } catch { /* skip */ }
  }
  for (const [key, count] of Object.entries(toolArgCounts)) {
    if (count >= 3) {
      findings.push({ rule: 'tool_loop', severity: 'error',
        detail: `Tool called ${count}× with same args: "${key.slice(0, 80)}"` });
      break;
    }
  }

  // ── web_blocked: all web_search + fetch_url calls failed ───────────────────
  const webCalls = toolCalls.filter(e => {
    try { const p = JSON.parse(e.payload) as Record<string,unknown>; return p.tool === 'web_search' || p.tool === 'fetch_url'; }
    catch { return false; }
  });
  const webFails = toolResults.filter(e => {
    try {
      const p = JSON.parse(e.payload) as Record<string,unknown>;
      const preview = (p.result_preview as string ?? '').toLowerCase();
      return (p.tool === 'web_search' || p.tool === 'fetch_url') &&
        (preview.includes('failed') || preview.includes('timeout') || preview.includes('abort') || preview.includes('404'));
    } catch { return false; }
  });
  if (webCalls.length >= 2 && webFails.length === webCalls.length) {
    findings.push({ rule: 'web_blocked', severity: 'warn',
      detail: `All ${webCalls.length} web calls failed — network or DNS blocked` });
  }

  // ── memory_cold: memories exist but injected_count = 0 ─────────────────────
  const recallEvent = events.find(e => e.type === 'memory:recall');
  if (recallEvent) {
    try {
      const p = JSON.parse(recallEvent.payload) as Record<string,unknown>;
      const injected = (p.injected_count as number) ?? 0;
      const hasContext = (p.has_context as boolean) ?? false;
      if (injected === 0 && !hasContext && summary.depth === 0) {
        findings.push({ rule: 'memory_cold', severity: 'warn',
          detail: 'Memory recall returned 0 facts for a top-level task — possible cold start or bad retrieval' });
      }
    } catch { /* skip */ }
  }

  // ── spawn_timeout: spawn_agent followed by timeout ─────────────────────────
  const hasSpawn = toolCalls.some(e => {
    try { return (JSON.parse(e.payload) as Record<string,unknown>).tool === 'spawn_agent'; }
    catch { return false; }
  });
  const hasTimeout = errEvents.some(e => {
    try { return (JSON.parse(e.payload) as Record<string,unknown>).error_type === 'timeout'; }
    catch { return false; }
  });
  if (hasSpawn && hasTimeout) {
    findings.push({ rule: 'spawn_timeout', severity: 'error',
      detail: 'spawn_agent used but parent task timed out before collecting result' });
  }

  // ── model_mismatch: powerful model for trivially short task ────────────────
  if (summary.steps_count <= 1 && summary.model_powerful > 0 && summary.outcome === 'success') {
    findings.push({ rule: 'model_mismatch', severity: 'warn',
      detail: `Powerful (slow) model used for 1-step task — could use fast model instead` });
  }

  // ── high_token_waste: heavy spend with no success ──────────────────────────
  if (summary.tokens_est > 10_000 && summary.outcome !== 'success') {
    findings.push({ rule: 'high_token_waste', severity: 'warn',
      detail: `${summary.tokens_est.toLocaleString()} tokens spent, outcome: ${summary.outcome}` });
  }

  // ── no_output: limit_reached with 0 tool results ───────────────────────────
  if (summary.outcome === 'error' && toolResults.length === 0 && summary.steps_count === 0) {
    findings.push({ rule: 'no_output', severity: 'error',
      detail: 'Task errored immediately with no tool calls — possible config or auth failure' });
  }

  return findings;
}

// ============================================================================
// Score Calculator
// ============================================================================

function calcScore(
  findings: RuleFinding[],
  summary: NonNullable<ReturnType<typeof getTaskSummary>>,
): number {
  let score = summary.outcome === 'success'       ? 8
             : summary.outcome === 'limit_reached' ? 5
             : summary.outcome === 'error'          ? 3
             :                                        5;

  for (const f of findings) {
    switch (f.rule) {
      case 'llm_instability': score -= f.severity === 'error' ? 2 : 1; break;
      case 'tool_loop':       score -= 2; break;
      case 'spawn_timeout':   score -= 2; break;
      case 'web_blocked':     score -= 1; break;
      case 'memory_cold':     score -= 1; break;
      case 'model_mismatch':  score -= 1; break;
      case 'high_token_waste':score -= 1; break;
      case 'no_output':       score -= 3; break;
    }
  }

  // Bonuses
  if (summary.memory_used > 0) score += 1;
  if (summary.outcome === 'success' && findings.length === 0) score += 1;

  return Math.max(1, Math.min(10, score));
}

// ============================================================================
// Phase 2 — LLM Synthesis (optional, OpenRouter fast)
// ============================================================================

function buildSynthesisPrompt(
  findings: RuleFinding[],
  summary: NonNullable<ReturnType<typeof getTaskSummary>>,
  score: number,
): string {
  const toolsArr: string[] = (() => { try { return JSON.parse(summary.tools_used || '[]') as string[]; } catch { return []; } })();
  const errArr: Array<{ type: string; message: string }> = (() => { try { return JSON.parse(summary.errors || '[]') as Array<{ type: string; message: string }>; } catch { return []; } })();

  const lines = [
    `Task analysis for ID ${summary.task_id.slice(0, 8)}:`,
    `Goal: "${(summary.goal ?? '').slice(0, 150)}"`,
    `Outcome: ${summary.outcome} | Steps: ${summary.steps_count} | Duration: ${Math.round((summary.duration_ms ?? 0) / 1000)}s`,
    `Tokens: ${summary.tokens_est} | Memory facts injected: ${summary.memory_used}`,
    `Tools used: ${toolsArr.join(', ') || 'none'}`,
    `Model calls: ${summary.model_fast} fast + ${summary.model_powerful} powerful`,
    `Score: ${score}/10`,
    '',
    findings.length > 0
      ? `Issues detected:\n${findings.map(f => `- [${f.severity.toUpperCase()}] ${f.rule}: ${f.detail}`).join('\n')}`
      : 'No issues detected.',
    '',
    errArr.length > 0
      ? `Errors: ${errArr.map(e => `${e.type}: ${e.message}`).join('; ')}`
      : '',
  ].filter(l => l !== undefined);

  return [
    'You are an AI agent performance analyst. Write a short analysis (3-4 sentences) of the task execution above.',
    'Then list 1-3 actionable recommendations as a JSON array of strings.',
    'Respond in this exact format:',
    'REPORT: <your 3-4 sentence analysis in the same language as the goal>',
    'RECOMMENDATIONS: ["recommendation 1", "recommendation 2"]',
    '',
    lines.join('\n'),
  ].join('\n');
}

function parseSynthesisResponse(text: string): { report: string; recommendations: string[] } {
  const reportMatch = text.match(/REPORT:\s*(.+?)(?=RECOMMENDATIONS:|$)/s);
  const recoMatch = text.match(/RECOMMENDATIONS:\s*(\[[\s\S]*?\])/);

  const report = reportMatch ? reportMatch[1].trim() : text.slice(0, 300).trim();
  let recommendations: string[] = [];
  if (recoMatch) {
    try { recommendations = JSON.parse(recoMatch[1]) as string[]; } catch { /* skip */ }
  }
  return { report, recommendations };
}

async function runLLMSynthesis(
  findings: RuleFinding[],
  summary: NonNullable<ReturnType<typeof getTaskSummary>>,
  score: number,
): Promise<{ report: string; recommendations: string[] }> {
  if (!process.env.OPENROUTER_API_KEY) {
    return { report: buildFallbackReport(findings, summary, score), recommendations: [] };
  }

  const llm = new OpenAICompatProvider({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseUrl: 'https://openrouter.ai/api/v1',
    model: process.env.OPENROUTER_FAST_MODEL ?? process.env.OPENROUTER_MODEL ?? 'meta-llama/llama-3.1-8b-instruct:free',
    contextWindowTokens: 128_000,
    maxTokens: 512,
    timeoutMs: 30_000,
    extraHeaders: {
      'HTTP-Referer': 'https://nanoclaw.replit.app',
      'X-Title': 'NanoClaw Analyzer',
    },
  });

  const prompt = buildSynthesisPrompt(findings, summary, score);
  const resp = await llm.complete([
    { role: 'system', content: 'You are a concise AI performance analyst. Follow the response format exactly.' },
    { role: 'user', content: prompt },
  ]);

  if (!resp.content) {
    return { report: buildFallbackReport(findings, summary, score), recommendations: [] };
  }

  return parseSynthesisResponse(resp.content);
}

// Deterministic fallback report (no LLM needed)
function buildFallbackReport(
  findings: RuleFinding[],
  summary: NonNullable<ReturnType<typeof getTaskSummary>>,
  score: number,
): string {
  const duration = Math.round((summary.duration_ms ?? 0) / 1000);
  const issues = findings.map(f => f.rule.replace(/_/g, ' ')).join(', ');

  if (findings.length === 0) {
    return `Task completed successfully in ${duration}s with ${summary.steps_count} steps. No issues detected. Score: ${score}/10.`;
  }
  return `Task ended with outcome "${summary.outcome}" after ${duration}s and ${summary.steps_count} steps. ` +
    `Issues detected: ${issues}. ` +
    `${summary.tokens_est > 0 ? `Total tokens consumed: ${summary.tokens_est.toLocaleString()}.` : ''} Score: ${score}/10.`;
}

// ============================================================================
// Main Entry Point
// ============================================================================

export async function runTaskAnalysis(task_id: string): Promise<void> {
  try {
    const summary = getTaskSummary(task_id);
    if (!summary) {
      logger.warn({ task_id }, '[analyzer] task not found, skipping');
      return;
    }

    // Only analyze finished tasks
    if (!summary.outcome) {
      logger.debug({ task_id }, '[analyzer] task still running, skipping');
      return;
    }

    const events = getTaskEvents(task_id);

    // Phase 1: Rules
    const findings = runRules(events, summary);
    const score = calcScore(findings, summary);

    // Phase 2: LLM synthesis — only if task is notable/problematic
    const needsSynthesis =
      summary.outcome === 'error' ||
      (summary.outcome === 'limit_reached' && findings.length > 0) ||
      (findings.some(f => f.severity === 'error'));

    let report: string;
    let recommendations: string[];

    if (needsSynthesis) {
      try {
        const result = await runLLMSynthesis(findings, summary, score);
        report = result.report;
        recommendations = result.recommendations;
      } catch (err) {
        logger.warn({ err, task_id }, '[analyzer] LLM synthesis failed, using fallback');
        report = buildFallbackReport(findings, summary, score);
        recommendations = findings.map(f => `Fix ${f.rule.replace(/_/g, ' ')}: ${f.detail.slice(0, 80)}`);
      }
    } else {
      report = buildFallbackReport(findings, summary, score);
      recommendations = findings.map(f => `Fix ${f.rule.replace(/_/g, ' ')}: ${f.detail.slice(0, 80)}`);
    }

    const flagged = findings.some(f => f.severity === 'error') || score <= 4;

    insertTaskAnalysis({
      task_id,
      analyzed_at: Date.now(),
      rules_fired: findings,
      score,
      report,
      recommendations,
      flagged,
    });

    logger.info({ task_id, score, rules: findings.map(f => f.rule), flagged }, '[analyzer] analysis complete');
  } catch (err) {
    logger.warn({ err, task_id }, '[analyzer] analysis failed');
  }
}
