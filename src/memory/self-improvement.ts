/**
 * Self-Improvement — Этап 2
 *
 * The agent maintains two markdown files per group folder:
 *   groups/{folder}/LEARNINGS.md  — what worked well
 *   groups/{folder}/ERRORS.md     — mistakes to avoid
 *
 * These are injected into the system prompt so the agent learns from past sessions.
 *
 * Token budget:
 *   INJECT_CHARS per file × 2 files = ~1 000 tokens total injected per request.
 *   Files are trimmed on disk when they exceed DISK_MAX_CHARS to prevent unbounded growth.
 */

import fs from 'fs';
import path from 'path';
import { logger } from '../logger.js';

const STORE_DIR = process.env.STORE_DIR ?? 'store';

// How many recent chars to inject into system prompt per file (~500 tokens each)
const INJECT_CHARS = 2_000;

// Max file size on disk before trimming old entries (~5× inject size)
const DISK_MAX_CHARS = 20_000;

function groupDir(folder: string): string {
  return path.join(STORE_DIR, 'groups', folder);
}

function ensureDir(folder: string): void {
  fs.mkdirSync(groupDir(folder), { recursive: true });
}

/**
 * Append entry and trim file if it exceeds DISK_MAX_CHARS.
 * Trimming keeps the last DISK_MAX_CHARS chars (most recent entries).
 */
function appendAndTrim(file: string, entry: string): void {
  fs.appendFileSync(file, entry, 'utf-8');
  const content = fs.readFileSync(file, 'utf-8');
  if (content.length > DISK_MAX_CHARS) {
    const trimmed = content.slice(-DISK_MAX_CHARS);
    // Find first complete entry boundary (## heading) to avoid cutting mid-entry
    const firstHeading = trimmed.indexOf('\n## ');
    const clean = firstHeading > 0 ? trimmed.slice(firstHeading) : trimmed;
    fs.writeFileSync(file, clean, 'utf-8');
  }
}

/** Append an entry to LEARNINGS.md for a group. */
export function logLearning(folder: string, content: string): void {
  try {
    ensureDir(folder);
    const file = path.join(groupDir(folder), 'LEARNINGS.md');
    const entry = `\n## ${new Date().toISOString().split('T')[0]}\n${content.trim()}\n`;
    appendAndTrim(file, entry);
  } catch (err) {
    logger.warn({ err, folder }, '[self-improvement] logLearning failed');
  }
}

/** Append an entry to ERRORS.md for a group. */
export function logError(folder: string, content: string): void {
  try {
    ensureDir(folder);
    const file = path.join(groupDir(folder), 'ERRORS.md');
    const entry = `\n## ${new Date().toISOString().split('T')[0]}\n${content.trim()}\n`;
    appendAndTrim(file, entry);
  } catch (err) {
    logger.warn({ err, folder }, '[self-improvement] logError failed');
  }
}

/** Read LEARNINGS.md and ERRORS.md for injection into system prompt. */
export function readForPrompt(folder: string): string | null {
  try {
    const dir = groupDir(folder);
    const learningsPath = path.join(dir, 'LEARNINGS.md');
    const errorsPath = path.join(dir, 'ERRORS.md');

    const parts: string[] = [];

    if (fs.existsSync(learningsPath)) {
      const content = fs.readFileSync(learningsPath, 'utf-8').slice(-INJECT_CHARS);
      if (content.trim()) {
        parts.push(`<learnings>\n${content.trim()}\n</learnings>`);
      }
    }

    if (fs.existsSync(errorsPath)) {
      const content = fs.readFileSync(errorsPath, 'utf-8').slice(-INJECT_CHARS);
      if (content.trim()) {
        parts.push(`<errors_to_avoid>\n${content.trim()}\n</errors_to_avoid>`);
      }
    }

    return parts.length > 0 ? parts.join('\n\n') : null;
  } catch (err) {
    logger.warn({ err, folder }, '[self-improvement] readForPrompt failed');
    return null;
  }
}
