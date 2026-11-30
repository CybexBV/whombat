/**
 * Types for Digger's append-only session store (`<profile>/digger/sessions/<id>.jsonl`).
 */
import type { ModelMessage } from '../model/types.js';

/** First line written when a Digger session is created. */
export interface SessionMetaEntry {
  v: 1;
  type: 'meta';
  sessionId: string;
  createdAtMs: number;
}

/** One appended conversation message in a session's JSONL log. */
export interface SessionMessageEntry {
  v: 1;
  type: 'message';
  seq: number;
  message: ModelMessage;
  dispatchId?: string;
  atMs: number;
}

export type SessionLogEntry = SessionMetaEntry | SessionMessageEntry;

export interface AppendMessageOptions {
  dispatchId?: string;
  atMs?: number;
}

export interface SessionStoreOptions {
  /** Maximum warm sessions retained in memory (LRU eviction drops only memory copies, never files). Default 64. */
  maxWarmSessions?: number;
  /** Clock override for deterministic timestamps in tests. */
  now?: () => number;
}

/** Metadata returned alongside a resumed session when inspecting warm/disk behavior. */
export interface SessionResumeInfo {
  fromWarmCache: boolean;
  recoveredTornLine: boolean;
}
