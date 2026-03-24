/**
 * Self-Improvement — Этап 2
 *
 * The agent maintains two markdown files per group folder:
 *   groups/{folder}/LEARNINGS.md  — what worked well
 *   groups/{folder}/ERRORS.md     — mistakes to avoid
 *
 * These are injected into the system prompt so the agent learns from past sessions.
 */

import fs from 'fs';
import path from 'path';
import { logger } from '../logger.js';

const STORE_DIR = process.env.STORE_DIR ?? 'store';
const MAX_FILE_SIZE = 8000;

function groupDir(folder: string): string {
  return path.join(STORE_DIR, 'groups', folder);
}

function ensureDir(folder: string): void {
  fs.mkdirSync(groupDir(folder), { recursive: true });
}

/** Append an entry to LEARNINGS.md for a group. */
export function logLearning(folder: string, content: string): void {
  try {
    ensureDir(folder);
    const file = path.join(groupDir(folder), 'LEARNINGS.md');
    const entry = `\n## ${new Date().toISOString().split('T')[0]}\n${content.trim()}\n`;
    fs.appendFileSync(file, entry, 'utf-8');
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
    fs.appendFileSync(file, entry, 'utf-8');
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
      const content = fs.readFileSync(learningsPath, 'utf-8').slice(-MAX_FILE_SIZE / 2);
      if (content.trim()) {
        parts.push(`<learnings>\n${content.trim()}\n</learnings>`);
      }
    }

    if (fs.existsSync(errorsPath)) {
      const content = fs.readFileSync(errorsPath, 'utf-8').slice(-MAX_FILE_SIZE / 2);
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
