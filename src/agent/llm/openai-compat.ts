/**
 * OpenAI-compatible LLM provider.
 * Works with: GLM-5 (via Modal), Ollama (openai mode), vLLM, LM Studio, any OpenAI-compat API.
 */

import { request as httpsRequest } from 'https';
import { request as httpRequest } from 'http';

import { LLMProvider, LLMResponse, Message, ToolCall, ToolDef } from '../types.js';
import { logger } from '../../logger.js';

// ============================================================================
// Wire format (OpenAI API response types)
// ============================================================================

interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface OpenAIMessage {
  content?: string | null;
  reasoning_content?: string | null; // GLM-5 / DeepSeek reasoning field
  tool_calls?: OpenAIToolCall[];
}

interface OpenAIResponse {
  choices?: Array<{
    message?: OpenAIMessage;
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message: string };
}

// ============================================================================
// Tool call text-imitation fallback
// Handles models that output tool calls as text instead of structured format.
// ============================================================================

const TEXT_TOOL_PATTERNS = [
  // <tool_call>{"name": "bash", "arguments": {...}}</tool_call>
  /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g,
  // ```json\n{"tool": "bash", "args": {...}}```
  /```(?:json|tool)?\s*\n(\{"tool(?:_name)?"\s*:[\s\S]*?\})\s*\n```/g,
  // [TOOL: bash] command_here (simple single-line)
  /\[TOOL:\s*(\w+)\]\s*(.+)/g,
];

function parseTextToolCalls(text: string): ToolCall[] {
  const results: ToolCall[] = [];
  let idx = 0;

  for (const pattern of TEXT_TOOL_PATTERNS.slice(0, 2)) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(m[1]) as Record<string, unknown>;
        const name = (parsed.name ?? parsed.tool ?? parsed.tool_name) as string;
        const args = parsed.arguments ?? parsed.args ?? parsed.parameters ?? {};
        if (name && typeof name === 'string') {
          results.push({
            id: `text_${idx++}`,
            type: 'function',
            function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
          });
        }
      } catch { /* malformed JSON, skip */ }
    }
  }

  return results;
}

// ============================================================================
// Provider
// ============================================================================

export interface OpenAICompatConfig {
  apiKey?: string;
  baseUrl: string;
  model: string;
  contextWindowTokens?: number;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** Additional HTTP headers sent with every request (e.g. OpenRouter requires HTTP-Referer) */
  extraHeaders?: Record<string, string>;
}

export class OpenAICompatProvider implements LLMProvider {
  readonly name: string;
  readonly model: string;
  readonly contextWindowTokens: number;
  readonly supportsToolCalls: boolean;

  private readonly config: Required<OpenAICompatConfig>;

  constructor(config: OpenAICompatConfig) {
    this.config = {
      apiKey: config.apiKey ?? '',
      baseUrl: config.baseUrl.replace(/\/$/, ''),
      model: config.model,
      contextWindowTokens: config.contextWindowTokens ?? 32768,
      maxTokens: config.maxTokens ?? 4096,
      temperature: config.temperature ?? 0.7,
      timeoutMs: config.timeoutMs ?? 120_000,
      extraHeaders: config.extraHeaders ?? {},
    };

    this.name = `openai-compat(${new URL(this.config.baseUrl).hostname})`;
    this.model = this.config.model;
    this.contextWindowTokens = this.config.contextWindowTokens;
    this.supportsToolCalls = true; // try tool calls; fall back to text parsing if needed
  }

  async complete(messages: Message[], tools?: ToolDef[]): Promise<LLMResponse> {
    const bodyObj: Record<string, unknown> = {
      model: this.config.model,
      messages,
      max_tokens: this.config.maxTokens,
      temperature: this.config.temperature,
    };

    if (tools && tools.length > 0) {
      bodyObj.tools = tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      bodyObj.tool_choice = 'auto';
    }

    const body = JSON.stringify(bodyObj);
    const url = new URL(`${this.config.baseUrl}/chat/completions`);
    const isHttps = url.protocol === 'https:';
    const requestFn = isHttps ? httpsRequest : httpRequest;

    logger.debug(
      { model: this.model, messages: messages.length, tools: tools?.length ?? 0 },
      '[llm] sending request',
    );

    return new Promise((resolve) => {
      const req = requestFn(
        {
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: url.pathname,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
            'Content-Length': Buffer.byteLength(body),
            ...this.config.extraHeaders,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');

            if (res.statusCode && res.statusCode >= 400) {
              logger.error({ status: res.statusCode, body: raw.slice(0, 500) }, '[llm] API error');
              resolve({
                content: null,
                tool_calls: [],
                finishReason: 'error',
              });
              return;
            }

            try {
              const json = JSON.parse(raw) as OpenAIResponse;
              if (json.error) {
                logger.error({ error: json.error.message }, '[llm] API returned error');
                resolve({ content: null, tool_calls: [], finishReason: 'error' });
                return;
              }

              const choice = json.choices?.[0];
              const msg = choice?.message;

              // GLM-5 reasoning model: prefer content over reasoning_content
              const content = msg?.content?.trim() || msg?.reasoning_content?.trim() || null;
              const finishReason = choice?.finish_reason === 'tool_calls'
                ? 'tool_calls'
                : choice?.finish_reason === 'length'
                  ? 'length'
                  : 'stop';

              // Structured tool calls (preferred)
              let toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc) => ({
                id: tc.id,
                type: 'function' as const,
                function: { name: tc.function.name, arguments: tc.function.arguments },
              }));

              // Text-imitation fallback: parse tool calls from text content
              if (toolCalls.length === 0 && content) {
                toolCalls = parseTextToolCalls(content);
                if (toolCalls.length > 0) {
                  logger.debug(
                    { count: toolCalls.length },
                    '[llm] parsed tool calls from text (imitation fallback)',
                  );
                }
              }

              resolve({
                content,
                tool_calls: toolCalls,
                finishReason: toolCalls.length > 0 ? 'tool_calls' : finishReason,
                promptTokens: json.usage?.prompt_tokens,
                completionTokens: json.usage?.completion_tokens,
              });
            } catch (err) {
              logger.error({ err, raw: raw.slice(0, 300) }, '[llm] failed to parse response');
              resolve({ content: null, tool_calls: [], finishReason: 'error' });
            }
          });
        },
      );

      req.on('error', (err) => {
        logger.error({ err }, '[llm] request error');
        resolve({ content: null, tool_calls: [], finishReason: 'error' });
      });

      req.setTimeout(this.config.timeoutMs, () => {
        req.destroy();
        logger.error({ model: this.model }, '[llm] request timed out');
        resolve({ content: null, tool_calls: [], finishReason: 'error' });
      });

      req.write(body);
      req.end();
    });
  }
}
