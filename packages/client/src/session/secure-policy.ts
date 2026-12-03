/** What a secure session is made with (its options) and how it treats requests: the retry policy, errors as HTTP. */

import {
  appErrorCode,
  type OperationRetry,
  operationSafety,
  resendAfterNotFound,
} from '@whombat/protocol/session';
import type { BackoffOptions } from '../realtime/realtime';
import type { ListenerErrorHook } from './listeners';
import type { OperationResponse, RunningHash } from './types';
import type { SessionConnector } from './wire';

export interface SecureSessionOptions {
  connector: SessionConnector;
  /**
   * `hello.client`: `buildNumber` is the platform's integer build (Android `versionCode`, the web build counter),
   * compared with the appliance's client security floor (CT-53); absent counts as 0.
   */
  client?: { build: string; platform: 'web' | 'android' | 'ios' | 'desktop' | 'cli'; buildNumber?: number };
  /**
   * `app` (default): a session for an enrolled endpoint; the enrollment channel ends it as `not_enrolled`.
   * `any`: also accept the enrollment channel (claim, pairing, recovery journeys).
   */
  expect?: 'app' | 'any';
  /**
   * The account and `authzGeneration` what this client has cached was fetched under (`hello.cachedAccountId` +
   * `hello.cachedAuthzGeneration`, always together; CT-47). Default: the previous connection's welcome, so a
   * reconnect tells the appliance what it holds; nothing on a first connection.
   */
  cached?: () => { accountId: string; authzGeneration: number } | undefined;
  /**
   * `hello.claimLink`: the claim link's secret, on a page at a box's own address that was opened with it. A box nobody
   * claimed keeps a few places for the sessions that show it. Left out everywhere else.
   */
  claimLink?: string | null;
  backoff?: BackoffOptions;
  /** Default deadline for delivering and accepting a request. Default 30 s. */
  deadlineMs?: number;
  /** Waiting for `welcome` after the connection is up. Default 15 s. */
  handshakeTimeoutMs?: number;
  /**
   * First interval of `status` checks while a command is accepted but not finished (after a reconnect); it doubles
   * while nothing changes, up to `statusPollMaxMs`. Default 2 s.
   */
  statusPollMs?: number;
  /** Longest interval between those checks. Default 30 s. */
  statusPollMaxMs?: number;
  /**
   * How long accepted work may go without progress (the appliance keeps answering the same `accepted` / `executing`)
   * before the session stops asking and reports `OutcomeUnknownError`, acknowledged: never resent, checked again by a
   * person (AP-578). A runtime before contracts 0.29.1 answers `accepted` for ever when the process that ran the
   * command died after its commit. Default 10 min.
   */
  acceptedWaitMs?: number;
  heartbeatMs?: number;
  /** What a listener of this session threw (`listeners.ts`): the session goes on. Default: the console. */
  onListenerError?: ListenerErrorHook;
  /**
   * A connection attempt that hasn't opened after this long gets a second one beside it; the first to open is used and
   * the other closed (open-speed.md AP-4400). A bad network path can hold one connection up for tens of seconds while a
   * new one almost always takes another path. Default 3 s; 0 turns it off.
   */
  raceAfterMs?: number;
  /**
   * An open connection that has work outstanding (a request, a download or upload) and has heard nothing for this long
   * is sent a `ping`; no `pong` within the same time again and it is stuck: it is closed and the session reconnects,
   * asking reads again (AP-4401). Doubles after a stuck connection, up to 20 s, while they keep coming within two
   * minutes, so a slow network doesn't reconnect over and over. Default 2.5 s; 0 turns it off.
   */
  stallMs?: number;
  /** Upload chunk size (64 KiB…4 MiB, UPLOAD_*_CHUNK_BYTES). Default 1 MiB. */
  uploadChunkBytes?: number;
  /**
   * Target per-stream credit window for bulk downloads and exports larger than the initial 256 KiB grant.
   * Default 2 MiB (capped by the box's advertised send budget minus concurrent initial grants); mobile sets 1 MiB.
   */
  downloadWindowBytes?: number;
  /**
   * More operations to treat as destructive (MA-09, CT-194): their ambiguous outcome is never resent automatically,
   * a person decides. Stricter only: it adds to the contract's classification (`OperationSpec.destructive`), never
   * removes from it.
   */
  isDestructive?: (op: string, method: string) => boolean;
  random?: () => number;
  now?: () => number;
  /** Upload attempts across reconnects before giving up. Default 6. */
  uploadAttempts?: number;
  /**
   * Waiting before subscribing again when the appliance answers that very subscribe with `snapshot_required` once
   * more (within `SNAPSHOT_REPEAT_MS`): grows with each repeat, so a runtime that keeps refusing is never asked in a
   * tight loop (AP-1097). The first `snapshot_required` is followed at once. Default 1 s doubling to 30 s.
   */
  snapshotBackoff?: BackoffOptions;
  /**
   * Download/upload streams open at once on the bulk connection. Each may have the initial credit (256 KiB)
   * outstanding; browsers and React Native can't pause a WebSocket and fail above 8 MiB buffered, so the
   * default 6 keeps a connection at ≤ 1.5 MiB (AP-13).
   */
  maxBulkStreams?: number;
  /**
   * A new running SHA-256 for each download and upload (its bytes go in as they pass, the digest is read once). Default
   * the pure-JS one; the phone hands in its system's when that matched the pure-JS hash, since hashing every frame in
   * JavaScript is a large part of a download's cost there.
   */
  sha256?: () => RunningHash;
}

/**
 * Whether `op` is destructive (CT-194): the contract's classification (`OperationSpec.destructive`, from
 * `OPERATION_SAFETY`); an op it doesn't know is destructive when it is a DELETE. Replaces the op-name heuristic.
 */
export function defaultIsDestructive(op: string, method: string): boolean {
  return operationSafety(op)?.destructive ?? method === 'DELETE';
}

/** What the session may do on its own with a request whose answer it never got (CT-194, AP-570). */
export interface RetryPolicy {
  /** The contract's class (`OperationRetry`); `never` for an op this build doesn't know. */
  retry: OperationRetry;
  /** Contract or caller (`isDestructive`) says so; only meaningful for mutations. */
  destructive: boolean;
  /** Asked again as it is (the same id) after a reconnect: a read, nothing durable happens. */
  reask: boolean;
  /**
   * Sent again (same id, exact input) once `status` answered `not_found`: a `receipt` op that isn't destructive, and
   * only while the appliance never acknowledged the request (AP-574: afterwards `not_found` means its receipt expired).
   * The appliance's receipt then runs it at most once. Everything else is `OutcomeUnknownError`, and a person decides.
   */
  resend: boolean;
}

/**
 * How the session treats `op` after an ambiguous delivery (CT-194, AP-570): the contract's `retry` and `destructive`
 * (`OPERATION_SAFETY` in `@whombat/protocol/session`), made stricter by `isDestructive`. An op this build doesn't know
 * (a newer runtime's, an `invoke` of any other name) is never asked or sent again by itself, whatever `method` says.
 * Advice for this client only: the appliance authorizes every request and its receipts are what dedupe a resend.
 */
export function retryPolicy(
  op: string,
  method: string,
  isDestructive?: (op: string, method: string) => boolean,
): RetryPolicy {
  const retry = operationSafety(op)?.retry ?? 'never';
  const destructive =
    retry !== 'safe' && (defaultIsDestructive(op, method) || isDestructive?.(op, method) === true);
  return { retry, destructive, reask: retry === 'safe', resend: resendAfterNotFound(op) && !destructive };
}

/** Error codes of `@whombat/protocol` → the HTTP status the typed client decodes (AP-12). */
export const STATUS_OF: Record<string, number> = {
  bad_request: 400,
  validation_failed: 400,
  invalid_code: 400,
  invalid_message: 400,
  unauthorized: 401,
  sign_in_required: 401,
  forbidden: 403,
  not_allowed: 403,
  blocked: 403,
  revoked: 403,
  enrollment_required: 403,
  not_found: 404,
  unknown_op: 404,
  conflict: 409,
  slug_taken: 409,
  idempotency_mismatch: 409,
  expired: 410,
  too_large: 413,
  rate_limited: 429,
  too_many: 429,
  not_implemented: 501,
  unavailable: 503,
  internal: 500,
};

/**
 * The error code of an application code a refused export read carries alone (`details.code` without the error's own,
 * AP-5521): its status follows. Any other application code reads as a `conflict`.
 */
export const REFUSAL_CODE_OF: Readonly<Record<string, string>> = {
  skill_hub_unavailable: 'unavailable',
  skill_blocked: 'not_allowed',
  skill_exists: 'conflict',
};

/** A request's `error` as an HTTP-shaped response (the body is core's `ApiErrorBody` / `BlockedBody`). */
export function errorResponse(
  requestId: string,
  e: { code: string; message: string; fields?: Record<string, string[]>; details?: unknown },
): OperationResponse {
  const details = (e.details ?? undefined) as Record<string, unknown> | undefined;
  if (e.code === 'approval_required') return { status: 202, body: details, requestId };
  // The application's own code (`claim_used`, `invalid_code`…) rides in `details.code` when it isn't one of the
  // protocol's codes (AP-19).
  const code = appErrorCode(details) ?? e.code;
  const error = {
    code,
    message: e.message,
    ...(e.fields && { fields: e.fields }),
    ...(details && { details }),
  };
  if (e.code === 'blocked')
    return {
      status: 403,
      body: { error, blocked: true, keyNeeded: details?.keyNeeded, eventId: details?.eventId },
      requestId,
    };
  return { status: STATUS_OF[e.code] ?? 500, body: { error }, requestId };
}
