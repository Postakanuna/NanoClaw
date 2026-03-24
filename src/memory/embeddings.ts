/**
 * Embeddings — Этап 2
 *
 * Local sentence embeddings using Transformers.js (all-MiniLM-L6-v2, quantized ~23MB).
 * Model is downloaded on first call and cached in ~/.cache/huggingface/.
 * Falls back to null when model is unavailable so semantic search degrades gracefully.
 */

import { logger } from '../logger.js';

const MODEL = 'Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_DIM = 384;

type EmbeddingPipeline = (
  text: string,
  opts: { pooling: 'mean'; normalize: boolean },
) => Promise<{ data: Float32Array }>;

let _pipe: EmbeddingPipeline | null = null;
let _initState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
let _initPromise: Promise<void> | null = null;

async function init(): Promise<void> {
  if (_initState === 'ready' || _initState === 'failed') return;
  if (_initState === 'loading') {
    await _initPromise;
    return;
  }

  _initState = 'loading';
  _initPromise = (async () => {
    try {
      logger.info('[embeddings] Loading all-MiniLM-L6-v2 (first run may download ~23 MB)…');
      const { pipeline } = await import('@xenova/transformers');
      _pipe = (await pipeline('feature-extraction', MODEL, { quantized: true })) as EmbeddingPipeline;
      _initState = 'ready';
      logger.info('[embeddings] Model ready');
    } catch (err) {
      _initState = 'failed';
      logger.warn({ err }, '[embeddings] Failed to load model — semantic search disabled');
    }
  })();
  await _initPromise;
}

/**
 * Compute embedding for text.
 * Returns null when the model is unavailable (first-run, disk full, etc.).
 */
export async function embed(text: string): Promise<number[] | null> {
  await init();
  if (!_pipe) return null;
  try {
    const output = await _pipe(text.slice(0, 512), { pooling: 'mean', normalize: true });
    return Array.from(output.data);
  } catch (err) {
    logger.warn({ err }, '[embeddings] embed() failed');
    return null;
  }
}

/** Cosine similarity between two unit-length vectors (already normalized by MiniLM). */
export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** Kick off model loading in background at startup (non-blocking). */
export function warmup(): void {
  void init();
}
