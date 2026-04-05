import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

import { ASSISTANT_NAME, DATA_DIR, STORE_DIR } from './config.js';
import { isValidGroupFolder } from './group-folder.js';
import { logger } from './logger.js';
import {
  NewMessage,
  RegisteredGroup,
  ScheduledTask,
  TaskRunLog,
} from './types.js';

let db: Database.Database;

function createSchema(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS chats (
      jid TEXT PRIMARY KEY,
      name TEXT,
      last_message_time TEXT,
      channel TEXT,
      is_group INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT,
      chat_jid TEXT,
      sender TEXT,
      sender_name TEXT,
      content TEXT,
      timestamp TEXT,
      is_from_me INTEGER,
      is_bot_message INTEGER DEFAULT 0,
      PRIMARY KEY (id, chat_jid),
      FOREIGN KEY (chat_jid) REFERENCES chats(jid)
    );
    CREATE INDEX IF NOT EXISTS idx_timestamp ON messages(timestamp);

    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      group_folder TEXT NOT NULL,
      chat_jid TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule_type TEXT NOT NULL,
      schedule_value TEXT NOT NULL,
      next_run TEXT,
      last_run TEXT,
      last_result TEXT,
      status TEXT DEFAULT 'active',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_next_run ON scheduled_tasks(next_run);
    CREATE INDEX IF NOT EXISTS idx_status ON scheduled_tasks(status);

    CREATE TABLE IF NOT EXISTS task_run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      error TEXT,
      FOREIGN KEY (task_id) REFERENCES scheduled_tasks(id)
    );
    CREATE INDEX IF NOT EXISTS idx_task_run_logs ON task_run_logs(task_id, run_at);

    CREATE TABLE IF NOT EXISTS router_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      group_folder TEXT PRIMARY KEY,
      session_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS registered_groups (
      jid TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      folder TEXT NOT NULL UNIQUE,
      trigger_pattern TEXT NOT NULL,
      added_at TEXT NOT NULL,
      container_config TEXT,
      requires_trigger INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS agent_memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT DEFAULT 'general',
      importance REAL DEFAULT 0.5,
      created_at TEXT NOT NULL,
      accessed_at TEXT,
      access_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_memories_user ON agent_memories(user_id);
    CREATE INDEX IF NOT EXISTS idx_memories_created ON agent_memories(user_id, created_at);

    CREATE TABLE IF NOT EXISTS agent_session_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_folder TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_calls TEXT,
      tool_call_id TEXT,
      name TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_session_msgs ON agent_session_messages(group_folder, id);

    CREATE TABLE IF NOT EXISTS agent_session_meta (
      group_folder TEXT PRIMARY KEY,
      summary TEXT,
      total_messages INTEGER DEFAULT 0,
      last_compaction TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  // Add context_mode column if it doesn't exist (migration for existing DBs)
  try {
    database.exec(
      `ALTER TABLE scheduled_tasks ADD COLUMN context_mode TEXT DEFAULT 'isolated'`,
    );
  } catch {
    /* column already exists */
  }

  // Add is_bot_message column if it doesn't exist (migration for existing DBs)
  try {
    database.exec(
      `ALTER TABLE messages ADD COLUMN is_bot_message INTEGER DEFAULT 0`,
    );
    // Backfill: mark existing bot messages that used the content prefix pattern
    database
      .prepare(`UPDATE messages SET is_bot_message = 1 WHERE content LIKE ?`)
      .run(`${ASSISTANT_NAME}:%`);
  } catch {
    /* column already exists */
  }

  // Add is_main column if it doesn't exist (migration for existing DBs)
  try {
    database.exec(
      `ALTER TABLE registered_groups ADD COLUMN is_main INTEGER DEFAULT 0`,
    );
    // Backfill: existing rows with folder = 'main' are the main group
    database.exec(
      `UPDATE registered_groups SET is_main = 1 WHERE folder = 'main'`,
    );
  } catch {
    /* column already exists */
  }

  // Add channel and is_group columns if they don't exist (migration for existing DBs)
  try {
    database.exec(`ALTER TABLE chats ADD COLUMN channel TEXT`);
    database.exec(`ALTER TABLE chats ADD COLUMN is_group INTEGER DEFAULT 0`);
    // Backfill from JID patterns
    database.exec(
      `UPDATE chats SET channel = 'whatsapp', is_group = 1 WHERE jid LIKE '%@g.us'`,
    );
    database.exec(
      `UPDATE chats SET channel = 'whatsapp', is_group = 0 WHERE jid LIKE '%@s.whatsapp.net'`,
    );
    database.exec(
      `UPDATE chats SET channel = 'discord', is_group = 1 WHERE jid LIKE 'dc:%'`,
    );
    database.exec(
      `UPDATE chats SET channel = 'telegram', is_group = 1 WHERE jid LIKE 'tg:%'`,
    );
  } catch {
    /* columns already exist */
  }

  // Этап 2: semantic memory columns for agent_memories
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN embedding TEXT`); } catch { /* exists */ }
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN tier TEXT DEFAULT 'peripheral'`); } catch { /* exists */ }
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN fact_key TEXT`); } catch { /* exists */ }

  // Этап 7: Dashboard — event log, task summaries, annotations
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     TEXT NOT NULL,
      group_id    TEXT NOT NULL DEFAULT '',
      seq         INTEGER NOT NULL DEFAULT 0,
      group_seq   TEXT NOT NULL DEFAULT '',
      ts          INTEGER NOT NULL,
      type        TEXT NOT NULL,
      importance  TEXT NOT NULL DEFAULT 'normal',
      payload     TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_task_events_task  ON task_events(task_id, seq);
    CREATE INDEX IF NOT EXISTS idx_task_events_group ON task_events(group_id, ts DESC);
    CREATE INDEX IF NOT EXISTS idx_task_events_type  ON task_events(type, ts DESC);

    CREATE TABLE IF NOT EXISTS task_summaries (
      task_id         TEXT PRIMARY KEY,
      parent_task_id  TEXT,
      group_id        TEXT NOT NULL DEFAULT '',
      depth           INTEGER NOT NULL DEFAULT 0,
      started_at      INTEGER NOT NULL,
      finished_at     INTEGER,
      duration_ms     INTEGER,
      goal            TEXT NOT NULL DEFAULT '',
      outcome         TEXT,
      steps_count     INTEGER DEFAULT 0,
      tools_used      TEXT DEFAULT '[]',
      retries         INTEGER DEFAULT 0,
      errors          TEXT DEFAULT '[]',
      tokens_est      INTEGER DEFAULT 0,
      model_fast      INTEGER DEFAULT 0,
      model_powerful  INTEGER DEFAULT 0,
      memory_used     INTEGER DEFAULT 0,
      config_snapshot TEXT DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_summaries_group   ON task_summaries(group_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_summaries_outcome ON task_summaries(outcome);
    CREATE INDEX IF NOT EXISTS idx_summaries_parent  ON task_summaries(parent_task_id);

    CREATE TABLE IF NOT EXISTS annotations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     TEXT NOT NULL,
      event_seq   INTEGER,
      text        TEXT NOT NULL,
      tag         TEXT,
      created_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_annotations_task ON annotations(task_id);
  `);

  // Этап 7 migrations: add provenance to memories, error_type to task_run_logs
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN source_task_id TEXT`); } catch { /* exists */ }
  try { database.exec(`ALTER TABLE task_run_logs ADD COLUMN error_type TEXT`); } catch { /* exists */ }

  // GCC-3: Branch-merge for spawn_agent
  try { database.exec(`ALTER TABLE task_summaries ADD COLUMN branches TEXT DEFAULT '[]'`); } catch { /* exists */ }

  // GCC-2: Goal/milestone store
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN memory_type TEXT DEFAULT 'fact'`); } catch { /* exists */ }
  try { database.exec(`ALTER TABLE agent_memories ADD COLUMN goal_status TEXT`); } catch { /* exists */ }
  try { database.exec(`CREATE INDEX IF NOT EXISTS idx_memories_goals ON agent_memories(user_id, memory_type, goal_status)`); } catch { /* exists */ }

  // Stage 9.5: Post-task Analyzer — analysis results table
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_analyses (
      task_id         TEXT PRIMARY KEY,
      analyzed_at     INTEGER NOT NULL,
      rules_fired     TEXT DEFAULT '[]',
      score           INTEGER,
      report          TEXT,
      recommendations TEXT DEFAULT '[]',
      flagged         INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_analyses_flagged ON task_analyses(flagged);
  `);
}

export function initDatabase(): void {
  const dbPath = path.join(STORE_DIR, 'messages.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  db = new Database(dbPath);
  createSchema(db);

  // Migrate from JSON files if they exist
  migrateJsonState();
}

/** @internal - for tests only. Creates a fresh in-memory database. */
export function _initTestDatabase(): void {
  db = new Database(':memory:');
  createSchema(db);
}

/**
 * Store chat metadata only (no message content).
 * Used for all chats to enable group discovery without storing sensitive content.
 */
export function storeChatMetadata(
  chatJid: string,
  timestamp: string,
  name?: string,
  channel?: string,
  isGroup?: boolean,
): void {
  const ch = channel ?? null;
  const group = isGroup === undefined ? null : isGroup ? 1 : 0;

  if (name) {
    // Update with name, preserving existing timestamp if newer
    db.prepare(
      `
      INSERT INTO chats (jid, name, last_message_time, channel, is_group) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        name = excluded.name,
        last_message_time = MAX(last_message_time, excluded.last_message_time),
        channel = COALESCE(excluded.channel, channel),
        is_group = COALESCE(excluded.is_group, is_group)
    `,
    ).run(chatJid, name, timestamp, ch, group);
  } else {
    // Update timestamp only, preserve existing name if any
    db.prepare(
      `
      INSERT INTO chats (jid, name, last_message_time, channel, is_group) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET
        last_message_time = MAX(last_message_time, excluded.last_message_time),
        channel = COALESCE(excluded.channel, channel),
        is_group = COALESCE(excluded.is_group, is_group)
    `,
    ).run(chatJid, chatJid, timestamp, ch, group);
  }
}

/**
 * Update chat name without changing timestamp for existing chats.
 * New chats get the current time as their initial timestamp.
 * Used during group metadata sync.
 */
export function updateChatName(chatJid: string, name: string): void {
  db.prepare(
    `
    INSERT INTO chats (jid, name, last_message_time) VALUES (?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET name = excluded.name
  `,
  ).run(chatJid, name, new Date().toISOString());
}

export interface ChatInfo {
  jid: string;
  name: string;
  last_message_time: string;
  channel: string;
  is_group: number;
}

/**
 * Get all known chats, ordered by most recent activity.
 */
export function getAllChats(): ChatInfo[] {
  return db
    .prepare(
      `
    SELECT jid, name, last_message_time, channel, is_group
    FROM chats
    ORDER BY last_message_time DESC
  `,
    )
    .all() as ChatInfo[];
}

/**
 * Get timestamp of last group metadata sync.
 */
export function getLastGroupSync(): string | null {
  // Store sync time in a special chat entry
  const row = db
    .prepare(`SELECT last_message_time FROM chats WHERE jid = '__group_sync__'`)
    .get() as { last_message_time: string } | undefined;
  return row?.last_message_time || null;
}

/**
 * Record that group metadata was synced.
 */
export function setLastGroupSync(): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO chats (jid, name, last_message_time) VALUES ('__group_sync__', '__group_sync__', ?)`,
  ).run(now);
}

/**
 * Store a message with full content.
 * Only call this for registered groups where message history is needed.
 */
export function storeMessage(msg: NewMessage): void {
  db.prepare(
    `INSERT OR REPLACE INTO messages (id, chat_jid, sender, sender_name, content, timestamp, is_from_me, is_bot_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    msg.id,
    msg.chat_jid,
    msg.sender,
    msg.sender_name,
    msg.content,
    msg.timestamp,
    msg.is_from_me ? 1 : 0,
    msg.is_bot_message ? 1 : 0,
  );
}

/**
 * Store a message directly.
 */
export function storeMessageDirect(msg: {
  id: string;
  chat_jid: string;
  sender: string;
  sender_name: string;
  content: string;
  timestamp: string;
  is_from_me: boolean;
  is_bot_message?: boolean;
}): void {
  db.prepare(
    `INSERT OR REPLACE INTO messages (id, chat_jid, sender, sender_name, content, timestamp, is_from_me, is_bot_message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    msg.id,
    msg.chat_jid,
    msg.sender,
    msg.sender_name,
    msg.content,
    msg.timestamp,
    msg.is_from_me ? 1 : 0,
    msg.is_bot_message ? 1 : 0,
  );
}

export function getNewMessages(
  jids: string[],
  lastTimestamp: string,
  botPrefix: string,
  limit: number = 200,
): { messages: NewMessage[]; newTimestamp: string } {
  if (jids.length === 0) return { messages: [], newTimestamp: lastTimestamp };

  const placeholders = jids.map(() => '?').join(',');
  // Filter bot messages using both the is_bot_message flag AND the content
  // prefix as a backstop for messages written before the migration ran.
  // Subquery takes the N most recent, outer query re-sorts chronologically.
  const sql = `
    SELECT * FROM (
      SELECT id, chat_jid, sender, sender_name, content, timestamp, is_from_me
      FROM messages
      WHERE timestamp > ? AND chat_jid IN (${placeholders})
        AND is_bot_message = 0 AND content NOT LIKE ?
        AND content != '' AND content IS NOT NULL
      ORDER BY timestamp DESC
      LIMIT ?
    ) ORDER BY timestamp
  `;

  const rows = db
    .prepare(sql)
    .all(lastTimestamp, ...jids, `${botPrefix}:%`, limit) as NewMessage[];

  let newTimestamp = lastTimestamp;
  for (const row of rows) {
    if (row.timestamp > newTimestamp) newTimestamp = row.timestamp;
  }

  return { messages: rows, newTimestamp };
}

export function getMessagesSince(
  chatJid: string,
  sinceTimestamp: string,
  botPrefix: string,
  limit: number = 200,
): NewMessage[] {
  // Filter bot messages using both the is_bot_message flag AND the content
  // prefix as a backstop for messages written before the migration ran.
  // Subquery takes the N most recent, outer query re-sorts chronologically.
  const sql = `
    SELECT * FROM (
      SELECT id, chat_jid, sender, sender_name, content, timestamp, is_from_me
      FROM messages
      WHERE chat_jid = ? AND timestamp > ?
        AND is_bot_message = 0 AND content NOT LIKE ?
        AND content != '' AND content IS NOT NULL
      ORDER BY timestamp DESC
      LIMIT ?
    ) ORDER BY timestamp
  `;
  return db
    .prepare(sql)
    .all(chatJid, sinceTimestamp, `${botPrefix}:%`, limit) as NewMessage[];
}

export function createTask(
  task: Omit<ScheduledTask, 'last_run' | 'last_result'>,
): void {
  db.prepare(
    `
    INSERT INTO scheduled_tasks (id, group_folder, chat_jid, prompt, schedule_type, schedule_value, context_mode, next_run, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    task.id,
    task.group_folder,
    task.chat_jid,
    task.prompt,
    task.schedule_type,
    task.schedule_value,
    task.context_mode || 'isolated',
    task.next_run,
    task.status,
    task.created_at,
  );
}

export function getTaskById(id: string): ScheduledTask | undefined {
  return db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
    | ScheduledTask
    | undefined;
}

export function getTasksForGroup(groupFolder: string): ScheduledTask[] {
  return db
    .prepare(
      'SELECT * FROM scheduled_tasks WHERE group_folder = ? ORDER BY created_at DESC',
    )
    .all(groupFolder) as ScheduledTask[];
}

export function getAllTasks(): ScheduledTask[] {
  return db
    .prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC')
    .all() as ScheduledTask[];
}

export function updateTask(
  id: string,
  updates: Partial<
    Pick<
      ScheduledTask,
      'prompt' | 'schedule_type' | 'schedule_value' | 'next_run' | 'status'
    >
  >,
): void {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.prompt !== undefined) {
    fields.push('prompt = ?');
    values.push(updates.prompt);
  }
  if (updates.schedule_type !== undefined) {
    fields.push('schedule_type = ?');
    values.push(updates.schedule_type);
  }
  if (updates.schedule_value !== undefined) {
    fields.push('schedule_value = ?');
    values.push(updates.schedule_value);
  }
  if (updates.next_run !== undefined) {
    fields.push('next_run = ?');
    values.push(updates.next_run);
  }
  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
  }

  if (fields.length === 0) return;

  values.push(id);
  db.prepare(
    `UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ?`,
  ).run(...values);
}

export function deleteTask(id: string): void {
  // Delete child records first (FK constraint)
  db.prepare('DELETE FROM task_run_logs WHERE task_id = ?').run(id);
  db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
}

export function getDueTasks(): ScheduledTask[] {
  const now = new Date().toISOString();
  return db
    .prepare(
      `
    SELECT * FROM scheduled_tasks
    WHERE status = 'active' AND next_run IS NOT NULL AND next_run <= ?
    ORDER BY next_run
  `,
    )
    .all(now) as ScheduledTask[];
}

export function updateTaskAfterRun(
  id: string,
  nextRun: string | null,
  lastResult: string,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `
    UPDATE scheduled_tasks
    SET next_run = ?, last_run = ?, last_result = ?, status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END
    WHERE id = ?
  `,
  ).run(nextRun, now, lastResult, nextRun, id);
}

export function logTaskRun(log: TaskRunLog): void {
  db.prepare(
    `
    INSERT INTO task_run_logs (task_id, run_at, duration_ms, status, result, error)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(
    log.task_id,
    log.run_at,
    log.duration_ms,
    log.status,
    log.result,
    log.error,
  );
}

// --- Router state accessors ---

export function getRouterState(key: string): string | undefined {
  const row = db
    .prepare('SELECT value FROM router_state WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value;
}

export function setRouterState(key: string, value: string): void {
  db.prepare(
    'INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)',
  ).run(key, value);
}

// --- Session accessors ---

export function getSession(groupFolder: string): string | undefined {
  const row = db
    .prepare('SELECT session_id FROM sessions WHERE group_folder = ?')
    .get(groupFolder) as { session_id: string } | undefined;
  return row?.session_id;
}

export function setSession(groupFolder: string, sessionId: string): void {
  db.prepare(
    'INSERT OR REPLACE INTO sessions (group_folder, session_id) VALUES (?, ?)',
  ).run(groupFolder, sessionId);
}

export function getAllSessions(): Record<string, string> {
  const rows = db
    .prepare('SELECT group_folder, session_id FROM sessions')
    .all() as Array<{ group_folder: string; session_id: string }>;
  const result: Record<string, string> = {};
  for (const row of rows) {
    result[row.group_folder] = row.session_id;
  }
  return result;
}

// --- Registered group accessors ---

export function getRegisteredGroup(
  jid: string,
): (RegisteredGroup & { jid: string }) | undefined {
  const row = db
    .prepare('SELECT * FROM registered_groups WHERE jid = ?')
    .get(jid) as
    | {
        jid: string;
        name: string;
        folder: string;
        trigger_pattern: string;
        added_at: string;
        container_config: string | null;
        requires_trigger: number | null;
        is_main: number | null;
      }
    | undefined;
  if (!row) return undefined;
  if (!isValidGroupFolder(row.folder)) {
    logger.warn(
      { jid: row.jid, folder: row.folder },
      'Skipping registered group with invalid folder',
    );
    return undefined;
  }
  return {
    jid: row.jid,
    name: row.name,
    folder: row.folder,
    trigger: row.trigger_pattern,
    added_at: row.added_at,
    containerConfig: row.container_config
      ? JSON.parse(row.container_config)
      : undefined,
    requiresTrigger:
      row.requires_trigger === null ? undefined : row.requires_trigger === 1,
    isMain: row.is_main === 1 ? true : undefined,
  };
}

export function setRegisteredGroup(jid: string, group: RegisteredGroup): void {
  if (!isValidGroupFolder(group.folder)) {
    throw new Error(`Invalid group folder "${group.folder}" for JID ${jid}`);
  }
  db.prepare(
    `INSERT OR REPLACE INTO registered_groups (jid, name, folder, trigger_pattern, added_at, container_config, requires_trigger, is_main)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    jid,
    group.name,
    group.folder,
    group.trigger,
    group.added_at,
    group.containerConfig ? JSON.stringify(group.containerConfig) : null,
    group.requiresTrigger === undefined ? 1 : group.requiresTrigger ? 1 : 0,
    group.isMain ? 1 : 0,
  );
}

export function getAllRegisteredGroups(): Record<string, RegisteredGroup> {
  const rows = db.prepare('SELECT * FROM registered_groups').all() as Array<{
    jid: string;
    name: string;
    folder: string;
    trigger_pattern: string;
    added_at: string;
    container_config: string | null;
    requires_trigger: number | null;
    is_main: number | null;
  }>;
  const result: Record<string, RegisteredGroup> = {};
  for (const row of rows) {
    if (!isValidGroupFolder(row.folder)) {
      logger.warn(
        { jid: row.jid, folder: row.folder },
        'Skipping registered group with invalid folder',
      );
      continue;
    }
    result[row.jid] = {
      name: row.name,
      folder: row.folder,
      trigger: row.trigger_pattern,
      added_at: row.added_at,
      containerConfig: row.container_config
        ? JSON.parse(row.container_config)
        : undefined,
      requiresTrigger:
        row.requires_trigger === null ? undefined : row.requires_trigger === 1,
      isMain: row.is_main === 1 ? true : undefined,
    };
  }
  return result;
}

// --- JSON migration ---

function migrateJsonState(): void {
  const migrateFile = (filename: string) => {
    const filePath = path.join(DATA_DIR, filename);
    if (!fs.existsSync(filePath)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      fs.renameSync(filePath, `${filePath}.migrated`);
      return data;
    } catch {
      return null;
    }
  };

  // Migrate router_state.json
  const routerState = migrateFile('router_state.json') as {
    last_timestamp?: string;
    last_agent_timestamp?: Record<string, string>;
  } | null;
  if (routerState) {
    if (routerState.last_timestamp) {
      setRouterState('last_timestamp', routerState.last_timestamp);
    }
    if (routerState.last_agent_timestamp) {
      setRouterState(
        'last_agent_timestamp',
        JSON.stringify(routerState.last_agent_timestamp),
      );
    }
  }

  // Migrate sessions.json
  const sessions = migrateFile('sessions.json') as Record<
    string,
    string
  > | null;
  if (sessions) {
    for (const [folder, sessionId] of Object.entries(sessions)) {
      setSession(folder, sessionId);
    }
  }

  // Migrate registered_groups.json
  const groups = migrateFile('registered_groups.json') as Record<
    string,
    RegisteredGroup
  > | null;
  if (groups) {
    for (const [jid, group] of Object.entries(groups)) {
      try {
        setRegisteredGroup(jid, group);
      } catch (err) {
        logger.warn(
          { jid, folder: group.folder, err },
          'Skipping migrated registered group with invalid folder',
        );
      }
    }
  }
}

// ============================================================================
// Agent Memory (Этап 0: persistent per-user fact storage)
// ============================================================================

export interface AgentMemory {
  id: string;
  user_id: string;
  content: string;
  category: string;
  importance: number;
  created_at: string;
  accessed_at: string | null;
  access_count: number;
  embedding: string | null;
  tier: 'peripheral' | 'working' | 'core';
  fact_key: string | null;
  source_task_id: string | null;
  memory_type: 'fact' | 'goal' | 'milestone';
  goal_status: 'active' | 'completed' | 'abandoned' | null;
}

export function storeMemory(
  id: string,
  userId: string,
  content: string,
  category: string = 'general',
  importance: number = 0.5,
  opts: {
    embedding?: number[];
    tier?: string;
    factKey?: string;
    sourceTaskId?: string;
    memoryType?: 'fact' | 'goal' | 'milestone';
    goalStatus?: 'active' | 'completed' | 'abandoned';
  } = {},
): void {
  const now = new Date().toISOString();
  const embeddingJson = opts.embedding ? JSON.stringify(opts.embedding) : null;
  const tier = opts.tier ?? 'peripheral';
  const factKey = opts.factKey ?? null;
  const sourceTaskId = opts.sourceTaskId ?? null;
  const memoryType = opts.memoryType ?? 'fact';
  const goalStatus = opts.goalStatus ?? null;
  db.prepare(`
    INSERT INTO agent_memories (id, user_id, content, category, importance, created_at, embedding, tier, fact_key, source_task_id, memory_type, goal_status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      content = excluded.content,
      category = excluded.category,
      importance = excluded.importance,
      embedding = COALESCE(excluded.embedding, agent_memories.embedding),
      tier = COALESCE(excluded.tier, agent_memories.tier),
      fact_key = COALESCE(excluded.fact_key, agent_memories.fact_key),
      source_task_id = COALESCE(excluded.source_task_id, agent_memories.source_task_id),
      memory_type = excluded.memory_type,
      goal_status = excluded.goal_status
  `).run(id, userId, content, category, importance, now, embeddingJson, tier, factKey, sourceTaskId, memoryType, goalStatus);
}

export function updateMemoryEmbedding(id: string, embedding: number[]): void {
  db.prepare(`UPDATE agent_memories SET embedding = ? WHERE id = ?`)
    .run(JSON.stringify(embedding), id);
}

export function setMemoryTier(id: string, tier: 'peripheral' | 'working' | 'core'): void {
  db.prepare(`UPDATE agent_memories SET tier = ? WHERE id = ?`).run(tier, id);
}

export function getMemoriesByUser(userId: string): AgentMemory[] {
  return db.prepare(`
    SELECT * FROM agent_memories
    WHERE user_id = ?
    ORDER BY importance DESC, access_count DESC, created_at DESC
    LIMIT 500
  `).all(userId) as AgentMemory[];
}

export function touchMemory(id: string): void {
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE agent_memories
    SET accessed_at = ?, access_count = access_count + 1
    WHERE id = ?
  `).run(now, id);
}

export function deleteMemory(id: string): void {
  db.prepare(`DELETE FROM agent_memories WHERE id = ?`).run(id);
}

export function getAllMemories(limit = 500): AgentMemory[] {
  return db.prepare(`
    SELECT * FROM agent_memories
    ORDER BY importance DESC, access_count DESC, created_at DESC
    LIMIT ?
  `).all(limit) as AgentMemory[];
}

export function getMemoriesBySourceTask(source_task_id: string): AgentMemory[] {
  return db.prepare(`
    SELECT * FROM agent_memories
    WHERE source_task_id = ?
    ORDER BY created_at ASC
  `).all(source_task_id) as AgentMemory[];
}

export function getActiveGoals(userId: string): AgentMemory[] {
  return db.prepare(`
    SELECT * FROM agent_memories
    WHERE user_id = ? AND memory_type IN ('goal', 'milestone') AND goal_status = 'active'
    ORDER BY importance DESC, created_at ASC
  `).all(userId) as AgentMemory[];
}

export function updateGoalStatus(
  id: string,
  status: 'active' | 'completed' | 'abandoned',
): void {
  db.prepare(`UPDATE agent_memories SET goal_status = ? WHERE id = ?`).run(status, id);
}

export function getGoalsByUser(userId: string): AgentMemory[] {
  return db.prepare(`
    SELECT * FROM agent_memories
    WHERE user_id = ? AND memory_type IN ('goal', 'milestone')
    ORDER BY goal_status ASC, importance DESC, created_at ASC
  `).all(userId) as AgentMemory[];
}

export function countMemoriesByUser(userId: string): number {
  const row = db.prepare(`
    SELECT COUNT(*) as cnt FROM agent_memories WHERE user_id = ?
  `).get(userId) as { cnt: number };
  return row.cnt;
}

// ============================================================================
// Agent Session Memory (Этап 1: message history + compaction metadata)
// ============================================================================

export interface SessionMessage {
  id: number;
  group_folder: string;
  role: string;
  content: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  name: string | null;
  created_at: string;
}

export function appendSessionMessage(
  groupFolder: string,
  role: string,
  content: string | null,
  toolCalls?: string | null,
  toolCallId?: string | null,
  name?: string | null,
): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_session_messages
      (group_folder, role, content, tool_calls, tool_call_id, name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(groupFolder, role, content ?? null, toolCalls ?? null, toolCallId ?? null, name ?? null, now);
}

export function getSessionMessages(groupFolder: string, limit?: number): SessionMessage[] {
  if (limit) {
    return db.prepare(`
      SELECT * FROM agent_session_messages
      WHERE group_folder = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(groupFolder, limit).reverse() as SessionMessage[];
  }
  return db.prepare(`
    SELECT * FROM agent_session_messages
    WHERE group_folder = ?
    ORDER BY id ASC
  `).all(groupFolder) as SessionMessage[];
}

export function clearSessionMessages(groupFolder: string): void {
  db.prepare(`DELETE FROM agent_session_messages WHERE group_folder = ?`).run(groupFolder);
}

export function countSessionMessages(groupFolder: string): number {
  const row = db.prepare(`
    SELECT COUNT(*) as cnt FROM agent_session_messages WHERE group_folder = ?
  `).get(groupFolder) as { cnt: number };
  return row.cnt;
}

export interface SessionMeta {
  group_folder: string;
  summary: string | null;
  total_messages: number;
  last_compaction: string | null;
  updated_at: string;
}

export function getSessionMeta(groupFolder: string): SessionMeta | undefined {
  return db.prepare(`SELECT * FROM agent_session_meta WHERE group_folder = ?`)
    .get(groupFolder) as SessionMeta | undefined;
}

export function upsertSessionMeta(
  groupFolder: string,
  summary: string | null,
  totalMessages: number,
  lastCompaction?: string | null,
): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO agent_session_meta (group_folder, summary, total_messages, last_compaction, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(group_folder) DO UPDATE SET
      summary = excluded.summary,
      total_messages = excluded.total_messages,
      last_compaction = COALESCE(excluded.last_compaction, last_compaction),
      updated_at = excluded.updated_at
  `).run(groupFolder, summary, totalMessages, lastCompaction ?? null, now);
}

// ============================================================================
// Task Events — Этап 7 (Dashboard event log)
// ============================================================================

export interface TaskEventRow {
  id: number;
  task_id: string;
  group_id: string;
  seq: number;
  group_seq: string;
  ts: number;
  type: string;
  importance: string;
  payload: string;
}

export function insertTaskEvent(
  task_id: string,
  group_id: string,
  seq: number,
  group_seq: string,
  ts: number,
  type: string,
  importance: string,
  payload: Record<string, unknown>,
): void {
  db.prepare(`
    INSERT INTO task_events (task_id, group_id, seq, group_seq, ts, type, importance, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(task_id, group_id, seq, group_seq, ts, type, importance, JSON.stringify(payload));
}

export function getTaskEvents(task_id: string): TaskEventRow[] {
  return db.prepare(`SELECT * FROM task_events WHERE task_id = ? ORDER BY seq ASC`)
    .all(task_id) as TaskEventRow[];
}

export function getRecentTaskEvents(group_id: string, limit = 100): TaskEventRow[] {
  return db.prepare(`SELECT * FROM task_events WHERE group_id = ? ORDER BY ts DESC LIMIT ?`)
    .all(group_id, limit) as TaskEventRow[];
}

// ============================================================================
// Task Summaries — Этап 7
// ============================================================================

// GCC-3: structured branch result stored in parent task_summaries.branches
export interface BranchResult {
  child_task_id: string;
  role: string;
  status: 'success' | 'error' | 'timeout';
  steps: number;
  duration_ms: number;
  result_preview: string;
}

export interface TaskSummaryRow {
  task_id: string;
  parent_task_id: string | null;
  group_id: string;
  depth: number;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  goal: string;
  outcome: string | null;
  steps_count: number;
  tools_used: string;
  retries: number;
  errors: string;
  tokens_est: number;
  model_fast: number;
  model_powerful: number;
  memory_used: number;
  config_snapshot: string;
  branches: string;
}

export function insertTaskSummaryStart(
  task_id: string,
  parent_task_id: string | null,
  group_id: string,
  depth: number,
  started_at: number,
  goal: string,
  config_snapshot: Record<string, unknown>,
): void {
  db.prepare(`
    INSERT OR IGNORE INTO task_summaries
      (task_id, parent_task_id, group_id, depth, started_at, goal, config_snapshot)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(task_id, parent_task_id, group_id, depth, started_at, goal.slice(0, 300),
    JSON.stringify(config_snapshot));
}

export function updateTaskSummaryFinish(
  task_id: string,
  finished_at: number,
  duration_ms: number,
  outcome: string,
  steps_count: number,
  tools_used: string[],
  retries: number,
  errors: Array<{ type: string; step: number; message: string }>,
  tokens_est: number,
  model_fast: number,
  model_powerful: number,
  memory_used: number,
): void {
  db.prepare(`
    UPDATE task_summaries SET
      finished_at  = ?,
      duration_ms  = ?,
      outcome      = ?,
      steps_count  = ?,
      tools_used   = ?,
      retries      = ?,
      errors       = ?,
      tokens_est   = ?,
      model_fast   = ?,
      model_powerful = ?,
      memory_used  = ?
    WHERE task_id = ?
  `).run(finished_at, duration_ms, outcome, steps_count,
    JSON.stringify(tools_used), retries,
    JSON.stringify(errors), tokens_est,
    model_fast, model_powerful, memory_used, task_id);
}

export function getTaskSummaries(
  group_id: string,
  limit = 50,
  offset = 0,
  outcome?: string,
): TaskSummaryRow[] {
  const whereOutcome = outcome ? `AND outcome = '${outcome}'` : '';
  return db.prepare(`
    SELECT * FROM task_summaries
    WHERE group_id = ? ${whereOutcome}
    ORDER BY started_at DESC LIMIT ? OFFSET ?
  `).all(group_id, limit, offset) as TaskSummaryRow[];
}

export function getTaskSummary(task_id: string): TaskSummaryRow | undefined {
  return db.prepare(`SELECT * FROM task_summaries WHERE task_id = ?`)
    .get(task_id) as TaskSummaryRow | undefined;
}

export function getChildTaskSummaries(parent_task_id: string): TaskSummaryRow[] {
  return db.prepare(`
    SELECT * FROM task_summaries
    WHERE parent_task_id = ?
    ORDER BY started_at ASC
  `).all(parent_task_id) as TaskSummaryRow[];
}

export function appendBranchResult(parent_task_id: string, branch: BranchResult): void {
  db.prepare(`
    UPDATE task_summaries
    SET branches = json_insert(COALESCE(branches, '[]'), '$[#]', json(?))
    WHERE task_id = ?
  `).run(JSON.stringify(branch), parent_task_id);
}

export function getAllTaskSummaries(limit = 100, offset = 0): TaskSummaryRow[] {
  return db.prepare(`
    SELECT * FROM task_summaries ORDER BY started_at DESC LIMIT ? OFFSET ?
  `).all(limit, offset) as TaskSummaryRow[];
}

// ============================================================================
// Annotations — Этап 7
// ============================================================================

export interface AnnotationRow {
  id: number;
  task_id: string;
  event_seq: number | null;
  text: string;
  tag: string | null;
  created_at: number;
}

export function insertAnnotation(
  task_id: string,
  text: string,
  tag?: string,
  event_seq?: number,
): void {
  db.prepare(`
    INSERT INTO annotations (task_id, event_seq, text, tag, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(task_id, event_seq ?? null, text, tag ?? null, Date.now());
}

export function getAnnotations(task_id: string): AnnotationRow[] {
  return db.prepare(`SELECT * FROM annotations WHERE task_id = ? ORDER BY created_at ASC`)
    .all(task_id) as AnnotationRow[];
}

// ============================================================================
// Task Analyses — Stage 9.5
// ============================================================================

export interface TaskAnalysisRow {
  task_id: string;
  analyzed_at: number;
  rules_fired: string;
  score: number | null;
  report: string | null;
  recommendations: string;
  flagged: number;
}

export interface TaskAnalysisInput {
  task_id: string;
  analyzed_at: number;
  rules_fired: Array<{ rule: string; severity: string; detail: string }>;
  score: number;
  report: string;
  recommendations: string[];
  flagged: boolean;
}

export function insertTaskAnalysis(input: TaskAnalysisInput): void {
  db.prepare(`
    INSERT OR REPLACE INTO task_analyses
      (task_id, analyzed_at, rules_fired, score, report, recommendations, flagged)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.task_id,
    input.analyzed_at,
    JSON.stringify(input.rules_fired),
    input.score,
    input.report,
    JSON.stringify(input.recommendations),
    input.flagged ? 1 : 0,
  );
}

export function getTaskAnalysis(task_id: string): TaskAnalysisRow | undefined {
  return db.prepare(`SELECT * FROM task_analyses WHERE task_id = ?`)
    .get(task_id) as TaskAnalysisRow | undefined;
}

export function getTaskAnalysisScores(task_ids: string[]): Record<string, number> {
  if (task_ids.length === 0) return {};
  const placeholders = task_ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT task_id, score FROM task_analyses WHERE task_id IN (${placeholders})`
  ).all(...task_ids) as Array<{ task_id: string; score: number }>;
  const result: Record<string, number> = {};
  for (const r of rows) result[r.task_id] = r.score;
  return result;
}
