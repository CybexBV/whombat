/**
 * A box's relay connections (`@whombat/protocol/relay`), shared between Whombat and Whombat Home:
 *
 * - one **control connection** (outbound WebSocket, subprotocol `whombat-relay.v1`): `hello` with an admission ticket
 *   from the manager, then `welcome`; the relay announces each client with `incoming{session}`; `drain` (worker
 *   shutdown) or a close makes it reconnect — exponential backoff with full jitter, a fresh ticket after 4401;
 * - its **lease**: a relay that names one in `welcome` closes the control connection with 4401 `lease` unless the box
 *   renews within `renewWithinS`. The box renews in band, ahead of that, with a fresh ticket from the manager (`renew`,
 *   answered by `renewed` or `renew_refused`); a relay without a lease never gets a `renew`;
 * - one **data connection** per session: `hello{session}`, then `ready`, after which only binary messages flow;
 *   the bytes go to the caller's session handler. At capacity the box answers `refuse{session}` instead.
 *
 * The relay only ever sees tickets and opaque bytes: nothing here decides who a client is.
 *
 * **Door streams**: a box with its own address declares the door classes it takes in its control hello (`accepts`:
 * `acme` once it has a label, `web` too once it serves a certificate and the owner's switch is on). The relay announces
 * each with `incoming{session, class, src}`; the data connection says the same class, and after `ready` its bytes are a
 * browser's or a certificate authority's TLS connection, handed to the door as a `RelayDuplex`.
 *
 * **Open streams** (docs/decisions/open-route.md): while its ticket carries the box's own PeerId (`pid`) and the door
 * says it takes them, the box also declares `open`. The relay then hands it clients that named the box by its PeerId
 * without a ticket, as `incoming{session, class, src, open, origin?}` or a standby `ready` with the same members. They
 * spend the door's `web` budget, and their bytes (Noise, as for any app session) go to the door as visitors at it, with
 * the address and page origin the relay saw. When the box stops taking them, none joins from then on, and those joined
 * end a moment later (`OPEN_STREAMS_END_AFTER_MS`), so the answer to the change that withdrew them still goes out.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import type { RuntimeTicketResponse } from '@whombat/control-contracts/local';
import { PeerIdString, RELAY_MAX_MESSAGE_BYTES, RELAY_MAX_TEXT_MESSAGE_BYTES } from '@whombat/protocol';
import {
  OpenRelayUrl,
  parseRelayDownstream,
  RELAY_CLOSE,
  RELAY_PATH,
  RELAY_PROTOCOL_VERSION,
  RELAY_SUBPROTOCOL,
  type RelayAcceptClass,
  type RelayClass,
  type RelayDoorClass,
  RelayHello,
  RelayId,
  RelayRefuse,
  RelayRenew,
  type RelayRenewRefusal,
  relayIncomingValid,
  relayReadyValid,
} from '@whombat/protocol/relay';
import type { ByteStream } from '@whombat/secure-channel';
import { nodeWebSocketByteStream } from '@whombat/secure-channel/node';
import WebSocket from 'ws';
import { Outage } from '../outage';
import { type BoxLinkLogger, isManagerUnreachableError } from '../types';
import { endAfterGrace, type GraceEnd } from './follow';
import { RelayDuplex } from './stream';

export type RelayStatus = 'stopped' | 'connecting' | 'connected' | 'backoff';

/** `@whombat/control-contracts/local` `RuntimeTicketResponse`: an admission ticket (never logged). */
export type AdmissionTicket = RuntimeTicketResponse;

/** Minimal manager interface needed by `RelayClient` to obtain admission tickets. */
export interface RelayTicketPort {
  ticket(cls: 'interactive' | 'bulk'): Promise<AdmissionTicket>;
}

/** Optional diagnostics counters updated on relay connect/disconnect events. */
export interface RelayClientCounters {
  bump(name: 'relayConnects' | 'relayDisconnects'): void;
  lastRelayConnectedAt: Date | null;
  lastRelayErrorCode: string | null;
}

/** What a box's own address takes from the relay's door. */
export interface RelayDoorPort {
  /** The door classes this box takes now: declared in each control hello. */
  accepts(): readonly RelayDoorClass[];
  /** A slot for one door stream of `cls` from `src`, or null over its budget (then refused). Returns its release. */
  admit(cls: RelayDoorClass, src: string): (() => void) | null;
  /** A joined door stream: raw TLS bytes from `src`. */
  onStream(stream: RelayDuplex, cls: RelayDoorClass, src: string): void;
  /**
   * Whether the box takes open streams now, given the PeerId its ticket carries (`pid`): it must be the box's own, and
   * the box must let visitors in from anywhere. Absent: never, so nothing is declared.
   */
  takesOpen?(pid: string): boolean;
  /** A joined open stream: a client's Noise bytes, to be run as a visitor at the door. Absent: never declared. */
  onOpenStream?(stream: ByteStream, open: RelayOpenStream): void;
}

/** What the box learns about an open stream besides its bytes. */
export interface RelayOpenStream {
  /** The app's class the client named. */
  class: RelayClass;
  /** The visitor's address as the relay saw it: for fair sharing only, never for trust. */
  src: string;
  /** The browser page's origin as the relay checked it; null for a native app. */
  origin: string | null;
  /** Ends the stream before anything else is said, telling the client why: its page isn't let in, or over a limit. */
  refuse(why: 'origin' | 'busy'): void;
  /** Runs once when the stream's connection is gone, however it ended. */
  onClose(fn: () => void): void;
}

/** One string claim of a ticket, read from the compact JWS's payload without verifying it. */
function ticketClaim(jws: string, name: 'lbl' | 'wrk' | 'pid'): string | null {
  const payload = jws.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    const value = claims[name];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * The label a ticket carries (`lbl`, the box's registered own-address label), read from the compact JWS's payload. Never
 * verified here: it only decides whether to open the control connection again; the relay verifies the ticket.
 */
export function ticketLabel(jws: string): string | null {
  return ticketClaim(jws, 'lbl');
}

/**
 * The box's own PeerId a ticket carries (`pid`), read like the label. It is the box's own ticket from its own manager,
 * so no signature check: control signs `pid` only while its switch for the open route is on, and the box takes open
 * streams only while its ticket carries it.
 */
export function ticketPeerId(jws: string): string | null {
  const pid = ticketClaim(jws, 'pid');
  return pid !== null && PeerIdString.safeParse(pid).success ? pid : null;
}

/** The worker id a ticket names (`wrk`), read from its JWS payload without verifying. */
function ticketWrk(jws: string): string | null {
  return ticketClaim(jws, 'wrk');
}

/** Whether two tickets target the same relay worker (URL and worker id). */
function sameWorker(a: AdmissionTicket, b: AdmissionTicket): boolean {
  if (relayUrl(a.relayUrl) !== relayUrl(b.relayUrl)) return false;
  const wa = ticketWrk(a.ticket) ?? a.worker;
  const wb = ticketWrk(b.ticket) ?? b.worker;
  return wa === wb;
}

/** The same classes, in any order. */
function sameClasses(a: readonly RelayAcceptClass[], b: readonly RelayAcceptClass[]): boolean {
  return a.length === b.length && a.every((c) => b.includes(c));
}

/** A door stream's join: the visitor's address, its slot in the door's budget, and the door it goes to. */
interface DoorJoin {
  src: string;
  release: () => void;
  door: RelayDoorPort;
}

/** An open stream's join: as a door stream's, with the page's origin the relay checked. */
interface OpenJoin extends DoorJoin {
  origin: string | null;
  /** The PeerId this stream was admitted for, re-checked before handing over. */
  pid: string;
  /** The open-stream generation at admission: a withdrawal bumps it so an in-flight dial never joins. */
  generation: number;
}

export interface RelayClientOptions {
  manager: RelayTicketPort;
  /** A spliced data connection is ready: run the handshake and the session over it. */
  onStream(stream: ByteStream): void;
  /** Whether another session may start (session capacity and handshakes in flight). */
  accept(): boolean;
  log: BoxLinkLogger;
  backoff?: { baseMs: number; maxMs: number };
  /** For tests: 0..1. */
  random?: () => number;
  /** A connection that stayed up this long resets the backoff. */
  stableMs?: number;
  /**
   * The control connection is pinged this often, and one that leaves a ping unanswered for `pongWaitMs` is replaced.
   * Defaults 5 s and 3 s.
   */
  livenessMs?: number;
  pongWaitMs?: number;
  /** A data connection not `ready` after this long gets a second one beside it. Default 2.5 s; 0 turns it off. */
  dataRaceAfterMs?: number;
  /** A relay WebSocket's opening handshake must finish within this. Default 10 s. */
  dialTimeoutMs?: number;
  /** Diagnostics counters: connects, disconnects and the last close code. */
  counters?: RelayClientCounters;
  /** The own address's door streams; none: nothing declared, every door stream refused. */
  door?: RelayDoorPort;
  /**
   * How long before the relay would end the lease the box renews it. Default 90 s: by then the manager's cached ticket
   * is inside its own 60 s margin, so it hands a fresh one with a later expiry.
   */
  renewAheadMs?: number;
  /** A renewal that couldn't be sent, or was refused for now (`stale`, `replayed`, `rate`), is tried again this much later. Default 10 s. */
  renewRetryMs?: number;
  /**
   * How long before a cached admission ticket expires to refresh it in the background, so incoming data connections
   * never pause to fetch a ticket first. Default 60 s; 0 turns it off.
   */
  ticketWarmAheadMs?: number;
  /**
   * Maximum number of pre-warmed standby data sockets to park at the relay when the relay advertises `welcome.standby`.
   * Capped by the relay's `welcome.standby.max`. Default 2; 0 disables standby sockets.
   */
  standbyMax?: number;
  /** Initial backoff before replacing a standby socket that closed unexpectedly. Default 1 s. */
  standbyRetryMs?: number;
  /** Optional TLS client options passed to the outbound wss:// agent (tests: CA certificate). */
  tlsOptions?: { ca?: string | Buffer; rejectUnauthorized?: boolean };
  /** Optional predicate identifying transient manager-unreachable errors (defaults to `isManagerUnreachableError`). */
  isManagerUnreachable?: (err: unknown) => boolean;
  /** Open streams already joined end this long after the box stops taking them. Default `OPEN_STREAMS_END_AFTER_MS`. */
  openEndAfterMs?: number;
}

/** The lease of one control connection: the ticket the relay holds it under, when it would end, the renewal on its way. */
interface Lease {
  ws: WebSocket;
  ticket: AdmissionTicket;
  /** When the relay closes the connection unless a renewal is taken (from the last `renewWithinS`). */
  endsAt: number;
  timer: NodeJS.Timeout | null;
  /** The renewal sent and not answered yet, and whether it was sent for a new label. */
  sent: { ticket: AdmissionTicket; forLabel: boolean } | null;
  /** Tickets the relay refused to renew with: never sent again. */
  refused: Set<string>;
  /** After a refusal for any other reason the box fetches a ticket and tries once more; this says it did. */
  triedAgain: boolean;
}

/** When a ticket expires, in ms (the manager's `expiresAt`); 0 when unreadable. */
function expiryOf(ticket: AdmissionTicket): number {
  const at = Date.parse(ticket.expiresAt);
  return Number.isFinite(at) ? at : 0;
}

/** How long an outage of the control plane is expected before it is a warning: a restart of it. */
export const RELAY_OUTAGE_GRACE_MS = 5 * 60_000;

/**
 * How long open streams already joined run on after the box stops taking them. The owner who turns Open from anywhere
 * off from a device that came in by the open route gets the answer on that stream before it ends; short enough that off
 * is off. New open streams are refused at once.
 */
export const OPEN_STREAMS_END_AFTER_MS = 2_500;
const NETWORK_DOWN = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
]);

/**
 * Whether a relay connection failed only because the relay, or the edge in front of it, can't be reached now: a
 * 5xx answer to the upgrade (`Unexpected server response: 502` while the control plane restarts) or no connection at
 * all. Anything else is a real error.
 */
export function relayUnreachable(err: unknown): boolean {
  const e = err as { message?: unknown; code?: unknown } | null;
  return (
    /Unexpected server response: 5\d\d\b/.test(String(e?.message ?? '')) ||
    (typeof e?.code === 'string' && NETWORK_DOWN.has(e.code))
  );
}

/** Full-jitter exponential backoff (AWS style): uniform in [0, min(max, base·2^attempt)]. Pure. */
export function backoffDelay(attempt: number, base: number, max: number, random: () => number): number {
  const ceiling = Math.min(max, base * 2 ** Math.min(attempt, 30));
  return Math.floor(random() * ceiling);
}

/** Short-lived DNS cache for outbound relay dials so repeated data opens don't block on DNS lookup each time. */
export function createRelayDnsCache(ttlMs = 60_000, resolve: typeof dnsLookup = dnsLookup) {
  type Entry =
    | { all: true; at: number; addresses: LookupAddress[] }
    | { all: false; at: number; address: string; family: number };
  const cache = new Map<string, Entry>();
  const lookup = (
    hostname: string,
    options: LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ): void => {
    if (isIP(hostname) !== 0) {
      resolve(hostname, options, callback as never);
      return;
    }
    const all = options.all === true;
    const key = `${hostname}|${options.family ?? 0}|${options.hints ?? 0}|${all ? 1 : 0}`;
    const hit = cache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < ttlMs) {
      queueMicrotask(() => {
        if (hit.all) callback(null, hit.addresses);
        else callback(null, hit.address, hit.family);
      });
      return;
    }
    resolve(hostname, options, ((err: NodeJS.ErrnoException | null, addr: unknown, family?: number) => {
      if (!err) {
        if (cache.size >= 32) cache.clear();
        if (all && Array.isArray(addr)) cache.set(key, { all: true, at: Date.now(), addresses: addr });
        else if (!all && typeof addr === 'string' && typeof family === 'number')
          cache.set(key, { all: false, at: Date.now(), address: addr, family });
      }
      callback(err, addr as string | LookupAddress[], family);
    }) as never);
  };
  return {
    lookup,
    invalidate(hostname: string): void {
      const prefix = `${hostname}|`;
      for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
    },
    clear(): void {
      cache.clear();
    },
  };
}

export class RelayClient {
  status: RelayStatus = 'stopped';
  private control: WebSocket | null = null;
  private ticket: AdmissionTicket | null = null;
  private ticketFetch: Promise<AdmissionTicket> | null = null;
  private ticketWarmTimer: NodeJS.Timeout | null = null;
  private readonly dns = createRelayDnsCache();
  private readonly httpsAgent: HttpsAgent;
  private attempt = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  /**
   * Counts stops. Work that awaited a ticket, and the sockets it opened, belong to the run they started in: once
   * `stop()` has run (even with a `start()` after it) they must not open sockets or mark the client connected.
   */
  private generation = 0;
  private connectedAt = 0;
  /** What the open control connection declared, and the label/ticket it runs on (the relay routes by worker and label). */
  private declared: readonly RelayAcceptClass[] = [];
  /** What each control connection declared in its own hello: an `incoming` is judged by its own connection's. */
  private readonly declaredOn = new WeakMap<WebSocket, readonly RelayAcceptClass[]>();
  /** Open streams joined now: they end when the box stops taking them. */
  private readonly openSockets = new Set<WebSocket>();
  /** Bumped each time open streams are withdrawn, so an open dial already in flight never joins after withdrawal. */
  private openGeneration = 0;
  /** Ends the open streams joined a moment after they were withdrawn, unless the box takes them again by then. */
  private readonly openEnd: GraceEnd;
  private declaredLabel: string | null = null;
  /** The PeerId the box last declared open streams for: what the door is asked again while no ticket is at hand. */
  private openPid: string | null = null;
  private controlTicket: AdmissionTicket | null = null;
  /** The control connection closed on purpose to declare anew: open the next one at once. */
  private reopenNow = false;
  /** The open control connection's lease; null for a relay that names none (it takes no renewal). */
  private lease: Lease | null = null;
  private readonly data = new Set<WebSocket>();
  /** Pre-warmed standby data sockets parked at the relay for the active control connection. */
  private readonly standby = new Set<WebSocket>();
  private standbyControl: WebSocket | null = null;
  private standbyLimit = 0;
  private standbyPending = 0;
  private standbyAttempt = 0;
  private standbyTimer: NodeJS.Timeout | null = null;
  /** Counters for the manager's health view (no content, no ids). */
  readonly stats = {
    controlConnects: 0,
    incoming: 0,
    refused: 0,
    dataFailures: 0,
    /** Control connections replaced because a ping went unanswered. */
    controlStalls: 0,
    /** Data connections that got a second dial beside them. */
    dataRaces: 0,
    /** Pre-warmed standby data sockets connected and assigned to incoming sessions. */
    standbyConnected: 0,
    standbyUsed: 0,
    /** Door streams joined, and refused (undeclared or unknown class, a bad `src`, over budget). */
    doorStreams: 0,
    doorRefused: 0,
    /** Open streams joined, and refused (not declared, no `pid` in the ticket, a bad `src` or members, over budget). */
    openStreams: 0,
    openRefused: 0,
    /** Control connections opened again to declare a change (classes, label, another worker). */
    redeclares: 0,
    /** Renewals of the control connection's lease sent, taken and refused. */
    renewsSent: 0,
    renewed: 0,
    renewRefused: 0,
  };
  /** The control plane out of reach (a ticket the manager can't get, the relay answering 5xx). */
  private readonly reach: Outage;

  constructor(private readonly options: RelayClientOptions) {
    this.openEnd = endAfterGrace({
      delayMs: options.openEndAfterMs ?? OPEN_STREAMS_END_AFTER_MS,
      wanted: () => this.takesOpenNow(),
      end: () => this.closeOpenSockets(),
    });
    this.httpsAgent = new HttpsAgent({
      keepAlive: false,
      maxCachedSessions: 16,
      lookup: this.dns.lookup as never,
      ...(options.tlsOptions ?? {}),
    });
    this.reach = new Outage({
      what: 'relay: the control plane',
      log: () => this.options.log,
      graceMs: RELAY_OUTAGE_GRACE_MS,
    });
  }

  private managerUnreachable(err: unknown): boolean {
    return (this.options.isManagerUnreachable ?? isManagerUnreachableError)(err);
  }

  /** Agent option for wss:// dials so outbound relay sockets reuse TLS sessions and cached DNS lookups. */
  private wsAgentOption(url: string): { agent?: HttpsAgent } {
    return url.startsWith('wss:') ? { agent: this.httpsAgent } : {};
  }

  private invalidateDnsFor(url: string): void {
    try {
      const host = new URL(url).hostname;
      if (host) this.dns.invalidate(host);
    } catch {
      /* ignore malformed URL */
    }
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    this.openGeneration += 1;
    this.status = 'stopped';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.ticketWarmTimer) clearTimeout(this.ticketWarmTimer);
    this.ticketWarmTimer = null;
    this.ticketFetch = null;
    this.endLease();
    this.clearStandby();
    this.control?.close(1000, 'stopping');
    this.control = null;
    this.controlTicket = null;
    for (const ws of this.data) ws.close(1001, 'stopping');
    this.data.clear();
    this.openEnd.cancel();
    this.openSockets.clear();
    this.httpsAgent.destroy();
    this.dns.clear();
  }

  private planTicketWarm(ticket: AdmissionTicket): void {
    if (this.ticketWarmTimer) clearTimeout(this.ticketWarmTimer);
    this.ticketWarmTimer = null;
    if (this.stopped) return;
    const ahead = this.options.ticketWarmAheadMs ?? 60_000;
    if (ahead <= 0) return;
    const expires = expiryOf(ticket);
    if (!expires) return;
    const delay = expires - Date.now() - ahead;
    if (delay < 5_000) return;
    this.ticketWarmTimer = setTimeout(() => {
      this.ticketWarmTimer = null;
      if (this.stopped || this.status !== 'connected') return;
      void this.fetchAndKeepTicket().catch(() => {});
    }, delay);
    this.ticketWarmTimer.unref?.();
  }

  private fetchAndKeepTicket(): Promise<AdmissionTicket> {
    if (this.ticketFetch) return this.ticketFetch;
    const req = this.options.manager
      .ticket('interactive')
      .then((fresh) => {
        if (this.ticketFetch !== req) return fresh;
        this.ticket = fresh;
        this.planTicketWarm(fresh);
        // Control reassigned this box to another relay worker: move the control connection over right away so
        // new sessions land on the new worker instead of mismatching.
        if (this.status === 'connected' && this.controlTicket && !sameWorker(fresh, this.controlTicket)) {
          this.redeclare('worker');
          return fresh;
        }
        // A fresh ticket that starts or stops carrying the box's PeerId: open streams are declared only in a hello.
        if (this.status === 'connected' && !sameClasses(this.wanted(fresh), this.declared)) {
          this.redeclare('accepts');
          return fresh;
        }
        // A fresh ticket with another label (control started signing it, the box just registered one, or Link ended and
        // it carries none): a relay with a lease takes it in a renewal; an older one knows the label only from the hello.
        if (this.status === 'connected' && ticketLabel(fresh.ticket) !== this.declaredLabel) {
          if (this.lease && this.lease.ws === this.control) this.renewForLabel(this.lease, fresh);
          else this.redeclare('label');
        }
        return fresh;
      })
      .finally(() => {
        if (this.ticketFetch === req) this.ticketFetch = null;
      });
    this.ticketFetch = req;
    return req;
  }

  private async freshTicket(): Promise<AdmissionTicket> {
    if (this.ticket && expiryOf(this.ticket) - Date.now() > 30_000) return this.ticket;
    return this.fetchAndKeepTicket();
  }

  /** Stops the lease's timer: its connection closed, or the client stopped. */
  private endLease(): void {
    if (this.lease?.timer) clearTimeout(this.lease.timer);
    this.lease = null;
  }

  /** The relay named `withinS` seconds for the lease: plan the renewal ahead of it. */
  private planRenewal(lease: Lease, withinS: number): void {
    lease.endsAt = Date.now() + withinS * 1000;
    const ahead = this.options.renewAheadMs ?? 90_000;
    this.renewAt(lease, Math.max(0, withinS * 1000 - ahead));
  }

  private renewAt(lease: Lease, delayMs: number): void {
    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = setTimeout(() => {
      lease.timer = null;
      void this.renew(lease);
    }, delayMs);
    lease.timer.unref?.();
  }

  /** Tries again later while the lease still runs; past it the relay closes the connection and the box reconnects. */
  private renewLater(lease: Lease): void {
    const retryMs = this.options.renewRetryMs ?? 10_000;
    if (this.lease === lease && Date.now() + retryMs < lease.endsAt) this.renewAt(lease, retryMs);
  }

  /**
   * The planned renewal: a ticket from the manager (asked directly, past this client's own cache), sent only when it
   * expires later than the one the lease runs on; the relay would refuse an older one as `stale`.
   */
  private async renew(lease: Lease): Promise<void> {
    if (this.lease !== lease || lease.sent) return;
    let fresh: AdmissionTicket;
    try {
      fresh = await this.options.manager.ticket('interactive');
    } catch (err) {
      if (this.managerUnreachable(err)) this.reach.failed(err, { step: 'ticket' });
      else this.options.log.warn({ err: String(err) }, 'relay: no ticket to renew the lease with');
      this.renewLater(lease);
      return;
    }
    if (this.lease !== lease || lease.sent) return;
    if (expiryOf(fresh) <= expiryOf(lease.ticket) || lease.refused.has(fresh.ticket)) {
      this.renewLater(lease);
      return;
    }
    // The fresh ticket starts or stops carrying the box's PeerId: a new hello says what the box takes now, with it.
    if (lease.ws === this.control && !sameClasses(this.wanted(fresh), this.declared)) {
      this.ticket = fresh;
      this.planTicketWarm(fresh);
      this.redeclare('accepts');
      return;
    }
    this.sendRenew(lease, fresh, ticketLabel(fresh.ticket) !== this.declaredLabel);
  }

  /** A fresh ticket names another label: renew with it now rather than opening the connection again. */
  private renewForLabel(lease: Lease, fresh: AdmissionTicket): void {
    if (lease.sent || lease.refused.has(fresh.ticket)) return;
    this.sendRenew(lease, fresh, true);
  }

  private sendRenew(lease: Lease, fresh: AdmissionTicket, forLabel: boolean): void {
    if (lease.ws.readyState !== WebSocket.OPEN) return;
    if (lease.timer) clearTimeout(lease.timer);
    lease.timer = null;
    lease.sent = { ticket: fresh, forLabel };
    this.stats.renewsSent += 1;
    lease.ws.send(JSON.stringify(RelayRenew.parse({ t: 'renew', ticket: fresh.ticket })));
  }

  /** `renewed`: the lease runs on the new ticket, which the next data connections use too. */
  private onRenewed(lease: Lease, withinS: number): void {
    const sent = lease.sent;
    lease.sent = null;
    lease.triedAgain = false;
    this.stats.renewed += 1;
    if (sent) {
      lease.ticket = sent.ticket;
      if (lease.ws === this.control) this.controlTicket = sent.ticket;
      this.declaredLabel = ticketLabel(sent.ticket.ticket);
      if (!this.ticket || expiryOf(sent.ticket) >= expiryOf(this.ticket)) {
        this.ticket = sent.ticket;
        this.planTicketWarm(sent.ticket);
      }
    }
    this.planRenewal(lease, withinS);
    // The lease now runs on a ticket that no longer carries the box's PeerId, or newly does: declare anew.
    if (sent && lease.ws === this.control && !sameClasses(this.wanted(sent.ticket), this.declared)) {
      this.redeclare('accepts', sent.ticket);
      return;
    }
    // A newer ticket with yet another label arrived while this renewal was on its way.
    if (this.ticket && ticketLabel(this.ticket.ticket) !== this.declaredLabel)
      this.renewForLabel(lease, this.ticket);
  }

  /**
   * `renew_refused`: the lease is unchanged. A ticket for another worker means connecting there; `stale`, `replayed`
   * and `rate` are tried again shortly; anything else gets one more try with a newly fetched ticket. A renewal for a new
   * label that is refused opens the connection again instead, so the relay learns the label from the hello.
   */
  private onRenewRefused(lease: Lease, reason: RelayRenewRefusal, withinS: number): void {
    const sent = lease.sent;
    lease.sent = null;
    lease.endsAt = Date.now() + withinS * 1000;
    this.stats.renewRefused += 1;
    this.options.log.info({ reason }, 'relay: lease renewal refused');
    if (sent && reason !== 'rate') lease.refused.add(sent.ticket.ticket);
    if (reason === 'wrong_worker') {
      this.ticket = null;
      this.redeclare('worker');
      return;
    }
    if (sent?.forLabel) {
      this.redeclare('label');
      return;
    }
    if (reason === 'stale' || reason === 'replayed' || reason === 'rate') {
      this.renewLater(lease);
      return;
    }
    if (lease.triedAgain) return;
    lease.triedAgain = true;
    this.ticket = null;
    void this.renew(lease);
  }

  /**
   * Whether the control connection still declares what this box takes: called when the own address's label, classes
   * or switch changed, and on its regular read. `fresh` drops the cached ticket first (the manager hands a new one after
   * a label was registered). Opens the control connection again, once, when anything differs.
   */
  async refresh(fresh = false): Promise<void> {
    if (this.stopped) return;
    if (fresh) {
      this.ticket = null;
      this.ticketFetch = null;
    }
    const knownTicket = this.ticket ?? this.controlTicket;
    if (this.status !== 'connected') {
      // Between control connections there may be no ticket to read: ask the door about the PeerId last declared, so
      // turning reach off ends the open streams at once, not when control is back.
      const takesOpen = knownTicket
        ? this.wanted(knownTicket).includes('open')
        : this.openPid !== null && this.options.door?.takesOpen?.(this.openPid) === true;
      if (!takesOpen) this.endOpenStreams();
      return;
    }
    if (!sameClasses(this.wanted(knownTicket), this.declared)) {
      this.redeclare('accepts');
      return;
    }
    try {
      await this.freshTicket();
    } catch {
      /* the next connection asks again */
    }
  }

  /**
   * What the box takes besides app sessions, with `ticket`: the door's classes, and `open` while the ticket carries the
   * box's own PeerId and the door takes open streams.
   */
  private wanted(ticket: AdmissionTicket | null): RelayAcceptClass[] {
    const door = this.options.door;
    const classes: RelayAcceptClass[] = [...(door?.accepts() ?? [])];
    const pid = ticket ? ticketPeerId(ticket.ticket) : null;
    if (pid && door?.onOpenStream && door.takesOpen?.(pid)) classes.push('open');
    return classes;
  }

  /** The ticket a control connection runs on now: its lease's, else the one it said hello with. */
  private ticketOf(ws: WebSocket): AdmissionTicket | null {
    if (this.lease?.ws === ws) return this.lease.ticket;
    return this.control === ws ? this.controlTicket : null;
  }

  /**
   * Whether the box takes open streams now: its control connection declared them, the ticket it runs on carries the
   * box's PeerId, and the door still takes them.
   */
  declaresOpen(): boolean {
    const ws = this.control;
    if (this.status !== 'connected' || !ws) return false;
    const ticket = this.ticketOf(ws);
    const pid = ticket ? ticketPeerId(ticket.ticket) : null;
    return Boolean(
      pid && (this.declaredOn.get(ws) ?? []).includes('open') && this.options.door?.takesOpen?.(pid),
    );
  }

  /**
   * Where a client opens the open route to this box now: the relay worker of its control connection's ticket, as
   * `wss://<host>/v1/connect`, while it declares `open`. Null otherwise, and for a worker not on `wss://` (development):
   * the apps then use their default.
   */
  openRelayUrl(): string | null {
    if (!this.declaresOpen() || !this.control) return null;
    const ticket = this.ticketOf(this.control);
    if (!ticket) return null;
    try {
      const url = relayUrl(ticket.relayUrl);
      return OpenRelayUrl.safeParse(url).success ? url : null;
    } catch {
      return null;
    }
  }

  /**
   * A slot for one open stream from `src` on control connection `ws`: only what that connection declared, while the
   * ticket it runs on carries the box's PeerId and the door takes open streams, from a visitor address that is one,
   * within the door's `web` budget. Distinguishes withdrawal or unavailability (`closed`) from budget refusal (`busy`).
   */
  private admitOpen(
    ws: WebSocket,
    src: string | undefined,
  ):
    | { ok: true; door: RelayDoorPort; src: string; pid: string; release: () => void; generation: number }
    | { ok: false; reason: 'closed' | 'busy' } {
    const door = this.options.door;
    const ticket = this.ticketOf(ws);
    const pid = ticket ? ticketPeerId(ticket.ticket) : null;
    if (!door?.onOpenStream || !pid || !src || !isIP(src)) return { ok: false, reason: 'closed' };
    if (!(this.declaredOn.get(ws) ?? []).includes('open') || !door.takesOpen?.(pid))
      return { ok: false, reason: 'closed' };
    const release = door.admit('web', src);
    if (!release) return { ok: false, reason: 'busy' };
    return { ok: true, door, src, pid, release, generation: this.openGeneration };
  }

  /**
   * Hands a joined open stream to the door: the data connection's bytes as an app session's, its slot back when it
   * closes.
   */
  private handOpen(ws: WebSocket, join: OpenJoin, cls: RelayClass): void {
    this.stats.openStreams += 1;
    this.openSockets.add(ws);
    ws.once('close', () => {
      this.openSockets.delete(ws);
      join.release();
    });
    const stream = nodeWebSocketByteStream(ws as never);
    join.door.onOpenStream?.(stream, {
      class: cls,
      src: join.src,
      origin: join.origin,
      refuse: (why) =>
        ws.close(why === 'origin' ? RELAY_CLOSE.forbidden : RELAY_CLOSE.rateLimited, `refused: ${why}`),
      onClose: (fn) => {
        if (ws.readyState === WebSocket.CLOSED) fn();
        else ws.once('close', fn);
      },
    });
  }

  /**
   * The box stopped taking open streams: none joins from now on, and those joined end a moment later (4404), unless the
   * box takes them again by then. The change that withdrew them may have come in on one of them (the owner turning Open
   * from anywhere off away from home), and its answer goes out first. Their apps then try their next way in.
   */
  private endOpenStreams(): void {
    this.openGeneration += 1;
    if (this.openSockets.size > 0) this.openEnd.soon();
  }

  private closeOpenSockets(): void {
    for (const ws of [...this.openSockets]) ws.close(RELAY_CLOSE.applianceOffline, 'open route withdrawn');
    this.openSockets.clear();
  }

  /** Whether the box takes open streams now, read as `refresh` reads it: the ticket at hand, else the PeerId it declared. */
  private takesOpenNow(): boolean {
    if (this.stopped) return false;
    const ticket = this.ticket ?? this.controlTicket;
    if (ticket) return this.wanted(ticket).includes('open');
    return this.openPid !== null && this.options.door?.takesOpen?.(this.openPid) === true;
  }

  /** Closes the control connection to open a new one at once; app sessions run on (their data connections stay). */
  private redeclare(why: 'accepts' | 'label' | 'worker', ticket: AdmissionTicket | null = null): void {
    if (!this.wanted(ticket ?? this.ticket ?? this.controlTicket).includes('open')) this.endOpenStreams();
    const ws = this.control;
    if (!ws || this.reopenNow) return;
    this.reopenNow = true;
    this.stats.redeclares += 1;
    this.clearStandby();
    this.options.log.info({ why }, 'relay: declaring the own address anew');
    ws.close(1000, 'redeclare');
  }

  private refuse(ws: WebSocket, session: string): void {
    this.stats.refused += 1;
    ws.send(JSON.stringify(RelayRefuse.parse({ t: 'refuse', session })));
  }

  /**
   * An `incoming` this version can't read (a class it doesn't know): that session is refused, the control connection
   * stays. Null when the message isn't such an `incoming`.
   */
  private unknownIncoming(text: string): string | null {
    try {
      const msg = JSON.parse(text) as { t?: unknown; session?: unknown };
      if (msg.t !== 'incoming') return null;
      const session = RelayId.safeParse(msg.session);
      return session.success ? session.data : null;
    } catch {
      return null;
    }
  }

  private schedule(delayMs?: number): void {
    if (this.stopped) return;
    const { baseMs, maxMs } = this.options.backoff ?? { baseMs: 500, maxMs: 30_000 };
    const delay = delayMs ?? backoffDelay(this.attempt, baseMs, maxMs, this.options.random ?? Math.random);
    this.attempt += 1;
    this.status = 'backoff';
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delay);
    this.timer.unref?.();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const generation = this.generation;
    const stale = () => this.stopped || this.generation !== generation;
    this.status = 'connecting';
    let ticket: AdmissionTicket;
    try {
      ticket = await this.freshTicket();
    } catch (err) {
      if (stale()) return;
      if (this.managerUnreachable(err)) this.reach.failed(err, { step: 'ticket' });
      else this.options.log.warn({ err: String(err) }, 'relay: no admission ticket from the manager');
      this.schedule();
      return;
    }
    // Stopped while the ticket was on its way: opening a socket now would bring a stopped client back up.
    if (stale()) return;
    const url = relayUrl(ticket.relayUrl);
    const ws = new WebSocket(url, RELAY_SUBPROTOCOL, {
      maxPayload: RELAY_MAX_TEXT_MESSAGE_BYTES,
      handshakeTimeout: this.options.dialTimeoutMs ?? 10_000,
      ...this.wsAgentOption(url),
    });
    this.control = ws;
    this.controlTicket = ticket;
    this.stats.controlConnects += 1;
    this.reopenNow = false;
    let liveness: NodeJS.Timeout | null = null;
    ws.on('open', () => {
      if (stale()) {
        ws.close(1000, 'stopping');
        return;
      }
      // What this connection declares, read as it says hello: a change after this opens a new one (`refresh`).
      const accepts = this.wanted(ticket);
      this.declared = accepts;
      this.declaredOn.set(ws, accepts);
      this.declaredLabel = ticketLabel(ticket.ticket);
      this.openPid = accepts.includes('open') ? ticketPeerId(ticket.ticket) : null;
      // Taken again before the streams joined earlier ended: they run on.
      if (accepts.includes('open')) this.openEnd.cancel();
      else this.endOpenStreams();
      ws.send(
        JSON.stringify(
          RelayHello.parse({
            t: 'hello',
            v: RELAY_PROTOCOL_VERSION,
            ticket: ticket.ticket,
            class: 'interactive',
            ...(accepts.length ? { accepts } : {}),
          }),
        ),
      );
    });
    ws.on('message', (raw, isBinary) => {
      // A message still arriving on a connection the client stopped (it is closing) changes nothing.
      if (stale()) return;
      if (isBinary) {
        ws.close(RELAY_CLOSE.badHello, 'binary on control');
        return;
      }
      const text = raw.toString();
      const parsed = parseRelayDownstream(text);
      if (!parsed.ok) {
        const session = this.unknownIncoming(text);
        if (session) {
          this.stats.incoming += 1;
          this.stats.doorRefused += 1;
          this.refuse(ws, session);
          return;
        }
        ws.close(parsed.close, parsed.error.slice(0, 100));
        return;
      }
      const msg = parsed.value;
      if (msg.t === 'welcome') {
        this.reach.ok();
        this.status = 'connected';
        this.connectedAt = Date.now();
        this.options.counters?.bump('relayConnects');
        if (this.options.counters) this.options.counters.lastRelayConnectedAt = new Date();
        liveness ??= this.watchControl(ws);
        // Only a relay that names a lease takes a renewal; an older one would close the connection for it.
        this.endLease();
        if (msg.lease) {
          const lease: Lease = {
            ws,
            ticket,
            endsAt: 0,
            timer: null,
            sent: null,
            refused: new Set(),
            triedAgain: false,
          };
          this.lease = lease;
          this.planRenewal(lease, msg.lease.renewWithinS);
        }
        // Re-arm proactive ticket warming on reconnects that reused a cached ticket.
        this.planTicketWarm(this.ticket ?? ticket);
        // Reconcile any Link change (new door classes, a ticket cleared by refresh(true), or a background refresh
        // delivering another worker, label or PeerId) that landed while this socket was still connecting.
        if (!sameClasses(this.wanted(this.ticket ?? ticket), this.declared)) {
          this.redeclare('accepts');
          return;
        }
        if (!this.ticket) {
          void this.refresh();
          return;
        }
        if (!sameWorker(this.ticket, ticket)) {
          this.redeclare('worker');
          return;
        }
        if (ticketLabel(this.ticket.ticket) !== this.declaredLabel) {
          if (this.lease && this.lease.ws === ws) this.renewForLabel(this.lease, this.ticket);
          else {
            this.redeclare('label');
            return;
          }
        }
        // Start maintaining pre-warmed standby data sockets when the relay advertises support.
        this.clearStandby();
        const cap = this.options.standbyMax ?? 2;
        if (msg.standby && cap > 0) {
          this.standbyControl = ws;
          this.standbyLimit = Math.min(cap, msg.standby.max);
          this.standbyAttempt = 0;
          this.replenishStandby();
        }
      } else if (msg.t === 'renewed' || msg.t === 'renew_refused') {
        const lease = this.lease;
        if (!lease || lease.ws !== ws) return;
        if (msg.t === 'renewed') this.onRenewed(lease, msg.lease.renewWithinS);
        else this.onRenewRefused(lease, msg.reason, msg.lease.renewWithinS);
      } else if (msg.t === 'incoming') {
        this.stats.incoming += 1;
        // Always bind data joins to the connection (`ws`) that delivered this `incoming`, even after a drain/redeclare.
        const workerTicket = this.lease?.ws === ws ? this.lease.ticket : ticket;
        // Members that don't go together (an origin on a stream that isn't open, an open one without its address):
        // refused rather than guessed at.
        if (!relayIncomingValid(msg)) {
          if (msg.open) this.stats.openRefused += 1;
          else this.stats.doorRefused += 1;
          this.refuse(ws, msg.session);
          return;
        }
        if (msg.open) {
          const admitted = this.admitOpen(ws, msg.src);
          if (!admitted.ok) {
            this.stats.openRefused += 1;
            this.refuse(ws, msg.session);
            return;
          }
          void this.openData(msg.session, msg.class, workerTicket, undefined, {
            src: admitted.src,
            release: admitted.release,
            door: admitted.door,
            origin: msg.origin ?? null,
            pid: admitted.pid,
            generation: admitted.generation,
          });
          return;
        }
        if (msg.class === 'web' || msg.class === 'acme') {
          // Only what this connection declared, from a visitor address that is one, within the door's own budgets.
          const door = this.options.door;
          const src = msg.src;
          const release =
            door && this.declared.includes(msg.class) && src && isIP(src) ? door.admit(msg.class, src) : null;
          if (!door || !src || !release) {
            this.stats.doorRefused += 1;
            this.refuse(ws, msg.session);
            return;
          }
          void this.openData(msg.session, msg.class, workerTicket, { src, release, door });
          return;
        }
        if (!this.options.accept()) {
          this.refuse(ws, msg.session);
          return;
        }
        void this.openData(msg.session, msg.class, workerTicket);
      } else if (msg.t === 'drain') {
        this.clearStandby();
        ws.close(1000, 'relay draining');
        this.control = null;
        this.controlTicket = null;
        this.schedule(msg.retryAfterMs + Math.floor((this.options.random ?? Math.random)() * 1000));
      }
    });
    ws.on('close', (code, reason) => {
      if (liveness) clearInterval(liveness);
      liveness = null;
      if (this.lease?.ws === ws) this.endLease();
      if (this.standbyControl === ws) this.clearStandby();
      if (this.control !== ws) return;
      this.control = null;
      this.controlTicket = null;
      this.options.counters?.bump('relayDisconnects');
      if (this.options.counters) this.options.counters.lastRelayErrorCode = String(code);
      if (this.connectedAt && Date.now() - this.connectedAt > (this.options.stableMs ?? 30_000))
        this.attempt = 0;
      this.connectedAt = 0;
      if (code === RELAY_CLOSE.badTicket) this.ticket = null;
      let delay: number | undefined = this.reopenNow ? 0 : undefined;
      this.reopenNow = false;
      if (code === RELAY_CLOSE.draining) {
        try {
          delay = (JSON.parse(reason.toString()) as { retryAfterMs?: number }).retryAfterMs;
        } catch {
          delay = undefined;
        }
      }
      // Each retry of an outage closes too: one line for the outage is enough.
      if (this.reach.down) this.options.log.debug({ code }, 'relay control connection closed');
      else this.options.log.info({ code }, 'relay control connection closed');
      this.schedule(delay);
    });
    ws.on('error', (err) => {
      this.invalidateDnsFor(url);
      if (relayUnreachable(err)) this.reach.failed(err, { step: 'connect' });
      else this.options.log.warn({ err: String(err) }, 'relay control connection error');
    });
  }

  /**
   * Pings the control connection every `livenessMs`; one that leaves a ping unanswered for `pongWaitMs` is on a bad
   * network path (it delays every `incoming`, so every session's start), so it is dropped and the close reconnects it on
   * a fresh one, from another port. A check that runs late (the event loop was busy) judges nothing: the pong may be
   * waiting behind it.
   */
  private watchControl(ws: WebSocket): NodeJS.Timeout {
    const livenessMs = this.options.livenessMs ?? 5000;
    const pongWaitMs = this.options.pongWaitMs ?? 3000;
    const tickMs = Math.min(1000, livenessMs, pongWaitMs);
    let pingAt = 0;
    let lastPing = 0;
    let lastTick = Date.now();
    ws.on('pong', () => {
      pingAt = 0;
    });
    const timer = setInterval(() => {
      const at = Date.now();
      const late = at - lastTick > tickMs * 2;
      lastTick = at;
      if (this.control !== ws || ws.readyState !== WebSocket.OPEN) {
        clearInterval(timer);
        return;
      }
      if (pingAt) {
        if (!late && at - pingAt >= pongWaitMs) {
          clearInterval(timer);
          this.stats.controlStalls += 1;
          this.options.log.info(
            { waitedMs: at - pingAt },
            'relay control connection stopped answering; opening a fresh one',
          );
          ws.terminate();
        }
        return;
      }
      if (at - lastPing >= livenessMs) {
        pingAt = lastPing = at;
        ws.ping();
      }
    }, tickMs);
    timer.unref?.();
    return timer;
  }

  /** Returns an unexpired admission ticket for the worker that owns `controlTicket`, refreshing in the background when close to expiry. */
  private async ticketForWorker(controlTicket: AdmissionTicket): Promise<AdmissionTicket | null> {
    const now = Date.now();
    if (this.ticket && sameWorker(this.ticket, controlTicket) && expiryOf(this.ticket) - now > 30_000)
      return this.ticket;
    // If the control connection's ticket is still unexpired, use it immediately for the data join so a slow manager
    // request cannot consume the relay's 10 s join window, and refresh in the background when close to expiry.
    if (expiryOf(controlTicket) > now) {
      if (expiryOf(controlTicket) - now <= 30_000) void this.fetchAndKeepTicket().catch(() => {});
      return controlTicket;
    }
    // Legacy lease-less relays can outlive `controlTicket`: prefer an unexpired cached same-worker ticket over
    // blocking the join on a manager round-trip.
    if (this.ticket && sameWorker(this.ticket, controlTicket) && expiryOf(this.ticket) > now) {
      void this.fetchAndKeepTicket().catch(() => {});
      return this.ticket;
    }
    try {
      const fresh = await this.fetchAndKeepTicket();
      if (sameWorker(fresh, controlTicket) && expiryOf(fresh) > Date.now()) return fresh;
    } catch {
      /* expired and manager unavailable */
    }
    return null;
  }

  /**
   * A data connection for one incoming session; its bytes go to the responder once the relay says `ready`. One not
   * `ready` after `dataRaceAfterMs`, or one that fails before, gets a second dial beside it: the relay pairs the session
   * with whichever says `hello` first and turns the other away, and the one left over is closed.
   */
  private async openData(
    session: string,
    cls: 'interactive' | 'bulk' | RelayDoorClass,
    controlTicket: AdmissionTicket,
    door?: DoorJoin,
    open?: OpenJoin,
  ): Promise<void> {
    const generation = this.generation;
    const stale = () => this.stopped || this.generation !== generation;
    const openWithdrawn = () =>
      open !== undefined && (this.openGeneration !== open.generation || !open.door.takesOpen?.(open.pid));
    // The door's slot this join holds, if any (a door or an open stream): given back if it never joins.
    const slot = door ?? open;
    let ticket: AdmissionTicket | null;
    try {
      ticket = await this.ticketForWorker(controlTicket);
    } catch {
      ticket = null;
    }
    // Stopped while the ticket was on its way: no dial, and the door's slot goes back.
    if (stale()) {
      slot?.release();
      return;
    }
    if (openWithdrawn()) {
      this.stats.openRefused += 1;
      open?.release();
      return;
    }
    if (!ticket) {
      this.stats.dataFailures += 1;
      slot?.release();
      return;
    }
    const dials = new Set<WebSocket>();
    /** Dials closed because the other one won: their errors aren't failures. */
    const lostRace = new WeakSet<WebSocket>();
    let started = 0;
    let joined = false;
    const raceAfterMs = this.options.dataRaceAfterMs ?? 2500;
    let race: NodeJS.Timeout | null = null;
    const url = relayUrl(ticket.relayUrl);
    const dial = () => {
      started += 1;
      const ws = new WebSocket(url, RELAY_SUBPROTOCOL, {
        maxPayload: RELAY_MAX_MESSAGE_BYTES,
        handshakeTimeout: this.options.dialTimeoutMs ?? 10_000,
        ...this.wsAgentOption(url),
      });
      dials.add(ws);
      this.data.add(ws);
      const onMessage = (raw: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) {
          ws.close(RELAY_CLOSE.badHello, 'binary before ready');
          return;
        }
        const parsed = parseRelayDownstream(raw.toString());
        if (!parsed.ok) {
          ws.close(parsed.close, parsed.error.slice(0, 100));
          return;
        }
        if (parsed.value.t === 'ready') {
          // Ready after the client stopped: never hand the stream on; the close releases the door's slot.
          if (stale()) {
            ws.close(1001, 'stopping');
            return;
          }
          // Synchronously, so no binary message is missed: from here the socket is a byte stream.
          ws.off('message', onMessage);
          joined = true;
          if (race) clearTimeout(race);
          for (const other of dials)
            if (other !== ws) {
              lostRace.add(other);
              other.terminate();
            }
          // Open streams were withdrawn while this dial was in flight: close it at once, before it carried anything.
          if (open && openWithdrawn()) {
            this.stats.openRefused += 1;
            ws.close(RELAY_CLOSE.applianceOffline, 'open route withdrawn');
            open.release();
            return;
          }
          try {
            if (open && (cls === 'interactive' || cls === 'bulk')) this.handOpen(ws, open, cls);
            else if (door && (cls === 'web' || cls === 'acme')) {
              this.stats.doorStreams += 1;
              const stream = new RelayDuplex(ws, { remote: door.src, local: 'door' });
              stream.once('close', door.release);
              door.door.onStream(stream, cls, door.src);
            } else this.options.onStream(nodeWebSocketByteStream(ws as never));
          } catch (err) {
            this.stats.dataFailures += 1;
            this.options.log.warn({ err: String(err) }, 'relay data connection failed');
            ws.close(1011, 'failed');
          }
        }
      };
      ws.on('open', () => {
        if (stale()) {
          ws.close(1001, 'stopping');
          return;
        }
        ws.send(
          JSON.stringify(
            RelayHello.parse({
              t: 'hello',
              v: RELAY_PROTOCOL_VERSION,
              ticket: ticket.ticket,
              class: cls,
              session,
            }),
          ),
        );
      });
      ws.on('message', onMessage);
      ws.on('close', () => {
        this.data.delete(ws);
        dials.delete(ws);
        // Failed before the session joined, with nothing else dialing: once more right away (the relay waits for it).
        if (!joined && dials.size === 0 && started < 2 && !stale() && !openWithdrawn()) {
          if (race) clearTimeout(race);
          dial();
        } else if (!joined && dials.size === 0) {
          if (race) clearTimeout(race);
          slot?.release();
        }
      });
      ws.on('error', () => {
        this.invalidateDnsFor(url);
        if (!lostRace.has(ws)) this.stats.dataFailures += 1;
      });
    };
    dial();
    if (raceAfterMs > 0) {
      race = setTimeout(() => {
        race = null;
        if (joined || started >= 2 || stale() || openWithdrawn()) return;
        this.stats.dataRaces += 1;
        dial();
      }, raceAfterMs);
      race.unref?.();
    }
  }

  /** Closes all parked standby data sockets and cancels pending standby replenishment. */
  private clearStandby(): void {
    if (this.standbyTimer) clearTimeout(this.standbyTimer);
    this.standbyTimer = null;
    this.standbyControl = null;
    this.standbyLimit = 0;
    this.standbyAttempt = 0;
    for (const ws of [...this.standby]) {
      this.standby.delete(ws);
      ws.close(1000, 'standby reset');
    }
  }

  private scheduleStandbyReplenish(ownerControl: WebSocket): void {
    if (this.stopped || this.standbyControl !== ownerControl || this.control !== ownerControl) return;
    if (this.standbyTimer || this.standbyLimit <= 0) return;
    const base = this.options.standbyRetryMs ?? 1_000;
    const delay = Math.max(
      100,
      backoffDelay(this.standbyAttempt, base, 15_000, this.options.random ?? Math.random),
    );
    this.standbyAttempt += 1;
    this.standbyTimer = setTimeout(() => {
      this.standbyTimer = null;
      this.replenishStandby();
    }, delay);
    this.standbyTimer.unref?.();
  }

  private replenishStandby(): void {
    const ownerControl = this.standbyControl;
    const controlTicket = this.lease?.ws === ownerControl ? this.lease.ticket : this.controlTicket;
    if (
      this.stopped ||
      !ownerControl ||
      this.control !== ownerControl ||
      !controlTicket ||
      this.standbyLimit <= 0
    ) {
      return;
    }
    const needed = this.standbyLimit - (this.standby.size + this.standbyPending);
    for (let i = 0; i < needed; i += 1) {
      void this.openStandby(ownerControl, controlTicket);
    }
  }

  private async openStandby(ownerControl: WebSocket, controlTicket: AdmissionTicket): Promise<void> {
    const generation = this.generation;
    const stale = () =>
      this.stopped ||
      this.generation !== generation ||
      this.standbyControl !== ownerControl ||
      this.control !== ownerControl;
    this.standbyPending += 1;
    let ticket: AdmissionTicket | null;
    try {
      ticket = await this.ticketForWorker(controlTicket);
    } catch {
      ticket = null;
    } finally {
      this.standbyPending -= 1;
    }
    if (stale() || this.standby.size >= this.standbyLimit) return;
    if (!ticket) {
      this.scheduleStandbyReplenish(ownerControl);
      return;
    }
    const url = relayUrl(ticket.relayUrl);
    const ws = new WebSocket(url, RELAY_SUBPROTOCOL, {
      maxPayload: RELAY_MAX_MESSAGE_BYTES,
      handshakeTimeout: this.options.dialTimeoutMs ?? 10_000,
      ...this.wsAgentOption(url),
    });
    this.standby.add(ws);
    const onMessage = (raw: WebSocket.RawData, isBinary: boolean) => {
      if (isBinary) {
        ws.close(RELAY_CLOSE.badHello, 'binary before ready');
        return;
      }
      const parsed = parseRelayDownstream(raw.toString());
      if (!parsed.ok) {
        ws.close(parsed.close, parsed.error.slice(0, 100));
        return;
      }
      if (parsed.value.t === 'welcome') return;
      if (parsed.value.t !== 'ready') return;
      const msg = parsed.value;
      this.standby.delete(ws);
      if (this.stopped || this.generation !== generation) {
        ws.close(1001, 'stopping');
        return;
      }
      const cls = msg.class;
      if (!msg.session || !cls) {
        ws.close(RELAY_CLOSE.badHello, 'standby ready missing assignment');
        return;
      }
      // Members that don't go together are refused rather than guessed at, as for an `incoming`.
      if (!relayReadyValid(msg)) {
        if (msg.open) this.stats.openRefused += 1;
        else this.stats.doorRefused += 1;
        ws.close(RELAY_CLOSE.badHello, 'standby ready members');
        return;
      }
      // Detach text listener synchronously before handing off so zero binary frames are lost.
      ws.off('message', onMessage);
      this.data.add(ws);
      this.stats.standbyUsed += 1;
      this.replenishStandby();
      try {
        if (msg.open && (cls === 'interactive' || cls === 'bulk')) {
          // An open stream on a standby socket: judged by the control connection that parked it.
          const admitted = this.admitOpen(ownerControl, msg.src);
          if (!admitted.ok) {
            this.stats.openRefused += 1;
            ws.close(
              admitted.reason === 'busy' ? RELAY_CLOSE.rateLimited : RELAY_CLOSE.applianceOffline,
              admitted.reason === 'busy' ? 'refused' : 'open route withdrawn',
            );
            return;
          }
          this.handOpen(
            ws,
            {
              src: admitted.src,
              release: admitted.release,
              door: admitted.door,
              origin: msg.origin ?? null,
              pid: admitted.pid,
              generation: admitted.generation,
            },
            cls,
          );
        } else if (cls === 'web' || cls === 'acme') {
          const door = this.options.door;
          const src = msg.src;
          const release =
            door && this.declared.includes(cls) && src && isIP(src) ? door.admit(cls, src) : null;
          if (!door || !src || !release) {
            this.stats.doorRefused += 1;
            ws.close(RELAY_CLOSE.rateLimited, 'refused');
            return;
          }
          this.stats.doorStreams += 1;
          const stream = new RelayDuplex(ws, { remote: src, local: 'door' });
          stream.once('close', release);
          door.onStream(stream, cls, src);
        } else {
          if (!this.options.accept()) {
            this.stats.refused += 1;
            ws.close(RELAY_CLOSE.rateLimited, 'capacity');
            return;
          }
          this.options.onStream(nodeWebSocketByteStream(ws as never));
        }
      } catch (err) {
        this.stats.dataFailures += 1;
        this.options.log.warn({ err: String(err) }, 'relay standby data connection failed');
        ws.close(1011, 'failed');
      }
    };
    ws.on('open', () => {
      if (stale()) {
        ws.close(1000, 'standby stale');
        return;
      }
      this.standbyAttempt = 0;
      this.stats.standbyConnected += 1;
      ws.send(
        JSON.stringify(
          RelayHello.parse({
            t: 'hello',
            v: RELAY_PROTOCOL_VERSION,
            ticket: ticket.ticket,
            class: 'interactive',
            standby: true,
          }),
        ),
      );
    });
    ws.on('message', onMessage);
    ws.on('close', (code) => {
      const wasStandby = this.standby.delete(ws);
      this.data.delete(ws);
      if (code === RELAY_CLOSE.badTicket) this.ticket = null;
      if (wasStandby && !stale()) {
        this.scheduleStandbyReplenish(ownerControl);
      }
    });
    ws.on('error', () => {
      this.invalidateDnsFor(url);
    });
  }
}

/** The relay endpoint: the ticket's URL, with `/v1/connect` when it names only the host. */
export function relayUrl(url: string): string {
  const u = new URL(url);
  if (u.pathname === '/' || u.pathname === '') u.pathname = RELAY_PATH;
  return u.toString();
}
