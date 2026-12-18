/**
 * `createSecureSession` — the managed transport (MA-05…MA-09, AP-10…AP-14) on session protocol v1
 * (`@whombat/protocol/session`). Connections come from an injected `SessionConnector` (control ticket → relay
 * WebSocket → Noise session pinned to the appliance → length-prefixed frames); this module is everything above:
 *
 * - hello/welcome: version and capability negotiation, the account, `authzGeneration`, `clearCache`;
 * - requests with idempotency ids, deadlines, cancellation and the durable-command phases (sent → accepted →
 *   result/error); after a lost connection an ambiguous mutation is resolved with `status` → `outcome`, never
 *   blindly resent; only an op the contract classifies as receipt-deduplicated and not destructive, and never
 *   acknowledged, is resent (same id, same input) once `status` says it never committed — the rest surface as
 *   `OutcomeUnknownError` (MA-09, CT-194, `retryPolicy`, AP-574);
 * - subscriptions resumed from appliance cursors, `snapshot_required` when that's impossible: the appliance has
 *   dropped the subscription, so after the refetch signal it is subscribed again after the given cursor (AP-1097);
 * - streams with credit flow control: downloads (sha256 checked against `stream_done`), chunked resumable
 *   uploads (`chunk` / `chunk_ack`), collaboration channels, consoles (`console` streams, WebSocket-shaped); bulk
 *   transfers on their own connection;
 * - reconnect with jittered exponential backoff and a fresh handshake every time; `goaway` and the secure
 *   channel's rekey limit are planned reconnects; heartbeat (`ping`/`pong`); `revoked` / `authz_changed`.
 *
 * This file is the core: connections, frames, subscriptions and the session's lifecycle. Requests, streams, and
 * collaboration with consoles are in `secure-requests.ts`, `secure-streams.ts` and `secure-channels.ts`; the options
 * and retry policy in `secure-policy.ts`; what they share in `secure-conn.ts`.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { TYPING_TTL_MS } from '@whombat/core/contracts';
import {
  inflateRawLimited,
  SESSION_INITIAL_STREAM_CREDIT,
  SESSION_MAX_DATA_BYTES,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
} from '@whombat/protocol';
import type { Frame } from '@whombat/protocol/frame';
import {
  type ClientMessage,
  editionOf,
  encodeSessionMessage,
  SESSION_PROTOCOL,
  UnsupportedVersionDetails,
  WIRE_EFFICIENCY_MINOR,
  whoMustUpdate,
} from '@whombat/protocol/session';
import { backoffDelay } from '../realtime/realtime';
import { decodeControl } from './control-decode';
import { guardListeners } from './listeners';
import { type CollabHandle, createChannels } from './secure-channels';
import { abortError, type Conn, isSecretOp, type Pending, type StatusWaiter, type Sub } from './secure-conn';
import { errorResponse, type SecureSessionOptions } from './secure-policy';
import { createRequests, type EtagEntry } from './secure-requests';
import { createStreams } from './secure-streams';
import {
  type ApplianceSession,
  CAPABILITIES,
  ConnectionLostError,
  type ConnectionState,
  DeadlineExceededError,
  type DisconnectReason,
  OutcomeRedactedError,
  type RunningHash,
  SessionClosedError,
  type SessionInfo,
  type SessionNotice,
  type SessionSubscription,
  type SubscriptionHandlers,
  TERMINAL_REASONS,
} from './types';
import { CLIENT_PROTOCOL, ConnectError, type WireConnection } from './wire';

/**
 * A `snapshot_required` this soon after subscribing again counts as the appliance refusing once more: the next
 * attempt waits (`snapshotBackoff`). A well-behaved appliance never does, since we resume from the cursor it gave.
 */
const SNAPSHOT_REPEAT_MS = 10_000;

/** The longest the stall check waits, and how long stuck connections count as one spell. */
const MAX_STALL_MS = 20_000;
/** A `probe()`'s wait when the stall check is turned off. */
const DEFAULT_CHECK_MS = 2500;
/** Floor for an interactive resume `probe({ fast: true })` so healthy links never reconnect falsely. */
const FAST_PROBE_MIN_MS = 450;
const STUCK_SPELL_MS = 120_000;

export function createSecureSession(options: SecureSessionOptions): ApplianceSession {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const deadlineMs = options.deadlineMs ?? 30_000;
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 15_000;
  const statusPollMs = options.statusPollMs ?? 2000;
  const statusPollMaxMs = Math.max(statusPollMs, options.statusPollMaxMs ?? 30_000);
  const acceptedWaitMs = options.acceptedWaitMs ?? 10 * 60_000;
  const heartbeatMs = options.heartbeatMs ?? 20_000;
  const raceAfterMs = options.raceAfterMs ?? 3000;
  const baseStallMs = options.stallMs ?? 2500;
  const client = options.client ?? { build: 'dev', platform: 'web' as const };
  const expect = options.expect ?? 'app';
  const snapshotBackoff = options.snapshotBackoff ?? { initialMs: 1000, maxMs: 30_000 };
  // The reads last answered `use_export_stream`, oldest first.
  const tooLarge = new Set<string>();
  // Bounded per-session conditional read ETag cache (LRU by insertion order, bounded by entry count and bytes).
  const ETAG_CACHE_MAX = 128;
  const ETAG_CACHE_MAX_BYTES = 4 * 1024 * 1024;
  const ETAG_ENTRY_MAX_BYTES = 1024 * 1024;
  const etagCache = new Map<string, EtagEntry>();
  let etagCacheBytes = 0;
  function clearEtagCache() {
    etagCache.clear();
    etagCacheBytes = 0;
  }
  function deleteEtag(key: string) {
    const prev = etagCache.get(key);
    if (!prev) return;
    etagCacheBytes = Math.max(0, etagCacheBytes - prev.bytes);
    etagCache.delete(key);
  }
  function estimateEtagBytes(value: unknown): number {
    try {
      const s = JSON.stringify(value ?? null);
      return s ? s.length * 2 : 8;
    } catch {
      return ETAG_ENTRY_MAX_BYTES + 1;
    }
  }
  function rememberEtag(key: string, etag: string, value: unknown, knownBytes?: number) {
    const bytes = knownBytes ?? estimateEtagBytes(value);
    if (bytes > ETAG_ENTRY_MAX_BYTES) {
      deleteEtag(key);
      return;
    }
    deleteEtag(key);
    while (
      (etagCache.size >= ETAG_CACHE_MAX || etagCacheBytes + bytes > ETAG_CACHE_MAX_BYTES) &&
      etagCache.size > 0
    ) {
      const oldest = etagCache.keys().next().value;
      if (oldest === undefined) break;
      deleteEtag(oldest);
    }
    etagCache.set(key, { etag, value, bytes });
    etagCacheBytes += bytes;
  }
  /**
   * Refreshes only the box's wall-clock `serverTime` on a 304 hit; preserves snapshot/measurement timestamps
   * (`asOf`, `generatedAt`) so conditional responses never make an earlier snapshot look newly measured.
   */
  function refreshNotModifiedValue(value: unknown, clockOffsetMs: number): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const obj = value as Record<string, unknown>;
    if (typeof obj.serverTime !== 'string') return value;
    return {
      ...obj,
      serverTime: new Date(now() + clockOffsetMs).toISOString(),
    };
  }
  function topicsEqual(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  const newHash: () => RunningHash = options.sha256 ?? (() => sha256.create());
  const sha256Hex = (bytes: Uint8Array) => {
    const h = newHash();
    h.update(bytes);
    return bytesToHex(h.digest());
  };

  let state: ConnectionState = { status: 'idle' };
  let wanted = false;
  let attempt = 0;
  let generation = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting: AbortController | null = null;
  let conn: Conn | null = null;
  let bulk: Promise<Conn> | null = null;
  let bulkConn: Conn | null = null;
  /** The bulk connection being dialed: given up when the session ends or lets go. */
  let bulkDial: AbortController | null = null;
  /** `bulk` is the dial `warmBulk` made beside the interactive connection's. */
  let bulkEarly = false;
  /** Whether the caller wants bulk warmed (re-warmed after a dead-socket probe drops an idle zombie bulk socket). */
  let bulkWanted = false;
  /** Deferred close when `closeBulk()` is called while a transfer is still active on `bulkConn`. */
  let bulkCloseWhenIdle = false;
  let lastInfo: SessionInfo | null = null;
  let nextSub = 1;
  let pingN = 0;
  /** Stuck connections in the current spell: each one doubles the stall check's wait. */
  let stuck = 0;
  let lastStuckAt = 0;

  const currentBulkLimit = () =>
    options.maxBulkStreams ?? (bulkConn && bulkConn.sendBudget >= 4 * 1024 * 1024 ? 12 : 6);
  let bulkOpen = 0;
  const bulkWaiters = new Set<() => void>();
  const wakeBulkWaiter = () => bulkWaiters.values().next().value?.();
  const wakeBulkWaiters = () => {
    const limit = currentBulkLimit();
    let spare = Math.max(0, limit - bulkOpen);
    while (spare > 0 && bulkWaiters.size > 0) {
      spare -= 1;
      wakeBulkWaiter();
    }
  };
  /** A slot on the bulk connection; the returned function frees it. */
  async function bulkSlot(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw abortError();
    while (bulkOpen >= currentBulkLimit()) {
      if (signal?.aborted) throw abortError();
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          bulkWaiters.delete(ready);
          signal?.removeEventListener('abort', onAbort);
        };
        const ready = () => {
          cleanup();
          resolve();
        };
        const onAbort = () => {
          cleanup();
          reject(abortError());
          if (bulkOpen < currentBulkLimit()) wakeBulkWaiter();
        };
        bulkWaiters.add(ready);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (signal?.aborted) {
      // A slot can become free just before its waiting caller is cancelled.
      wakeBulkWaiter();
      throw abortError();
    }
    bulkOpen += 1;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      bulkOpen -= 1;
      wakeBulkWaiter();
      maybeCloseIdleBulk();
    };
  }

  const pending = new Map<string, Pending>();
  /** `status()` callers waiting for an `outcome`, each with its own hook (several may ask about one id). */
  const statusHooks = new Map<string, Set<StatusWaiter>>();
  const subs = new Map<string, Sub>();
  const previousSubs = new Map<string, { sub: Sub; topics: readonly string[] }>();
  const collabs = new Set<CollabHandle>();
  const stateListeners = new Set<(s: ConnectionState) => void>();
  const noticeListeners = new Set<(n: SessionNotice) => void>();

  const tell = guardListeners(options.onListenerError);

  function setState(next: ConnectionState) {
    state = next;
    for (const l of [...stateListeners]) tell('state', l, next);
  }

  function notify(notice: SessionNotice) {
    for (const l of [...noticeListeners]) tell('notice', l, notice);
  }

  function capabilities(): ReadonlySet<string> {
    return new Set(conn?.info.capabilities ?? lastInfo?.capabilities ?? []);
  }

  /* Connections ---------------------------------------------------------------------------------------- */

  function sendRaw(wire: WireConnection, message: ClientMessage) {
    wire.send({ type: 'control', streamId: 0, payload: encodeSessionMessage(message) });
  }

  /** Opens one connection and runs hello/welcome on it. */
  async function open(cls: 'interactive' | 'bulk', signal: AbortSignal): Promise<Conn> {
    const wire = await options.connector.connect({ class: cls, signal });
    if (signal.aborted) {
      // Given up while it connected (the other attempt of a race won): never start a session on it.
      wire.close('closed');
      throw new ConnectError('closed');
    }
    const gen = ++generation;
    let helloSentAt = 0;
    return new Promise<Conn>((resolve, reject) => {
      let settled = false;
      const fail = (error: ConnectError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wire.close(error.reason);
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new ConnectError('lost', 'The appliance did not answer the handshake.')),
        handshakeTimeoutMs,
      );
      signal.addEventListener('abort', () => fail(new ConnectError('closed')), { once: true });
      let c: Conn | null = null;
      wire.onClose((info) => {
        if (!settled) {
          fail(new ConnectError(info.reason, info.detail, info.retryAfterMs));
          return;
        }
        if (c) connectionEnded(c, info.reason, info.retryAfterMs);
      });
      wire.onFrame((frame) => {
        if (c) {
          c.lastInbound = now();
          handleFrame(c, frame);
          return;
        }
        if (frame.type !== 'control') {
          fail(new ConnectError('lost', 'Data before welcome.'));
          return;
        }
        const decoded = decodeControl(frame.payload);
        if (!decoded.ok) {
          if (decoded.kind === 'unknown_type') return;
          fail(new ConnectError('lost', 'Malformed welcome.'));
          return;
        }
        const m = decoded.message;
        if (m.t === 'error') {
          if (m.code === 'unsupported_version') fail(new ConnectError(versionVerdict(m.details)));
          else if (m.code === 'revoked') fail(new ConnectError('revoked'));
          else if (m.code === 'enrollment_required') fail(new ConnectError('not_enrolled'));
          else fail(new ConnectError(m.retryable ? 'busy' : 'lost', m.message));
          return;
        }
        if (m.t !== 'welcome') {
          fail(new ConnectError('lost', `Unexpected ${m.t} before welcome.`));
          return;
        }
        if (!CLIENT_PROTOCOL.majors.includes(m.version.major)) {
          fail(
            new ConnectError(
              m.version.major > Math.max(...CLIENT_PROTOCOL.majors) ? 'client_too_old' : 'appliance_too_old',
            ),
          );
          return;
        }
        if (m.channel === 'enroll' && expect === 'app' && cls === 'interactive') {
          fail(new ConnectError('not_enrolled'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        // The connector keeps what the box says about its ways in (the open route's relay) for the next connection.
        try {
          options.connector.welcomed?.({ openRelay: m.openRelay ?? null, edition: editionOf(m.edition) });
        } catch {
          // A connector's memory never stops a session.
        }
        const principal = m.principal;
        c = {
          gen,
          wire,
          class: cls,
          info: {
            protocol: m.version,
            capabilities: m.capabilities,
            appliance: { id: m.appliance, name: null },
            account: principal
              ? {
                  id: principal.accountId,
                  name: principal.name,
                  principals: principal.principals ?? [],
                }
              : null,
            endpointId: m.endpointId,
            authzGeneration: m.authzGeneration,
            clearCache: m.clearCache,
            channel: m.channel,
            direct: m.direct ?? null,
            edition: editionOf(m.edition),
          },
          maxDataBytes: Math.min(m.limits.maxDataBytes, SESSION_MAX_DATA_BYTES),
          initialCredit: m.limits.initialStreamCredit ?? SESSION_INITIAL_STREAM_CREDIT,
          sendBudget: m.limits.connectionSendBudget ?? 2 * 1024 * 1024,
          clockOffsetMs: Number.isFinite(Date.parse(m.serverTime)) ? Date.parse(m.serverTime) - now() : 0,
          rttMs: helloSentAt > 0 ? Math.max(0, Math.min(MAX_STALL_MS, now() - helloSentAt)) : 0,
          pingSentN: 0,
          pingSentAt: 0,
          lastInbound: now(),
          heartbeat: null,
          beatAt: 0,
          probeAt: null,
          probeN: 0,
          pongN: 0,
          watch: null,
          check: null,
          checkN: 0,
          checkSince: 0,
          checkFrom: 0,
          checkDue: 0,
          checkLate: false,
          checkFast: false,
          liveUntil: 0,
          draining: false,
          streams: new Map(),
          nextStream: 1,
          closed: false,
        };
        const live = c;
        live.heartbeat = setInterval(() => {
          const at = now();
          const answered = live.lastInbound >= live.beatAt;
          // Lost when a ping goes unanswered, counted from that ping rather than from the last thing heard: a hidden
          // browser tab runs this timer only about once a minute, so there the last answer is always a minute old
          // although the connection is fine. Counted from it, such a tab reconnected every few minutes, and each new
          // connection held the person's phone notifications back for a minute.
          if (!answered && at - live.beatAt > heartbeatMs * 1.5) {
            live.wire.close('lost');
            connectionEnded(live, 'lost');
            return;
          }
          if (answered) live.beatAt = at;
          const n = ++pingN;
          live.pingSentN = n;
          live.pingSentAt = at;
          send(live, { t: 'ping', n });
        }, heartbeatMs);
        resolve(live);
      });
      const cached = options.cached
        ? options.cached()
        : lastInfo?.account
          ? { accountId: lastInfo.account.id, authzGeneration: lastInfo.authzGeneration }
          : undefined;
      helloSentAt = now();
      sendRaw(wire, {
        t: 'hello',
        versions: [{ ...SESSION_PROTOCOL }],
        capabilities: Object.values(CAPABILITIES),
        client,
        ...(cached && {
          cachedAuthzGeneration: cached.authzGeneration,
          cachedAccountId: cached.accountId,
        }),
        ...(options.claimLink && { claimLink: options.claimLink }),
      });
    });
  }

  /**
   * Sends a control message; false when the connection is gone. A message that fails the protocol's own
   * validation throws `SessionEncodeError` (a bug or invalid input: never silently dropped).
   */
  function send(c: Conn, message: ClientMessage): boolean {
    if (c.closed) return false;
    const payload = encodeSessionMessage(message);
    try {
      c.wire.send({ type: 'control', streamId: 0, payload });
      watch(c);
      return true;
    } catch {
      return false;
    }
  }

  /** Sends a stream frame; false when the connection is gone (the stream then fails as `lost`). */
  function sendFrame(c: Conn, frame: Frame): boolean {
    if (c.closed) return false;
    try {
      c.wire.send(frame);
      watch(c);
      return true;
    } catch {
      return false;
    }
  }

  /* Stuck connections (open-speed.md AP-4400…AP-4402) -------------------------------------------------- */

  /**
   * `open`, raced: when the attempt hasn't opened after `raceAfterMs`, a second one starts beside it and the first to
   * open wins; the other is aborted, or closed if it opens too. A failure ends the race only once every attempt
   * started has failed, so a refusal (the appliance offline) still goes through the session's backoff.
   */
  function openRaced(cls: 'interactive' | 'bulk', signal: AbortSignal): Promise<Conn> {
    if (!raceAfterMs) return open(cls, signal);
    return new Promise<Conn>((resolve, reject) => {
      const tries: AbortController[] = [];
      let failed = 0;
      let settled = false;
      let lastError: unknown = null;
      const settle = (done: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        done();
      };
      const onAbort = () =>
        settle(() => {
          for (const t of tries) t.abort();
          reject(new ConnectError('closed'));
        });
      const start = () => {
        const attempt = new AbortController();
        tries.push(attempt);
        open(cls, attempt.signal).then(
          (c) => {
            if (settled) {
              closeConn(c, 'closed');
              return;
            }
            settle(() => {
              for (const t of tries) if (t !== attempt) t.abort();
              resolve(c);
            });
          },
          (error: unknown) => {
            if (settled) return;
            failed += 1;
            if (!lastError || !(error instanceof ConnectError && error.reason === 'closed'))
              lastError = error;
            const terminal = error instanceof ConnectError && TERMINAL_REASONS.has(error.reason);
            if (terminal || failed === tries.length)
              settle(() => {
                for (const t of tries) t.abort();
                reject(lastError);
              });
          },
        );
      };
      const timer = setTimeout(() => {
        if (!settled && tries.length === 1) start();
      }, raceAfterMs);
      signal.addEventListener('abort', onAbort, { once: true });
      start();
    });
  }

  /** Whether `c` waits for an answer: a request sent on it, or a download or upload under way (AP-4401). */
  function awaiting(c: Conn): boolean {
    if (c.liveUntil > now()) return true;
    for (const s of c.streams.values()) if (!s.collab && !s.quiet) return true;
    for (const p of pending.values())
      if (p.sentOn === c.gen && (p.phase === 'sent' || p.phase === 'checking')) return true;
    return false;
  }

  function inStuckSpell(): boolean {
    if (!stuck) return false;
    if (now() - lastStuckAt > STUCK_SPELL_MS) {
      stuck = 0;
      return false;
    }
    return true;
  }

  function fastProbeFloorMs(): number {
    const net = (
      globalThis.navigator as
        | (Navigator & { connection?: { type?: string; effectiveType?: string } })
        | undefined
    )?.connection;
    if (
      net?.type === 'cellular' ||
      net?.effectiveType === 'slow-2g' ||
      net?.effectiveType === '2g' ||
      net?.effectiveType === '3g'
    ) {
      return 900;
    }
    return FAST_PROBE_MIN_MS;
  }

  /**
   * The stall check's wait: `stallMs`, doubled for each stuck connection in a row (no more than two minutes apart), up
   * to 20 s, so a slow network isn't taken for a bad path over and over.
   */
  function stallWait(): number {
    if (!inStuckSpell()) return baseStallMs;
    return Math.min(MAX_STALL_MS, baseStallMs * 2 ** stuck);
  }

  /** Arms `c`'s stall check (a no-op while it is armed, or turned off). */
  function watch(c: Conn) {
    if (!baseStallMs || c.closed || c.watch) return;
    c.watch = setTimeout(() => stallCheck(c), stallWait());
  }

  /**
   * Nothing heard for `stallMs` while something is outstanding: `ping`. No `pong` for `stallMs` after that `ping` (on the
   * bulk connection: nothing heard at all): the connection is stuck (a bad network path loses its packets for as long
   * as it lives), so it ends as `lost` and the session reconnects on a fresh one. A slow answer is fine: the `pong`
   * comes back meanwhile.
   */
  function stallCheck(c: Conn) {
    c.watch = null;
    if (c.closed) return;
    const at = now();
    const wait = stallWait();
    if (c.probeAt !== null) {
      // On the interactive connection only the pong answers the probe: an older answer trickling in after the ping (a
      // path whose newest bytes are stuck behind lost ones) doesn't (AP-4409). A download may hold the pong up behind
      // its bytes, so on the bulk connection anything arriving does.
      const answered = c.class === 'interactive' ? c.pongN >= c.probeN : c.lastInbound >= c.probeAt;
      if (answered) c.probeAt = null;
      else if (at - c.probeAt >= wait) {
        stalled(c);
        return;
      } else {
        c.watch = setTimeout(() => stallCheck(c), c.probeAt + wait - at);
        return;
      }
    }
    // Nothing outstanding: the heartbeat looks after an idle connection.
    if (!awaiting(c)) return;
    const quiet = at - c.lastInbound;
    if (quiet < wait) {
      c.watch = setTimeout(() => stallCheck(c), wait - quiet);
      return;
    }
    c.probeAt = at;
    c.probeN = ++pingN;
    c.pingSentN = c.probeN;
    c.pingSentAt = at;
    send(c, { t: 'ping', n: c.probeN });
    if (!c.watch) c.watch = setTimeout(() => stallCheck(c), wait);
  }

  function stalled(c: Conn) {
    const at = now();
    stuck = stuck && at - lastStuckAt <= STUCK_SPELL_MS ? stuck + 1 : 1;
    lastStuckAt = at;
    connectionEnded(c, 'lost');
  }

  /**
   * `probe()`: one `ping`; no `pong` within the stall check's wait and the connection is lost, dialed again at once. A
   * check already out is replaced by a fresh ping: what asked again (another network) may have left the first one's
   * answer on the old path. Not a stuck spell (the stall check's wait isn't doubled after it): a socket that died while
   * the app was away says nothing about the network now.
   */
  function probe(c: Conn, onlyIfChecking: boolean, fast: boolean) {
    if (c.closed || c.draining) return;
    if (onlyIfChecking && !c.check) return;
    if (c.check) clearTimeout(c.check);
    c.check = null;
    c.checkLate = false;
    c.checkFast = fast;
    c.checkSince = now();
    checkPing(c);
  }

  function checkPing(c: Conn) {
    c.checkN = ++pingN;
    c.pingSentN = c.checkN;
    c.pingSentAt = now();
    if (!send(c, { t: 'ping', n: c.checkN })) {
      checkFailed(c);
      return;
    }
    checkWait(c);
  }

  function checkWait(c: Conn) {
    const baseWait = stallWait() || DEFAULT_CHECK_MS;
    const wait =
      c.checkFast && !inStuckSpell()
        ? Math.min(baseWait, Math.max(fastProbeFloorMs(), Math.round((c.rttMs || 100) * 4)))
        : baseWait;
    c.checkFrom = now();
    c.checkDue = c.checkFrom + wait;
    c.check = setTimeout(() => checkEnded(c, wait), wait);
  }

  function checkEnded(c: Conn, wait: number) {
    c.check = null;
    if (c.closed || conn !== c || c.pongN >= c.checkN) return;
    const at = now();
    // Fired far later than it was set for: the app's JavaScript was frozen (in the background), and the answer may be
    // waiting behind the timer. One more short wait, on a fresh ping, before giving up on it.
    if (!c.checkLate && at - c.checkDue > wait) {
      c.checkLate = true;
      c.checkSince = at;
      checkPing(c);
      return;
    }
    // Something came during this wait: a slow link working through what piled up while the phone was away, with the
    // pong behind it. Wait again, as long as the stall check would at most; silence, or no pong by then, is lost.
    if (c.lastInbound >= c.checkFrom && at - c.checkSince < MAX_STALL_MS) {
      checkWait(c);
      return;
    }
    checkFailed(c);
  }

  /** The check went unanswered, or its ping couldn't be sent: lost, and dialed again without the backoff. */
  function checkFailed(c: Conn) {
    if (conn !== c) return;
    // Drop an idle bulk socket that almost certainly died on the same sleep/network switch so the next image fetch
    // doesn't wait out a full stall timeout on a zombie socket.
    if (bulkConn && !bulkConn.closed && bulkConn.streams.size === 0) {
      closeConn(bulkConn, 'lost');
      bulkConn = null;
      bulk = null;
      bulkEarly = false;
    }
    connectionEnded(c, 'lost');
    dialNow();
  }

  /** Dial now instead of waiting out the backoff (a no-op while open or dialing). */
  function dialNow() {
    if (!wanted || conn || connecting) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    void attemptConnect();
  }

  async function attemptConnect() {
    if (!wanted || conn || connecting) return;
    const controller = new AbortController();
    connecting = controller;
    if (state.status !== 'reconnecting') setState({ status: 'connecting', attempt });
    try {
      const c = await openRaced('interactive', controller.signal);
      connecting = null;
      if (!wanted || controller.signal.aborted) {
        closeConn(c, 'closed');
        return;
      }
      if (c.closed) {
        // It ended after its welcome but before becoming current (e.g. a relay-replayed record right behind
        // the welcome): its close was ignored as not the current connection's. Never install it.
        scheduleRetry('lost');
        return;
      }
      conn = c;
      attempt = 0;
      const previous = lastInfo;
      lastInfo = c.info;
      if (
        c.info.clearCache ||
        (previous &&
          (previous.authzGeneration !== c.info.authzGeneration ||
            previous.account?.id !== c.info.account?.id))
      ) {
        clearEtagCache();
        notify({
          kind: 'authz_changed',
          authzGeneration: c.info.authzGeneration,
          clearCache: c.info.clearCache,
        });
      }
      setState({ status: 'open', info: c.info });
      onOpen(c);
    } catch (error) {
      connecting = null;
      if (!wanted) return;
      const e = error instanceof ConnectError ? error : new ConnectError('offline', String(error));
      if (TERMINAL_REASONS.has(e.reason)) {
        terminate(e.reason, e.detail);
        return;
      }
      scheduleRetry(e.reason, e.retryAfterMs);
    }
  }

  function scheduleRetry(reason: DisconnectReason, retryAfterMs?: number) {
    if (retryTimer) clearTimeout(retryTimer);
    const delay =
      reason === 'rekey' ? 0 : Math.max(backoffDelay(attempt, options.backoff, random), retryAfterMs ?? 0);
    attempt += 1;
    setState({ status: 'reconnecting', attempt, reason, retryAt: now() + delay });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void attemptConnect();
    }, delay);
  }

  function closeConn(c: Conn, reason: DisconnectReason) {
    if (c.closed) return;
    c.closed = true;
    if (c.heartbeat) clearInterval(c.heartbeat);
    if (c.watch) clearTimeout(c.watch);
    c.watch = null;
    if (c.check) clearTimeout(c.check);
    c.check = null;
    try {
      c.wire.close(reason);
    } catch {
      // already gone
    }
    for (const s of [...c.streams.values()]) s.onLost(reason);
    c.streams.clear();
  }

  /** A connection ended (remote close, heartbeat, rekey, goaway). */
  function connectionEnded(c: Conn, reason: DisconnectReason, retryAfterMs?: number) {
    const wasClosed = c.closed;
    closeConn(c, reason);
    if (c.class === 'bulk') {
      if (bulkConn === c) {
        bulkConn = null;
        bulk = null;
      }
      return;
    }
    if (conn !== c || wasClosed) return;
    conn = null;
    for (const p of pending.values()) {
      if (p.pollTimer) clearTimeout(p.pollTimer);
      p.pollTimer = null;
    }
    for (const h of collabs) h.lost();
    if (!wanted) return;
    if (TERMINAL_REASONS.has(reason)) {
      terminate(reason);
      return;
    }
    scheduleRetry(reason, retryAfterMs);
  }

  /** Planned reconnect (`goaway`): wait (bounded) for requests in flight, then swap. */
  function drain(c: Conn, reason: DisconnectReason, retryAfterMs: number) {
    if (c.draining || c.closed) return;
    c.draining = true;
    if (c.class === 'bulk') {
      if (bulkConn === c) {
        bulkConn = null;
        bulk = null;
      }
      const done = () => {
        if (c.streams.size === 0 || c.closed) closeConn(c, reason);
        else setTimeout(done, 250);
      };
      done();
      return;
    }
    const until = now() + 10_000;
    const done = () => {
      const busy = [...pending.values()].some((p) => p.sentOn === c.gen && p.phase === 'sent');
      if (busy && now() < until && !c.closed) {
        setTimeout(done, 100);
        return;
      }
      connectionEnded(c, reason, retryAfterMs);
    };
    done();
  }

  function terminate(reason: DisconnectReason, detail?: string) {
    wanted = false;
    clearEtagCache();
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    connecting?.abort();
    connecting = null;
    const c = conn;
    conn = null;
    if (c) closeConn(c, reason);
    bulkDial?.abort();
    bulkDial = null;
    if (bulkConn) closeConn(bulkConn, reason);
    bulkConn = null;
    bulk = null;
    bulkWanted = false;
    for (const p of [...pending.values()])
      finish(p, () => p.reject(givenUp(p, new SessionClosedError(reason))));
    // `status()` callers: no answer will come; their timers go too.
    const waiting = [...statusHooks.values()].flatMap((hooks) => [...hooks]);
    statusHooks.clear();
    for (const w of waiting) w.fail(new SessionClosedError(reason));
    for (const sub of subs.values()) {
      if (sub.retry) clearTimeout(sub.retry);
      sub.retry = null;
      forgetPrevious(sub);
    }
    for (const h of [...collabs]) h.terminate(reason === 'revoked' || reason === 'not_enrolled');
    setState({ status: 'closed', reason, ...(detail ? { detail } : {}) });
  }

  /** A fresh interactive connection: flush, resume, re-attach. */
  function onOpen(c: Conn) {
    for (const p of [...pending.values()]) {
      if (p.sentOn === c.gen) continue;
      // Never sent (AP-575): send it now, ephemeral or not; its deadline still applies (`NotDeliveredError`).
      if (p.phase === 'queued') {
        sendRequest(c, p);
        continue;
      }
      if (p.ephemeral) {
        // An ephemeral session op (`enroll.claim.begin`) sent on a lost connection is never resent: its state lived
        // there, so the caller starts over.
        finish(p, () => p.reject(unknownOutcome(p)));
        continue;
      }
      // Sent on an earlier connection and no answer: reads are asked again; anything else is checked with `status`
      // first, so a stored outcome is replayed rather than the request resubmitted.
      if (p.policy.reask) sendRequest(c, p);
      else checkStatus(c, p);
    }
    for (const sub of subs.values()) sendSubscribe(c, sub);
    for (const h of collabs) h.attach(c);
    if (bulkWanted && !bulk && (!bulkConn || bulkConn.closed)) {
      dialBulk(true).catch(() => undefined);
    }
  }

  /* Frames --------------------------------------------------------------------------------------------- */

  function handleFrame(c: Conn, frame: Frame) {
    if (frame.type !== 'control' && frame.type !== 'controlDeflate') {
      c.streams.get(frame.streamId)?.onFrame(frame);
      return;
    }
    let payload = frame.payload;
    if (frame.type === 'controlDeflate') {
      try {
        payload = inflateRawLimited(frame.payload, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
      } catch {
        connectionEnded(c, 'lost');
        return;
      }
    }
    const decoded = decodeControl(
      payload,
      frame.type === 'controlDeflate' ? SESSION_MAX_DECOMPRESSED_CONTROL_BYTES : undefined,
    );
    if (!decoded.ok) {
      // A newer minor's message: skip. A malformed one breaks the session (a known one carrying a code or member only
      // a newer runtime sends is decoded tolerantly first, `decodeControl`).
      if (decoded.kind === 'invalid') connectionEnded(c, 'lost');
      return;
    }
    const m = decoded.message;
    switch (m.t) {
      case 'accepted': {
        const p = pending.get(m.id);
        if (!p) return;
        p.phase = 'accepted';
        progressed(p, 'accepted');
        // Accepted work is durable: the delivery deadline no longer applies.
        if (p.deadlineTimer) clearTimeout(p.deadlineTimer);
        p.deadlineTimer = null;
        p.options.onProgress?.('accepted');
        return;
      }
      case 'result': {
        const p = pending.get(m.id);
        if (!p) return;
        const status = m.kind === 'approval_required' ? 202 : 200;
        if (m.notModified === true) {
          const cached = p.etagKey ? etagCache.get(p.etagKey) : undefined;
          if (cached && (!m.etag || m.etag === cached.etag)) {
            if (p.etagKey) rememberEtag(p.etagKey, cached.etag, cached.value, cached.bytes);
            const body = refreshNotModifiedValue(cached.value, c.clockOffsetMs);
            finish(p, () => p.resolve({ status, body, requestId: p.id }));
            return;
          }
          // Evicted locally while in flight: never resolve `null` or poison cache; re-issue once without an ETag.
          if (p.etagKey) deleteEtag(p.etagKey);
          p.sentEtag = undefined;
          if (!c.closed && !p.etagRetried) {
            p.etagRetried = true;
            sendRequest(c, p);
            return;
          }
          finish(p, () => p.reject(new ConnectionLostError(p.op, p.id)));
          return;
        }
        if (status === 200 && m.etag && p.etagKey)
          rememberEtag(p.etagKey, m.etag, m.output, payload.byteLength * 2);
        finish(p, () => p.resolve({ status, body: m.output, requestId: p.id }));
        return;
      }
      case 'error': {
        if (m.stream !== undefined) {
          c.streams.get(m.stream)?.onControl(m);
          return;
        }
        if (m.id === undefined) {
          // A session-level error: the appliance closes the connection after it.
          if (m.code === 'revoked') connectionEnded(c, 'revoked');
          return;
        }
        const p = pending.get(m.id);
        if (!p) return;
        if (m.code === 'deadline_exceeded') finish(p, () => p.reject(new DeadlineExceededError(p.op, p.id)));
        // Cancelled by the appliance: a read or a request never sent just ends; anything else may have run (AP-576).
        else if (m.code === 'cancelled') finish(p, () => p.reject(givenUp(p, abortError())));
        // Asked again after a lost answer, the appliance can't say: a secret op's answer isn't kept (CT-44), or the op
        // acted outside its commit and may have happened (CT-196). Either way it has the id: never resent (AP-582).
        else if (m.code === 'unknown_outcome') {
          p.acknowledged = true;
          finish(p, () =>
            p.reject(isSecretOp(p.op) ? new OutcomeRedactedError(p.op, p.id, null) : unknownOutcome(p)),
          );
        } else finish(p, () => p.resolve(errorResponse(p.id, m)));
        return;
      }
      case 'outcome': {
        const hooks = statusHooks.get(m.id);
        if (hooks) {
          statusHooks.delete(m.id);
          for (const w of hooks) w.answer(m);
          return;
        }
        const p = pending.get(m.id);
        if (p) onOutcome(c, p, m);
        return;
      }
      case 'subscribed': {
        const sub = subs.get(m.sub);
        const request = sub?.request;
        if (c !== conn || !sub || !request) return;
        forgetPrevious(sub);
        sub.covered = request.topics.filter((topic) => !m.denied.some((entry) => entry.topic === topic));
        sub.cursor = m.cursor;
        tell('subscription', sub.handlers.onReady, {
          resumed: request.resumed,
          topics: request.topics,
          denied: m.denied,
        });
        return;
      }
      case 'event': {
        const sub = subs.get(m.sub);
        if (c !== conn || !sub) return;
        const at = new Date(now()).toISOString();
        if (m.ephemeral) {
          // The agent's thinking line: live only, no cursor (CT-17). While it shows, its refreshes keep coming, so a
          // connection that goes quiet meanwhile is checked within seconds, not left silent until the heartbeat.
          if (m.event.type === 'typing' && m.event.active) {
            c.liveUntil = now() + TYPING_TTL_MS;
            watch(c);
          }
          tell('event', sub.handlers.onEvent, { topic: m.topic, event: m.event, at, cursor: null });
          return;
        }
        if (sub.cursor === m.cursor) return;
        sub.cursor = m.cursor;
        tell('event', sub.handlers.onEvent, { topic: m.topic, event: m.event, at, cursor: m.cursor });
        return;
      }
      case 'snapshot_required': {
        if (c !== conn) return;
        const sub = subs.get(m.sub);
        if (!sub) {
          const previous = previousSubs.get(m.sub);
          if (previous) {
            forgetPrevious(previous.sub);
            // An answer to the old registration cannot move the cursor of its replacement.
            tell('subscription', previous.sub.handlers.onSnapshotRequired, {
              topics: [...previous.topics],
              reason: m.reason,
            });
          }
          return;
        }
        // The appliance dropped the subscription (nothing is subscribed meanwhile, `SnapshotRequired`): refetch what
        // these topics feed, then subscribe again after its cursor, so live events resume (AP-1097).
        const topics = [...(sub.covered ?? sub.request?.topics ?? sub.topics)];
        forgetPrevious(sub);
        sub.request = null;
        sub.covered = null;
        sub.cursor = m.cursor;
        const at = now();
        sub.repeats =
          sub.resubscribedAt !== null && at - sub.resubscribedAt < SNAPSHOT_REPEAT_MS ? sub.repeats + 1 : 0;
        const sent = sub.sent;
        tell('subscription', sub.handlers.onSnapshotRequired, { topics, reason: m.reason });
        // The handler closed it, or subscribed it again itself (its topics changed).
        if (subs.get(sub.id) !== sub || sub.sent !== sent) return;
        resubscribe(sub);
        return;
      }
      case 'revoked':
        notify({ kind: 'revoked', scope: m.scope });
        terminate('revoked');
        return;
      case 'authz_changed':
        clearEtagCache();
        if (conn) {
          conn.info = { ...conn.info, authzGeneration: m.authzGeneration, clearCache: m.clearCache };
          lastInfo = conn.info;
          setState({ status: 'open', info: conn.info });
        }
        notify({ kind: 'authz_changed', authzGeneration: m.authzGeneration, clearCache: m.clearCache });
        return;
      case 'goaway':
        if (m.reason === 'update' || m.reason === 'shutdown')
          notify({ kind: 'maintenance', retryAfterMs: m.retryAfterMs });
        drain(c, m.reason === 'rekey' ? 'rekey' : 'busy', m.retryAfterMs);
        return;
      case 'opened':
      case 'chunk_ack':
      case 'stream_done':
        c.streams.get(m.stream)?.onControl(m);
        return;
      case 'ping':
        send(c, { t: 'pong', n: m.n });
        return;
      case 'pong':
        c.pongN = Math.max(c.pongN, m.n);
        if (m.n === c.pingSentN && c.pingSentAt > 0) {
          const sample = Math.max(0, Math.min(MAX_STALL_MS, now() - c.pingSentAt));
          c.rttMs = c.rttMs > 0 ? Math.round(c.rttMs * 0.7 + sample * 0.3) : sample;
        }
        // The check's own answer ends it: the next network change gets a check of its own.
        if (c.check && c.pongN >= c.checkN) {
          clearTimeout(c.check);
          c.check = null;
        }
        return;
      case 'welcome':
        return;
    }
  }

  /* Requests, streams, collaboration and consoles (secure-requests.ts, secure-streams.ts, secure-channels.ts) ---- */

  const { openResource, upload } = createStreams({
    options,
    bulkSlot,
    bulkConnection,
    waitOpen,
    send,
    sendFrame,
    newHash,
    sha256Hex,
  });
  const {
    givenUp,
    unknownOutcome,
    progressed,
    finish,
    sendRequest,
    checkStatus,
    onOutcome,
    call,
    invoke,
    status,
  } = createRequests({
    options,
    now,
    deadlineMs,
    statusPollMs,
    statusPollMaxMs,
    acceptedWaitMs,
    pending,
    statusHooks,
    tooLarge,
    etagCache,
    state: () => state,
    conn: () => conn,
    wanted: () => wanted,
    send,
    connectNow,
    openResource,
  });
  const { openCollab, openConsole } = createChannels({
    tell,
    send,
    sendFrame,
    capabilities,
    connectNow,
    waitOpen,
    collabs,
    conn: () => conn,
    wanted: () => wanted,
  });
  /* Subscriptions -------------------------------------------------------------------------------------- */

  function forgetPrevious(sub: Sub) {
    if (sub.previous !== null) previousSubs.delete(sub.previous);
    sub.previous = null;
  }

  /** `subscribe` with its current topics, resuming after its cursor when it has one; replaces a later retry. */
  function sendSubscribe(c: Conn, sub: Sub) {
    if (c.closed || c.draining) return;
    const wireTopics =
      c.info.protocol.minor >= WIRE_EFFICIENCY_MINOR
        ? [...sub.topics]
        : sub.topics.filter((t) => !t.startsWith('hosts-metrics:'));
    const request = sub.request;
    if (request?.connection === c.gen) {
      if (topicsEqual(request.topics, wireTopics)) return;
      // The response echoes only the subscription id. A new id ties it to these exact topics even if the
      // appliance already sent an acknowledgment for the previous set. Resume from the last cursor all the same.
      if (sub.covered !== null) {
        forgetPrevious(sub);
        sub.previous = sub.id;
        previousSubs.set(sub.id, { sub, topics: sub.covered });
      }
      const old = sub.id;
      subs.delete(old);
      sub.id = `s${nextSub++}`;
      subs.set(sub.id, sub);
      sub.request = null;
      sub.covered = null;
      if (!send(c, { t: 'unsubscribe', sub: old })) return;
    } else {
      forgetPrevious(sub);
    }
    if (sub.retry) clearTimeout(sub.retry);
    sub.retry = null;
    if (wireTopics.length === 0) {
      sub.covered = [];
      sub.request = { connection: c.gen, topics: wireTopics, resumed: false };
      tell('subscription', sub.handlers.onReady, { resumed: false, topics: wireTopics, denied: [] });
      return;
    }
    sub.sent += 1;
    sub.covered = null;
    sub.request = { connection: c.gen, topics: wireTopics, resumed: sub.cursor !== null };
    send(c, {
      t: 'subscribe',
      sub: sub.id,
      topics: wireTopics,
      ...(sub.cursor !== null && { after: sub.cursor }),
    });
  }

  /**
   * Subscribes again after a `snapshot_required`: at once the first time, after a growing wait when the appliance
   * answered the last one with `snapshot_required` again (AP-1097). Without a usable connection the next one's
   * `onOpen` subscribes it from the cursor anyway.
   */
  function resubscribe(sub: Sub) {
    const go = () => {
      sub.retry = null;
      if (subs.get(sub.id) !== sub || !conn || conn.draining) return;
      sub.resubscribedAt = now();
      sendSubscribe(conn, sub);
    };
    if (sub.retry) clearTimeout(sub.retry);
    sub.retry = null;
    if (sub.repeats === 0) go();
    else sub.retry = setTimeout(go, backoffDelay(sub.repeats - 1, snapshotBackoff, random));
  }

  function subscribe(topics: readonly string[], handlers: SubscriptionHandlers): SessionSubscription {
    const sub: Sub = {
      id: `s${nextSub++}`,
      topics: [...new Set(topics)],
      cursor: null,
      handlers,
      request: null,
      covered: null,
      previous: null,
      sent: 0,
      resubscribedAt: null,
      repeats: 0,
      retry: null,
    };
    subs.set(sub.id, sub);
    if (conn) sendSubscribe(conn, sub);
    return {
      setTopics(next) {
        if (subs.get(sub.id) !== sub) return;
        const list = [...new Set(next)];
        if (list.length === sub.topics.length && list.every((t) => sub.topics.includes(t))) return;
        sub.topics = list;
        // Also ends a wait to subscribe again after `snapshot_required`: the newest topics go now, from its cursor.
        if (conn) sendSubscribe(conn, sub);
      },
      close() {
        if (subs.get(sub.id) !== sub) return;
        subs.delete(sub.id);
        forgetPrevious(sub);
        if (sub.retry) clearTimeout(sub.retry);
        sub.retry = null;
        if (conn) send(conn, { t: 'unsubscribe', sub: sub.id });
      },
    };
  }

  /* Streams -------------------------------------------------------------------------------------------- */

  function bulkConnection(signal?: AbortSignal): Promise<Conn> {
    if (signal?.aborted) return Promise.reject(abortError());
    // A warm dial that fails doesn't fail the download: it waits for the interactive connection, as without one.
    const connection =
      bulkConn && !bulkConn.closed && !bulkConn.draining
        ? Promise.resolve(bulkConn)
        : bulk && bulkEarly
          ? bulk.catch((error: unknown) => (wanted ? bulkConnection() : Promise.reject(error)))
          : (bulk ?? dialBulk(false));
    if (!signal) return connection;
    // A caller may stop waiting without cancelling the session's dial for everyone else.
    return new Promise<Conn>((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      connection.then(
        (c) => {
          signal.removeEventListener('abort', onAbort);
          resolve(c);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  function dialBulk(early: boolean): Promise<Conn> {
    const controller = new AbortController();
    const dialing = (async () => {
      // Bulk follows the interactive connection: no point dialing while the appliance is unreachable. The warm dial
      // goes beside it instead (`warmBulk`).
      if (!early) await waitOpen(controller.signal);
      if (!wanted || controller.signal.aborted) throw new ConnectError('closed');
      // A bulk connection that already ended after its welcome is never installed; dial once more.
      for (let tries = 0; ; tries++) {
        const c = await openRaced('bulk', controller.signal);
        if (!wanted || controller.signal.aborted) {
          closeConn(c, 'closed');
          throw new ConnectError('closed');
        }
        if (!c.closed) {
          bulkConn = c;
          wakeBulkWaiters();
          return c;
        }
        if (tries >= 1) throw new ConnectError('lost', 'The bulk connection ended right after it opened.');
      }
    })();
    bulk = dialing;
    bulkEarly = early;
    bulkDial = controller;
    const settled = () => {
      if (bulkDial === controller) bulkDial = null;
    };
    dialing.then(settled, () => {
      settled();
      if (bulk === dialing) bulk = null;
    });
    return dialing;
  }

  function waitOpen(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (conn && !conn.draining) return Promise.resolve();
    if (!wanted) connectNow();
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        off();
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(abortError());
      };
      const off = onStateChange((s) => {
        if (s.status === 'open' && conn && !conn.draining) {
          cleanup();
          resolve();
        } else if (s.status === 'closed') {
          cleanup();
          reject(new SessionClosedError(s.reason));
        }
      });
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function onStateChange(listener: (s: ConnectionState) => void) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }
  /* Lifecycle ------------------------------------------------------------------------------------------ */

  function connectNow() {
    if (state.status === 'closed' && TERMINAL_REASONS.has(state.reason) && state.reason !== 'closed') return;
    wanted = true;
    void attemptConnect();
  }

  function maybeCloseIdleBulk() {
    if (!bulkCloseWhenIdle || bulkWanted) return;
    const streaming = bulkConn !== null && [...bulkConn.streams.values()].some((s) => !s.collab);
    if (bulkOpen > 0 || streaming) return;
    bulkCloseWhenIdle = false;
    bulkDial?.abort();
    bulkDial = null;
    if (bulkConn) closeConn(bulkConn, 'closed');
    bulkConn = null;
    bulk = null;
    bulkEarly = false;
  }

  return {
    state: () => state,
    onState: onStateChange,
    onNotice(listener) {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
    connect() {
      if (wanted && state.status !== 'closed') return;
      attempt = 0;
      connectNow();
    },
    reconnectNow: dialNow,
    probe(options) {
      if (conn && state.status === 'open') {
        probe(conn, options?.onlyIfChecking === true, options?.fast === true);
      }
    },
    close(reason = 'closed') {
      terminate(reason);
    },
    suspend() {
      if (state.status === 'closed') return false;
      if (!wanted) return true;
      // Work under way keeps the connection: answers, status questions, downloads and uploads (a slot or a stream), and
      // a connection being opened (asked again between attempts).
      const streaming = (c: Conn | null) => !!c && [...c.streams.values()].some((s) => !s.collab);
      const busy =
        connecting !== null ||
        pending.size > 0 ||
        statusHooks.size > 0 ||
        bulkOpen > 0 ||
        streaming(conn) ||
        streaming(bulkConn);
      if (busy) return false;
      wanted = false;
      attempt = 0;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      const c = conn;
      conn = null;
      if (c) closeConn(c, 'closed');
      bulkDial?.abort();
      bulkDial = null;
      if (bulkConn) closeConn(bulkConn, 'closed');
      bulkConn = null;
      bulk = null;
      bulkWanted = false;
      // A canvas open meanwhile re-attaches on the next connection, as after a drop.
      for (const h of collabs) h.lost();
      setState({ status: 'idle' });
      return true;
    },
    warmBulk() {
      bulkWanted = true;
      bulkCloseWhenIdle = false;
      if (!wanted || bulk || (bulkConn && !bulkConn.closed)) return;
      dialBulk(true).catch(() => undefined);
    },
    closeBulk() {
      bulkWanted = false;
      bulkCloseWhenIdle = true;
      maybeCloseIdleBulk();
    },
    exportEtags() {
      const out: { key: string; etag: string; value: unknown; bytes: number }[] = [];
      for (const [key, e] of etagCache) out.push({ key, etag: e.etag, value: e.value, bytes: e.bytes });
      return out;
    },
    hydrateEtags(entries) {
      for (const e of entries) {
        if (!e || typeof e.key !== 'string' || typeof e.etag !== 'string') continue;
        if (etagCache.has(e.key)) continue;
        rememberEtag(
          e.key,
          e.etag,
          e.value,
          typeof e.bytes === 'number' && e.bytes > 0 ? e.bytes : undefined,
        );
      }
    },
    clearEtags: clearEtagCache,
    sha256: newHash,
    supports: (capability) => capabilities().has(capability),
    call,
    invoke,
    status,
    subscribe,
    openResource,
    upload,
    openCollab,
    openConsole,
  };
}

/**
 * `unsupported_version` details → which side must update (`whoMustUpdate`, contracts 0.4): below the appliance's
 * security floor (CT-53, `details.code`) is its own reason, since only a newer build of this app helps.
 */
export function versionVerdict(details: unknown): DisconnectReason {
  if ((details as { code?: unknown } | null | undefined)?.code === 'client_below_security_floor')
    return 'client_below_floor';
  const parsed = UnsupportedVersionDetails.safeParse(details);
  if (!parsed.success) return 'appliance_too_old';
  return whoMustUpdate(CLIENT_PROTOCOL.majors, parsed.data) === 'client'
    ? 'client_too_old'
    : 'appliance_too_old';
}
