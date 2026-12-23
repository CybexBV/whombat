/**
 * One session (MA-08; `@whombat/protocol/session`): the CONTROL loop and the streams of one authenticated
 * channel. The channel's remote identity is the endpoint key; everything the session may do follows from it
 * (`trust.identify`), re-checked before every request. Frames are `@whombat/protocol`'s (`[u32 len][u8 type]
 * [u32 stream][payload]` over the Noise byte stream, CT-05); CONTROL payloads are `SessionMessage`s, validated by
 * the protocol's codec on the way in and out. Nothing here trusts the relay: the channel is end to end.
 */
import { bytesToHex, parseTopic } from '@whombat/core';
import {
  SESSION_HELLO_TIMEOUT_MS,
  SESSION_INITIAL_STREAM_CREDIT,
  SESSION_MAX_CONTROL_BYTES,
  SESSION_MAX_DATA_BYTES,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
  SESSION_MAX_INFLIGHT_REQUESTS,
  SESSION_MAX_OPEN_STREAMS,
  SESSION_MAX_SUBSCRIPTIONS,
} from '@whombat/protocol';
import {
  ALL_CAPABILITIES,
  type ApplianceMessage,
  appErrorCode,
  CAPABILITIES,
  type ClientMessage,
  decodeClientMessage,
  encodeSessionMessage,
  MEMBERS_MINOR,
  negotiateCapabilities,
  negotiateVersion,
  OPEN_RELAY_MINOR,
  RETRYABLE_ERROR_CODES,
  SESSION_PROTOCOL,
  type SessionErrorCode,
  VIEWING_MINOR,
  WIRE_EFFICIENCY_MINOR,
} from '@whombat/protocol/session';
import { clientBelowFloor } from '@whombat/release';
import { and, eq, inArray, or } from 'drizzle-orm';
import type { BurrowAccess } from '../../auth/request';
import { eventFor } from '../../automations/older-apps';
import { principals } from '../../db/schema/index';
import { hostsEventFor } from '../../hosts/older-apps';
import { presenceFor } from '../../realtime/presence-tracker';
import type { SessionScope } from '../claim';
import type { SessionTransport } from '../direct/transport';
import { errorAnswer, type RequestAnswer, RequestControl, SESSION_EXPORT_READS } from '../dispatcher';
import type { Frame, FrameCodec, SecureMessageChannel } from '../ports';
import { STREAM_RESET } from '../ports';
import {
  ExportHandoffCache,
  encodeSplicedNotModifiedPayload,
  encodeSplicedResultPayload,
} from '../read-cache';
import {
  type OpenedStream,
  openCollab,
  openConsole,
  openDownload,
  openExport,
  type StreamContext,
} from '../resources';
import type { ManagedRuntime } from '../runtime';
import { isMemberSession, isScreenSession, type SessionPrincipal } from '../trust';
import { compressControlPayload, mayCompressEvent, mayCompressOp } from '../wire-compression';
import { CollabBudget } from './collab-decoder';
import type { SessionWay } from './registry';
import { sessionRoute } from './route-counts';
import { CONNECTION_SEND_BUDGET, SendBudget, SessionStream } from './streams';

export type CloseReason =
  | 'endpoint_revoked'
  | 'authz_changed'
  | 'protocol_error'
  | 'closed'
  | 'shutdown'
  | 'update'
  | 'rekey'
  | 'idle'
  | 'overload'
  // New letters were asked for at the box: every device still setting up starts again, at no cost to its address.
  | 'new_letters';

type Request = Extract<ClientMessage, { t: 'request' }>;
type EventMessage = Extract<ApplianceMessage, { t: 'event' }>;

/**
 * One subscription id of this session (docs/decisions/box-health.md BH-05): every `subscribe` and `unsubscribe` of the
 * id bumps `generation`, so a subscribe whose answer is superseded while it awaits sees it, closes what it registered
 * and sends nothing; `close` is the live registration in the event log, once a subscribe was answered.
 */
interface SubscriptionSlot {
  generation: number;
  close: (() => void) | null;
}

/** The bytes a CONTROL message takes as JSON (what the codec measures against `SESSION_MAX_CONTROL_BYTES`). */
function controlBytes(message: ApplianceMessage): number {
  try {
    return Buffer.byteLength(JSON.stringify(message), 'utf8');
  } catch {
    return 0;
  }
}

export interface SessionConnectionOptions {
  /** How the session reached the box (direct-connection.md DC-10); unset: the relay. */
  transport?: SessionTransport;
  /** Through the box's own address: the visitor's address as the door saw it, which its unenrolled sessions count under. */
  doorPeer?: string;
}

/** Per-stream receive window granted for bulk file uploads (lets uploads pipeline across fsync and DB commits). */
export const UPLOAD_STREAM_WINDOW_BYTES = 2 * 1024 * 1024;
const UPLOAD_CREDIT_BATCH_BYTES = 256 * 1024;

/** Sessions opened so far in this process: each gets its own presence key. */
let presenceSessions = 0;

/** Leading+trailing coalesce window for `home.changed` frames sent to a single session. */
const HOME_CHANGED_COALESCE_MS = 2_000;

interface PendingHomeChanged {
  sub: string;
  topic: string;
  generation: number;
  lastSentAt: number;
  timer: NodeJS.Timeout | null;
  queued: EventMessage | null;
  parts: Set<string>;
  summary: unknown;
  hasSummary: boolean;
  onTooLarge: ((cursor: string) => void) | null;
}

export class SessionConnection {
  principal: SessionPrincipal | null = null;
  /** The session protocol's minor agreed at `hello`, carried on the principal. */
  private minor = 0;
  /** Capabilities negotiated at `hello` (`wire.deflate_raw`, `rpc.etag`, …). */
  private capabilities = new Set<string>();
  /** Per-session handoff buffer for oversized read results so the immediate export stream avoids re-running SQL. */
  private readonly exportHandoff: ExportHandoffCache;
  /** Per-subscription leading+trailing coalescer for `home.changed` frames. */
  private readonly homeCoalesce = new Map<string, PendingHomeChanged>();
  /** Strictly monotonic generation counter across all subscriptions on this connection (survives unsubscribe/resubscribe). */
  private nextSubGeneration = 0;
  private readonly streams = new Map<number, SessionStream>();
  private readonly uploadChunks = new Map<number, NonNullable<OpenedStream['onChunk']>>();
  private readonly budget = new SendBudget();
  /** Partially received collaboration messages, across this session's collab streams (MR-33). */
  private readonly collabBudget = new CollabBudget();
  private readonly inflight = new Map<string, RequestControl>();
  /** This session's own state for session ops: the live claim and screen sign-in begins (CC-07, MR-49). Memory only. */
  readonly scope: SessionScope = (() => {
    const id = ++presenceSessions;
    return { sessionId: `ses_${id}`, claimBegin: null, presenceKey: `session:${id}:` };
  })();
  private readonly subscriptions = new Map<string, SubscriptionSlot>();
  /**
   * Subscriptions this session dropped with `snapshot_required`: the client subscribes them again by itself, which is
   * not the person coming back to a screen (it would hold their pushes while a large view keeps reloading).
   */
  private readonly droppedByUs = new Set<string>();
  private sendChain: Promise<void> = Promise.resolve();
  private closing = false;
  private closed = false;
  /** Unenrolled sessions: the idle and lifetime timers (MR-28). */
  private idleTimer: NodeJS.Timeout | null = null;
  private lifeTimer: NodeJS.Timeout | null = null;
  private readonly frameDecoder: { push(bytes: Uint8Array): Frame[] };
  readonly done: Promise<CloseReason>;
  private finish!: (reason: CloseReason) => void;

  constructor(
    private readonly runtime: ManagedRuntime,
    private readonly channel: SecureMessageChannel,
    private readonly codec: FrameCodec,
    private readonly options: SessionConnectionOptions = {},
  ) {
    this.exportHandoff = new ExportHandoffCache(runtime.services.bus);
    if (options.transport) this.scope.transport = options.transport;
    if (options.doorPeer !== undefined) this.scope.doorPeer = options.doorPeer;
    this.frameDecoder = codec.decoder();
    this.done = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  get peerId(): string {
    return this.channel.remotePeerId;
  }

  /* Sending ------------------------------------------------------------------------------------ */

  private sendFrame(frame: Frame): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.sendChain = this.sendChain
      .then(() => this.channel.send(this.codec.encode(frame)))
      .catch((err) => {
        // A channel at its rekey limit is closed cleanly; the client reconnects with a fresh handshake.
        void this.close(/rekey/i.test(String((err as Error)?.name ?? err)) ? 'rekey' : 'closed');
      });
    return this.sendChain;
  }

  /**
   * Validates (the protocol's codec) and sends one CONTROL message. When `wire.deflate_raw` was negotiated and
   * `op` is in the non-secret compression allowlist, payloads ≥ 512 B (up to 512 KiB uncompressed) are compressed
   * per-frame into `0x06 controlDeflate`. If an answer still exceeds the CONTROL frame limit, its UTF-8 JSON bytes
   * are stashed briefly in `exportHandoff` so the client's immediate export stream avoids re-executing the query.
   */
  send(
    message: ApplianceMessage,
    op?: string,
    handoff?: { key: string; busRev: number },
    outputJson?: string,
  ): Promise<void> {
    const opSpec = op ? this.runtime.dispatcher.allowlist.get(op) : undefined;
    const canDeflate =
      this.capabilities.has(CAPABILITIES.wireDeflateRaw) &&
      message.t === 'result' &&
      !opSpec?.secret &&
      mayCompressOp(op);
    const encodeCeiling = canDeflate ? SESSION_MAX_DECOMPRESSED_CONTROL_BYTES : SESSION_MAX_CONTROL_BYTES;
    let payload: Uint8Array;
    try {
      if (
        message.t === 'result' &&
        message.kind === 'ok' &&
        !message.notModified &&
        outputJson !== undefined
      ) {
        payload = encodeSplicedResultPayload(message.id, outputJson, message.etag, encodeCeiling);
      } else if (
        message.t === 'result' &&
        message.kind === 'ok' &&
        message.notModified === true &&
        message.output === null &&
        typeof message.etag === 'string'
      ) {
        payload = encodeSplicedNotModifiedPayload(message.id, message.etag, encodeCeiling);
      } else {
        payload = encodeSessionMessage(message, encodeCeiling);
      }
    } catch (err) {
      const named = op && this.runtime.dispatcher.allowlist.has(op) ? op : null;
      if (message.t === 'result' || message.t === 'outcome') {
        if (message.t === 'result' && handoff) {
          try {
            const rawJson = new TextEncoder().encode(
              outputJson !== undefined ? outputJson : JSON.stringify(message.output ?? null),
            );
            this.exportHandoff.put(
              handoff.key,
              rawJson,
              handoff.busRev,
              this.runtime.services.clock().getTime(),
            );
          } catch {
            // Best-effort handoff; export stream falls back to running the handler normally.
          }
        }
        // Expected for a large read (a burrow's packs, a long activity list): the client reads it again through an
        // export stream, so this is a warning, not an error.
        this.runtime.services.log.warn(
          { err: String(err), t: message.t, op: named },
          'answer too large for a session message; the client reads it through an export stream',
        );
        return this.send(
          this.errorMessage(message.id, {
            code: 'too_large',
            message: 'The answer is larger than a session message; open an export stream for it.',
            details: { code: 'use_export_stream' },
          }),
        );
      }
      this.runtime.services.log.error(
        {
          err: String(err),
          t: message.t,
          op: named,
          ...(message.t === 'event' ? { type: message.event.type } : {}),
          bytes: controlBytes(message),
        },
        'session message did not encode',
      );
      return Promise.resolve();
    }
    if (canDeflate) {
      const compressed = compressControlPayload(payload);
      if (compressed) return this.sendFrame({ type: 'controlDeflate', streamId: 0, payload: compressed });
      if (payload.length > SESSION_MAX_CONTROL_BYTES) {
        if (message.t === 'result' && handoff) {
          try {
            const rawJson = new TextEncoder().encode(
              outputJson !== undefined ? outputJson : JSON.stringify(message.output ?? null),
            );
            this.exportHandoff.put(
              handoff.key,
              rawJson,
              handoff.busRev,
              this.runtime.services.clock().getTime(),
            );
          } catch {
            // ignore
          }
        }
        return this.send(
          this.errorMessage(message.id, {
            code: 'too_large',
            message: 'The answer is larger than a session message; open an export stream for it.',
            details: { code: 'use_export_stream' },
          }),
        );
      }
    }
    return this.sendFrame({ type: 'control', streamId: 0, payload });
  }

  /**
   * Sends one event of a subscription. True when it went out (or an ephemeral one was dropped). False when a
   * lasting event doesn't encode so the caller drops the subscription with `snapshot_required` at its cursor.
   */
  private sendEvent(message: EventMessage): boolean {
    const canDeflate =
      this.capabilities.has(CAPABILITIES.wireDeflateRaw) && mayCompressEvent(message.event.type);
    const encodeCeiling = canDeflate ? SESSION_MAX_DECOMPRESSED_CONTROL_BYTES : SESSION_MAX_CONTROL_BYTES;
    let payload: Uint8Array;
    try {
      payload = encodeSessionMessage(message, encodeCeiling);
    } catch (err) {
      const bytes = controlBytes(message);
      const tooLarge = bytes > encodeCeiling;
      const about = { type: message.event.type, topic: message.topic, bytes };
      const log = this.runtime.services.log;
      if (message.ephemeral) {
        if (tooLarge) log.warn(about, 'ephemeral session event too large for a session message; dropped');
        else log.error({ ...about, err: String(err) }, 'session message did not encode');
        return true;
      }
      if (tooLarge)
        log.warn(about, 'session event too large for a session message; the client reloads that view');
      else
        log.error(
          { ...about, err: String(err) },
          'session event did not encode; the client reloads that view',
        );
      return false;
    }
    if (canDeflate) {
      const compressed = compressControlPayload(payload);
      if (compressed) {
        void this.sendFrame({ type: 'controlDeflate', streamId: 0, payload: compressed });
        return true;
      }
      if (payload.length > SESSION_MAX_CONTROL_BYTES) {
        if (message.ephemeral) return true;
        return false;
      }
    }
    void this.sendFrame({ type: 'control', streamId: 0, payload });
    return true;
  }

  /**
   * Leading+trailing 2 s coalescing for consecutive `home.changed` frames on a subscription.
   * Any non-`home.changed` lasting event or `subscribed` ack flushes pending frames synchronously first so
   * subscription cursors remain strictly monotonic and no durable update can be skipped on reconnect.
   */
  private sendOrCoalesceHomeChanged(
    message: EventMessage,
    generation: number,
    onTooLarge: (cursor: string) => void,
  ): boolean {
    // If another topic on this same subscription has a pending batch, flush it first so interleaved topics
    // can never emit a later topic's cursor ahead of an earlier topic's merged parts.
    for (const other of this.homeCoalesce.values()) {
      if (other.sub === message.sub && other.topic !== message.topic && other.queued) {
        if (!this.flushHomeCoalesce(message.sub)) return false;
        const slot = this.subscriptions.get(message.sub);
        if (this.closed || !slot || slot.generation !== generation) return true;
        break;
      }
    }
    const subKey = `${message.sub}|${message.topic}`;
    const now = this.runtime.services.clock().getTime();
    let state = this.homeCoalesce.get(subKey);
    if (!state || state.generation !== generation) {
      if (state?.timer) clearTimeout(state.timer);
      state = {
        sub: message.sub,
        topic: message.topic,
        generation,
        lastSentAt: 0,
        timer: null,
        queued: null,
        parts: new Set(),
        summary: undefined,
        hasSummary: false,
        onTooLarge,
      };
      this.homeCoalesce.set(subKey, state);
    }
    state.onTooLarge = onTooLarge;
    const elapsed = now - state.lastSentAt;
    if (!state.timer && elapsed >= HOME_CHANGED_COALESCE_MS) {
      state.lastSentAt = now;
      return this.sendEvent(message);
    }
    const incoming = message.event as { parts?: readonly string[]; summary?: unknown };
    for (const p of incoming.parts ?? []) state.parts.add(p);
    if ('summary' in incoming && incoming.summary !== undefined) {
      state.summary = incoming.summary;
      state.hasSummary = true;
    } else {
      // A newer frame without summary supersedes any earlier summary so the client invalidates instead of applying stale counts.
      state.summary = undefined;
      state.hasSummary = false;
    }
    state.queued = message;
    if (!state.timer) {
      const delay = Math.max(10, HOME_CHANGED_COALESCE_MS - elapsed);
      const captured = state;
      state.timer = setTimeout(() => {
        captured.timer = null;
        this.flushHomeCoalesce(captured.sub, cursorSeqOf(captured.queued));
      }, delay);
      state.timer.unref?.();
    }
    return true;
  }

  private emitQueuedHomeChanged(state: PendingHomeChanged): boolean {
    const queued = state.queued;
    state.queued = null;
    const mergedParts = [...state.parts];
    state.parts.clear();
    const summary = state.summary;
    const hasSummary = state.hasSummary;
    state.summary = undefined;
    state.hasSummary = false;
    const onTooLarge = state.onTooLarge;
    if (!queued || this.closed) return true;
    const slot = this.subscriptions.get(state.sub);
    if (!slot || slot.generation !== state.generation) return true;
    state.lastSentAt = this.runtime.services.clock().getTime();
    const merged: EventMessage = {
      ...queued,
      event: {
        ...queued.event,
        parts: mergedParts.length ? mergedParts : ['needsYou'],
        ...(hasSummary && this.minor >= WIRE_EFFICIENCY_MINOR ? { summary } : {}),
      } as EventMessage['event'],
    };
    const sent = this.sendEvent(merged);
    if (!sent && !merged.ephemeral && merged.cursor) onTooLarge?.(merged.cursor);
    return sent;
  }

  /** Flushes queued `home.changed` frames for `sub` in cursor order (optionally up through `maxSeq`). */
  private flushHomeCoalesce(sub: string, maxSeq?: number): boolean {
    const pending: { seq: number; state: PendingHomeChanged }[] = [];
    for (const state of this.homeCoalesce.values()) {
      if (state.sub !== sub || !state.queued) continue;
      const seq = cursorSeqOf(state.queued);
      if (maxSeq !== undefined && seq > maxSeq) continue;
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      pending.push({ seq, state });
    }
    pending.sort((a, b) => a.seq - b.seq);
    for (const { state } of pending) {
      if (!this.emitQueuedHomeChanged(state)) return false;
    }
    return true;
  }

  private clearHomeCoalesce(sub?: string, generation?: number): void {
    for (const [key, state] of this.homeCoalesce) {
      if (sub !== undefined && state.sub !== sub) continue;
      if (generation !== undefined && state.generation !== generation) continue;
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.queued = null;
      state.parts.clear();
      state.summary = undefined;
      state.hasSummary = false;
      state.onTooLarge = null;
      this.homeCoalesce.delete(key);
    }
  }

  private errorMessage(
    id: string | undefined,
    e: { code: string; message: string; details?: unknown; fields?: Record<string, string[]> },
    stream?: number,
  ): ApplianceMessage {
    const code = e.code as SessionErrorCode;
    return {
      t: 'error',
      ...(id ? { id } : {}),
      ...(stream !== undefined ? { stream } : {}),
      code,
      message: e.message.slice(0, 1000),
      retryable: RETRYABLE_ERROR_CODES.has(code),
      ...(e.fields ? { fields: e.fields } : {}),
      ...(e.details !== undefined ? { details: e.details as never } : {}),
    } as ApplianceMessage;
  }

  /* Lifecycle ---------------------------------------------------------------------------------- */

  /** Runs the session until it closes. Resolves with why it closed. */
  async run(): Promise<CloseReason> {
    const helloTimer = setTimeout(() => void this.close('protocol_error'), SESSION_HELLO_TIMEOUT_MS);
    helloTimer.unref?.();
    try {
      for (;;) {
        const bytes = await this.channel.receive().catch(() => null);
        if (bytes === null || this.closed) break;
        let frames: Frame[];
        try {
          frames = this.frameDecoder.push(bytes);
        } catch {
          // Any framing error closes the session (CT-05).
          await this.close('protocol_error');
          break;
        }
        for (const frame of frames) {
          if (this.closed) break;
          if (frame.type === 'controlDeflate') {
            // Clients only send uncompressed CONTROL frames; reject unexpected compressed client frames cleanly.
            await this.send(
              this.errorMessage(undefined, {
                code: 'invalid_message',
                message: 'unexpected compressed control frame',
              }),
            );
            await this.close('protocol_error');
            break;
          }
          if (frame.type !== 'control') {
            this.onStreamFrame(frame);
            continue;
          }
          const decoded = decodeClientMessage(frame.payload);
          if (!decoded.ok) {
            if (decoded.kind === 'unknown_type') continue; // a newer minor: skip
            await this.send(
              this.errorMessage(undefined, { code: 'invalid_message', message: decoded.error }),
            );
            await this.close('protocol_error');
            break;
          }
          if (!this.principal) {
            clearTimeout(helloTimer);
            if (!(await this.handshake(decoded.message))) break;
            continue;
          }
          this.onControl(decoded.message);
        }
      }
    } catch (err) {
      this.runtime.services.log.warn({ err: String(err) }, 'session failed');
    } finally {
      clearTimeout(helloTimer);
      await this.close('closed');
    }
    return this.done;
  }

  private async handshake(msg: ClientMessage): Promise<boolean> {
    if (msg.t !== 'hello') {
      await this.send(
        this.errorMessage(undefined, { code: 'protocol_error', message: 'The first message must be hello.' }),
      );
      await this.close('protocol_error');
      return false;
    }
    const version = negotiateVersion(msg.versions);
    if (!version) {
      this.runtime.counters.bump('sessionsRefusedVersion');
      await this.send(
        this.errorMessage(undefined, {
          code: 'unsupported_version',
          message: 'No common session protocol version.',
          details: {
            supported: { min: SESSION_PROTOCOL.major, max: SESSION_PROTOCOL.major },
            appliance: SESSION_PROTOCOL,
          },
        }),
      );
      await this.close('protocol_error');
      return false;
    }
    // The running release's client security floor (CT-53), on both channels: below it, refuse and close.
    const minBuild = clientBelowFloor(this.runtime.trust.clientFloor, msg.client);
    if (minBuild !== null) {
      this.runtime.counters.bump('sessionsRefusedVersion');
      await this.send(
        this.errorMessage(undefined, {
          code: 'unsupported_version',
          message: 'This app is too old for this appliance. Update it to connect.',
          details: {
            supported: { min: SESSION_PROTOCOL.major, max: SESSION_PROTOCOL.major },
            appliance: SESSION_PROTOCOL,
            code: 'client_below_security_floor',
            floor: { platform: msg.client.platform, minBuild },
          },
        }),
      );
      await this.close('protocol_error');
      return false;
    }
    const identity = await this.runtime.trust.identify(
      this.channel.remotePeerId,
      bytesToHex(this.channel.remotePublicKey),
      msg.client,
    );
    if (identity.revoked) {
      await this.send(
        this.errorMessage(undefined, {
          code: 'revoked',
          message: 'This device was removed from the appliance.',
        }),
      );
      await this.close('endpoint_revoked');
      return false;
    }
    if (await this.refuseOlderMember(identity, version.minor)) return false;
    // Capacity per class (MR-28): unenrolled keys never take the enrolled endpoints' places, those that came directly
    // never take the relay's (DC-06), and those at the box's own address never take the local network's.
    if (
      !this.runtime.sessions.attach(
        this,
        identity.endpoint !== null,
        this.way(identity.endpoint === null ? msg.claimLink : undefined),
        isScreenSession(identity) ? (identity.endpoint?.id ?? null) : null,
      )
    ) {
      await this.send(
        this.errorMessage(undefined, {
          code: 'too_many',
          message: identity.endpoint
            ? 'The appliance has too many sessions open. Try again in a moment.'
            : 'The appliance is busy with other devices that are enrolling. Try again in a minute.',
        }),
      );
      await this.close('overload');
      return false;
    }
    this.minor = version.minor;
    this.principal = { ...identity, protocolMinor: version.minor };
    this.runtime.counters.bump('sessionsOpened');
    const route = sessionRoute(this.scope.transport);
    this.runtime.routeCounts.opened(
      route,
      msg.client,
      identity.endpoint !== null && identity.endpoint !== undefined,
    );
    // Which device opened a session, with which app build and which way: the box's own log of who was here when.
    if (identity.endpoint)
      this.runtime.services.log.info(
        {
          endpointId: identity.endpoint.id,
          build: msg.client.build,
          via: this.scope.transport?.via ?? null,
          way: route,
        },
        'session opened',
      );
    if (!identity.endpoint) {
      this.touchUnenrolled();
      this.lifeTimer = setTimeout(
        () => this.runTask(this.closeIdle()),
        this.runtime.sessions.limits.unenrolledMaxMs,
      );
      this.lifeTimer.unref?.();
    }
    const summary = identity.account
      ? await this.runtime.trust.principalSummary(identity.account, version.minor)
      : null;
    const offeredCaps =
      version.minor >= WIRE_EFFICIENCY_MINOR
        ? ALL_CAPABILITIES
        : ALL_CAPABILITIES.filter(
            (cap) => cap !== CAPABILITIES.wireDeflateRaw && cap !== CAPABILITIES.rpcEtag,
          );
    const agreedCaps = negotiateCapabilities(offeredCaps, msg.capabilities);
    this.capabilities = new Set(agreedCaps);
    const openRelay = version.minor >= OPEN_RELAY_MINOR ? this.runtime.openRelay() : null;
    await this.send({
      t: 'welcome',
      version,
      capabilities: agreedCaps,
      appliance: this.runtime.trust.appliancePeerId,
      channel: identity.endpoint ? 'app' : 'enroll',
      principal: summary,
      endpointId: identity.endpoint?.id ?? null,
      authzGeneration: identity.authzGeneration,
      // A cache fetched under another generation, or as another account (CT-47; generations are unique across
      // accounts anyway, MR-36), must be cleared before use.
      clearCache:
        (msg.cachedAuthzGeneration !== undefined && msg.cachedAuthzGeneration !== identity.authzGeneration) ||
        (msg.cachedAccountId !== undefined && msg.cachedAccountId !== (identity.account?.id ?? null)),
      limits: {
        maxControlBytes: SESSION_MAX_CONTROL_BYTES,
        maxDataBytes: SESSION_MAX_DATA_BYTES,
        maxOpenStreams: SESSION_MAX_OPEN_STREAMS,
        maxInflightRequests: SESSION_MAX_INFLIGHT_REQUESTS,
        initialStreamCredit: SESSION_INITIAL_STREAM_CREDIT,
        connectionSendBudget: CONNECTION_SEND_BUDGET,
      },
      serverTime: this.runtime.services.clock().toISOString(),
      // How to reach the box without the relay (HE-50, DC-12): for enrolled devices only.
      direct: identity.endpoint ? (this.runtime.direct?.addresses() ?? null) : null,
      // Which edition this box is (CT-1300, HE-S205): every channel, so a page knows before it enrols.
      edition: this.runtime.edition,
      // Where the apps reach this box by its PeerId next time, while it takes open streams (it vouches for it here).
      ...(openRelay ? { openRelay } : {}),
    });
    return true;
  }

  /**
   * How this session came in, for the class it counts in. At the box's own address a visitor that isn't enrolled may
   * show the claim link from the box's screen in its hello: while nobody claimed the box, a right one gets a place kept
   * for such visitors. A wrong one is a try of the visitor's address at the link, as it is when a claim starts.
   */
  private way(claimLink: string | undefined): SessionWay {
    const transport = this.scope.transport;
    if (transport?.via !== 'direct') return { via: 'relay' };
    if (transport.network !== 'door') return { via: 'local' };
    const trust = this.runtime.trust;
    const peer = this.options.doorPeer ?? '';
    const shown =
      claimLink !== undefined && trust.ceremony.claimed === false
        ? (trust.ownAddress?.claimLink.check(claimLink, peer) ?? false)
        : false;
    return { via: 'door', peer, claimLink: shown };
  }

  /**
   * A member's device on an app from before members: it knows no channel and no member session, so it is told to update,
   * in the words an older app reads as just that, and closed. Checked at the hello and again when a session that came in
   * unenrolled becomes a member's (it joined by an invitation on this very connection).
   */
  private async refuseOlderMember(identity: SessionPrincipal, minor: number): Promise<boolean> {
    if (!isMemberSession(identity) || minor >= MEMBERS_MINOR) return false;
    await this.send(
      this.errorMessage(undefined, {
        code: 'unsupported_version',
        message: 'Update the Whombat app to use this Whombat.',
        details: {
          supported: { min: SESSION_PROTOCOL.major, max: SESSION_PROTOCOL.major },
          appliance: SESSION_PROTOCOL,
          code: 'client_below_security_floor',
        },
      }),
    ).catch(() => {});
    await this.close('protocol_error');
    return true;
  }

  /** An unenrolled session's request: it stays open another `UNENROLLED_IDLE_MS`. */
  private touchUnenrolled(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => this.runTask(this.closeIdle()),
      this.runtime.sessions.limits.unenrolledIdleMs,
    );
    this.idleTimer.unref?.();
  }

  private clearUnenrolledTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.lifeTimer) clearTimeout(this.lifeTimer);
    this.idleTimer = null;
    this.lifeTimer = null;
  }

  /** An unenrolled session that didn't enroll in time closes (its place is for the next device). */
  private async closeIdle(): Promise<void> {
    if (this.closed || !this.principal || this.principal.endpoint) return;
    // Enrolled by its last request (or approved on another device) but quiet since: promote, don't close. A device
    // that became a screen reconnects to be one (`enroll.display.status` says so).
    const again = await this.runtime.trust.identify(this.principal.peerId, this.principal.publicKey);
    if (again.endpoint && !again.revoked && !isScreenSession(again)) {
      if (await this.refuseOlderMember(again, this.minor)) return;
      this.principal = { ...again, protocolMinor: this.minor };
      this.clearUnenrolledTimers();
      this.runtime.sessions.promote(this);
      return;
    }
    if (this.closed) return;
    await this.send(
      this.errorMessage(undefined, {
        code: 'unavailable',
        message: 'Closed after a while without enrolling this device. Reconnect to continue.',
      }),
    ).catch(() => {});
    await this.close('idle');
  }

  /**
   * Closes the session. Revocation first tells the client to clear what it cached (`revoked` for this endpoint,
   * `authz_changed` for the account's other sessions); shutdown and updates say `goaway`.
   */
  async close(reason: CloseReason, generation?: number): Promise<void> {
    if (this.closed || this.closing) return;
    this.closing = true;
    // A command of this very session may have changed its account's authorization (revoking another of its devices):
    // its answer goes out first, then the notice (bounded wait; the result is also in its receipt).
    if (reason === 'authz_changed') {
      const until = Date.now() + 2_000;
      while (this.inflight.size > 0 && Date.now() < until && !this.closed)
        await new Promise((resolve) => setTimeout(resolve, 10));
      if (this.closed) return;
    }
    const gen = generation ?? this.principal?.authzGeneration ?? 0;
    const sendDeadline = Date.now() + 2_000;
    let sendTimedOut = false;
    let terminal: Promise<void> | null = null;
    if (reason === 'endpoint_revoked')
      terminal = this.send({ t: 'revoked', scope: 'endpoint', authzGeneration: gen, clearCache: true }).catch(
        () => {},
      );
    else if (reason === 'authz_changed')
      terminal = this.send({ t: 'authz_changed', authzGeneration: gen, clearCache: true }).catch(() => {});
    else if (reason === 'shutdown' || reason === 'update' || reason === 'rekey')
      terminal = this.send({ t: 'goaway', reason, retryAfterMs: reason === 'rekey' ? 0 : 5_000 }).catch(
        () => {},
      );
    if (terminal) {
      sendTimedOut = !(await settledWithin(terminal, Math.max(0, sendDeadline - Date.now())));
    }
    this.closed = true;
    this.scope.claimBegin = null;
    this.scope.claimProof = null;
    this.scope.localStart = null;
    this.scope.passkeyBegin = null;
    this.scope.passkeyConfirmBegin = null;
    this.scope.passkeyConfirmed = null;
    this.scope.screenBegin = null;
    this.scope.remoteHelpBegin = null;
    this.clearUnenrolledTimers();
    for (const control of this.inflight.values()) control.cancelled = true;
    for (const slot of this.subscriptions.values()) {
      slot.generation += 1;
      slot.close?.();
    }
    this.subscriptions.clear();
    this.clearHomeCoalesce();
    this.exportHandoff.close();
    for (const stream of this.streams.values()) stream.abort();
    this.streams.clear();
    this.budget.wakeAll();
    this.runtime.sessions.detach(this);
    this.scope.closed = true;
    if (this.scope.presenceKey) presenceFor(this.runtime.services).disconnectAll(this.scope.presenceKey);
    if (!sendTimedOut) {
      sendTimedOut = !(await settledWithin(
        this.sendChain.catch(() => {}),
        Math.max(0, sendDeadline - Date.now()),
      ));
    }
    if (sendTimedOut) {
      this.channel.abort();
    } else {
      await this.channel.close().catch(() => this.channel.abort());
    }
    this.finish(reason);
  }

  /* CONTROL ------------------------------------------------------------------------------------ */

  /** A failed asynchronous session task ends this connection; durable commands recover through their receipts. */
  private runTask(task: Promise<void>): void {
    void task.catch(async (err) => {
      this.runtime.services.log.warn({ err: String(err) }, 'session task failed');
      await this.close('closed');
    });
  }

  private onControl(msg: ClientMessage): void {
    if (this.closed || this.closing) return;
    switch (msg.t) {
      case 'hello':
        void this.send(
          this.errorMessage(undefined, { code: 'protocol_error', message: 'hello was already sent.' }),
        );
        return;
      case 'ping':
        void this.send({ t: 'pong', n: msg.n });
        return;
      case 'pong':
        return;
      case 'request':
        this.runTask(this.onRequest(msg));
        return;
      case 'cancel': {
        // Effective only before the command is accepted (MR-06); after that the work continues.
        const control = this.inflight.get(msg.id);
        if (control) control.cancelled = true;
        return;
      }
      case 'status':
        this.runTask(this.onStatus(msg.id));
        return;
      case 'subscribe':
        this.runTask(this.onSubscribe(msg));
        return;
      case 'unsubscribe':
        this.dropSubscription(msg.sub);
        return;
      case 'open':
        this.runTask(this.onOpen(msg));
        return;
      case 'chunk': {
        const onChunk = this.uploadChunks.get(msg.stream);
        if (onChunk) onChunk(msg);
        else void this.sendFrame({ type: 'reset', streamId: msg.stream, code: STREAM_RESET.protocolError });
        return;
      }
    }
  }

  /** Re-checks the principal before a request, optionally joining the burrow lookup into one SQL round-trip. */
  private async refreshPrincipal(
    burrowSlug?: string,
  ): Promise<{ principal: SessionPrincipal; access?: BurrowAccess } | null> {
    const current = this.principal as SessionPrincipal;
    if (!current.endpoint) {
      const again = await this.runtime.trust.identify(current.peerId, current.publicKey);
      if (again.revoked) {
        await this.close('endpoint_revoked');
        return null;
      }
      if (again.endpoint && !isScreenSession(again)) {
        // Enrolled on this session (claim, invite, recovery) or by an approval: now an enrolled session.
        if (await this.refuseOlderMember(again, this.minor)) return null;
        this.principal = { ...again, protocolMinor: this.minor };
        this.clearUnenrolledTimers();
        this.runtime.sessions.promote(this);
      } else {
        // A device the person just made a screen stays on the enrolment channel until it reconnects.
        this.touchUnenrolled();
      }
      return { principal: this.principal as SessionPrincipal };
    }
    const check = burrowSlug
      ? await this.runtime.trust.recheckWithBurrow(current, burrowSlug)
      : await this.runtime.trust.recheck(current);
    if (!check.ok) {
      await this.close(check.reason === 'revoked' ? 'endpoint_revoked' : 'authz_changed', check.generation);
      return null;
    }
    // A member's access as it is now: the owner may have changed it since the last request.
    if (check.member && this.principal) this.principal = { ...this.principal, member: check.member };
    const access = 'access' in check ? (check.access as BurrowAccess | undefined) : undefined;
    return { principal: this.principal as SessionPrincipal, ...(access ? { access } : {}) };
  }

  private async onRequest(msg: Request): Promise<void> {
    if (this.inflight.has(msg.id)) {
      await this.send(
        this.errorMessage(msg.id, {
          code: 'protocol_error',
          message: 'That request id is already running on this session.',
        }),
      );
      return;
    }
    if (this.inflight.size >= SESSION_MAX_INFLIGHT_REQUESTS) {
      await this.send(this.errorMessage(msg.id, { code: 'too_many', message: 'Too many requests at once.' }));
      return;
    }
    const control = new RequestControl(
      new Date(this.runtime.services.clock().getTime() + msg.deadlineMs),
      this.scope,
    );
    control.supportsEtag = this.capabilities.has(CAPABILITIES.rpcEtag);
    control.rawJsonResult = true;
    this.inflight.set(msg.id, control);
    let answer: RequestAnswer | null = null;
    let principal: SessionPrincipal | null = null;
    try {
      const rawParams =
        msg.input && typeof msg.input === 'object' && !Array.isArray(msg.input)
          ? (msg.input as { params?: { burrow?: unknown } }).params
          : undefined;
      const burrowSlug = typeof rawParams?.burrow === 'string' ? rawParams.burrow : undefined;
      const checked = await this.refreshPrincipal(burrowSlug);
      if (!checked || this.closed) return;
      principal = checked.principal;
      if (checked.access) control.precheckedAccess = checked.access;
      const busRev = this.runtime.services.bus.globalRevision();
      await this.runtime.dispatcher.handle(
        principal,
        { id: msg.id, op: msg.op, input: msg.input, ...(msg.etag ? { etag: msg.etag } : {}) },
        {
          accepted: (at) => void this.send({ t: 'accepted', id: msg.id, at: at.toISOString() }),
          result: (a) => {
            answer = a;
          },
        },
        control,
      );
      if (answer) {
        const a = answer as RequestAnswer;
        // Diagnostics: codes and allowlisted op names only.
        if (a.type === 'error')
          this.runtime.counters.error(
            a.code,
            appErrorCode(a.details),
            this.runtime.dispatcher.allowlist.has(msg.op) ? msg.op : null,
          );
        const opSpec = this.runtime.dispatcher.allowlist.get(msg.op);
        const handoff =
          opSpec &&
          !opSpec.mutating &&
          !opSpec.secret &&
          !msg.op.startsWith('finance.') &&
          !isMemberSession(principal)
            ? {
                key: ExportHandoffCache.key(msg.op, msg.input, principal.authzGeneration, this.minor),
                busRev,
              }
            : undefined;
        // The id is free again before the answer leaves (a client may reuse it right after the result).
        this.inflight.delete(msg.id);
        await this.answer(msg.id, a, msg.op, handoff);
        return;
      }
    } finally {
      this.inflight.delete(msg.id);
    }
  }

  private async answer(
    id: string,
    answer: RequestAnswer,
    op?: string,
    handoff?: { key: string; busRev: number },
  ): Promise<void> {
    if (answer.type === 'redacted') {
      // Committed, its result not kept: done, the client refetches its state.
      await this.send({ t: 'outcome', id, state: 'completed', redacted: true });
      return;
    }
    if (answer.type === 'error') {
      await this.send(this.errorMessage(id, answer));
      return;
    }
    await this.send(
      {
        t: 'result',
        id,
        kind: answer.kind,
        output: (answer.output ?? null) as never,
        ...(answer.etag ? { etag: answer.etag } : {}),
        ...(answer.notModified ? { notModified: true as const } : {}),
      },
      op,
      handoff,
      answer.kind === 'ok' && !answer.notModified ? answer.outputJson : undefined,
    );
  }

  private async onStatus(id: string): Promise<void> {
    const checked = await this.refreshPrincipal();
    if (!checked) return;
    const principal = checked.principal;
    const status = await this.runtime.dispatcher.status(principal, id);
    const outcome = status.outcome;
    await this.send({
      t: 'outcome',
      id,
      state: status.state,
      ...(status.digest ? { digest: status.digest } : {}),
      ...(outcome?.kind === 'result' && status.state === 'completed'
        ? outcome.redacted
          ? // A secret op: known to be done, its result not kept (CT-44).
            { redacted: true }
          : { result: { kind: outcome.resultKind, output: (outcome.output ?? null) as never } }
        : {}),
      ...(outcome?.kind === 'error' && status.state === 'rejected'
        ? { error: { code: outcome.code as SessionErrorCode, message: outcome.message.slice(0, 1000) } }
        : {}),
    });
  }

  /**
   * Ends a subscription id now (`unsubscribe`, BH-05): its registration closes — events already queued for it in the
   * event log aren't sent (`deliver` checks `closed`) — and a subscribe of it still being answered is superseded.
   */
  private dropSubscription(sub: string): void {
    this.droppedByUs.delete(sub);
    this.clearHomeCoalesce(sub);
    const slot = this.subscriptions.get(sub);
    if (!slot) return;
    slot.generation = ++this.nextSubGeneration;
    slot.close?.();
    slot.close = null;
    this.subscriptions.delete(sub);
  }

  /**
   * `subscribe` (MR-07). Subscribes of one id are answered in order (BH-05): the newest one wins — one superseded by a
   * later subscribe or an `unsubscribe` of the id while it awaits closes what it registered and sends nothing — while
   * different ids go on concurrently. A lasting event that doesn't fit in a session message drops the subscription with
   * `snapshot_required{overflow}` at that event's cursor (BH-03): the client refetches the topics' snapshots and
   * subscribes again `after` it.
   */
  private async onSubscribe(msg: Extract<ClientMessage, { t: 'subscribe' }>): Promise<void> {
    let slot = this.subscriptions.get(msg.sub);
    if (!slot) {
      slot = { generation: 0, close: null };
      this.subscriptions.set(msg.sub, slot);
    }
    const mine = slot;
    const generation = ++this.nextSubGeneration;
    mine.generation = generation;
    const againAfterDrop = this.droppedByUs.delete(msg.sub);
    const current = () =>
      !this.closed && this.subscriptions.get(msg.sub) === mine && mine.generation === generation;
    /** A slot this subscribe made and never answered: gone again when it ends without registering. */
    const forget = () => {
      if (current() && !mine.close) this.subscriptions.delete(msg.sub);
    };
    const checked = await this.refreshPrincipal();
    if (!checked || !current()) return;
    const principal = checked.principal;
    if (isScreenSession(principal)) {
      // A screen asks for its own state (`screen.state`); the person's topics are not for it.
      forget();
      await this.send(
        this.errorMessage(undefined, {
          code: 'forbidden',
          message: 'A screen asks for its state; it follows nothing.',
          details: { sub: msg.sub },
        }),
      );
      return;
    }
    if (!principal.account) {
      forget();
      await this.send(
        this.errorMessage(undefined, { code: 'enrollment_required', message: 'Enroll this device first.' }),
      );
      return;
    }
    const others = [...this.subscriptions.entries()].filter(([id, s]) => id !== msg.sub && s.close).length;
    if (others >= SESSION_MAX_SUBSCRIPTIONS && !mine.close) {
      forget();
      await this.send(
        this.errorMessage(undefined, {
          code: 'too_many',
          message: 'Too many subscriptions.',
          details: { sub: msg.sub },
        }),
      );
      return;
    }
    this.clearHomeCoalesce(msg.sub);
    mine.close?.();
    mine.close = null;
    /**
     * `dropped`: the cursor of a lasting event that didn't fit (BH-03) — nothing more is sent for this registration;
     * `registered`: its close, once the subscribe was answered.
     */
    const reg: { dropped: string | null; registered: (() => void) | null } = {
      dropped: null,
      registered: null,
    };
    const tooLarge = (cursor: string) => {
      reg.dropped = cursor;
      this.clearHomeCoalesce(msg.sub, generation);
      // Answered already: the registration closes now and the client is told. Still replaying: once it returns.
      if (!reg.registered) return;
      reg.registered();
      mine.close = null;
      this.subscriptions.delete(msg.sub);
      void this.send(this.snapshotRequired(msg.sub, 'overflow', cursor));
    };
    const result = await this.runtime.events.subscribe(
      {
        accountId: principal.account.id,
        generation: principal.authzGeneration,
        protocolMinor: this.minor,
        ...(this.scope.sessionId ? { sessionId: this.scope.sessionId } : {}),
        send: (e) => {
          if (reg.dropped !== null || !current()) return;
          if (e.ephemeral || e.cursor === null) {
            this.sendEvent({
              t: 'event',
              ephemeral: true,
              sub: e.subscription,
              topic: e.topic,
              event: hostsEventFor(eventFor(e.event, this.minor), this.minor),
            });
            return;
          }
          let shaped = hostsEventFor(eventFor(e.event, this.minor), this.minor);
          if (shaped.type === 'home.changed' && this.minor < WIRE_EFFICIENCY_MINOR && 'summary' in shaped) {
            const { summary: _s, ...legacyHome } = shaped as { summary?: unknown } & typeof shaped;
            shaped = legacyHome;
          }
          const msgOut: EventMessage = {
            t: 'event',
            ephemeral: false,
            sub: e.subscription,
            cursor: e.cursor,
            topic: e.topic,
            event: shaped,
          };
          if (shaped.type === 'home.changed') {
            const sent = this.sendOrCoalesceHomeChanged(msgOut, generation, tooLarge);
            if (!sent) tooLarge(e.cursor);
            return;
          }
          // Flush any pending coalesced home.changed first so cursors stay strictly monotonic.
          this.flushHomeCoalesce(e.subscription);
          if (reg.dropped !== null || !current()) return;
          const sent = this.sendEvent(msgOut);
          if (!sent) tooLarge(e.cursor);
        },
        overflow: (sub, cursor) => {
          if (reg.dropped !== null || !current()) return;
          this.clearHomeCoalesce(sub, generation);
          mine.close = null;
          this.subscriptions.delete(sub);
          void this.send(this.snapshotRequired(sub, 'overflow', cursor));
        },
      },
      { id: msg.sub, topics: msg.topics, after: msg.after ?? null },
    );
    if (!current()) {
      this.clearHomeCoalesce(msg.sub, generation);
      result.close();
      return;
    }
    // Flush any replay home.changed before acknowledging `subscribed{cursor}` so no replay frame waits behind a timer.
    this.flushHomeCoalesce(msg.sub);
    if (result.snapshotRequired || reg.dropped !== null) {
      result.close();
      this.subscriptions.delete(msg.sub);
      // An expired cursor (rows swept while it replayed) needs the head; an event too large, its own cursor.
      await this.send(
        result.snapshotRequired
          ? this.snapshotRequired(msg.sub, result.snapshotRequired, result.cursor)
          : this.snapshotRequired(msg.sub, 'overflow', reg.dropped as string),
      );
      return;
    }
    reg.registered = result.close;
    mine.close = result.close;
    await this.send({ t: 'subscribed', sub: msg.sub, cursor: result.cursor, denied: result.denied });
    await this.followPresence(
      principal.account.id,
      msg.topics,
      result.denied.map((d) => d.topic),
      againAfterDrop,
    );
  }

  /** `snapshot_required` for a subscription this session drops, remembered so its re-subscribe isn't presence. */
  private snapshotRequired(
    sub: string,
    reason: Extract<ApplianceMessage, { t: 'snapshot_required' }>['reason'],
    cursor: string,
  ): Extract<ApplianceMessage, { t: 'snapshot_required' }> {
    // Sub ids are the client's: a few at most, but a client that never subscribes again mustn't grow this.
    if (this.droppedByUs.size >= SESSION_MAX_SUBSCRIPTIONS * 2) this.droppedByUs.clear();
    this.droppedByUs.add(sub);
    return { t: 'snapshot_required', sub, reason, cursor };
  }

  /**
   * A session that follows a burrow counts as the person's connection there (docs/decisions/essentials-conversations.md
   * EC-27): active until the client says otherwise, offline when the session closes. A member may not follow the
   * burrow, only their own topic: following that counts for them, or their phone would buzz while they read along.
   */
  private async followPresence(
    accountId: string,
    subscribed: readonly string[],
    denied: readonly string[],
    againAfterDrop: boolean,
  ): Promise<void> {
    const followed = subscribed.filter((t) => !denied.includes(t)).map((t) => parseTopic(t));
    const burrowIds = followed.flatMap((t) => (t?.kind === 'burrow' ? [t.id] : []));
    const ownIds = followed.flatMap((t) => (t?.kind === 'me' ? [t.id] : []));
    if ((burrowIds.length === 0 && ownIds.length === 0) || this.closed) return;
    const services = this.runtime.services;
    const where = [
      ...(burrowIds.length ? [inArray(principals.burrowId, burrowIds)] : []),
      ...(ownIds.length ? [inArray(principals.id, ownIds)] : []),
    ];
    const people = await services.db
      .select({ id: principals.id, burrowId: principals.burrowId })
      .from(principals)
      .where(and(eq(principals.accountId, accountId), eq(principals.kind, 'person'), or(...where)));
    if (this.closed) return;
    const presence = presenceFor(services);
    // An app that says what it has on screen (`viewing.set`) is held by that, not by when it opened.
    const reportsViewing = (this.principal?.protocolMinor ?? 0) >= VIEWING_MINOR;
    for (const p of people) {
      const key = `${this.scope.presenceKey}${p.burrowId}`;
      // Subscribing again after we dropped it keeps the person's connection as it was: nobody opened anything.
      if (againAfterDrop && presence.has(key)) continue;
      presence.connect(key, p.burrowId, p.id, { reportsViewing });
    }
  }

  /* Streams ------------------------------------------------------------------------------------ */

  private async onOpen(msg: Extract<ClientMessage, { t: 'open' }>): Promise<void> {
    const refuse = (message: string, details?: unknown) =>
      this.send(
        this.errorMessage(
          undefined,
          { code: 'stream_refused', message, ...(details !== undefined ? { details } : {}) },
          msg.stream,
        ),
      );
    if (msg.stream % 2 !== 1 || this.streams.has(msg.stream)) {
      await refuse('Streams the client opens have a new odd id.');
      return;
    }
    if (this.streams.size >= SESSION_MAX_OPEN_STREAMS) {
      await refuse('Too many open streams.');
      return;
    }
    const isFileUpload = msg.spec.kind === 'upload' && msg.spec.target.type !== 'dictation';
    // Count pending opens and remember cancellation while permissions and resources are still being read.
    const stream = new SessionStream(
      msg.stream,
      (f) => this.sendFrame(f),
      {
        budget: this.budget,
        ...(isFileUpload ? { creditBatchBytes: UPLOAD_CREDIT_BATCH_BYTES } : {}),
      },
      (id) => {
        if (this.streams.get(id) !== stream) return;
        this.streams.delete(id);
        this.uploadChunks.delete(id);
      },
    );
    this.streams.set(msg.stream, stream);
    let ready = false;
    try {
      const checked = await this.refreshPrincipal();
      if (!checked || this.closed || stream.closed) return;
      const principal = checked.principal;
      if (!principal.endpoint) {
        await refuse('Enroll this device first.');
        return;
      }
      // A screen opens nothing but a picture of its own too large for one message (`screen.image` as an export).
      if (
        isScreenSession(principal) &&
        !(
          msg.spec.kind === 'export' &&
          SESSION_EXPORT_READS.has(msg.spec.op) &&
          this.runtime.dispatcher.resolve(principal, msg.spec.op).ok
        )
      ) {
        await refuse('A screen opens no streams.', { code: 'not_allowed' });
        return;
      }
      // A member opens only a file of a channel (or a face), an upload into a channel and a read of theirs too long for
      // one message: never a file export, a canvas, a console, a backup file or a voice recording.
      if (isMemberSession(principal) && !memberStream(msg.spec)) {
        await refuse('That isn’t available here.', { code: 'not_allowed' });
        return;
      }
      const ctx: StreamContext = {
        ...(this.scope.sessionId ? { sessionId: this.scope.sessionId } : {}),
        services: this.runtime.services,
        principal,
        stream,
        send: (m) => this.send(m as ApplianceMessage),
        collabBudget: this.collabBudget,
        exportHandoff: this.exportHandoff,
        supportsDeflate: this.capabilities.has(CAPABILITIES.wireDeflateRaw),
      };
      let opened: OpenedStream;
      const spec = msg.spec;
      if (spec.kind === 'download') opened = await openDownload(ctx, spec);
      else if (spec.kind === 'upload') opened = await this.runtime.uploads.open(ctx, spec);
      else if (spec.kind === 'export') opened = await openExport(ctx, this.runtime.dispatcher, spec);
      else if (spec.kind === 'collab') opened = await openCollab(ctx, spec);
      else opened = await openConsole(ctx, spec);
      if (this.closed || stream.closed) return;
      if (opened.onChunk) this.uploadChunks.set(msg.stream, opened.onChunk);
      await this.send({ t: 'opened', stream: msg.stream, meta: opened.meta });
      if (isFileUpload && msg.spec.kind === 'upload' && msg.spec.size > SESSION_INITIAL_STREAM_CREDIT) {
        const extra = Math.min(UPLOAD_STREAM_WINDOW_BYTES, msg.spec.size) - SESSION_INITIAL_STREAM_CREDIT;
        if (extra > 0) await stream.grant(extra);
      }
      ready = true;
      if (opened.run)
        void opened.run().catch(async (err) => {
          this.runtime.services.log.warn({ err: String(err), stream: msg.stream }, 'session stream failed');
          await stream.reset(STREAM_RESET.internal);
        });
    } catch (err) {
      if (this.closed || stream.closed) return;
      const e = errorAnswer(err, this.runtime.services);
      // `error.code` is `stream_refused`; the reason's app code (or the error code) is `details.code` (CT-21).
      const details = (e.details ?? {}) as Record<string, unknown>;
      await refuse(e.message, { ...details, code: typeof details.code === 'string' ? details.code : e.code });
    } finally {
      if (!ready) {
        stream.abort();
        if (this.streams.get(msg.stream) === stream) {
          this.streams.delete(msg.stream);
          this.uploadChunks.delete(msg.stream);
        }
      }
    }
  }

  private onStreamFrame(frame: Frame): void {
    const stream = this.streams.get(frame.streamId);
    if (!stream) {
      if (frame.type !== 'reset')
        void this.sendFrame({ type: 'reset', streamId: frame.streamId, code: STREAM_RESET.refused });
      return;
    }
    const error = stream.receive(frame);
    if (error !== null) void stream.reset(error);
  }
}

/**
 * The streams a member's session may open: an attachment's download, an upload into a reservation of theirs and an
 * export of one of their reads (`openExport` lets only those through, checked as their requests are).
 */
export function memberStream(spec: Extract<ClientMessage, { t: 'open' }>['spec']): boolean {
  if (spec.kind === 'download') return spec.resource.type === 'attachment';
  if (spec.kind === 'upload') return spec.target.type === 'attachment';
  return spec.kind === 'export';
}

function cursorSeqOf(message: EventMessage | null | undefined): number {
  if (!message || message.ephemeral) return 0;
  const cursor = message.cursor;
  if (!cursor) return 0;
  const dot = cursor.lastIndexOf('.');
  if (dot < 0) return 0;
  const seq = Number(cursor.slice(dot + 1));
  return Number.isFinite(seq) ? seq : 0;
}

function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
    void promise.finally(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
