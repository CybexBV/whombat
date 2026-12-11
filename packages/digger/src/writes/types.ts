/**
 * Types and user-facing refusal wording for Digger's per-dispatch write record.
 * Every write-capable tool call is logged before it runs and updated when its result arrives,
 * so retries never silently duplicate a side effect whose outcome is unknown.
 */
import type { ModelContentBlock } from '../model/types.js';

/**
 * How a delegated child's writes start their call id: they are recorded under the parent's dispatch, so a retry
 * still refuses a child's write whose outcome is unknown, but the parent's history never held those calls.
 */
export const DELEGATED_WRITE_CALL_ID_PREFIX = 'delegate:';

/** Non-retryable error code emitted when a retry encounters a write whose outcome is unknown. */
export const UNCERTAIN_WRITE_ERROR_CODE = 'provider.uncertain_write';

/** Logged to disk before a write-capable tool starts executing. */
export interface WriteStartEntry {
  v: 1;
  type: 'start';
  callId: string;
  tool: string;
  inputDigest: string;
  /** Recorded input for reconstructing history on retry when needed. */
  input?: Record<string, unknown>;
  /** Optional plain-English action label for uncertain-write refusal copy. */
  label?: string;
  /** Owning Digger session id, so session deletion can still remove orphaned write journals. */
  sessionId?: string;
  attempt: number;
  atMs: number;
}

/** Logged to disk once a write-capable tool returns a definite result. */
export interface WriteResultEntry {
  v: 1;
  type: 'result';
  callId: string;
  tool: string;
  attempt: number;
  ok: boolean;
  content: string | readonly ModelContentBlock[];
  isError?: boolean;
  atMs: number;
}

export type WriteRecordEntry = WriteStartEntry | WriteResultEntry;

/** A write that both started and recorded a definite result before any crash or retry. */
export interface CompletedWrite {
  callId: string;
  tool: string;
  inputDigest: string;
  input?: Record<string, unknown>;
  label?: string;
  attempt: number;
  startedAtMs: number;
  finishedAtMs: number;
  ok: boolean;
  content: string | readonly ModelContentBlock[];
  isError: boolean;
}

/** A write that started without a recorded result (for example after a mid-tool crash). */
export interface UncertainWrite {
  callId: string;
  tool: string;
  inputDigest: string;
  /** The recorded input, so a retry can tell a read-only command or a local file edit from an outside change. */
  input?: Record<string, unknown>;
  label?: string;
  attempt: number;
  startedAtMs: number;
}

/** Summary returned when inspecting a dispatch's write record before a retry calls the model. */
export interface WriteRecordInspection {
  completed: readonly CompletedWrite[];
  uncertain: readonly UncertainWrite[];
  /** True when a trailing torn line was dropped during crash recovery. */
  recoveredTornLine: boolean;
  /** True when an interior line was corrupt (fails closed by treating the dispatch as uncertain). */
  corruptRecord: boolean;
}

/**
 * Plain-English refusal shown to the person when a retry cannot tell whether a previous write succeeded.
 * Keeps wording short, human, and free of internal IDs or hashes.
 */
export function formatUncertainWriteRefusal(uncertain: readonly UncertainWrite[]): string {
  const label = uncertain.length === 1 ? uncertain[0]?.label?.trim() : undefined;
  if (label) {
    return `I stopped because the earlier attempt was interrupted while ${label}. That change may or may not have been made — please check before asking me to try again.`;
  }
  return 'I stopped because the earlier attempt was interrupted while making a change. That change may or may not have been made — please check before asking me to try again.';
}
