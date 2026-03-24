/**
 * Session Memory Manager (Этап 1)
 *
 * Manages the per-group LLM message history:
 *  - Persist messages to SQLite across restarts
 *  - Estimate token usage (chars / 4 approximation)
 *  - Compact: when history > 80% of context window, summarize with LLM and clear old messages
 *
 * Upgrade path (Этап 2): replace keyword-based recall with LanceDB hybrid retrieval.
 */

import {
  appendSessionMessage,
  clearSessionMessages,
  countSessionMessages,
  getSessionMessages,
  getSessionMeta,
  SessionMessage,
  upsertSessionMeta,
} from '../db.js';
import { logger } from '../logger.js';
import { LLMProvider, Message } from './types.js';

// Rough token estimate: 4 chars per token (conservative)
const CHARS_PER_TOKEN = 4;
const COMPACTION_THRESHOLD = 0.80; // compact when messages use > 80% of context window
const KEEP_RECENT = 10; // messages to keep verbatim after compaction

// ============================================================================
// Helpers
// ============================================================================

function estimateTokens(text: string | null | undefined): number {
  return Math.ceil((text?.length ?? 0) / CHARS_PER_TOKEN);
}

function messageToDb(msg: Message, groupFolder: string): void {
  appendSessionMessage(
    groupFolder,
    msg.role,
    msg.content ?? null,
    msg.tool_calls ? JSON.stringify(msg.tool_calls) : null,
    msg.tool_call_id ?? null,
    msg.name ?? null,
  );
}

function dbToMessage(row: SessionMessage): Message {
  const msg: Message = { role: row.role as Message['role'], content: row.content };
  if (row.tool_calls) {
    try { msg.tool_calls = JSON.parse(row.tool_calls); } catch { /* ignore */ }
  }
  if (row.tool_call_id) msg.tool_call_id = row.tool_call_id;
  if (row.name) msg.name = row.name;
  return msg;
}

function estimateMessageTokens(msg: Message): number {
  let tokens = estimateTokens(msg.content);
  if (msg.tool_calls) tokens += estimateTokens(JSON.stringify(msg.tool_calls));
  return tokens + 10; // overhead per message
}

// ============================================================================
// SessionManager
// ============================================================================

export class SessionManager {
  private readonly groupFolder: string;
  private readonly contextWindowTokens: number;

  constructor(groupFolder: string, contextWindowTokens: number) {
    this.groupFolder = groupFolder;
    this.contextWindowTokens = contextWindowTokens;
  }

  /**
   * Load current session messages from DB.
   * Returns them in chronological order, ready to pass to LLM.
   * The summary (if any) is prepended as a system message.
   */
  load(): Message[] {
    const meta = getSessionMeta(this.groupFolder);
    const rows = getSessionMessages(this.groupFolder);
    const messages: Message[] = [];

    if (meta?.summary) {
      messages.push({
        role: 'system',
        content: `[Previous conversation summary]\n${meta.summary}`,
      });
    }

    for (const row of rows) {
      messages.push(dbToMessage(row));
    }

    return messages;
  }

  /** Append a single message to the session (in DB and immediately available) */
  append(msg: Message): void {
    messageToDb(msg, this.groupFolder);
  }

  /** Append multiple messages at once */
  appendAll(msgs: Message[]): void {
    for (const msg of msgs) {
      messageToDb(msg, this.groupFolder);
    }
  }

  /** Count total messages in current session */
  count(): number {
    return countSessionMessages(this.groupFolder);
  }

  /**
   * Check if compaction is needed.
   * Returns true if estimated tokens exceed the threshold.
   */
  needsCompaction(messages: Message[]): boolean {
    const totalTokens = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
    const threshold = Math.floor(this.contextWindowTokens * COMPACTION_THRESHOLD);
    return totalTokens > threshold;
  }

  /**
   * Compact: summarize old messages with LLM, keep recent ones verbatim.
   * Non-destructive if LLM fails — falls back to keeping all messages.
   */
  async compact(messages: Message[], provider: LLMProvider): Promise<Message[]> {
    if (messages.length <= KEEP_RECENT) return messages;

    const toSummarize = messages.slice(0, messages.length - KEEP_RECENT);
    const toKeep = messages.slice(messages.length - KEEP_RECENT);

    logger.info(
      { groupFolder: this.groupFolder, summarizing: toSummarize.length, keeping: KEEP_RECENT },
      '[session] starting compaction',
    );

    const conversationText = toSummarize
      .filter((m) => m.role !== 'system')
      .map((m) => {
        if (m.role === 'tool') return `[Tool result]: ${m.content ?? ''}`;
        if (m.tool_calls?.length) return `[Assistant called tools: ${m.tool_calls.map((tc) => tc.function.name).join(', ')}]`;
        return `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content ?? ''}`;
      })
      .join('\n\n');

    try {
      const summaryResponse = await provider.complete([
        {
          role: 'system',
          content: 'You are a conversation summarizer. Produce a concise summary of the conversation below, preserving all important facts, decisions, and context that would be useful for continuing the conversation. Write in third person.',
        },
        { role: 'user', content: conversationText },
      ]);

      const summary = summaryResponse.content?.trim();
      if (!summary) throw new Error('Empty summary');

      // Save to DB
      clearSessionMessages(this.groupFolder);
      upsertSessionMeta(this.groupFolder, summary, toSummarize.length, new Date().toISOString());

      // Re-insert recent messages
      for (const msg of toKeep) {
        messageToDb(msg, this.groupFolder);
      }

      logger.info(
        { groupFolder: this.groupFolder, summaryLength: summary.length },
        '[session] compaction complete',
      );

      return [
        { role: 'system', content: `[Previous conversation summary]\n${summary}` },
        ...toKeep,
      ];
    } catch (err) {
      logger.warn({ err }, '[session] compaction failed, keeping full history');
      return messages;
    }
  }

  /** Clear this session entirely */
  clear(): void {
    clearSessionMessages(this.groupFolder);
    upsertSessionMeta(this.groupFolder, null, 0, null);
  }
}
