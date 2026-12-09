/** A secure session's connections, requests and subscriptions as its parts share them, and small helpers they use. */

import { type Frame, STREAM_RESET } from '@whombat/protocol/frame';
import { type ApplianceMessage, SECRET_API_OPS, SESSION_OPERATIONS } from '@whombat/protocol/session';
import type { RetryPolicy } from './secure-policy';
import {
  type CallOptions,
  type DisconnectReason,
  type OperationResponse,
  type SessionInfo,
  StreamError,
  type SubscriptionHandlers,
} from './types';
import type { WireConnection } from './wire';

export type Phase = 'queued' | 'sent' | 'accepted' | 'executing' | 'checking';

export interface Pending {
  id: string;
  op: string;
  /** Exactly what every attempt sends (the appliance binds the id to its digest). */
  input: unknown;
  /** Presence/typing: never queued, never resent, no receipt (contracts 0.4). */
  ephemeral: boolean;
  /** What may happen after an ambiguous delivery (CT-194). */
  policy: RetryPolicy;
  phase: Phase;
  /**
   * The appliance said `accepted` (or `status` said `accepted`/`executing`), on any connection so far. From then on a
   * `not_found` means its receipt is gone (retention, `WHOMBAT_COMMAND_RECEIPT_HOURS`), never that it didn't run: it is
   * never resent (AP-574, as `nextCommandState` keeps `accepted` on `not_found`).
   */
  acknowledged: boolean;
  /** The receipt state last seen (`accepted` / `executing`), when it last changed, and the next status interval. */
  seen: 'accepted' | 'executing' | null;
  progressAt: number;
  pollDelay: number;
  /** Connection generation the request was last sent on. */
  sentOn: number;
  deadlineAt: number;
  deadlineTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setTimeout> | null;
  options: CallOptions;
  /** Stable cache key for conditional ETag reads (`GET`, non-secret ops). */
  etagKey?: string;
  /** ETag attached to the in-flight attempt, if any. */
  sentEtag?: string;
  /** True after a local-eviction `notModified` miss has been re-issued once without an ETag. */
  etagRetried?: boolean;
  resolve(r: OperationResponse): void;
  reject(e: unknown): void;
  cleanup(): void;
}

export interface Sub {
  id: string;
  topics: readonly string[];
  cursor: string | null;
  handlers: SubscriptionHandlers;
  /** The topic set and cursor sent with the current wire id. */
  request: { topics: readonly string[]; resumed: boolean; connection: number } | null;
  /** Authorized topics from the latest acknowledgment of the current id. */
  covered: readonly string[] | null;
  /** The previous acknowledged id may still have a snapshot notice on its way. */
  previous: string | null;
  /** `subscribe` messages sent for it, on any path: tells whether a handler already subscribed it again. */
  sent: number;
  /** When it was last subscribed again after a `snapshot_required`, for the loop guard; null before that. */
  resubscribedAt: number | null;
  /** `snapshot_required` answers in a row, each within `SNAPSHOT_REPEAT_MS` of subscribing again (0: the first). */
  repeats: number;
  /** Subscribing again later, after a repeated `snapshot_required` (AP-1097). */
  retry: ReturnType<typeof setTimeout> | null;
}

export interface StreamHandler {
  onFrame(frame: Frame): void;
  onControl(message: ApplianceMessage): void;
  /** The connection carrying the stream ended. */
  onLost(reason: DisconnectReason): void;
  /** A canvas's collaboration: open for as long as the canvas is, so never work under way (`suspend`, AP-924). */
  collab?: true;
  /** May go quiet for as long as it likes (a console with nothing to print): never waiting for an answer (AP-4401). */
  quiet?: true;
}

export interface Conn {
  gen: number;
  wire: WireConnection;
  class: 'interactive' | 'bulk';
  info: SessionInfo;
  maxDataBytes: number;
  initialCredit: number;
  /** Shared per-connection send budget advertised by the box (defaults to 2 MiB on older boxes). */
  sendBudget: number;
  /** Approximate box-clock offset (`Date.parse(welcome.serverTime) - now()`), used to keep timestamps fresh on 304. */
  clockOffsetMs: number;
  /** Smoothed round-trip time (ms) measured from hello/welcome and ping/pong exchanges. */
  rttMs: number;
  /** Most recent ping sequence and send timestamp for RTT sampling. */
  pingSentN: number;
  pingSentAt: number;
  lastInbound: number;
  heartbeat: ReturnType<typeof setInterval> | null;
  /** When the heartbeat's oldest `ping` still without anything heard after it went out (0: none yet). */
  beatAt: number;
  /** When the stall check's `ping` went out, while it waits for anything to come back (AP-4401). */
  probeAt: number | null;
  /** That `ping`'s number, and the highest `pong` heard (AP-4409). */
  probeN: number;
  pongN: number;
  /** The next stall check, armed while something is sent. */
  watch: ReturnType<typeof setTimeout> | null;
  /**
   * The `probe()` waiting for its `pong`: its timer, its ping's number, when the check began, when its current wait
   * began and is due (`now()`), whether it already had its one more wait after firing late, and whether it uses the
   * RTT-scaled fast wait for interactive resume.
   */
  check: ReturnType<typeof setTimeout> | null;
  checkN: number;
  checkSince: number;
  checkFrom: number;
  checkDue: number;
  checkLate: boolean;
  checkFast: boolean;
  /**
   * Until when the appliance owes this connection another frame: an agent's thinking line is refreshed every few
   * seconds while its turn runs, so silence before then is a dead path, checked at once like an unanswered request.
   */
  liveUntil: number;
  draining: boolean;
  streams: Map<number, StreamHandler>;
  nextStream: number;
  closed: boolean;
}

export type Outcome = Extract<ApplianceMessage, { t: 'outcome' }>;

/** One `status()` caller: answered by the `outcome`, or failed when the session closes first. */
export interface StatusWaiter {
  answer(m: Outcome): void;
  fail(error: Error): void;
}

/** `secret` ops (CT-44): session-native ones from their spec, `api` ones from `SECRET_API_OPS`. */
export function isSecretOp(op: string): boolean {
  return SESSION_OPERATIONS.get(op)?.secret === true || SECRET_API_OPS.includes(op);
}

/** `STREAM_RESET` code → name. */
export function resetName(code: number): string {
  const entry = Object.entries(STREAM_RESET).find(([, v]) => v === code);
  return entry ? entry[0] : 'internal';
}

/** `error{stream}` → a stream error (`stream_refused` carries the reason in `details`). */
export function refused(m: ApplianceMessage): StreamError | null {
  if (m.t !== 'error') return null;
  const reason = (m.details as { reason?: string } | undefined)?.reason;
  return new StreamError(m.code === 'stream_refused' ? (reason ?? 'refused') : m.code, m.message, m.details);
}

export function abortError(): Error {
  const e = new Error('The operation was aborted.');
  e.name = 'AbortError';
  return e;
}
