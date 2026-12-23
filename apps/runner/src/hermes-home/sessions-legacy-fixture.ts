/**
 * Tests only: a Hermes session store as Hermes 1.0.2 makes it (`persistence/sqlite/_schema_ddl.py`, schema version 35:
 * the tables a delete touches with their keys and foreign keys, and the search index with its triggers), or as an older
 * Hermes left it (`old`: no ledger, no `state_meta`, the inline search index). Hermes Agent is MIT-licensed
 * (Copyright (c) 2025 Nous Research); the DDL below follows its text.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const json = (expr: string, path: string) =>
  `json_extract((CASE WHEN json_valid(${expr}) THEN ${expr} ELSE json_object() END), '${path}')`;

const CURRENT = `
CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE system_prompts (hash TEXT PRIMARY KEY, prompt TEXT NOT NULL);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    created_source TEXT,
    session_key TEXT,
    chat_id TEXT,
    model_config TEXT,
    system_prompt_hash TEXT,
    parent_session_id TEXT,
    started_at REAL NOT NULL,
    ended_at REAL,
    end_reason TEXT,
    message_count INTEGER DEFAULT 0,
    title TEXT,
    last_activity_at REAL,
    archived INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    tool_names TEXT,
    FOREIGN KEY (parent_session_id) REFERENCES sessions(id),
    FOREIGN KEY (system_prompt_hash) REFERENCES system_prompts(hash)
);
CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    role TEXT NOT NULL,
    content TEXT,
    tool_call_id TEXT,
    tool_calls TEXT,
    tool_name TEXT,
    timestamp REAL NOT NULL,
    api_content TEXT
);
CREATE TABLE session_model_usage (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, model)
);
CREATE TABLE session_admissions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    admission_id TEXT NOT NULL UNIQUE,
    request_id TEXT NOT NULL,
    principal_id TEXT NOT NULL,
    target_session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
    lineage_json TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    intent TEXT NOT NULL CHECK (intent IN ('queue','steer','redirect')),
    status TEXT NOT NULL CHECK (status IN ('queued','started','unknown','terminal')),
    UNIQUE (principal_id, target_session_id, request_id)
);
CREATE TABLE worker_executions (
    execution_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind IN ('cron','child','compute','kanban')),
    owner_epoch INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('registered','running','unknown','terminal')),
    adoption_digest TEXT NOT NULL
);
CREATE TABLE worker_receipts (
    execution_id TEXT NOT NULL REFERENCES worker_executions(execution_id) ON DELETE RESTRICT,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    payload_digest TEXT NOT NULL,
    result_json TEXT NOT NULL,
    PRIMARY KEY (execution_id, sequence)
);
CREATE TABLE state_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE gateway_routing (
    scope TEXT NOT NULL DEFAULT '',
    session_key TEXT NOT NULL,
    entry_json TEXT NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (scope, session_key)
);
CREATE TABLE conversation_generations (
    source TEXT NOT NULL, session_key TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (source, session_key)
);
CREATE TABLE compression_locks (
    session_id TEXT PRIMARY KEY, holder TEXT NOT NULL, acquired_at REAL NOT NULL, expires_at REAL NOT NULL
);
CREATE TABLE session_turn_leases (
    conversation_id TEXT PRIMARY KEY, holder TEXT NOT NULL, acquired_at REAL NOT NULL, expires_at REAL NOT NULL
);
CREATE TABLE telegram_dm_topic_bindings (
    chat_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    PRIMARY KEY (chat_id, thread_id)
);
CREATE INDEX idx_sessions_parent ON sessions(parent_session_id);
CREATE INDEX idx_messages_session ON messages(session_id, timestamp);

CREATE VIEW messages_fts_src AS
    SELECT id, CASE WHEN role = 'tool' THEN substr(COALESCE(content, ''), 1, 8192) ELSE content END AS content,
           tool_name, tool_calls
    FROM messages;
CREATE VIRTUAL TABLE messages_fts USING fts5(
    content, tool_name, tool_calls, content='messages_fts_src', content_rowid='id'
);
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages
WHEN (new.id > COALESCE((SELECT CAST(value AS INTEGER) FROM state_meta WHERE key = 'fts_rebuild_high_water'), -1)
   OR new.id <= COALESCE((SELECT CAST(value AS INTEGER) FROM state_meta WHERE key = 'fts_rebuild_progress'), -1))
BEGIN
    INSERT INTO messages_fts(rowid, content, tool_name, tool_calls) VALUES (
        new.id, CASE WHEN new.role = 'tool' THEN substr(COALESCE(new.content, ''), 1, 8192) ELSE new.content END,
        new.tool_name, new.tool_calls);
END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages
WHEN (old.id > COALESCE((SELECT CAST(value AS INTEGER) FROM state_meta WHERE key = 'fts_rebuild_high_water'), -1)
   OR old.id <= COALESCE((SELECT CAST(value AS INTEGER) FROM state_meta WHERE key = 'fts_rebuild_progress'), -1))
BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, content, tool_name, tool_calls) VALUES (
        'delete', old.id,
        CASE WHEN old.role = 'tool' THEN substr(COALESCE(old.content, ''), 1, 8192) ELSE old.content END,
        old.tool_name, old.tool_calls);
END;
CREATE VIEW messages_fts_trigram_src AS
    SELECT m.id, m.role, m.content, m.tool_name FROM messages AS m JOIN sessions AS s ON s.id = m.session_id
    WHERE m.role <> 'tool' AND s.source NOT IN ('tool') AND ${json('s.model_config', '$._delegate_from')} IS NULL;
CREATE VIRTUAL TABLE messages_fts_trigram USING fts5(
    content, tool_name, content='messages_fts_trigram_src', content_rowid='id', tokenize='trigram'
);
CREATE TRIGGER messages_fts_trigram_insert AFTER INSERT ON messages
WHEN new.role <> 'tool' AND EXISTS (SELECT 1 FROM sessions WHERE id = new.session_id
    AND source NOT IN ('tool') AND ${json('model_config', '$._delegate_from')} IS NULL)
BEGIN
    INSERT INTO messages_fts_trigram(rowid, content, tool_name) VALUES (new.id, new.content, new.tool_name);
END;
CREATE TRIGGER messages_fts_trigram_delete AFTER DELETE ON messages
WHEN old.role <> 'tool' AND EXISTS (SELECT 1 FROM sessions WHERE id = old.session_id
    AND source NOT IN ('tool') AND ${json('model_config', '$._delegate_from')} IS NULL)
BEGIN
    INSERT INTO messages_fts_trigram(messages_fts_trigram, rowid, content, tool_name)
    VALUES ('delete', old.id, old.content, old.tool_name);
END;
`;

/** An older Hermes's store: fewer columns, no ledger, no `state_meta`, the inline search index. */
const OLD = `
CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    model_config TEXT,
    parent_session_id TEXT,
    started_at REAL NOT NULL,
    ended_at REAL,
    end_reason TEXT,
    message_count INTEGER DEFAULT 0,
    title TEXT,
    FOREIGN KEY (parent_session_id) REFERENCES sessions(id)
);
CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    role TEXT NOT NULL,
    content TEXT,
    tool_name TEXT,
    timestamp REAL NOT NULL
);
CREATE VIRTUAL TABLE messages_fts USING fts5(content);
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, content) VALUES (new.id, COALESCE(new.content, '') || ' ' || COALESCE(new.tool_name, ''));
END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.id;
END;
`;

export interface FixtureSession {
  id: string;
  source?: string;
  createdSource?: string | null;
  parent?: string | null;
  startedAt?: number;
  endedAt?: number | null;
  endReason?: string | null;
  lastActivityAt?: number | null;
  sessionKey?: string | null;
  chatId?: string | null;
  config?: Record<string, unknown> | null;
  prompt?: string | null;
  hidden?: boolean;
  archived?: boolean;
}

export interface HermesStoreFixture {
  db: DatabaseSync;
  path: string;
  session(s: FixtureSession): void;
  message(sessionId: string, content: string, at?: number, role?: string, apiContent?: string | null): void;
  meta(key: string, value: unknown): void;
  close(): void;
}

/** Makes `<profile>/state.db` as Hermes would (`current`: 1.0.2's, `old`: an earlier release's) at `version`. */
export function hermesStore(
  profile: string,
  options: { shape?: 'current' | 'old'; version?: number } = {},
): HermesStoreFixture {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const shape = options.shape ?? 'current';
  const path = join(profile, 'state.db');
  const db = new DatabaseSync(path);
  // Test data, made anew each time: waiting for the disk after each table took seconds on a busy build server.
  db.exec('PRAGMA synchronous = OFF');
  db.exec(shape === 'current' ? CURRENT : OLD);
  db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(
    options.version ?? (shape === 'current' ? 35 : 20),
  );
  let messages = 0;
  return {
    db,
    path,
    session(s) {
      if (shape === 'old') {
        db.prepare(
          `INSERT INTO sessions (id, source, model_config, parent_session_id, started_at, ended_at, end_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          s.id,
          s.source ?? 'acp',
          s.config ? JSON.stringify(s.config) : null,
          s.parent ?? null,
          s.startedAt ?? 1_790_000_000,
          s.endedAt ?? null,
          s.endReason ?? null,
        );
        return;
      }
      if (s.prompt)
        db.prepare('INSERT OR IGNORE INTO system_prompts (hash, prompt) VALUES (?, ?)').run(s.prompt, 'p');
      db.prepare(
        `INSERT INTO sessions (id, source, created_source, session_key, chat_id, model_config, system_prompt_hash,
           parent_session_id, started_at, ended_at, end_reason, last_activity_at, hidden, archived)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        s.id,
        s.source ?? 'local',
        s.createdSource === undefined ? 'acp' : s.createdSource,
        s.sessionKey ?? null,
        s.chatId ?? null,
        s.config ? JSON.stringify(s.config) : null,
        s.prompt ?? null,
        s.parent ?? null,
        s.startedAt ?? 1_790_000_000,
        s.endedAt ?? null,
        s.endReason ?? null,
        s.lastActivityAt ?? null,
        s.hidden ? 1 : 0,
        s.archived ? 1 : 0,
      );
    },
    message(sessionId, content, at = 1_790_000_100 + ++messages, role = 'user', apiContent = null) {
      if (shape === 'old')
        db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(
          sessionId,
          role,
          content,
          at,
        );
      else
        db.prepare(
          'INSERT INTO messages (session_id, role, content, timestamp, api_content) VALUES (?, ?, ?, ?, ?)',
        ).run(sessionId, role, content, at, apiContent);
    },
    meta(key, value) {
      db.prepare('INSERT OR REPLACE INTO state_meta (key, value) VALUES (?, ?)').run(
        key,
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    },
    close() {
      db.close();
    },
  };
}
