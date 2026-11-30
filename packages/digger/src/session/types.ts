/**
 * Types for Digger's append-only session store (`<profile>/digger/sessions/<id>.jsonl`).
 */
import type { ModelMessage } from '../model/types.js';
import type { DiggerTurnUsage } from '../usage/usage.js';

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

/**
 * Append-only compaction checkpoint: records the post-compaction active message history while
 * keeping earlier raw `message` lines intact in the JSONL file for `session_search`.
 */
export interface SessionCompactionEntry {
  v: 1;
  type: 'compaction';
  seq: number;
  messages: ModelMessage[];
  summary?: string;
  /** Highest message `seq` present in the session before compaction (marks earlier lines compacted for search). */
  compactedBeforeSeq?: number;
  dispatchId?: string;
  atMs: number;
}

/** Auxiliary model usage recorded against the session (post-answer review or background compression). */
export interface SessionAuxUsageEntry {
  v: 1;
  type: 'aux_usage';
  task: 'background_review' | 'background_compression';
  model: string;
  usage: DiggerTurnUsage;
  dispatchId?: string;
  atMs: number;
}

export type SessionLogEntry =
  | SessionMetaEntry
  | SessionMessageEntry
  | SessionCompactionEntry
  | SessionAuxUsageEntry;

export interface AppendMessageOptions {
  dispatchId?: string;
  atMs?: number;
}

export interface CompactSessionOptions {
  summary?: string;
  dispatchId?: string;
  /** Optimistic concurrency guard: skips compaction and returns false if the session revision changed. */
  expectedRevision?: number;
  atMs?: number;
}

export interface RecordAuxUsageOptions {
  task: 'background_review' | 'background_compression';
  model: string;
  usage: DiggerTurnUsage;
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
