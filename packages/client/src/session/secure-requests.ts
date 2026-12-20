/** A secure session's requests (`createSecureSession` in `secure.ts` is the core they run on). */

import type { AnyEndpoint } from '@whombat/core/contracts';
import {
  DeflateError,
  inflateRawLimited,
  SESSION_MAX_DEADLINE_MS,
  SESSION_MIN_DEADLINE_MS,
} from '@whombat/protocol';
import type { ClientMessage } from '@whombat/protocol/session';
import { newRequestId } from './ids';
import {
  EPHEMERAL_SESSION_OPS,
  EXCLUDED_API_OPS,
  EXPORT_API_OPS,
  EXPORT_READ_API_OPS,
  EXPORT_TRANSFER_API_OPS,
  endpointOpName,
} from './op-meta';
import { readExportFile } from './resources';
import {
  abortError,
  type Conn,
  isSecretOp,
  type Outcome,
  type Pending,
  type StatusWaiter,
} from './secure-conn';
import {
  errorResponse,
  REFUSAL_CODE_OF,
  retryPolicy,
  type SecureSessionOptions,
  STATUS_OF,
} from './secure-policy';
import {
  type ApplianceSession,
  CAPABILITIES,
  type CallOptions,
  type CommandStatus,
  ConnectionLostError,
  type ConnectionState,
  DeadlineExceededError,
  NotDeliveredError,
  type OperationInput,
  type OperationResponse,
  OutcomeRedactedError,
  OutcomeUnknownError,
  SessionClosedError,
  StreamError,
} from './types';

/** How many reads that were too large for one message the session remembers (so they go straight to a stream). */
const TOO_LARGE_REMEMBERED = 64;

/** What an API answer read through an export stream may weigh (the audit CSV, a pack archive, a large read). */
const EXPORT_CALL_MAX_BYTES = 64 * 1024 * 1024;
/** The least time a read that outgrew one message gets through its export stream. */
const TOO_LARGE_READ_MS = 60_000;

/**
 * `outcome{rejected, error.code: unknown_outcome}` (CT-196): the appliance has the request but can't tell whether it
 * took effect — it acted outside its commit before its answer was lost. Unknown, not a refusal.
 */
function mayHaveHappened(m: Outcome): boolean {
  return m.state === 'rejected' && m.error?.code === 'unknown_outcome';
}

function outcomeResponse(requestId: string, m: Outcome): OperationResponse {
  if (m.error) return errorResponse(requestId, m.error);
  return { status: m.result?.kind === 'approval_required' ? 202 : 200, body: m.result?.output, requestId };
}

function normalizeJson(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
  if (typeof value !== 'object') return undefined;
  const withToJson = value as { toJSON?: () => unknown };
  if (typeof withToJson.toJSON === 'function') return normalizeJson(withToJson.toJSON());
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = normalizeJson(value[i]);
      out[i] = item === undefined ? null : item;
    }
    return out;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    const v = normalizeJson(src[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/**
 * The JSON the request carries, as HTTP would send it: `undefined` members dropped, dates as ISO strings. The
 * protocol validates inputs as JSON values, and a parsed query often holds `undefined` for absent parameters.
 */
export function toJson<T>(value: T): T {
  return value === undefined ? value : (normalizeJson(value) as T);
}

export interface EtagEntry {
  etag: string;
  value: unknown;
  bytes: number;
}

/** What the requests use of the session's core (`createSecureSession`): its settings, its tables and its connection. */
export interface RequestsCore {
  options: SecureSessionOptions;
  now: () => number;
  deadlineMs: number;
  statusPollMs: number;
  statusPollMaxMs: number;
  acceptedWaitMs: number;
  pending: Map<string, Pending>;
  statusHooks: Map<string, Set<StatusWaiter>>;
  tooLarge: Set<string>;
  etagCache: Map<string, EtagEntry>;
  state: () => ConnectionState;
  conn: () => Conn | null;
  wanted: () => boolean;
  send: (c: Conn, message: ClientMessage) => boolean;
  connectNow: () => void;
  openResource: ApplianceSession['openResource'];
}

/**
 * The session's requests: idempotency ids, deadlines, cancellation, the durable-command phases and `status`. The core
 * hands each frame about a request to what this returns.
 */
export function createRequests(core: RequestsCore) {
  const {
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
    state,
    conn,
    wanted,
    send,
    connectNow,
    openResource,
  } = core;

  /**
   * Why a request ends without an answer (the session closed, the caller aborted, the appliance cancelled it), as the
   * caller should see it (AP-571, AP-576): a read or a request never sent just ends with `reason`; anything else that
   * was sent may have been applied, so it is `OutcomeUnknownError` with `reason` as its cause.
   */
  function givenUp(p: Pending, reason: Error): Error {
    return p.phase === 'queued' || p.policy.reask ? reason : unknownOutcome(p, reason);
  }

  /** `OutcomeUnknownError` for `p`, saying whether the appliance had acknowledged it (AP-574). */
  function unknownOutcome(p: Pending, cause?: Error): OutcomeUnknownError {
    return new OutcomeUnknownError(p.op, p.id, { ...(cause && { cause }), acknowledged: p.acknowledged });
  }

  /** The appliance acknowledged `p` in `state`: a new state is progress, and the status interval starts over. */
  function progressed(p: Pending, state: 'accepted' | 'executing'): boolean {
    p.acknowledged = true;
    if (p.seen === state) return false;
    p.seen = state;
    p.progressAt = now();
    p.pollDelay = statusPollMs;
    return true;
  }

  function finish(p: Pending, settle: () => void) {
    if (!pending.has(p.id)) return;
    pending.delete(p.id);
    if (p.deadlineTimer) clearTimeout(p.deadlineTimer);
    if (p.pollTimer) clearTimeout(p.pollTimer);
    p.cleanup();
    settle();
  }

  /** Whether `p` belongs to an exchange that runs on another connection than `c` (`CallOptions.tie`). */
  function tiedElsewhere(p: Pending, c: Conn): boolean {
    const tied = p.options.tie?.connection;
    return tied !== undefined && tied !== c.gen;
  }

  function sendRequest(c: Conn, p: Pending) {
    // A tied call is never sent on another connection than its exchange's: not when it waited for one, and not again
    // after `status` found no receipt (asking `status` itself sends nothing of the call).
    if (tiedElsewhere(p, c)) {
      finish(p, () =>
        p.reject(p.phase === 'queued' ? new ConnectionLostError(p.op, p.id) : unknownOutcome(p)),
      );
      return;
    }
    const remaining = Math.min(
      SESSION_MAX_DEADLINE_MS,
      Math.max(SESSION_MIN_DEADLINE_MS, p.deadlineAt - now()),
    );
    const cachedEtag =
      !p.etagRetried && p.etagKey && c.info.capabilities.includes(CAPABILITIES.rpcEtag)
        ? etagCache.get(p.etagKey)?.etag
        : undefined;
    p.sentEtag = cachedEtag;
    try {
      if (
        send(c, {
          t: 'request',
          id: p.id,
          op: p.op,
          input: p.input as never,
          deadlineMs: remaining,
          ...(cachedEtag ? { etag: cachedEtag } : {}),
        })
      ) {
        p.phase = 'sent';
        p.sentOn = c.gen;
        // The first call of a tied exchange names its connection.
        if (p.options.tie && p.options.tie.connection === undefined) p.options.tie.connection = c.gen;
      }
    } catch (error) {
      // Not a valid request (id, op or input outside the protocol's bounds): nothing was sent.
      finish(p, () => p.reject(error));
    }
  }

  function checkStatus(c: Conn, p: Pending) {
    p.phase = p.phase === 'accepted' || p.phase === 'executing' ? p.phase : 'checking';
    p.sentOn = c.gen;
    send(c, { t: 'status', id: p.id });
  }

  function onOutcome(c: Conn, p: Pending, m: Outcome) {
    switch (m.state) {
      case 'completed':
      case 'rejected': {
        if (m.redacted && m.state === 'completed') {
          finish(p, () => p.reject(new OutcomeRedactedError(p.op, p.id, 'completed')));
          return;
        }
        // Not a refusal: it acted outside its commit and may have happened (CT-196). Known to the appliance, so
        // acknowledged — never resent (AP-582).
        if (mayHaveHappened(m)) {
          p.acknowledged = true;
          finish(p, () => p.reject(unknownOutcome(p)));
          return;
        }
        const response = outcomeResponse(p.id, m);
        finish(p, () => p.resolve(response));
        return;
      }
      case 'accepted':
      case 'executing': {
        p.phase = m.state;
        // A runtime's `executing` may still precede its commit (A4); counting it is the safe side (AP-574).
        const changed = progressed(p, m.state);
        if (p.deadlineTimer) clearTimeout(p.deadlineTimer);
        p.deadlineTimer = null;
        if (changed) p.options.onProgress?.(m.state);
        // Nothing has changed for too long: an orphaned receipt (a runtime before 0.29.1 answers `accepted` for ever)
        // or stuck work. Stop asking; a person checks again (AP-578).
        if (now() - p.progressAt >= acceptedWaitMs) {
          finish(p, () => p.reject(unknownOutcome(p)));
          return;
        }
        const wait = p.pollDelay;
        p.pollDelay = Math.min(statusPollMaxMs, p.pollDelay * 2);
        p.pollTimer = setTimeout(() => {
          p.pollTimer = null;
          if (conn() === c && pending.has(p.id)) checkStatus(c, p);
        }, wait);
        return;
      }
      case 'not_found':
        // No receipt. For a `receipt` op never acknowledged, within the receipt retention, that means it never committed:
        // resend the same request (id and input), which the appliance runs at most once. Once acknowledged, the receipt
        // expired (AP-574). Destructive ops (MA-09), secret ones (CT-44), ops with effects outside the receipt's
        // transaction and ops this build doesn't know wait for a person (CT-194).
        if (p.policy.resend && !p.acknowledged) sendRequest(c, p);
        else finish(p, () => p.reject(unknownOutcome(p)));
        return;
    }
  }

  function onDeadline(p: Pending) {
    p.deadlineTimer = null;
    if (!pending.has(p.id)) return;
    if (p.phase === 'accepted' || p.phase === 'executing') return;
    if (p.phase === 'queued') {
      finish(p, () => p.reject(new NotDeliveredError(p.op, p.id)));
      return;
    }
    const live = conn();
    if (live) send(live, { t: 'cancel', id: p.id });
    // Reads can simply be asked again; anything else that was sent may have been applied.
    finish(p, () => p.reject(p.policy.reask ? new DeadlineExceededError(p.op, p.id) : unknownOutcome(p)));
  }

  function start(
    op: string,
    input: unknown,
    method: string,
    callOptions: CallOptions,
    ephemeral = false,
  ): Promise<OperationResponse> {
    const current = state();
    if (current.status === 'closed') return Promise.reject(new SessionClosedError(current.reason));
    const signal = callOptions.signal;
    if (signal?.aborted) return Promise.reject(abortError());
    const id = callOptions.requestId ?? newRequestId();
    if (pending.has(id)) return Promise.reject(new Error(`request ${id} is already in flight`));
    // A later call of a tied exchange goes on its connection or not at all: it is never kept for the next one.
    const tied = callOptions.tie?.connection;
    const at = conn();
    if (tied !== undefined && (!at || at.gen !== tied || at.draining))
      return Promise.reject(new ConnectionLostError(op, id));
    return new Promise<OperationResponse>((resolve, reject) => {
      const onAbort = () => {
        const p = pending.get(id);
        if (!p) return;
        // `cancel` stops it only before it is accepted, and only if it arrives in time (AP-576).
        const live = conn();
        if (p.phase !== 'queued' && live) send(live, { t: 'cancel', id });
        finish(p, () => p.reject(givenUp(p, abortError())));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const etagKey =
        method === 'GET' && !ephemeral && !isSecretOp(op) ? `${op}\n${JSON.stringify(input)}` : undefined;
      const p: Pending = {
        id,
        op,
        input,
        ephemeral,
        policy: retryPolicy(op, method, options.isDestructive),
        phase: 'queued',
        acknowledged: false,
        seen: null,
        progressAt: now(),
        pollDelay: statusPollMs,
        sentOn: 0,
        deadlineAt: now() + (callOptions.deadlineMs ?? deadlineMs),
        deadlineTimer: null,
        pollTimer: null,
        options: callOptions,
        ...(etagKey ? { etagKey } : {}),
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      p.deadlineTimer = setTimeout(() => onDeadline(p), p.deadlineAt - now());
      pending.set(id, p);
      const live = conn();
      if (live && !live.draining) sendRequest(live, p);
      else if (!wanted()) connectNow();
    });
  }

  /**
   * An API call. A file output (`transfer: 'export'`, e.g. the audit CSV) and an export op (`exportOp`, answered as an
   * `ExportFile`, AP-45) are only ever read through an export stream; so are the reads whose answer can outgrow one
   * message (`EXPORT_READ_OPS`: Settings → Skills' library, a skill, a file, a hub search and preview; contracts 2.0
   * CT-1418, app AP-5521), from the start, a refusal answered as the op's own error. Any other exportable answer too
   * large for one message (`too_large`, `details.code: use_export_stream`) is read again through one, transparently
   * (parity G-03).
   */
  async function call(
    ep: AnyEndpoint,
    input: OperationInput,
    callOptions: CallOptions = {},
  ): Promise<OperationResponse> {
    const op = endpointOpName(ep);
    // Excluded ops (such as direct-only Web Push keys) are answered locally without sending over a session.
    if (EXCLUDED_API_OPS.has(op))
      return {
        status: 404,
        body: { error: { code: 'not_available', message: 'This isn’t available through this connection.' } },
        requestId: callOptions.requestId ?? newRequestId(),
      };
    const exportOp = EXPORT_API_OPS.has(op);
    const exportTransfer = ep.contentType !== 'application/json' || EXPORT_TRANSFER_API_OPS.has(op);
    const exportable = ep.method === 'GET' || exportOp;
    const body = input.body === undefined ? {} : { body: toJson(input.body) };
    const wire = { params: toJson(input.params), query: toJson(input.query), ...body };
    if (exportTransfer || exportOp) return exportCall(op, wire, callOptions);
    if (exportable && EXPORT_READ_API_OPS.has(op)) return exportRead(op, wire, callOptions);
    // A read that was too large for one message last time goes straight to the stream: asking it as a request first
    // makes the box build the whole answer just to refuse it.
    const tooLargeKey = exportable ? `${op}\n${JSON.stringify(wire)}` : null;
    if (tooLargeKey !== null && tooLarge.has(tooLargeKey)) {
      tooLarge.delete(tooLargeKey);
      tooLarge.add(tooLargeKey);
      return readTooLarge(op, wire, callOptions);
    }
    const res = await start(op, wire, ep.method, callOptions);
    const code = (res.body as { error?: { code?: string } } | undefined)?.error?.code;
    if (tooLargeKey !== null && res.status === 413 && code === 'use_export_stream') {
      tooLarge.add(tooLargeKey);
      if (tooLarge.size > TOO_LARGE_REMEMBERED) tooLarge.delete(tooLarge.values().next().value as string);
      return readTooLarge(op, wire, callOptions);
    }
    return res;
  }

  /**
   * A read whose answer outgrew one message, through an export stream, within a deadline like the request's (at least
   * `TOO_LARGE_READ_MS`): a stream that never ends (a bulk slot that never frees, an answer that stops coming) would
   * leave the read waiting for ever, and the screen showing what it had before.
   */
  async function readTooLarge(
    op: string,
    input: unknown,
    callOptions: CallOptions,
  ): Promise<OperationResponse> {
    const outer = callOptions.signal;
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (outer?.aborted) stop();
    else outer?.addEventListener('abort', stop, { once: true });
    let late = false;
    const timer = setTimeout(
      () => {
        late = true;
        stop();
      },
      Math.max(callOptions.deadlineMs ?? deadlineMs, TOO_LARGE_READ_MS),
    );
    try {
      return await exportCall(op, input, { ...callOptions, signal: controller.signal });
    } catch (error) {
      if (late) throw new DeadlineExceededError(op, callOptions.requestId ?? newRequestId());
      throw error;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', stop);
    }
  }

  /**
   * An operation's output read through an export stream, answered like a request: JSON parsed, text as text. A file
   * (an export op such as `packs.export`, or any stream that is neither JSON nor text) is answered as an `ExportFile`
   * — its raw bytes checked against `stream_done.sha256` — never decoded as text or rebuilt into a JSON body (AP-45).
   */
  async function exportCall(
    op: string,
    input: unknown,
    callOptions: CallOptions,
  ): Promise<OperationResponse> {
    const exportOp = EXPORT_API_OPS.has(op);
    const exportTransfer = EXPORT_TRANSFER_API_OPS.has(op);
    const wantsDeflate =
      !exportOp &&
      !exportTransfer &&
      !isSecretOp(op) &&
      (conn()?.info.capabilities.includes(CAPABILITIES.wireDeflateRaw) ?? false);
    const stream = await openResource(
      { kind: 'export', op, input, ...(wantsDeflate ? { acceptEncoding: 'deflate-raw' as const } : {}) },
      callOptions.signal ? { signal: callOptions.signal } : {},
    );
    const type = stream.meta.contentType.toLowerCase();
    const json = /[/+]json\b/.test(type);
    const text = !json && type.startsWith('text/') && !exportOp;
    const file = await readExportFile(stream, EXPORT_CALL_MAX_BYTES);
    let rawBytes = file.bytes;
    if (stream.meta.encoding === 'deflate-raw') {
      try {
        rawBytes = inflateRawLimited(file.bytes, EXPORT_CALL_MAX_BYTES);
      } catch (err) {
        if (err instanceof DeflateError)
          throw new StreamError('integrity', 'The download was damaged in transit.');
        throw err;
      }
    }
    if (!json && !text) return { status: 200, body: { ...file, bytes: rawBytes }, requestId: newRequestId() };
    const decoded = new TextDecoder().decode(rawBytes);
    return {
      status: 200,
      body: json ? (decoded ? JSON.parse(decoded) : undefined) : decoded,
      requestId: newRequestId(),
    };
  }

  /**
   * A read through an export stream from the start (`EXPORT_READ_OPS`, AP-5521). The runtime refuses it as it would
   * have answered the request (CT-21): `stream_refused` with the op's words and its reason's code in `details.code`
   * (the application's, such as `skill_hub_unavailable`, else the error's own). That refusal is answered as the op's
   * error, so a caller reads `not_found` or `skill_hub_unavailable` as it would from the request; a stream that broke
   * (lost, damaged, too large, cancelled) throws as it did.
   */
  async function exportRead(
    op: string,
    input: unknown,
    callOptions: CallOptions,
  ): Promise<OperationResponse> {
    try {
      return await readTooLarge(op, input, callOptions);
    } catch (error) {
      const details = (error instanceof StreamError ? error.details : undefined) as
        | Record<string, unknown>
        | undefined;
      const reason = typeof details?.code === 'string' ? details.code : details?.reason;
      if (!(error instanceof StreamError) || typeof reason !== 'string') throw error;
      const requestId = callOptions.requestId ?? newRequestId();
      const known = Object.hasOwn(STATUS_OF, reason);
      const code = known ? reason : (REFUSAL_CODE_OF[reason] ?? 'conflict');
      return errorResponse(requestId, {
        code,
        message: error.message,
        details: { ...details, code: reason },
      });
    }
  }

  function invoke(
    op: string,
    input: unknown,
    callOptions: CallOptions & { mutating?: boolean } = {},
  ): Promise<OperationResponse> {
    // Ephemeral session ops (such as enrollment handshakes) have no receipt and are never resent.
    const ephemeral = EPHEMERAL_SESSION_OPS.has(op);
    return start(op, input, callOptions.mutating === false ? 'GET' : 'POST', callOptions, ephemeral);
  }

  async function status(requestId: string, ep: AnyEndpoint): Promise<CommandStatus> {
    const c = conn();
    if (!c) throw new NotDeliveredError(ep.id, requestId);
    if (pending.has(requestId)) throw new Error(`request ${requestId} is still in flight`);
    return new Promise<CommandStatus>((resolve, reject) => {
      const hooks = statusHooks.get(requestId) ?? new Set<StatusWaiter>();
      statusHooks.set(requestId, hooks);
      const answer = (m: Outcome) => {
        clearTimeout(timer);
        if (mayHaveHappened(m)) resolve({ state: 'unknown', acknowledged: true });
        else if (m.state === 'completed' || m.state === 'rejected')
          resolve({
            state: m.state,
            response: outcomeResponse(requestId, m),
            ...(m.redacted && m.state === 'completed' && { redacted: true as const }),
          });
        else if (m.state === 'not_found') resolve({ state: 'unknown' });
        else resolve({ state: m.state });
      };
      const waiter: StatusWaiter = {
        answer,
        fail: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      // Only this caller's hook: an earlier one timing out never takes a later one with it.
      const timer = setTimeout(() => {
        hooks.delete(waiter);
        if (hooks.size === 0 && statusHooks.get(requestId) === hooks) statusHooks.delete(requestId);
        reject(new DeadlineExceededError(ep.id, requestId));
      }, deadlineMs);
      hooks.add(waiter);
      send(c, { t: 'status', id: requestId });
    });
  }

  return {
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
  };
}
