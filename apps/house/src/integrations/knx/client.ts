// KNXnet/IP discovery, unicast interface probing, and live bus client (UDP tunnelling, TCP tunnelling,
// and UDP multicast routing). Keeps strictly one tunnel connection per instance and reconnects with backoff.
import { type ActionDeadline, tooLate } from '../deadline.js';
import type { IntegrationContext } from '../integration.js';
import {
  ApciType,
  buildCemiGroupTelegram,
  buildConnectionStateRequest,
  buildConnectRequest,
  buildDescriptionRequest,
  buildDisconnectRequest,
  buildDisconnectResponse,
  buildRoutingIndication,
  buildSearchRequest,
  buildSearchRequestExtended,
  buildTunnellingAck,
  buildTunnellingRequest,
  CemiMessageCode,
  HostProtocol,
  KNX_DEFAULT_PORT,
  KNX_DISCOVERY_PORT,
  KNX_MULTICAST_ADDRESS,
  type KnxCemiTelegram,
  type KnxDescriptionDibs,
  type KnxHPAI,
  KnxStatus,
  KnxTcpFramer,
  knxStatusName,
  parseConnectionStateResponse,
  parseConnectResponse,
  parseDescriptionResponse,
  parseDisconnectRequest,
  parseKnxFrame,
  parseRoutingBusy,
  parseRoutingIndication,
  parseSearchResponse,
  parseTunnellingAck,
  parseTunnellingRequest,
  ServiceFamily,
  ServiceType,
} from './protocol.js';
import type { KnxTcpSocket, KnxTransportFactory, KnxUdpSocket } from './transport.js';

export type KnxConnectionMode = 'tunnel_udp' | 'tunnel_tcp' | 'routing';

export interface DiscoveredKnxInterface {
  /** Stable unique key derived from KNX serial number, else MAC, else host:port. */
  key: string;
  name: string;
  host: string;
  port: number;
  individualAddress: string;
  serialNumber: string;
  macAddress: string;
  multicastAddress: string;
  supportsTunnelling: boolean;
  supportsTcpTunnelling: boolean;
  supportsRouting: boolean;
  /** True when the interface advertises KNX IP Security (family 0x09 or secured service families). */
  secure: boolean;
  /** True when the interface offers no plain (unsecured) tunnelling or routing. */
  secureOnly: boolean;
}

export type KnxProbeResult =
  | { ok: true; iface: DiscoveredKnxInterface }
  | {
      ok: false;
      reason: 'not_reached' | 'secure_only' | 'no_more_connections' | 'unsupported';
      detail: string | null;
    };

export interface KnxSendOptions {
  destinationAddress: string;
  apci: number;
  shortData?: number;
  payload?: Uint8Array;
  /** True for ordinary commands (allows 1 UDP ACK retry); false for doors/gates (never resend). */
  retry: boolean;
  /** When true, wait for L_Data.con on tunnels; false for GroupValue_Read where ACK is enough. */
  expectConfirm: boolean;
  /**
   * The action it belongs to: sent (and resent) only before its `notAfter` and while its signal is quiet. Otherwise
   * it leaves the queue unsent (`not_reached`).
   */
  deadline?: ActionDeadline;
}

export type KnxSendOutcome =
  | { outcome: 'done'; detail: null }
  | { outcome: 'not_confirmed'; detail: string | null }
  | { outcome: 'failed'; reason: 'not_reached' | 'refused'; detail: string | null };

const DISCOVERY_WAIT_MS = 2000;
const PROBE_TIMEOUT_MS = 2500;
const CONNECT_TIMEOUT_MS = 3000;
const ACK_TIMEOUT_MS = 1000;
const CONFIRM_TIMEOUT_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 60_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const MAX_MISSED_HEARTBEATS = 3;
const RECONNECT_INITIAL_MS = 1000;
const RECONNECT_MAX_MS = 30_000;
const DEFAULT_ROUTING_SOURCE = '15.15.250';

function stableInterfaceKey(dibs: KnxDescriptionDibs, host: string, port: number): string {
  const serial = dibs.deviceInfo?.serialNumber ?? '';
  if (serial && !/^0+$/.test(serial)) return `knx:${serial}`;
  const mac = dibs.deviceInfo?.macAddress ?? '';
  if (mac && mac !== '00:00:00:00:00:00') return `knx:mac:${mac.replaceAll(':', '')}`;
  return `knx:${host}:${port}`;
}

/** Builds a DiscoveredKnxInterface from parsed DIBs and peer endpoint. */
export function describeKnxInterface(
  dibs: KnxDescriptionDibs,
  host: string,
  port: number,
): DiscoveredKnxInterface {
  const info = dibs.deviceInfo;
  const tunnelVer = dibs.supportedFamilies.get(ServiceFamily.TUNNELLING) ?? 0;
  const supportsTunnelling = tunnelVer > 0;
  const supportsTcpTunnelling = tunnelVer >= 2;
  const supportsRouting = dibs.supportedFamilies.has(ServiceFamily.ROUTING);
  const hasSecurity = dibs.supportedFamilies.has(ServiceFamily.SECURITY) || dibs.securedFamilies.size > 0;
  const tunnellingSecured = dibs.securedFamilies.has(ServiceFamily.TUNNELLING);
  const routingSecured = dibs.securedFamilies.has(ServiceFamily.ROUTING);

  const canPlainTunnel = supportsTunnelling && !tunnellingSecured;
  const canPlainRoute = supportsRouting && !routingSecured;
  const secureOnly = hasSecurity && !canPlainTunnel && !canPlainRoute;

  const fallbackName = `KNX/IP (${host})`;
  return {
    key: stableInterfaceKey(dibs, host, port),
    name: (info?.friendlyName || fallbackName).slice(0, 120),
    host,
    port,
    individualAddress: info?.individualAddress ?? '0.0.0',
    serialNumber: info?.serialNumber ?? '',
    macAddress: info?.macAddress ?? '',
    multicastAddress:
      info?.multicastAddress && info.multicastAddress !== '0.0.0.0'
        ? info.multicastAddress
        : KNX_MULTICAST_ADDRESS,
    supportsTunnelling,
    supportsTcpTunnelling,
    supportsRouting,
    secure: hasSecurity,
    secureOnly,
  };
}

function mergeDiscovered(a: DiscoveredKnxInterface, b: DiscoveredKnxInterface): DiscoveredKnxInterface {
  const supportsTunnelling = a.supportsTunnelling || b.supportsTunnelling;
  const supportsTcpTunnelling = a.supportsTcpTunnelling || b.supportsTcpTunnelling;
  const supportsRouting = a.supportsRouting || b.supportsRouting;
  const secure = a.secure || b.secure;
  // Extended search response carries DIB 0x08 (secured families); if either response marks secureOnly, honor it.
  const secureOnly = a.secureOnly || b.secureOnly;
  return {
    ...a,
    name: b.name || a.name,
    host: b.host || a.host,
    port: b.port || a.port,
    individualAddress: b.individualAddress !== '0.0.0' ? b.individualAddress : a.individualAddress,
    multicastAddress: b.multicastAddress || a.multicastAddress,
    supportsTunnelling,
    supportsTcpTunnelling,
    supportsRouting,
    secure,
    secureOnly,
  };
}

export function udpHpaiForPeer(sock: KnxUdpSocket, peerHost: string): KnxHPAI {
  const local = sock.localAddressForPeer ? sock.localAddressForPeer(peerHost) : sock.localAddress();
  return { protocol: HostProtocol.IPV4_UDP, host: local.host, port: local.port };
}

/**
 * Sends KNX/IP Search Request (v1 + v2 extended) to the KNX multicast group from the declared
 * discovery port (3672) on each home-network interface and collects unicast responses.
 * Always closes its socket when `waitMs` elapses or `ctx.signal` aborts.
 */
export async function discoverKnxInterfaces(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  waitMs = DISCOVERY_WAIT_MS,
): Promise<DiscoveredKnxInterface[]> {
  if (ctx.signal.aborted) return [];
  let sock: KnxUdpSocket;
  try {
    // Bind the declared discovery UDP port so unicast SEARCH_RESPONSE replies pass the house firewall.
    sock = await transport.openUdp({ port: KNX_DISCOVERY_PORT, signal: ctx.signal });
  } catch (err) {
    ctx.log.warn('knx: failed to open discovery socket', { error: String(err) });
    return [];
  }

  const found = new Map<string, DiscoveredKnxInterface>();
  try {
    const endpoints = sock.localAddresses ? sock.localAddresses() : [sock.localAddress()];

    sock.onMessage((data, rinfo) => {
      const frame = parseKnxFrame(data);
      if (!frame) return;
      if (
        frame.serviceType !== ServiceType.SEARCH_RESPONSE &&
        frame.serviceType !== ServiceType.SEARCH_RESPONSE_EXTENDED
      ) {
        return;
      }
      const parsed = parseSearchResponse(frame.body);
      if (!parsed) return;
      const host = parsed.hpai.host !== '0.0.0.0' ? parsed.hpai.host : rinfo.address;
      const port = parsed.hpai.port > 0 ? parsed.hpai.port : rinfo.port || KNX_DEFAULT_PORT;
      const iface = describeKnxInterface(parsed.dibs, host, port);
      const prev = found.get(iface.key);
      found.set(iface.key, prev ? mergeDiscovered(prev, iface) : iface);
    });
    sock.onError(() => {
      // Discovery ignores transient socket errors and returns what was collected.
    });

    for (const local of endpoints) {
      if (local.host && local.host !== '0.0.0.0') {
        sock.setMulticastInterface?.(local.host);
      }
      const hpai: KnxHPAI = { protocol: HostProtocol.IPV4_UDP, host: local.host, port: local.port };
      await sock.send(buildSearchRequest(hpai), KNX_DEFAULT_PORT, KNX_MULTICAST_ADDRESS).catch(() => {});
      await sock
        .send(buildSearchRequestExtended(hpai), KNX_DEFAULT_PORT, KNX_MULTICAST_ADDRESS)
        .catch(() => {});
    }

    await waitWithAbort(ctx, waitMs);
  } finally {
    sock.close();
  }

  return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Probes a single KNX/IP interface via DESCRIPTION_REQUEST (and optional test CONNECT/DISCONNECT)
 * over UDP or TCP to verify reachability, supported services, and whether it is secure-only.
 */
export async function probeKnxInterface(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  opts: {
    host: string;
    port: number;
    mode: 'auto' | KnxConnectionMode;
    verifyTunnel?: boolean;
    timeoutMs?: number;
  },
): Promise<KnxProbeResult> {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  if (opts.mode === 'tunnel_tcp') {
    return probeTcpInterface(ctx, transport, opts.host, opts.port, Boolean(opts.verifyTunnel), timeoutMs);
  }
  return probeUdpInterface(
    ctx,
    transport,
    opts.host,
    opts.port,
    opts.mode,
    Boolean(opts.verifyTunnel),
    timeoutMs,
  );
}

async function probeUdpInterface(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  host: string,
  port: number,
  mode: 'auto' | KnxConnectionMode,
  verifyTunnel: boolean,
  timeoutMs: number,
): Promise<KnxProbeResult> {
  let sock: KnxUdpSocket;
  try {
    sock = await transport.openUdp({ signal: ctx.signal });
  } catch (err) {
    return { ok: false, reason: 'not_reached', detail: err instanceof Error ? err.message : null };
  }

  try {
    const hpai = udpHpaiForPeer(sock, host);
    const messageListeners: ((data: Uint8Array) => void)[] = [];
    const errorListeners: (() => void)[] = [];
    sock.onMessage((data) => {
      for (const fn of [...messageListeners]) fn(data);
    });
    sock.onError(() => {
      for (const fn of [...errorListeners]) fn();
    });

    const dibs = await new Promise<KnxDescriptionDibs | null>((resolve) => {
      let done = false;
      const finish = (val: KnxDescriptionDibs | null) => {
        if (done) return;
        done = true;
        timer.cancel();
        ctx.signal.removeEventListener('abort', onAbort);
        const mi = messageListeners.indexOf(onMsg);
        if (mi >= 0) messageListeners.splice(mi, 1);
        const ei = errorListeners.indexOf(onErr);
        if (ei >= 0) errorListeners.splice(ei, 1);
        resolve(val);
      };
      const onAbort = () => finish(null);
      const onErr = () => finish(null);
      const onMsg = (data: Uint8Array) => {
        const frame = parseKnxFrame(data);
        if (!frame) return;
        if (frame.serviceType === ServiceType.DESCRIPTION_RESPONSE) {
          finish(parseDescriptionResponse(frame.body));
        } else if (frame.serviceType === ServiceType.SEARCH_RESPONSE_EXTENDED) {
          const sr = parseSearchResponse(frame.body);
          if (sr) finish(sr.dibs);
        }
      };
      messageListeners.push(onMsg);
      errorListeners.push(onErr);
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      const timer = ctx.setTimeout(() => finish(null), timeoutMs);

      void sock.send(buildDescriptionRequest(hpai), port, host).catch(() => finish(null));
    });

    if (!dibs) {
      return { ok: false, reason: 'not_reached', detail: null };
    }

    const iface = describeKnxInterface(dibs, host, port);
    if (iface.secureOnly) {
      return { ok: false, reason: 'secure_only', detail: iface.name };
    }
    if (mode === 'routing' && !iface.supportsRouting) {
      return { ok: false, reason: 'unsupported', detail: iface.name };
    }
    if (mode === 'tunnel_udp' && !iface.supportsTunnelling) {
      return { ok: false, reason: 'unsupported', detail: iface.name };
    }
    if (!iface.supportsTunnelling && !iface.supportsRouting) {
      return { ok: false, reason: 'unsupported', detail: iface.name };
    }

    if (verifyTunnel && mode !== 'routing' && iface.supportsTunnelling) {
      const check = await verifyUdpTunnelSlot(ctx, sock, messageListeners, hpai, host, port, timeoutMs);
      if (!check.ok) return check;
    }

    return { ok: true, iface };
  } finally {
    sock.close();
  }
}

async function verifyUdpTunnelSlot(
  ctx: IntegrationContext,
  sock: KnxUdpSocket,
  messageListeners: ((data: Uint8Array) => void)[],
  hpai: KnxHPAI,
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ ok: true } | Extract<KnxProbeResult, { ok: false }>> {
  const resp = await new Promise<ReturnType<typeof parseConnectResponse> | 'timeout'>((resolve) => {
    let done = false;
    const finish = (v: ReturnType<typeof parseConnectResponse> | 'timeout') => {
      if (done) return;
      done = true;
      timer.cancel();
      ctx.signal.removeEventListener('abort', onAbort);
      const mi = messageListeners.indexOf(onMsg);
      if (mi >= 0) messageListeners.splice(mi, 1);
      resolve(v);
    };
    const onAbort = () => finish('timeout');
    const onMsg = (data: Uint8Array) => {
      const frame = parseKnxFrame(data);
      if (!frame || frame.serviceType !== ServiceType.CONNECT_RESPONSE) return;
      finish(parseConnectResponse(frame.body));
    };
    messageListeners.push(onMsg);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    const timer = ctx.setTimeout(() => finish('timeout'), timeoutMs);

    void sock.send(buildConnectRequest(hpai, hpai), port, host).catch(() => finish('timeout'));
  });

  if (resp === 'timeout' || !resp) {
    return { ok: false, reason: 'not_reached', detail: null };
  }
  if (resp.status === KnxStatus.E_NO_ERROR) {
    // Release the scarce tunnel slot immediately after probing.
    await sock.send(buildDisconnectRequest(resp.channelId, hpai), port, host).catch(() => {});
    return { ok: true };
  }
  if (
    resp.status === KnxStatus.E_NO_MORE_CONNECTIONS ||
    resp.status === KnxStatus.E_NO_MORE_UNIQUE_CONNECTIONS
  ) {
    return { ok: false, reason: 'no_more_connections', detail: knxStatusName(resp.status) };
  }
  if (
    resp.status === KnxStatus.E_AUTHORISATION_ERROR ||
    resp.status === KnxStatus.E_CONNECTION_TYPE ||
    resp.status === KnxStatus.E_CONNECTION_OPTION
  ) {
    return { ok: false, reason: 'secure_only', detail: knxStatusName(resp.status) };
  }
  return { ok: false, reason: 'unsupported', detail: knxStatusName(resp.status) };
}

async function probeTcpInterface(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  host: string,
  port: number,
  verifyTunnel: boolean,
  timeoutMs: number,
): Promise<KnxProbeResult> {
  let sock: KnxTcpSocket;
  try {
    sock = await transport.openTcp({ host, port, timeoutMs, signal: ctx.signal });
  } catch (err) {
    return { ok: false, reason: 'not_reached', detail: err instanceof Error ? err.message : null };
  }

  try {
    const tcpHpai: KnxHPAI = { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 };
    const framer = new KnxTcpFramer();
    const frameWaiters: ((serviceType: number, body: Uint8Array) => void)[] = [];

    sock.onData((chunk) => {
      const { frames } = framer.push(chunk);
      for (const raw of frames) {
        const parsed = parseKnxFrame(raw);
        if (!parsed) continue;
        for (const fn of [...frameWaiters]) fn(parsed.serviceType, parsed.body);
      }
    });

    const waitFrame = <T>(expectedType: number, parse: (body: Uint8Array) => T | null): Promise<T | null> =>
      new Promise((resolve) => {
        let done = false;
        const finish = (v: T | null) => {
          if (done) return;
          done = true;
          timer.cancel();
          ctx.signal.removeEventListener('abort', onAbort);
          const idx = frameWaiters.indexOf(onFrame);
          if (idx >= 0) frameWaiters.splice(idx, 1);
          resolve(v);
        };
        const onFrame = (st: number, body: Uint8Array) => {
          if (st !== expectedType) return;
          finish(parse(body));
        };
        const onAbort = () => finish(null);
        frameWaiters.push(onFrame);
        ctx.signal.addEventListener('abort', onAbort, { once: true });
        const timer = ctx.setTimeout(() => finish(null), timeoutMs);
        sock.onClose(() => finish(null));
        sock.onError(() => finish(null));
      });

    const descPromise = waitFrame(ServiceType.DESCRIPTION_RESPONSE, parseDescriptionResponse);
    await sock.write(buildDescriptionRequest(tcpHpai));
    const dibs = await descPromise;
    if (!dibs) return { ok: false, reason: 'not_reached', detail: null };

    const iface = describeKnxInterface(dibs, host, port);
    if (iface.secureOnly) return { ok: false, reason: 'secure_only', detail: iface.name };
    if (!iface.supportsTunnelling) return { ok: false, reason: 'unsupported', detail: iface.name };

    if (verifyTunnel) {
      const connPromise = waitFrame(ServiceType.CONNECT_RESPONSE, parseConnectResponse);
      await sock.write(buildConnectRequest(tcpHpai, tcpHpai));
      const resp = await connPromise;
      if (!resp) return { ok: false, reason: 'not_reached', detail: null };
      if (resp.status === KnxStatus.E_NO_ERROR) {
        await sock.write(buildDisconnectRequest(resp.channelId, tcpHpai)).catch(() => {});
      } else if (
        resp.status === KnxStatus.E_NO_MORE_CONNECTIONS ||
        resp.status === KnxStatus.E_NO_MORE_UNIQUE_CONNECTIONS
      ) {
        return { ok: false, reason: 'no_more_connections', detail: knxStatusName(resp.status) };
      } else if (
        resp.status === KnxStatus.E_AUTHORISATION_ERROR ||
        resp.status === KnxStatus.E_CONNECTION_TYPE
      ) {
        return { ok: false, reason: 'secure_only', detail: knxStatusName(resp.status) };
      } else {
        return { ok: false, reason: 'unsupported', detail: knxStatusName(resp.status) };
      }
    }

    return { ok: true, iface };
  } catch (err) {
    return { ok: false, reason: 'not_reached', detail: err instanceof Error ? err.message : null };
  } finally {
    sock.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Live KNX Bus Client (one connection per instance, with reconnect backoff)
// ---------------------------------------------------------------------------------------------------------------

export interface KnxBusClientOptions {
  mode: KnxConnectionMode;
  host: string;
  port: number;
  multicastAddress: string;
  /** Client's own individual address for multicast routing indications (default 15.15.250; never the router's). */
  sourceAddress?: string;
  /** `fromSelf` is true for our own confirmed/sent writes reflected locally (does not prove remote bus replies). */
  onTelegram(telegram: KnxCemiTelegram, fromSelf: boolean): void;
  onHealth(connected: boolean): void;
}

interface PendingSend {
  opts: KnxSendOptions;
  resolve(res: KnxSendOutcome): void;
}

const LATE: KnxSendOutcome = { outcome: 'failed', reason: 'not_reached', detail: null };

interface InFlightTunnelSend {
  seq: number;
  destinationAddress: string;
  apci: number;
  retry: boolean;
  /** Its action's deadline: no resend after it. */
  deadline: ActionDeadline | null;
  expectConfirm: boolean;
  attempts: number;
  sent: boolean;
  acked: boolean;
  frame: Uint8Array;
  ackTimer: { cancel(): void } | null;
  confirmTimer: { cancel(): void } | null;
  resolve(res: KnxSendOutcome): void;
}

/**
 * Manages a single KNX/IP connection (UDP tunnel, TCP tunnel, or UDP multicast router),
 * serializes outgoing telegrams, monitors heartbeats, and reconnects with exponential backoff.
 */
export class KnxBusClient {
  private readonly ctx: IntegrationContext;
  private readonly transport: KnxTransportFactory;
  private readonly opts: KnxBusClientOptions;
  private readonly routingSource: string;

  private stopped = false;
  private connected = false;
  private lastReportedHealth: boolean | null = null;
  private reconnectDelayMs = RECONNECT_INITIAL_MS;
  private reconnectTimer: { cancel(): void } | null = null;
  private heartbeatTimer: { cancel(): void } | null = null;
  private heartbeatReplyTimer: { cancel(): void } | null = null;
  private missedHeartbeats = 0;

  private udpSock: KnxUdpSocket | null = null;
  private tcpSock: KnxTcpSocket | null = null;
  private tcpFramer = new KnxTcpFramer();
  private channelId: number | null = null;
  private dataEndpoint: { host: string; port: number } | null = null;
  private sendSeq = 0;
  private recvSeq = 0;
  private routingBusyUntil = 0;

  private sendQueue: PendingSend[] = [];
  private inFlight: InFlightTunnelSend | null = null;
  private connectWaiter: ((resp: ReturnType<typeof parseConnectResponse>) => void) | null = null;
  private readonly onAbort = () => {
    void this.stop();
  };

  constructor(ctx: IntegrationContext, transport: KnxTransportFactory, opts: KnxBusClientOptions) {
    this.ctx = ctx;
    this.transport = transport;
    this.opts = opts;
    this.routingSource = opts.sourceAddress ?? DEFAULT_ROUTING_SOURCE;
    this.ctx.signal.addEventListener('abort', this.onAbort, { once: true });
  }

  isConnected(): boolean {
    return this.connected && !this.stopped;
  }

  /** Connects to the bus (or begins reconnect loop on initial failure). */
  async start(): Promise<void> {
    if (this.stopped) return;
    const ok = await this.connectOnce();
    if (!ok && !this.stopped) {
      this.reportHealth(false);
      this.scheduleReconnect();
    }
  }

  /** Sends a group value read/write telegram; queued so only one tunnel request is in flight at a time. */
  sendGroupTelegram(opts: KnxSendOptions): Promise<KnxSendOutcome> {
    if (this.stopped || !this.connected) {
      return Promise.resolve({ outcome: 'failed', reason: 'not_reached', detail: null });
    }
    const deadline = opts.deadline;
    if (deadline && tooLate(deadline, this.ctx.now())) return Promise.resolve(LATE);
    if (this.opts.mode === 'routing') {
      return this.sendRoutingTelegram(opts);
    }
    return new Promise((resolve) => {
      const pending: PendingSend = { opts, resolve };
      if (deadline) {
        // Given up while it waits behind other telegrams: it leaves the queue at once, unsent.
        const onAbort = () => {
          const at = this.sendQueue.indexOf(pending);
          if (at >= 0) {
            this.sendQueue.splice(at, 1);
            resolve(LATE);
          }
        };
        deadline.signal.addEventListener('abort', onAbort, { once: true });
        pending.resolve = (res) => {
          deadline.signal.removeEventListener('abort', onAbort);
          resolve(res);
        };
      }
      this.sendQueue.push(pending);
      this.drainTunnelQueue();
    });
  }

  /** Sends DISCONNECT_REQUEST (for tunnels), closes sockets, and stops all timers. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.ctx.signal.removeEventListener('abort', this.onAbort);
    this.clearReconnectTimer();
    this.clearHeartbeatTimers();
    this.failPendingSends('not_reached', null);

    const ch = this.channelId;
    this.channelId = null;
    this.connected = false;

    if (ch !== null && this.udpSock && this.opts.mode === 'tunnel_udp') {
      const hpai = udpHpaiForPeer(this.udpSock, this.opts.host);
      await this.udpSock
        .send(buildDisconnectRequest(ch, hpai), this.opts.port, this.opts.host)
        .catch(() => {});
    } else if (ch !== null && this.tcpSock && this.opts.mode === 'tunnel_tcp') {
      const tcpHpai: KnxHPAI = { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 };
      await this.tcpSock.write(buildDisconnectRequest(ch, tcpHpai)).catch(() => {});
    }

    this.closeSockets();
  }

  private reportHealth(healthy: boolean): void {
    if (this.stopped) return;
    if (this.lastReportedHealth === healthy) return;
    this.lastReportedHealth = healthy;
    this.opts.onHealth(healthy);
  }

  private closeSockets(): void {
    if (this.udpSock) {
      this.udpSock.close();
      this.udpSock = null;
    }
    if (this.tcpSock) {
      this.tcpSock.close();
      this.tcpSock = null;
    }
    this.tcpFramer.reset();
    this.dataEndpoint = null;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      this.reconnectTimer.cancel();
      this.reconnectTimer = null;
    }
  }

  private clearHeartbeatTimers(): void {
    if (this.heartbeatTimer) {
      this.heartbeatTimer.cancel();
      this.heartbeatTimer = null;
    }
    if (this.heartbeatReplyTimer) {
      this.heartbeatReplyTimer.cancel();
      this.heartbeatReplyTimer = null;
    }
  }

  private failPendingSends(reason: 'not_reached' | 'refused', detail: string | null): void {
    if (this.inFlight) {
      const cur = this.inFlight;
      this.inFlight = null;
      cur.ackTimer?.cancel();
      cur.confirmTimer?.cancel();
      // Any frame already put on the wire without an ACK or confirmation may have acted on the bus.
      cur.resolve(
        cur.sent || cur.acked ? { outcome: 'not_confirmed', detail } : { outcome: 'failed', reason, detail },
      );
    }
    while (this.sendQueue.length > 0) {
      const next = this.sendQueue.shift() as PendingSend;
      next.resolve({ outcome: 'failed', reason, detail });
    }
  }

  private handleDisconnect(reason: string, sendBestEffortDisconnect = false): void {
    if (this.stopped) return;
    this.ctx.log.warn('knx: connection lost', { mode: this.opts.mode, reason });
    const oldChannel = this.channelId;
    this.connected = false;
    this.channelId = null;
    this.clearHeartbeatTimers();
    this.failPendingSends('not_reached', null);

    // Best-effort DISCONNECT_REQUEST before closing so a one-slot gateway frees our channel immediately.
    if (sendBestEffortDisconnect && oldChannel !== null) {
      if (this.opts.mode === 'tunnel_udp' && this.udpSock) {
        const oldSock = this.udpSock;
        this.udpSock = null;
        this.dataEndpoint = null;
        const hpai = udpHpaiForPeer(oldSock, this.opts.host);
        void oldSock
          .send(buildDisconnectRequest(oldChannel, hpai), this.opts.port, this.opts.host)
          .catch(() => {})
          .finally(() => oldSock.close());
      } else if (this.opts.mode === 'tunnel_tcp' && this.tcpSock) {
        const oldSock = this.tcpSock;
        this.tcpSock = null;
        this.tcpFramer.reset();
        const tcpHpai: KnxHPAI = { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 };
        void oldSock
          .write(buildDisconnectRequest(oldChannel, tcpHpai))
          .catch(() => {})
          .finally(() => oldSock.close());
      }
    }

    this.closeSockets();
    this.reportHealth(false);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(RECONNECT_MAX_MS, this.reconnectDelayMs * 2);
    this.reconnectTimer = this.ctx.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      void this.connectOnce().then((ok) => {
        if (!ok && !this.stopped) {
          this.reportHealth(false);
          this.scheduleReconnect();
        }
      });
    }, delay);
  }

  private async connectOnce(): Promise<boolean> {
    if (this.stopped) return false;
    // Ensure any stale socket is closed before opening a new connection (never hold two tunnel slots).
    this.closeSockets();
    this.clearHeartbeatTimers();
    this.channelId = null;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.missedHeartbeats = 0;

    if (this.opts.mode === 'routing') {
      return this.connectRouting();
    }
    if (this.opts.mode === 'tunnel_tcp') {
      return this.connectTcpTunnel();
    }
    return this.connectUdpTunnel();
  }

  private async connectRouting(): Promise<boolean> {
    let sock: KnxUdpSocket;
    try {
      sock = await this.transport.openUdp({
        port: this.opts.port,
        multicastGroup: this.opts.multicastAddress,
        signal: this.ctx.signal,
      });
    } catch (err) {
      this.ctx.log.warn('knx: failed to open routing socket', { error: String(err) });
      return false;
    }
    if (this.stopped) {
      sock.close();
      return false;
    }
    this.udpSock = sock;
    sock.onMessage((data) => this.onRoutingPacket(data));
    sock.onError((err) => this.handleDisconnect(err.message));

    this.connected = true;
    this.reconnectDelayMs = RECONNECT_INITIAL_MS;
    this.reportHealth(true);
    return true;
  }

  private onRoutingPacket(data: Uint8Array): void {
    if (this.stopped) return;
    const frame = parseKnxFrame(data);
    if (!frame) return;
    if (frame.serviceType === ServiceType.ROUTING_BUSY) {
      const busy = parseRoutingBusy(frame.body);
      if (busy && busy.waitTimeMs > 0) {
        this.routingBusyUntil = Math.max(this.routingBusyUntil, this.ctx.now() + busy.waitTimeMs);
      }
      return;
    }
    if (frame.serviceType !== ServiceType.ROUTING_INDICATION) return;
    const cemi = parseRoutingIndication(frame.body);
    if (!cemi?.isGroupAddress) return;
    if (cemi.sourceAddress === this.routingSource) return;
    if (cemi.messageCode === CemiMessageCode.L_DATA_IND) {
      this.deliverTelegram(cemi, false);
    }
  }

  private async sendRoutingTelegram(opts: KnxSendOptions): Promise<KnxSendOutcome> {
    if (!this.udpSock || this.stopped || !this.connected) {
      return { outcome: 'failed', reason: 'not_reached', detail: null };
    }
    const waitMs = Math.min(this.routingBusyUntil - this.ctx.now(), CONFIRM_TIMEOUT_MS);
    if (waitMs > 0) {
      // The bus asked senders to hold back; a telegram that could only go after its action's deadline doesn't go.
      if (opts.deadline && tooLate(opts.deadline, this.ctx.now() + waitMs)) return LATE;
      await waitWithAbort(this.ctx, waitMs);
      if (this.stopped || !this.connected || !this.udpSock) {
        return { outcome: 'failed', reason: 'not_reached', detail: null };
      }
      if (opts.deadline && tooLate(opts.deadline, this.ctx.now())) return LATE;
    }
    try {
      const cemiBytes = buildCemiGroupTelegram({
        messageCode: CemiMessageCode.L_DATA_IND,
        sourceAddress: this.routingSource,
        destinationAddress: opts.destinationAddress,
        apci: opts.apci,
        shortData: opts.shortData,
        payload: opts.payload,
      });
      await this.udpSock.send(buildRoutingIndication(cemiBytes), this.opts.port, this.opts.multicastAddress);
      if (opts.apci === ApciType.GROUP_VALUE_WRITE) {
        // Reflect our own sent write locally so capabilities without a status address update their state.
        this.deliverTelegram(
          {
            messageCode: CemiMessageCode.L_DATA_IND,
            confirmError: false,
            sourceAddress: this.routingSource,
            destinationAddress: opts.destinationAddress,
            isGroupAddress: true,
            apci: opts.apci,
            shortData: opts.shortData ?? 0,
            payload: opts.payload ?? new Uint8Array(0),
          },
          true,
        );
      }
      return { outcome: 'done', detail: null };
    } catch (err) {
      return { outcome: 'failed', reason: 'not_reached', detail: err instanceof Error ? err.message : null };
    }
  }

  private async connectUdpTunnel(): Promise<boolean> {
    let sock: KnxUdpSocket;
    try {
      sock = await this.transport.openUdp({ signal: this.ctx.signal });
    } catch (err) {
      this.ctx.log.warn('knx: failed to open UDP tunnel socket', { error: String(err) });
      return false;
    }
    if (this.stopped) {
      sock.close();
      return false;
    }
    this.udpSock = sock;
    sock.onMessage((data) => this.onTunnelFrameBytes(data, 'udp'));
    sock.onError((err) => this.handleDisconnect(err.message));

    const hpai = udpHpaiForPeer(sock, this.opts.host);

    const resp = await this.awaitConnectResponse(() =>
      sock.send(buildConnectRequest(hpai, hpai), this.opts.port, this.opts.host),
    );
    if (this.stopped) return false;
    if (!resp || resp.status !== KnxStatus.E_NO_ERROR) {
      this.closeSockets();
      return false;
    }

    this.channelId = resp.channelId;
    const ep = resp.dataEndpoint;
    this.dataEndpoint = {
      host: ep && ep.host !== '0.0.0.0' ? ep.host : this.opts.host,
      port: ep && ep.port > 0 ? ep.port : this.opts.port,
    };
    this.connected = true;
    this.reconnectDelayMs = RECONNECT_INITIAL_MS;
    this.startHeartbeat();
    this.reportHealth(true);
    return true;
  }

  private async connectTcpTunnel(): Promise<boolean> {
    let sock: KnxTcpSocket;
    try {
      sock = await this.transport.openTcp({
        host: this.opts.host,
        port: this.opts.port,
        timeoutMs: CONNECT_TIMEOUT_MS,
        signal: this.ctx.signal,
      });
    } catch (err) {
      this.ctx.log.warn('knx: failed to open TCP tunnel socket', { error: String(err) });
      return false;
    }
    if (this.stopped) {
      sock.close();
      return false;
    }
    this.tcpSock = sock;
    this.tcpFramer.reset();
    sock.onData((chunk) => {
      const { frames, overflow } = this.tcpFramer.push(chunk);
      for (const frame of frames) this.onTunnelFrameBytes(frame, 'tcp');
      if (overflow) this.handleDisconnect('malformed TCP stream');
    });
    sock.onClose(() => {
      if (this.tcpSock === sock) this.handleDisconnect('TCP socket closed');
    });
    sock.onError((err) => {
      if (this.tcpSock === sock) this.handleDisconnect(err.message);
    });

    const tcpHpai: KnxHPAI = { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 };
    const resp = await this.awaitConnectResponse(() => sock.write(buildConnectRequest(tcpHpai, tcpHpai)));
    if (this.stopped) return false;
    if (!resp || resp.status !== KnxStatus.E_NO_ERROR) {
      this.closeSockets();
      return false;
    }

    this.channelId = resp.channelId;
    this.connected = true;
    this.reconnectDelayMs = RECONNECT_INITIAL_MS;
    this.startHeartbeat();
    this.reportHealth(true);
    return true;
  }

  private awaitConnectResponse(send: () => Promise<void>): Promise<ReturnType<typeof parseConnectResponse>> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: ReturnType<typeof parseConnectResponse>) => {
        if (done) return;
        done = true;
        timer.cancel();
        this.connectWaiter = null;
        resolve(v);
      };
      this.connectWaiter = finish;
      const timer = this.ctx.setTimeout(() => finish(null), CONNECT_TIMEOUT_MS);
      void send().catch(() => finish(null));
    });
  }

  private onTunnelFrameBytes(raw: Uint8Array, transportKind: 'udp' | 'tcp'): void {
    if (this.stopped) return;
    const frame = parseKnxFrame(raw);
    if (!frame) return;

    if (frame.serviceType === ServiceType.CONNECT_RESPONSE && this.connectWaiter) {
      this.connectWaiter(parseConnectResponse(frame.body));
      return;
    }

    if (frame.serviceType === ServiceType.CONNECTIONSTATE_RESPONSE) {
      const resp = parseConnectionStateResponse(frame.body);
      if (!resp || resp.channelId !== this.channelId) return;
      this.heartbeatReplyTimer?.cancel();
      this.heartbeatReplyTimer = null;
      if (resp.status === KnxStatus.E_NO_ERROR) {
        this.missedHeartbeats = 0;
      } else {
        this.handleDisconnect(`connection state ${knxStatusName(resp.status)}`, true);
      }
      return;
    }

    if (frame.serviceType === ServiceType.DISCONNECT_REQUEST) {
      const req = parseDisconnectRequest(frame.body);
      if (!req || req.channelId !== this.channelId) return;
      const ack = buildDisconnectResponse(req.channelId, KnxStatus.E_NO_ERROR);
      if (transportKind === 'udp' && this.udpSock) {
        void this.udpSock.send(ack, this.opts.port, this.opts.host).catch(() => {});
      } else if (transportKind === 'tcp' && this.tcpSock) {
        void this.tcpSock.write(ack).catch(() => {});
      }
      this.handleDisconnect('gateway disconnected tunnel');
      return;
    }

    if (frame.serviceType === ServiceType.TUNNELLING_ACK && transportKind === 'udp') {
      const ack = parseTunnellingAck(frame.body);
      if (!ack || ack.channelId !== this.channelId) return;
      const flight = this.inFlight;
      if (!flight || flight.seq !== ack.seq) return;
      flight.ackTimer?.cancel();
      flight.ackTimer = null;
      if (ack.status !== KnxStatus.E_NO_ERROR) {
        this.finishInFlight({ outcome: 'failed', reason: 'refused', detail: knxStatusName(ack.status) });
        return;
      }
      flight.acked = true;
      this.sendSeq = (this.sendSeq + 1) & 0xff;
      if (!flight.expectConfirm) {
        this.finishInFlight({ outcome: 'done', detail: null });
        return;
      }
      flight.confirmTimer = this.ctx.setTimeout(() => {
        if (this.inFlight === flight) {
          this.finishInFlight({ outcome: 'not_confirmed', detail: null });
        }
      }, CONFIRM_TIMEOUT_MS);
      return;
    }

    if (frame.serviceType === ServiceType.TUNNELLING_REQUEST) {
      const req = parseTunnellingRequest(frame.body);
      if (!req || req.channelId !== this.channelId) return;

      if (transportKind === 'udp') {
        const expected = this.recvSeq;
        const prevSeq = (expected - 1) & 0xff;
        if (req.seq === expected) {
          this.recvSeq = (expected + 1) & 0xff;
          this.sendUdpAck(req.channelId, req.seq);
        } else if (req.seq === prevSeq) {
          // Duplicate frame: acknowledge so gateway stops retransmitting, do not redeliver.
          this.sendUdpAck(req.channelId, req.seq);
          return;
        } else {
          // Out-of-sequence frame: ignore per KNXnet/IP 03_08_04.
          return;
        }
      }

      if (req.cemi.messageCode === CemiMessageCode.L_DATA_CON) {
        const flight = this.inFlight;
        if (
          flight &&
          flight.destinationAddress === req.cemi.destinationAddress &&
          flight.apci === req.cemi.apci
        ) {
          if (req.cemi.confirmError) {
            this.finishInFlight({ outcome: 'failed', reason: 'refused', detail: 'L_Data.con error' });
          } else {
            // Treat a positive L_Data.con write like an incoming write so statusless switches update state.
            if (req.cemi.isGroupAddress && req.cemi.apci === ApciType.GROUP_VALUE_WRITE) {
              this.deliverTelegram(req.cemi, true);
            }
            this.finishInFlight({ outcome: 'done', detail: null });
          }
        }
        return;
      }

      if (req.cemi.messageCode === CemiMessageCode.L_DATA_IND && req.cemi.isGroupAddress) {
        this.deliverTelegram(req.cemi, false);
      }
    }
  }

  private sendUdpAck(channelId: number, seq: number): void {
    if (!this.udpSock || !this.dataEndpoint) return;
    void this.udpSock
      .send(buildTunnellingAck(channelId, seq), this.dataEndpoint.port, this.dataEndpoint.host)
      .catch(() => {});
  }

  private deliverTelegram(cemi: KnxCemiTelegram, fromSelf: boolean): void {
    try {
      this.opts.onTelegram(cemi, fromSelf);
    } catch (err) {
      this.ctx.log.warn('knx: ignored error handling bus telegram', { error: String(err) });
    }
  }

  private startHeartbeat(): void {
    this.clearHeartbeatTimers();
    this.heartbeatTimer = this.ctx.setInterval(() => {
      if (this.stopped || !this.connected || this.channelId === null) return;
      this.sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private sendHeartbeat(): void {
    if (this.channelId === null) return;
    const ch = this.channelId;
    if (this.opts.mode === 'tunnel_udp' && this.udpSock) {
      const hpai = udpHpaiForPeer(this.udpSock, this.opts.host);
      void this.udpSock
        .send(buildConnectionStateRequest(ch, hpai), this.opts.port, this.opts.host)
        .catch(() => {});
    } else if (this.opts.mode === 'tunnel_tcp' && this.tcpSock) {
      const tcpHpai: KnxHPAI = { protocol: HostProtocol.IPV4_TCP, host: '0.0.0.0', port: 0 };
      void this.tcpSock.write(buildConnectionStateRequest(ch, tcpHpai)).catch(() => {});
    }

    this.heartbeatReplyTimer?.cancel();
    this.heartbeatReplyTimer = this.ctx.setTimeout(() => {
      this.heartbeatReplyTimer = null;
      if (this.stopped || !this.connected) return;
      this.missedHeartbeats++;
      if (this.missedHeartbeats >= MAX_MISSED_HEARTBEATS) {
        this.handleDisconnect('heartbeat timed out', true);
      } else {
        this.sendHeartbeat();
      }
    }, HEARTBEAT_TIMEOUT_MS);
  }

  private drainTunnelQueue(): void {
    if (this.inFlight || this.sendQueue.length === 0 || !this.connected || this.channelId === null) return;
    const next = this.sendQueue.shift() as PendingSend;
    if (next.opts.deadline && tooLate(next.opts.deadline, this.ctx.now())) {
      // Its action's deadline passed while it waited for its turn: never sent.
      next.resolve(LATE);
      this.drainTunnelQueue();
      return;
    }
    const seq = this.sendSeq;
    let cemi: Uint8Array;
    try {
      cemi = buildCemiGroupTelegram({
        messageCode: CemiMessageCode.L_DATA_REQ,
        destinationAddress: next.opts.destinationAddress,
        apci: next.opts.apci,
        shortData: next.opts.shortData,
        payload: next.opts.payload,
      });
    } catch (err) {
      next.resolve({
        outcome: 'failed',
        reason: 'refused',
        detail: err instanceof Error ? err.message : null,
      });
      this.drainTunnelQueue();
      return;
    }

    const frame = buildTunnellingRequest(this.channelId, seq, cemi);
    const flight: InFlightTunnelSend = {
      seq,
      destinationAddress: next.opts.destinationAddress,
      apci: next.opts.apci,
      retry: next.opts.retry,
      deadline: next.opts.deadline ?? null,
      expectConfirm: next.opts.expectConfirm,
      attempts: 0,
      sent: false,
      acked: this.opts.mode === 'tunnel_tcp',
      frame,
      ackTimer: null,
      confirmTimer: null,
      resolve: next.resolve,
    };
    this.inFlight = flight;

    if (this.opts.mode === 'tunnel_tcp') {
      this.sendTcpTunnelFlight(flight);
    } else {
      this.sendUdpTunnelFlight(flight);
    }
  }

  private sendTcpTunnelFlight(flight: InFlightTunnelSend): void {
    if (!this.tcpSock) {
      this.finishInFlight({ outcome: 'failed', reason: 'not_reached', detail: null });
      return;
    }
    this.sendSeq = (this.sendSeq + 1) & 0xff;
    flight.sent = true;
    void this.tcpSock
      .write(flight.frame)
      .then(() => {
        if (this.inFlight !== flight) return;
        if (!flight.expectConfirm) {
          this.finishInFlight({ outcome: 'done', detail: null });
          return;
        }
        flight.confirmTimer = this.ctx.setTimeout(() => {
          if (this.inFlight === flight) {
            this.finishInFlight({ outcome: 'not_confirmed', detail: null });
          }
        }, CONFIRM_TIMEOUT_MS);
      })
      .catch((err) => {
        if (this.inFlight === flight) {
          this.finishInFlight({
            outcome: 'failed',
            reason: 'not_reached',
            detail: err instanceof Error ? err.message : null,
          });
        }
      });
  }

  private sendUdpTunnelFlight(flight: InFlightTunnelSend): void {
    if (!this.udpSock || !this.dataEndpoint) {
      this.finishInFlight({ outcome: 'failed', reason: 'not_reached', detail: null });
      return;
    }
    flight.attempts++;
    flight.sent = true;
    const ep = this.dataEndpoint;
    void this.udpSock.send(flight.frame, ep.port, ep.host).catch((err) => {
      if (this.inFlight === flight) {
        this.finishInFlight(
          flight.attempts > 1
            ? { outcome: 'not_confirmed', detail: err instanceof Error ? err.message : null }
            : {
                outcome: 'failed',
                reason: 'not_reached',
                detail: err instanceof Error ? err.message : null,
              },
        );
      }
    });

    flight.ackTimer = this.ctx.setTimeout(() => {
      if (this.inFlight !== flight || flight.acked) return;
      const inTime = !flight.deadline || !tooLate(flight.deadline, this.ctx.now());
      if (flight.retry && flight.attempts < 2 && inTime) {
        // KNXnet/IP 03_08_04: retransmit once with the same sequence counter for non-door commands.
        this.sendUdpTunnelFlight(flight);
      } else {
        // Disconnect BEFORE settling so queued commands never drain onto the broken channel;
        // handleDisconnect settles the already-sent timed-out frame as not_confirmed and any queued frames as not_reached.
        this.handleDisconnect('tunnelling ACK timed out', true);
      }
    }, ACK_TIMEOUT_MS);
  }

  private finishInFlight(res: KnxSendOutcome): void {
    const flight = this.inFlight;
    if (!flight) return;
    this.inFlight = null;
    flight.ackTimer?.cancel();
    flight.confirmTimer?.cancel();
    flight.resolve(res);
    this.drainTunnelQueue();
  }
}

function waitWithAbort(ctx: IntegrationContext, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (ctx.signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      timer.cancel();
      ctx.signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = ctx.setTimeout(finish, ms);
    ctx.signal.addEventListener('abort', finish, { once: true });
  });
}
