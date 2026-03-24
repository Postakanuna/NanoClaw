/**
 * LLM Provider factory.
 *
 * Priority (dev mode):
 *   1. LLM_PROVIDER env var (explicit)
 *   2. GLM5_API_KEY → GLM-5
 *   3. OLLAMA_BASE_URL → Ollama
 *   4. OPENAI_API_KEY → OpenAI
 *
 * All providers go through OpenAICompatProvider since GLM-5, Ollama (with openai mode),
 * vLLM, and LM Studio all implement the OpenAI API spec.
 */

import { LLMProvider } from '../types.js';
import { OpenAICompatProvider } from './openai-compat.js';
import { logger } from '../../logger.js';

export function createLLMProvider(): LLMProvider {
  const explicit = process.env.LLM_PROVIDER?.toLowerCase();

  // ── Explicit override ────────────────────────────────────────────────────
  if (explicit === 'ollama' || process.env.OLLAMA_BASE_URL) {
    const base = process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1';
    const model = process.env.OLLAMA_MODEL || process.env.LLM_MODEL || 'llama3.1:8b';
    logger.info({ model, base }, '[llm] using Ollama provider');
    return new OpenAICompatProvider({
      baseUrl: base,
      model,
      contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW || '8192', 10),
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '4096', 10),
    });
  }

  if (explicit === 'openai' || (process.env.OPENAI_API_KEY && !process.env.GLM5_API_KEY)) {
    const model = process.env.OPENAI_MODEL || process.env.LLM_MODEL || 'gpt-4o-mini';
    logger.info({ model }, '[llm] using OpenAI provider');
    return new OpenAICompatProvider({
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model,
      contextWindowTokens: 128_000,
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '4096', 10),
    });
  }

  // ── GLM-5 (default in our Replit setup) ─────────────────────────────────
  if (process.env.GLM5_API_KEY) {
    const base = process.env.GLM5_BASE_URL || 'https://api.us-west-2.modal.direct/v1';
    const model = process.env.GLM5_MODEL || 'zai-org/GLM-5-FP8';
    logger.info({ model, base }, '[llm] using GLM-5 provider');
    return new OpenAICompatProvider({
      apiKey: process.env.GLM5_API_KEY,
      baseUrl: base,
      model,
      contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW || '32768', 10),
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '4096', 10),
      timeoutMs: parseInt(process.env.LLM_TIMEOUT_MS || '180000', 10), // GLM-5 is a reasoning model, can be slow
    });
  }

  // ── Generic OpenAI-compatible via LLM_BASE_URL ──────────────────────────
  if (process.env.LLM_BASE_URL) {
    const model = process.env.LLM_MODEL || 'default';
    logger.info({ model, base: process.env.LLM_BASE_URL }, '[llm] using generic OpenAI-compat provider');
    return new OpenAICompatProvider({
      apiKey: process.env.LLM_API_KEY,
      baseUrl: process.env.LLM_BASE_URL,
      model,
      contextWindowTokens: parseInt(process.env.LLM_CONTEXT_WINDOW || '8192', 10),
      maxTokens: parseInt(process.env.LLM_MAX_TOKENS || '4096', 10),
    });
  }

  throw new Error(
    '[llm] No LLM provider configured. Set one of: GLM5_API_KEY, OLLAMA_BASE_URL, OPENAI_API_KEY, or LLM_BASE_URL',
  );
}

/** Singleton instance — created once per process */
let _provider: LLMProvider | null = null;

export function getLLMProvider(): LLMProvider {
  if (!_provider) {
    _provider = createLLMProvider();
  }
  return _provider;
}
