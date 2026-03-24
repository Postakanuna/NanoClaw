/**
 * LLM Provider factory — Этап 4B: Model Router
 *
 * Priority chain:
 *   1. LLM_PROVIDER=ollama / OLLAMA_BASE_URL → Ollama (single)
 *   2. OPENROUTER_API_KEY + GLM5_API_KEY → RouterProvider (fast + powerful)
 *   3. OPENROUTER_API_KEY alone → OpenRouter (single)
 *   4. GLM5_API_KEY → GLM-5 (single)
 *   5. OPENAI_API_KEY → OpenAI (single)
 *   6. LLM_BASE_URL → Generic OpenAI-compat (single)
 *
 * RouterProvider routes by query complexity:
 *   simple  → OpenRouter free LLaMA-3.1-8B (~2 sec)
 *   complex → GLM-5 reasoning model (~3 min)
 */

import { LLMProvider } from '../types.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { RouterProvider } from './router.js';
import { logger } from '../../logger.js';

function makeGlm5(): LLMProvider {
  const base = process.env.GLM5_BASE_URL ?? 'https://api.us-west-2.modal.direct/v1';
  const model = process.env.GLM5_MODEL ?? 'zai-org/GLM-5-FP8';
  logger.info({ model, base }, '[llm] GLM-5 provider ready');
  return new OpenAICompatProvider({
    apiKey: process.env.GLM5_API_KEY,
    baseUrl: base,
    model,
    contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW ?? '32768', 10),
    maxTokens: parseInt(process.env.LLM_MAX_TOKENS ?? '4096', 10),
    timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS ?? '180000', 10),
  });
}

function makeOpenRouter(): LLMProvider {
  const model =
    process.env.OPENROUTER_FAST_MODEL ??
    process.env.OPENROUTER_MODEL ??
    'meta-llama/llama-3.1-8b-instruct:free';
  logger.info({ model }, '[llm] OpenRouter (fast) provider ready');
  return new OpenAICompatProvider({
    apiKey: process.env.OPENROUTER_API_KEY,
    baseUrl: 'https://openrouter.ai/api/v1',
    model,
    contextWindowTokens: 128_000,
    maxTokens: parseInt(process.env.OPENROUTER_MAX_TOKENS ?? '2048', 10),
    timeoutMs: 30_000,
    extraHeaders: {
      'HTTP-Referer': 'https://nanoclaw.replit.app',
      'X-Title': 'NanoClaw Agent',
    },
  });
}

export function createLLMProvider(): LLMProvider {
  const explicit = process.env.LLM_PROVIDER?.toLowerCase();

  // ── Explicit Ollama override ────────────────────────────────────────────────
  if (explicit === 'ollama' || process.env.OLLAMA_BASE_URL) {
    const base = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434/v1';
    const model = process.env.OLLAMA_MODEL ?? process.env.LLM_MODEL ?? 'llama3.1:8b';
    logger.info({ model, base }, '[llm] using Ollama provider');
    return new OpenAICompatProvider({
      baseUrl: base,
      model,
      contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW ?? '8192', 10),
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS ?? '4096', 10),
    });
  }

  // ── Model Router: OpenRouter (fast) + GLM-5 (powerful) ─────────────────────
  if (process.env.OPENROUTER_API_KEY && process.env.GLM5_API_KEY) {
    logger.info('[llm] Model Router enabled: OpenRouter (fast) + GLM-5 (powerful)');
    const fast = makeOpenRouter();
    const powerful = makeGlm5();
    return new RouterProvider(fast, powerful);
  }

  // ── Single providers ────────────────────────────────────────────────────────
  if (explicit === 'openai' || (process.env.OPENAI_API_KEY && !process.env.GLM5_API_KEY)) {
    const model = process.env.OPENAI_MODEL ?? process.env.LLM_MODEL ?? 'gpt-4o-mini';
    logger.info({ model }, '[llm] using OpenAI provider');
    return new OpenAICompatProvider({
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
      model,
      contextWindowTokens: 128_000,
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS ?? '4096', 10),
    });
  }

  if (process.env.OPENROUTER_API_KEY) {
    return makeOpenRouter();
  }

  if (process.env.GLM5_API_KEY) {
    return makeGlm5();
  }

  if (process.env.LLM_BASE_URL) {
    const model = process.env.LLM_MODEL ?? 'default';
    logger.info({ model, base: process.env.LLM_BASE_URL }, '[llm] using generic OpenAI-compat provider');
    return new OpenAICompatProvider({
      apiKey: process.env.LLM_API_KEY,
      baseUrl: process.env.LLM_BASE_URL,
      model,
      contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW ?? '8192', 10),
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS ?? '4096', 10),
    });
  }

  throw new Error(
    '[llm] No LLM provider configured. Set one of: GLM5_API_KEY, OPENROUTER_API_KEY, OLLAMA_BASE_URL, OPENAI_API_KEY, or LLM_BASE_URL',
  );
}

/** Singleton — created once per process */
let _provider: LLMProvider | null = null;

export function getLLMProvider(): LLMProvider {
  if (!_provider) {
    _provider = createLLMProvider();
  }
  return _provider;
}
