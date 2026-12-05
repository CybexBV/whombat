import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HouseTextKey } from '@whombat/core';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { encodeDpt } from './dpt.js';
import { createKnxIntegration } from './index.js';
import {
  KNX_ROUTING_ANSWER_TIMEOUT_MS,
  KNX_ROUTING_CONFIRM_TIMEOUT_MS,
  KNX_ROUTING_PROBE_INTERVAL_MS,
  KNX_STARTUP_READ_PACE_MS,
} from './instance.js';
import {
  ApciType,
  buildCemiGroupTelegram,
  buildDisconnectRequest,
  buildRoutingIndication,
  buildTunnellingAck,
  buildTunnellingRequest,
  CemiMessageCode,
  DibType,
  decodeHPAI,
  encodeHPAI,
  HostProtocol,
  KNX_DEFAULT_PORT,
  KNX_DISCOVERY_PORT,
  KNX_MULTICAST_ADDRESS,
  type KnxCemiTelegram,
  type KnxHPAI,
  KnxStatus,
  parseConnectionStateResponse,
  parseDisconnectRequest,
  parseIndividualAddress,
  parseKnxFrame,
  parseRoutingIndication,
  parseTunnellingAck,
  parseTunnellingRequest,
  ServiceFamily,
  ServiceType,
  wrapKnxFrame,
} from './protocol.js';
import { DEFAULT_KNX_CLIENT_ADDRESS, type KnxConfig } from './setup.js';
import {
  type KnxTcpSocket,
  type KnxTransportFactory,
  type KnxUdpSocket,
  selectHomeNetworkIpv4,
  selectLocalIpv4ForPeer,
} from './transport.js';

const enc = new TextEncoder();

// ---------------------------------------------------------------------------------------------------------------
// Binary Fake KNX/IP Network (RFC 5737 example addresses only)
// ---------------------------------------------------------------------------------------------------------------

interface FakeGatewaySpec {
  host: string;
  port: number;
  name: string;
  individualAddress: string;
  serialHex: string;
  mac: [number, number, number, number, number, number];
  multicast?: [number, number, number, number];
  supportedFamilies: [number, number][];
  securedFamilies?: [number, number][];
  connectStatus?: number;
  /** When false, gateway drops all packets (simulating unreachable / outage). */
  online?: boolean;
  /** When false, gateway stops answering CONNECTIONSTATE_REQUEST heartbeats. */
  answerHeartbeat?: boolean;
  /** Number of TUNNELLING_REQUEST packets to drop before answering ACK (tests retry / no-retry). */
  dropAcks?: number;
  /** When true, gateway sends TUNNELLING_ACK but never sends L_Data.con. */
  dropConfirm?: boolean;
  /** When true, gateway sends L_Data.con with confirmError bit set. */
  errorConfirm?: boolean;
  /** Optional non-zero TUNNELLING_ACK status code. */
  ackStatus?: number;
  /** When true, TCP data chunks are split byte-by-byte to test stream reassembly. */
  splitTcpChunks?: boolean;
  /** Recorded bus group writes accepted from Whombat (duplicates counted once). */
  receivedWrites: { ga: string; shortData: number; payload: Uint8Array; seq: number }[];
  /** Every raw TUNNELLING_REQUEST frame received on the wire (including UDP retries). */
  rawTunnelPackets: { ga: string; seq: number; kind: 'udp' | 'tcp' }[];
  /** Number of duplicate UDP TUNNELLING_REQUEST retries detected by sequence counter. */
  duplicateRetries: number;
  /** Number of TUNNELLING_ACK packets sent by Whombat to this gateway. */
  tunnellingAcksFromClient: number;
  /** Recorded group reads received from Whombat. */
  receivedReads: { ga: string; at: number }[];
  /** Number of DISCONNECT_REQUEST packets received from Whombat. */
  disconnects: number;
  /** Last control-endpoint HPAI sent by Whombat in CONNECT_REQUEST. */
  lastConnectControlHpai: KnxHPAI | null;
  /** Active tunnel channel id (if connected). */
  activeChannelId: number | null;
  /** Gateway's outgoing sequence counter on UDP tunnel. */
  gwSeq: number;
  /** Next expected client sequence counter on tunnel. */
  expectedClientSeq: number;
  /** Most recently accepted client sequence counter on UDP tunnel (for duplicate detection). */
  lastAcceptedClientSeq: number | null;
}

function buildDibsForGateway(gw: FakeGatewaySpec, includeExtended: boolean): Uint8Array {
  const dev = new Uint8Array(54);
  dev[0] = 54;
  dev[1] = DibType.DEVICE_INFO;
  dev[2] = 0x02;
  const ia = parseIndividualAddress(gw.individualAddress) ?? 0;
  dev[4] = (ia >> 8) & 0xff;
  dev[5] = ia & 0xff;
  for (let i = 0; i < 6; i++) {
    dev[8 + i] = Number.parseInt(gw.serialHex.slice(i * 2, i * 2 + 2), 16);
  }
  dev.set(gw.multicast ?? [224, 0, 23, 12], 14);
  dev.set(gw.mac, 18);
  dev.set(enc.encode(gw.name).subarray(0, 30), 24);

  const supp = new Uint8Array(2 + gw.supportedFamilies.length * 2);
  supp[0] = supp.length;
  supp[1] = DibType.SUPP_SVC_FAMILIES;
  gw.supportedFamilies.forEach(([fam, ver], i) => {
    supp[2 + i * 2] = fam;
    supp[3 + i * 2] = ver;
  });

  const secFams = includeExtended ? (gw.securedFamilies ?? []) : [];
  const sec =
    secFams.length > 0
      ? (() => {
          const b = new Uint8Array(2 + secFams.length * 2);
          b[0] = b.length;
          b[1] = DibType.SECURED_SERVICE_FAMILIES;
          secFams.forEach(([fam, ver], i) => {
            b[2 + i * 2] = fam;
            b[3 + i * 2] = ver;
          });
          return b;
        })()
      : new Uint8Array(0);

  const out = new Uint8Array(dev.length + supp.length + sec.length);
  out.set(dev, 0);
  out.set(supp, dev.length);
  out.set(sec, dev.length + supp.length);
  return out;
}

class FakeKnxNetwork {
  readonly gateways: FakeGatewaySpec[] = [];
  readonly openUdpSockets = new Set<FakeUdpHandle>();
  readonly openTcpSockets = new Set<FakeTcpHandle>();
  readonly searchRequests: { serviceType: number; hpai: KnxHPAI | null; boundPort: number }[] = [];
  readonly routingWrites: { source: string; ga: string; shortData: number; payload: Uint8Array }[] = [];
  readonly routingReads: { source: string; ga: string }[] = [];
  private nowFn: () => number;
  private nextPort = 51000;
  private nextChannel = 10;

  constructor(nowFn: () => number = () => 0) {
    this.nowFn = nowFn;
  }

  addGateway(
    spec: Omit<
      FakeGatewaySpec,
      | 'receivedWrites'
      | 'rawTunnelPackets'
      | 'duplicateRetries'
      | 'tunnellingAcksFromClient'
      | 'receivedReads'
      | 'disconnects'
      | 'lastConnectControlHpai'
      | 'activeChannelId'
      | 'gwSeq'
      | 'expectedClientSeq'
      | 'lastAcceptedClientSeq'
    >,
  ): FakeGatewaySpec {
    const gw: FakeGatewaySpec = {
      online: true,
      answerHeartbeat: true,
      ...spec,
      receivedWrites: [],
      rawTunnelPackets: [],
      duplicateRetries: 0,
      tunnellingAcksFromClient: 0,
      receivedReads: [],
      disconnects: 0,
      lastConnectControlHpai: null,
      activeChannelId: null,
      gwSeq: 0,
      expectedClientSeq: 0,
      lastAcceptedClientSeq: null,
    };
    this.gateways.push(gw);
    return gw;
  }

  /** Pushes an incoming bus L_Data.ind telegram onto every connected tunnel of `gw`. */
  pushBusTelegram(
    gw: FakeGatewaySpec,
    ga: string,
    dpt: string,
    value: unknown,
    opts?: { apci?: number; source?: string; seqOverride?: number },
  ): void {
    const encoded = encodeDpt(dpt, value);
    const cemi = buildCemiGroupTelegram({
      messageCode: CemiMessageCode.L_DATA_IND,
      sourceAddress: opts?.source ?? '1.1.20',
      destinationAddress: ga,
      apci: opts?.apci ?? ApciType.GROUP_VALUE_WRITE,
      shortData: encoded.shortData,
      payload: encoded.payload,
    });
    const ch = gw.activeChannelId;
    if (ch === null) return;

    for (const sock of this.openUdpSockets) {
      if (sock.peerHost === gw.host) {
        const seq = opts?.seqOverride ?? gw.gwSeq;
        if (opts?.seqOverride === undefined) gw.gwSeq = (gw.gwSeq + 1) & 0xff;
        sock.deliver(buildTunnellingRequest(ch, seq, cemi), gw.host, gw.port);
      }
    }
    for (const sock of this.openTcpSockets) {
      if (sock.host === gw.host) {
        sock.deliver(buildTunnellingRequest(ch, 0, cemi), Boolean(gw.splitTcpChunks));
      }
    }
  }

  /** Pushes an unsolicited DISCONNECT_REQUEST from the gateway. */
  pushGatewayDisconnect(gw: FakeGatewaySpec): void {
    const ch = gw.activeChannelId;
    if (ch === null) return;
    const req = buildDisconnectRequest(ch, { protocol: HostProtocol.IPV4_UDP, host: gw.host, port: gw.port });
    for (const sock of this.openUdpSockets) {
      if (sock.peerHost === gw.host) sock.deliver(req, gw.host, gw.port);
    }
    for (const sock of this.openTcpSockets) {
      if (sock.host === gw.host) sock.deliver(req, false);
    }
  }

  /** Pushes a raw arbitrary byte buffer onto every open UDP tunnel socket (fuzz/corrupt packet test). */
  pushRawUdp(gw: FakeGatewaySpec, raw: Uint8Array): void {
    for (const sock of this.openUdpSockets) {
      if (sock.peerHost === gw.host) sock.deliver(raw, gw.host, gw.port);
    }
  }

  /** Pushes a multicast ROUTING_INDICATION or ROUTING_BUSY frame to listening routing sockets. */
  pushRoutingTelegram(ga: string, dpt: string, value: unknown, source = '1.1.30'): void {
    const encoded = encodeDpt(dpt, value);
    const cemi = buildCemiGroupTelegram({
      messageCode: CemiMessageCode.L_DATA_IND,
      sourceAddress: source,
      destinationAddress: ga,
      apci: ApciType.GROUP_VALUE_WRITE,
      shortData: encoded.shortData,
      payload: encoded.payload,
    });
    const frame = buildRoutingIndication(cemi);
    for (const sock of this.openUdpSockets) {
      if (sock.multicastGroup) sock.deliver(frame, '192.0.2.99', KNX_DEFAULT_PORT);
    }
  }

  pushRoutingBusy(waitTimeMs: number): void {
    const body = new Uint8Array([6, 0, (waitTimeMs >> 8) & 0xff, waitTimeMs & 0xff, 0, 0]);
    const frame = wrapKnxFrame(ServiceType.ROUTING_BUSY, body);
    for (const sock of this.openUdpSockets) {
      if (sock.multicastGroup) sock.deliver(frame, '192.0.2.99', KNX_DEFAULT_PORT);
    }
  }

  transport(): KnxTransportFactory {
    return {
      openUdp: async (opts) => {
        if (opts.signal?.aborted) throw new Error('aborted');
        const handle = new FakeUdpHandle(
          this,
          opts.port ?? this.nextPort++,
          opts.multicastGroup ?? null,
          opts.signal,
        );
        this.openUdpSockets.add(handle);
        return handle;
      },
      openTcp: async (opts) => {
        if (opts.signal?.aborted) throw new Error('aborted');
        const gw = this.gateways.find((g) => g.host === opts.host && g.port === opts.port && g.online);
        if (!gw) throw new Error('ECONNREFUSED');
        const handle = new FakeTcpHandle(this, gw, opts.signal);
        this.openTcpSockets.add(handle);
        return handle;
      },
    };
  }

  handleUdpSend(sock: FakeUdpHandle, data: Uint8Array, port: number, host: string): void {
    const frame = parseKnxFrame(data);
    if (!frame) return;

    if (host === KNX_MULTICAST_ADDRESS) {
      if (
        frame.serviceType === ServiceType.SEARCH_REQUEST ||
        frame.serviceType === ServiceType.SEARCH_REQUEST_EXTENDED
      ) {
        this.searchRequests.push({
          serviceType: frame.serviceType,
          hpai: decodeHPAI(frame.body, 0),
          boundPort: sock.localAddress().port,
        });
        const isExt = frame.serviceType === ServiceType.SEARCH_REQUEST_EXTENDED;
        for (const gw of this.gateways) {
          if (!gw.online) continue;
          const dibs = buildDibsForGateway(gw, isExt);
          const hpai = encodeHPAI({ protocol: HostProtocol.IPV4_UDP, host: gw.host, port: gw.port });
          const body = new Uint8Array(8 + dibs.length);
          body.set(hpai, 0);
          body.set(dibs, 8);
          const resp = wrapKnxFrame(
            isExt ? ServiceType.SEARCH_RESPONSE_EXTENDED : ServiceType.SEARCH_RESPONSE,
            body,
          );
          queueMicrotask(() => sock.deliver(resp, gw.host, gw.port));
        }
        return;
      }
      if (frame.serviceType === ServiceType.ROUTING_INDICATION) {
        const cemi = parseRoutingIndication(frame.body);
        if (!cemi) return;
        if (cemi.apci === ApciType.GROUP_VALUE_WRITE) {
          this.routingWrites.push({
            source: cemi.sourceAddress,
            ga: cemi.destinationAddress,
            shortData: cemi.shortData,
            payload: cemi.payload,
          });
        } else if (cemi.apci === ApciType.GROUP_VALUE_READ) {
          this.routingReads.push({ source: cemi.sourceAddress, ga: cemi.destinationAddress });
        }
        return;
      }
    }

    const gw = this.gateways.find((g) => g.host === host && g.port === port && g.online);
    if (!gw) return;
    sock.peerHost = gw.host;
    this.handleGatewayFrame(gw, frame.serviceType, frame.body, 'udp', (reply) => {
      queueMicrotask(() => sock.deliver(reply, gw.host, gw.port));
    });
  }

  handleGatewayFrame(
    gw: FakeGatewaySpec,
    serviceType: number,
    body: Uint8Array,
    kind: 'udp' | 'tcp',
    sendReply: (bytes: Uint8Array) => void,
  ): void {
    if (serviceType === ServiceType.DESCRIPTION_REQUEST) {
      sendReply(wrapKnxFrame(ServiceType.DESCRIPTION_RESPONSE, buildDibsForGateway(gw, true)));
      return;
    }

    if (serviceType === ServiceType.CONNECT_REQUEST) {
      gw.lastConnectControlHpai = decodeHPAI(body, 0);
      const status = gw.connectStatus ?? KnxStatus.E_NO_ERROR;
      if (status !== KnxStatus.E_NO_ERROR) {
        sendReply(wrapKnxFrame(ServiceType.CONNECT_RESPONSE, new Uint8Array([0, status])));
        return;
      }
      const ch = this.nextChannel++;
      gw.activeChannelId = ch;
      gw.gwSeq = 0;
      gw.expectedClientSeq = 0;
      gw.lastAcceptedClientSeq = null;
      const respBody = new Uint8Array(14);
      respBody[0] = ch;
      respBody[1] = KnxStatus.E_NO_ERROR;
      respBody.set(
        encodeHPAI({
          protocol: kind === 'tcp' ? HostProtocol.IPV4_TCP : HostProtocol.IPV4_UDP,
          host: kind === 'tcp' ? '0.0.0.0' : gw.host,
          port: kind === 'tcp' ? 0 : gw.port,
        }),
        2,
      );
      respBody.set([0x04, 0x04, 0x11, 0xfe], 10);
      sendReply(wrapKnxFrame(ServiceType.CONNECT_RESPONSE, respBody));
      return;
    }

    if (serviceType === ServiceType.CONNECTIONSTATE_REQUEST) {
      if (!gw.answerHeartbeat) return;
      const parsed = parseConnectionStateResponse(body);
      const ch = parsed?.channelId ?? body[0] ?? 0;
      sendReply(
        wrapKnxFrame(ServiceType.CONNECTIONSTATE_RESPONSE, new Uint8Array([ch, KnxStatus.E_NO_ERROR])),
      );
      return;
    }

    if (serviceType === ServiceType.DISCONNECT_REQUEST) {
      const parsed = parseDisconnectRequest(body);
      gw.disconnects++;
      if (parsed && gw.activeChannelId === parsed.channelId) {
        gw.activeChannelId = null;
      }
      sendReply(wrapKnxFrame(ServiceType.DISCONNECT_RESPONSE, new Uint8Array([parsed?.channelId ?? 0, 0])));
      return;
    }

    if (serviceType === ServiceType.TUNNELLING_ACK) {
      parseTunnellingAck(body);
      gw.tunnellingAcksFromClient++;
      return;
    }

    if (serviceType === ServiceType.TUNNELLING_REQUEST) {
      const req = parseTunnellingRequest(body);
      if (!req) return;
      gw.rawTunnelPackets.push({ ga: req.cemi.destinationAddress, seq: req.seq, kind });

      if (kind === 'udp') {
        const isDuplicate = gw.lastAcceptedClientSeq !== null && req.seq === gw.lastAcceptedClientSeq;
        if (isDuplicate) {
          gw.duplicateRetries++;
        } else if (req.seq !== gw.expectedClientSeq) {
          // Out-of-sequence packet per KNX 03_08_04: discard silently.
          return;
        }

        const ackStatus = gw.ackStatus ?? KnxStatus.E_NO_ERROR;
        if (!isDuplicate && ackStatus === KnxStatus.E_NO_ERROR) {
          this.recordTelegram(gw, req.cemi, req.seq);
          gw.lastAcceptedClientSeq = req.seq;
          gw.expectedClientSeq = (req.seq + 1) & 0xff;
        }

        if (gw.dropAcks && gw.dropAcks > 0) {
          gw.dropAcks--;
          return;
        }
        sendReply(buildTunnellingAck(req.channelId, req.seq, ackStatus));
        if (ackStatus !== KnxStatus.E_NO_ERROR) return;
      } else {
        this.recordTelegram(gw, req.cemi, req.seq);
        gw.expectedClientSeq = (req.seq + 1) & 0xff;
      }

      if (req.cemi.apci === ApciType.GROUP_VALUE_WRITE && !gw.dropConfirm) {
        const conCemi = buildCemiGroupTelegram({
          messageCode: CemiMessageCode.L_DATA_CON,
          sourceAddress: gw.individualAddress,
          destinationAddress: req.cemi.destinationAddress,
          apci: req.cemi.apci,
          shortData: req.cemi.shortData,
          payload: req.cemi.payload,
        });
        if (gw.errorConfirm) conCemi[2] = (conCemi[2] ?? 0xbc) | 0x01;
        const seq = kind === 'tcp' ? 0 : gw.gwSeq;
        if (kind === 'udp') gw.gwSeq = (gw.gwSeq + 1) & 0xff;
        sendReply(buildTunnellingRequest(req.channelId, seq, conCemi));
      }
    }
  }

  private recordTelegram(gw: FakeGatewaySpec, cemi: KnxCemiTelegram, seq: number): void {
    if (cemi.apci === ApciType.GROUP_VALUE_WRITE) {
      gw.receivedWrites.push({
        ga: cemi.destinationAddress,
        shortData: cemi.shortData,
        payload: cemi.payload,
        seq,
      });
    } else if (cemi.apci === ApciType.GROUP_VALUE_READ) {
      gw.receivedReads.push({ ga: cemi.destinationAddress, at: this.nowFn() });
    }
  }
}

class FakeUdpHandle implements KnxUdpSocket {
  peerHost: string | null = null;
  private closed = false;
  private readonly msgHandlers: ((data: Uint8Array, rinfo: { address: string; port: number }) => void)[] = [];
  private readonly errHandlers: ((err: Error) => void)[] = [];
  private readonly onAbort = () => this.close();

  constructor(
    private readonly net: FakeKnxNetwork,
    private readonly port: number,
    readonly multicastGroup: string | null,
    private readonly signal?: AbortSignal,
  ) {
    this.signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  localAddress() {
    return { host: '192.0.2.5', port: this.port };
  }

  localAddressForPeer(peerHost: string) {
    const matched = selectLocalIpv4ForPeer(peerHost, {
      eth0: [{ family: 'IPv4', internal: false, address: '192.0.2.5', netmask: '255.255.255.0' }],
    });
    return matched === '0.0.0.0' ? { host: '0.0.0.0', port: 0 } : { host: matched, port: this.port };
  }

  async send(data: Uint8Array, port: number, host: string): Promise<void> {
    if (this.closed) throw new Error('UDP socket closed');
    this.net.handleUdpSend(this, data, port, host);
  }

  onMessage(handler: (data: Uint8Array, rinfo: { address: string; port: number }) => void): void {
    this.msgHandlers.push(handler);
  }

  onError(handler: (err: Error) => void): void {
    this.errHandlers.push(handler);
  }

  deliver(data: Uint8Array, address: string, port: number): void {
    if (this.closed) return;
    for (const h of [...this.msgHandlers]) h(data, { address, port });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener('abort', this.onAbort);
    this.net.openUdpSockets.delete(this);
  }
}

class FakeTcpHandle implements KnxTcpSocket {
  readonly host: string;
  private closed = false;
  private readonly dataHandlers: ((chunk: Uint8Array) => void)[] = [];
  private readonly closeHandlers: ((hadError: boolean) => void)[] = [];
  private readonly errHandlers: ((err: Error) => void)[] = [];
  private readonly onAbort = () => this.close();

  constructor(
    private readonly net: FakeKnxNetwork,
    private readonly gw: FakeGatewaySpec,
    private readonly signal?: AbortSignal,
  ) {
    this.host = gw.host;
    this.signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('TCP socket closed');
    const frame = parseKnxFrame(data);
    if (!frame) return;
    this.net.handleGatewayFrame(this.gw, frame.serviceType, frame.body, 'tcp', (reply) => {
      queueMicrotask(() => this.deliver(reply, Boolean(this.gw.splitTcpChunks)));
    });
  }

  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandlers.push(handler);
  }

  onClose(handler: (hadError: boolean) => void): void {
    this.closeHandlers.push(handler);
  }

  onError(handler: (err: Error) => void): void {
    this.errHandlers.push(handler);
  }

  deliver(bytes: Uint8Array, split: boolean): void {
    if (this.closed) return;
    if (split && bytes.length > 4) {
      const mid = Math.floor(bytes.length / 2);
      for (const h of [...this.dataHandlers]) h(bytes.subarray(0, mid));
      for (const h of [...this.dataHandlers]) h(bytes.subarray(mid));
    } else {
      for (const h of [...this.dataHandlers]) h(bytes);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener('abort', this.onAbort);
    this.net.openTcpSockets.delete(this);
    for (const h of [...this.closeHandlers]) h(false);
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

const HOUSE_XML_EXPORT = `<?xml version="1.0" encoding="utf-8"?>
<GroupAddress-Export xmlns="http://knx.org/xml/ga-export/01">
  <GroupRange Name="Living room">
    <GroupAddress Name="Ceiling light switch" Address="1/0/1" DPTs="DPST-1-1"/>
    <GroupAddress Name="Ceiling light status" Address="1/0/2" DPTs="DPST-1-1"/>
    <GroupAddress Name="Ceiling light brightness" Address="1/0/3" DPTs="DPST-5-1"/>
    <GroupAddress Name="Ceiling light brightness status" Address="1/0/4" DPTs="DPST-5-1"/>
    <GroupAddress Name="Reading lamp switch" Address="1/0/5" DPTs="DPST-1-1"/>
    <GroupAddress Name="Reading lamp relative dimming" Address="1/0/6" DPTs="DPST-3-7"/>
    <GroupAddress Name="South blind up/down" Address="2/0/1" DPTs="DPST-1-8"/>
    <GroupAddress Name="South blind stop" Address="2/0/2" DPTs="DPST-1-9"/>
    <GroupAddress Name="South blind position" Address="2/0/3" DPTs="DPST-5-1"/>
    <GroupAddress Name="South blind position status" Address="2/0/4" DPTs="DPST-5-1"/>
    <GroupAddress Name="Living room thermostat temperature" Address="3/0/1" DPTs="DPST-9-1"/>
    <GroupAddress Name="Living room thermostat setpoint" Address="3/0/2" DPTs="DPST-9-1"/>
    <GroupAddress Name="Living room thermostat setpoint status" Address="3/0/3" DPTs="DPST-9-1"/>
    <GroupAddress Name="Living room thermostat HVAC mode" Address="3/0/4" DPTs="DPST-20-102"/>
    <GroupAddress Name="Living room lux" Address="4/0/1" DPTs="DPST-9-4"/>
    <GroupAddress Name="Living room humidity" Address="4/0/2" DPTs="DPST-9-7"/>
  </GroupRange>
  <GroupRange Name="Outside">
    <GroupAddress Name="Garage door open/close" Address="5/0/1" DPTs="DPST-1-9"/>
    <GroupAddress Name="Garage door stop" Address="5/0/2" DPTs="DPST-1-10"/>
    <GroupAddress Name="Front door contact" Address="5/0/3" DPTs="DPST-1-19"/>
    <GroupAddress Name="Gate relay" Address="5/0/4" DPTs="DPST-1-1"/>
  </GroupRange>
  <GroupRange Name="Utility">
    <GroupAddress Name="Heat pump power" Address="6/0/1" DPTs="DPST-14-56"/>
    <GroupAddress Name="Heat pump energy" Address="6/0/2" DPTs="DPST-13-13"/>
    <GroupAddress Name="Doorbell" Address="6/0/3" DPTs="DPST-1-17"/>
    <GroupAddress Name="Night scene 3" Address="6/0/4" DPTs="DPST-17-1"/>
    <GroupAddress Name="Unnumbered scene" Address="6/0/5" DPTs="DPST-17-1"/>
  </GroupRange>
</GroupAddress-Export>`;

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe('KNX integration end-to-end', () => {
  it('declares valid textKeys that are all documented in TEXT.md', () => {
    const knx = createKnxIntegration();
    expect(knx.id).toBe('knx');
    expect(knx.sharing).toBe('shared');
    expect(knx.network.homePorts).toContain(3671);
    expect(knx.network.udpBroadcast).toBeUndefined();
    expect(knx.network.udpListen).toEqual([{ port: 3671, multicast: '224.0.23.12' }, { port: 3672 }]);

    const textMd = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    for (const key of knx.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
      expect(textMd).toContain(`\`${key}\``);
    }
  });

  it('discovers KNX/IP interfaces and routers, deduplicates by serial, and flags secure-only interfaces', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    net.addGateway({
      host: '192.0.2.20',
      port: 3671,
      name: 'MDT IP Router',
      individualAddress: '1.1.0',
      serialHex: '00ef2650065c',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 2],
        [ServiceFamily.TUNNELLING, 2],
        [ServiceFamily.ROUTING, 1],
      ],
    });
    net.addGateway({
      host: '192.0.2.21',
      port: 3671,
      name: 'Secure Tunnel Box',
      individualAddress: '1.1.250',
      serialHex: '00ef26500699',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x66],
      supportedFamilies: [
        [ServiceFamily.CORE, 2],
        [ServiceFamily.TUNNELLING, 2],
        [ServiceFamily.SECURITY, 1],
      ],
      securedFamilies: [[ServiceFamily.TUNNELLING, 2]],
    });

    const knx = createKnxIntegration(net.transport());
    if (!knx.discover) throw new Error('expected discover');
    const discoverPromise = knx.discover(ctx);
    await flushMicrotasks();
    ctx.advance(2100);
    const found = await discoverPromise;

    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({
      integration: 'knx',
      key: 'knx:00ef2650065c',
      name: 'MDT IP Router',
      host: '192.0.2.20',
      port: 3671,
    });
    expect(found[0]?.model).toContain('1.1.0');
    expect(found[0]?.model).toContain('tunnelling');
    expect(found[0]?.model).toContain('routing');

    expect(found[1]?.key).toBe('knx:00ef26500699');
    expect(found[1]?.model).toContain('secure only');
    // Search requests bound the declared discovery port (3672) and announced it in their HPAI.
    expect(net.searchRequests).toHaveLength(2);
    const declaredUdpPorts = new Set((knx.network.udpListen ?? []).map((u) => u.port));
    for (const req of net.searchRequests) {
      expect(req.boundPort).toBe(KNX_DISCOVERY_PORT);
      expect(req.hpai?.port).toBe(KNX_DISCOVERY_PORT);
      expect(declaredUdpPorts.has(req.hpai?.port ?? -1)).toBe(true);
    }
    // Discovery closed its UDP socket.
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('selects home-network IPv4 interfaces and skips loopback, VPN, and container bridges', () => {
    const selected = selectHomeNetworkIpv4({
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
      tailscale0: [{ family: 'IPv4', internal: false, address: '100.64.10.2' }],
      wg0: [{ family: 'IPv4', internal: false, address: '10.99.0.1' }],
      docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1' }],
      'br-12345': [{ family: 'IPv4', internal: false, address: '172.20.0.1' }],
      veth99a: [{ family: 'IPv4', internal: false, address: '10.88.0.5' }],
      incusbr0: [{ family: 'IPv4', internal: false, address: '10.42.0.1' }],
      eth0: [
        { family: 'IPv6', internal: false, address: 'fe80::1' },
        { family: 'IPv4', internal: false, address: '10.100.0.10' },
      ],
      wlan0: [{ family: 'IPv4', internal: false, address: '192.168.50.12' }],
    });
    expect(selected).toEqual(['10.100.0.10', '192.168.50.12']);

    // Peer-subnet local IPv4 selection (longest-prefix match, else 0.0.0.0 route-back, never VPN/Docker).
    const ifaces = {
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1', netmask: '255.0.0.0' }],
      tailscale0: [{ family: 'IPv4', internal: false, address: '100.64.10.2', netmask: '255.192.0.0' }],
      docker0: [{ family: 'IPv4', internal: false, address: '172.17.0.1', netmask: '255.255.0.0' }],
      eth0: [{ family: 'IPv4', internal: false, address: '10.100.0.10', netmask: '255.255.0.0' }],
      eth1: [{ family: 'IPv4', internal: false, address: '10.100.5.10', netmask: '255.255.255.0' }],
      wlan0: [{ family: 'IPv4', internal: false, address: '192.0.2.5', netmask: '255.255.255.0' }],
    };
    expect(selectLocalIpv4ForPeer('192.0.2.20', ifaces)).toBe('192.0.2.5');
    expect(selectLocalIpv4ForPeer('10.100.5.42', ifaces)).toBe('10.100.5.10'); // /24 beats /16
    expect(selectLocalIpv4ForPeer('10.100.9.42', ifaces)).toBe('10.100.0.10');
    expect(selectLocalIpv4ForPeer('198.51.100.10', ifaces)).toBe('0.0.0.0'); // off-subnet -> route-back
    expect(selectLocalIpv4ForPeer('100.64.10.5', ifaces)).toBe('0.0.0.0'); // skips VPN
    expect(selectLocalIpv4ForPeer('172.17.0.2', ifaces)).toBe('0.0.0.0'); // skips Docker
  });

  it('completes setup from a found interface with ETS XML import and choose step', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.20',
      port: 3671,
      name: 'MDT IP Interface',
      individualAddress: '1.1.250',
      serialHex: '00ef2650065c',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());

    const step1 = await knx.beginSetup(ctx, {
      found: {
        integration: 'knx',
        key: 'knx:00ef2650065c',
        name: 'MDT IP Interface',
        model: 'KNX/IP Interface · 1.1.250',
        host: '192.0.2.20',
        port: 3671,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.kind).toBe('file');
    // Probe released the tunnel slot immediately.
    expect(gw.disconnects).toBe(1);
    expect(gw.activeChannelId).toBeNull();

    const step2 = await knx.continueSetup(ctx, step1.state, {
      kind: 'file',
      name: 'house.xml',
      contentBase64: Buffer.from(HOUSE_XML_EXPORT, 'utf8').toString('base64'),
    });
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step' || step2.step.kind !== 'choose') return;
    expect(step2.step.choices.length).toBeGreaterThanOrEqual(8);

    const pickedKeys = step2.step.choices.map((c) => c.key);
    const done = await knx.continueSetup(ctx, step2.state, { kind: 'choose', keys: pickedKeys });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.uniqueKey).toBe('knx:00ef2650065c');
    expect(done.title).toBe('MDT IP Interface');
    const cfg = knx.configSchema.parse(done.config) as KnxConfig;
    expect(cfg.mode).toBe('tunnel_udp');
    expect(cfg.devices.length).toBe(pickedKeys.length);
  });

  it('completes setup from a typed address and blank form, and refuses non-standard ports, multicast, or router clientAddress', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '198.51.100.10',
      port: KNX_DEFAULT_PORT,
      name: 'Enertex IP Router',
      individualAddress: '1.1.1',
      serialHex: '00ef26500701',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x77],
      supportedFamilies: [
        [ServiceFamily.CORE, 2],
        [ServiceFamily.TUNNELLING, 2],
        [ServiceFamily.ROUTING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());

    // Typed custom port is refused cleanly with knx.unsupported_port_hint.
    const badPort = await knx.beginSetup(ctx, { found: null, host: '198.51.100.10:3672' });
    expect(badPort).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.unsupported_port_hint',
    });

    // Typed standard host succeeds and announces route-back 0.0.0.0:0 HPAI because 198.51.100.10 is off 192.0.2.0/24.
    const typed = await knx.beginSetup(ctx, { found: null, host: '198.51.100.10' });
    expect(typed.kind).toBe('step');
    if (typed.kind === 'step') expect(typed.step.kind).toBe('file');
    expect(gw.lastConnectControlHpai).toEqual({
      protocol: HostProtocol.IPV4_UDP,
      host: '0.0.0.0',
      port: 0,
    });

    // Blank form -> TCP tunnelling.
    const formStep = await knx.beginSetup(ctx, { found: null, host: null });
    expect(formStep.kind).toBe('step');
    if (formStep.kind !== 'step' || formStep.step.kind !== 'form') return;

    // Non-standard port / multicast passed to form are refused cleanly.
    const badFormPort = await knx.continueSetup(ctx, formStep.state, {
      kind: 'form',
      values: { host: '198.51.100.10', port: 3672, mode: 'tunnel_tcp' },
    });
    expect(badFormPort).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.unsupported_port_hint',
    });

    const badFormMulticast = await knx.continueSetup(ctx, formStep.state, {
      kind: 'form',
      values: { host: '', mode: 'routing', multicast: '239.0.0.1' },
    });
    expect(badFormMulticast).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.unsupported_port_hint',
    });

    const afterTcp = await knx.continueSetup(ctx, formStep.state, {
      kind: 'form',
      values: { host: '198.51.100.10', mode: 'tunnel_tcp' },
    });
    expect(afterTcp.kind).toBe('step');
    if (afterTcp.kind !== 'step') return;
    expect(afterTcp.step.kind).toBe('file');

    // Multicast routing refuses clientAddress equal to router's own individualAddress (1.1.1).
    const collidingRouting = await knx.continueSetup(ctx, formStep.state, {
      kind: 'form',
      values: { host: '198.51.100.10', mode: 'routing', clientAddress: '1.1.1' },
    });
    expect(collidingRouting).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.invalid_client_address_hint',
    });

    // Blank form -> Multicast routing (no host needed) with distinct clientAddress.
    const afterRouting = await knx.continueSetup(ctx, formStep.state, {
      kind: 'form',
      values: { host: '', mode: 'routing', clientAddress: '15.15.200' },
    });
    expect(afterRouting.kind).toBe('step');
    if (afterRouting.kind !== 'step') return;
    expect(afterRouting.step.kind).toBe('file');
  });

  it('refuses unreachable, secure-only, full-slots, protected .knxproj, bad files, and empty selection cleanly', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    net.addGateway({
      host: '192.0.2.30',
      port: 3671,
      name: 'Gira Secure Only',
      individualAddress: '1.1.240',
      serialHex: '00ef26500800',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x80],
      supportedFamilies: [
        [ServiceFamily.CORE, 2],
        [ServiceFamily.TUNNELLING, 2],
        [ServiceFamily.SECURITY, 1],
      ],
      securedFamilies: [[ServiceFamily.TUNNELLING, 2]],
    });
    net.addGateway({
      host: '192.0.2.31',
      port: 3671,
      name: 'Busy Tunnel Gateway',
      individualAddress: '1.1.241',
      serialHex: '00ef26500801',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x81],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
      connectStatus: KnxStatus.E_NO_MORE_CONNECTIONS,
    });
    net.addGateway({
      host: '192.0.2.32',
      port: 3671,
      name: 'Plain Gateway',
      individualAddress: '1.1.242',
      serialHex: '00ef26500802',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x82],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());

    // 1. Unreachable host -> not_reached with retry form.
    const unreachPromise = knx.beginSetup(ctx, { found: null, host: '192.0.2.99' });
    await flushMicrotasks();
    ctx.advance(3000);
    const unreach = await unreachPromise;
    expect(unreach).toMatchObject({ kind: 'error', errorCode: 'not_reached' });
    if (unreach.kind === 'error') expect(unreach.step?.kind).toBe('form');

    // 2. Secure-only interface -> unsupported_model + knx.secure_only_hint.
    const secOnly = await knx.beginSetup(ctx, { found: null, host: '192.0.2.30' });
    expect(secOnly).toMatchObject({
      kind: 'error',
      errorCode: 'unsupported_model',
      hintKey: 'knx.secure_only_hint',
      detail: 'Gira Secure Only',
    });

    // 3. No tunnel slots -> refused + knx.no_tunnel_slots_hint + E_NO_MORE_CONNECTIONS.
    const busy = await knx.beginSetup(ctx, { found: null, host: '192.0.2.31' });
    expect(busy).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.no_tunnel_slots_hint',
      detail: 'E_NO_MORE_CONNECTIONS',
    });

    // Move to import step on Plain Gateway.
    const importStep = await knx.beginSetup(ctx, { found: null, host: '192.0.2.32' });
    expect(importStep.kind).toBe('step');
    if (importStep.kind !== 'step') return;

    // 4. Password-protected .knxproj -> bad_file + knx.protected_project_hint.
    const inner = zipSync({ '0.xml': enc.encode('<KNX/>') });
    inner[6] = (inner[6] ?? 0) | 0x01;
    const lockedProj = zipSync({ 'P-01A2.zip': inner });
    const lockedRes = await knx.continueSetup(ctx, importStep.state, {
      kind: 'file',
      name: 'protected.knxproj',
      contentBase64: Buffer.from(lockedProj).toString('base64'),
    });
    expect(lockedRes).toMatchObject({
      kind: 'error',
      errorCode: 'bad_file',
      hintKey: 'knx.protected_project_hint',
    });

    // 5. Corrupt file -> bad_file + knx.import_file_invalid_hint.
    const badFileRes = await knx.continueSetup(ctx, importStep.state, {
      kind: 'file',
      name: 'garbage.xml',
      contentBase64: Buffer.from('<Nope/>', 'utf8').toString('base64'),
    });
    expect(badFileRes).toMatchObject({
      kind: 'error',
      errorCode: 'bad_file',
      hintKey: 'knx.import_file_invalid_hint',
    });

    // 6. Choosing zero devices -> refused + knx.choose_at_least_one_hint.
    const chooseStep = await knx.continueSetup(ctx, importStep.state, {
      kind: 'file',
      name: 'house.xml',
      contentBase64: Buffer.from(HOUSE_XML_EXPORT, 'utf8').toString('base64'),
    });
    expect(chooseStep.kind).toBe('step');
    if (chooseStep.kind !== 'step') return;
    const emptyPick = await knx.continueSetup(ctx, chooseStep.state, { kind: 'choose', keys: [] });
    expect(emptyPick).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.choose_at_least_one_hint',
    });
  });

  it('runs paced startup reads (skipping heard GAs), updates states, executes actions, and never resends door commands', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.20',
      port: 3671,
      name: 'Home KNX',
      individualAddress: '1.1.0',
      serialHex: '00ef2650065c',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const s1 = await knx.beginSetup(ctx, { found: null, host: '192.0.2.20' });
    if (s1.kind !== 'step') throw new Error('expected step');
    const s2 = await knx.continueSetup(ctx, s1.state, {
      kind: 'file',
      name: 'house.xml',
      contentBase64: Buffer.from(HOUSE_XML_EXPORT, 'utf8').toString('base64'),
    });
    if (s2.kind !== 'step' || s2.step.kind !== 'choose') throw new Error('expected choose');
    const done = await knx.continueSetup(ctx, s2.state, {
      kind: 'choose',
      keys: s2.step.choices.map((c) => c.key),
    });
    if (done.kind !== 'done') throw new Error('expected done');

    const rec = recordEvents();
    const inst = await knx.start(ctx, done.config, rec);
    expect(rec.deviceLists).toHaveLength(1);
    expect(rec.healths).toEqual([true]);

    // Before first startup read fires, push a bus telegram on 1/0/2 (Ceiling light status) so it is skipped!
    net.pushBusTelegram(gw, '1/0/2', '1.001', true);
    await flushMicrotasks();

    // Advance clock step by step and verify reads are paced (not burst all at once) and skip 1/0/2.
    expect(gw.receivedReads).toHaveLength(0);
    ctx.advance(KNX_STARTUP_READ_PACE_MS);
    await flushMicrotasks();
    expect(gw.receivedReads).toHaveLength(1);
    expect(gw.receivedReads[0]?.ga).not.toBe('1/0/2');
    ctx.advance(KNX_STARTUP_READ_PACE_MS);
    await flushMicrotasks();
    expect(gw.receivedReads).toHaveLength(2);
    expect(gw.receivedReads.some((r) => r.ga === '1/0/2')).toBe(false);
    // Drain remaining startup reads.
    for (let i = 0; i < 20; i++) {
      ctx.advance(KNX_STARTUP_READ_PACE_MS);
      await flushMicrotasks();
    }
    expect(gw.receivedReads.some((r) => r.ga === '1/0/2')).toBe(false);
    expect(gw.receivedReads.some((r) => r.ga === '1/0/4')).toBe(true);
    expect(gw.receivedReads.some((r) => r.ga === '2/0/4')).toBe(true);

    const findDev = (name: string) => {
      const d = inst.devices().find((item) => item.name === name);
      if (!d) throw new Error(`missing device ${name}`);
      return d;
    };
    const capKey = (d: ReturnType<typeof findDev>, idx = 0): string => {
      const c = d.capabilities[idx];
      if (!c) throw new Error(`missing cap ${idx} on ${d.name}`);
      return c.key;
    };
    const ceiling = findDev('Ceiling light');
    const reading = findDev('Reading lamp');
    const blind = findDev('South blind');
    const thermo = findDev('Living room thermostat');
    const garage = findDev('Garage door');
    const frontDoor = findDev('Front door');
    const gate = findDev('Gate relay');
    const heatPump = findDev('Heat pump');
    const doorbell = findDev('Doorbell');
    const nightScene = findDev('Night scene 3');
    // Unnumbered scene was skipped during import.
    expect(inst.devices().find((d) => d.name === 'Unnumbered scene')).toBeUndefined();
    // Same-subnet UDP tunnel advertised local 192.0.2.5 in CONNECT_REQUEST HPAI.
    expect(gw.lastConnectControlHpai?.host).toBe('192.0.2.5');
    expect((gw.lastConnectControlHpai?.port ?? 0) > 0).toBe(true);

    // Bus state updates across types + duplicate sequence ACK ignored without double delivery.
    const dupSeq = gw.gwSeq;
    net.pushBusTelegram(gw, '1/0/4', '5.001', 60, { apci: ApciType.GROUP_VALUE_RESPONSE });
    const countAfterFirst = rec.states.length;
    net.pushBusTelegram(gw, '1/0/4', '5.001', 60, {
      apci: ApciType.GROUP_VALUE_RESPONSE,
      seqOverride: dupSeq,
    });
    expect(rec.states.length).toBe(countAfterFirst);

    net.pushBusTelegram(gw, '2/0/4', '5.001', 20);
    net.pushBusTelegram(gw, '3/0/1', '9.001', 21.5);
    net.pushBusTelegram(gw, '3/0/3', '9.001', 22.0);
    net.pushBusTelegram(gw, '3/0/4', '20.102', 'eco');
    net.pushBusTelegram(gw, '5/0/3', '1.019', true);
    net.pushBusTelegram(gw, '6/0/1', '14.056', 950);
    net.pushBusTelegram(gw, '6/0/2', '13.013', 412);
    net.pushBusTelegram(gw, '6/0/3', '1.017', true);

    expect(inst.stateOf(ceiling.key, capKey(ceiling))).toMatchObject({
      on: true,
      brightness: 60,
    });
    expect(inst.stateOf(blind.key, capKey(blind))).toMatchObject({
      position: 80,
      coverState: 'open',
    });
    expect(inst.stateOf(thermo.key, capKey(thermo))).toMatchObject({
      temperature: 21.5,
      targetTemp: 22,
      hvacMode: 'heat',
      on: true,
    });
    expect(inst.stateOf(frontDoor.key, capKey(frontDoor))).toMatchObject({ contactOpen: true });
    expect(inst.stateOf(heatPump.key, capKey(heatPump, 0))).toMatchObject({
      powerW: 950,
      direction: 'import',
    });
    expect(inst.stateOf(heatPump.key, capKey(heatPump, 1))).toMatchObject({ energyKwh: 412 });
    expect(rec.pressed).toHaveLength(1);
    expect(rec.pressed[0]?.deviceKey).toBe(doorbell.key);

    // Everyday actions: light with dedicated status GA stays authoritative on status GA after own write.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: ceiling.key,
          capabilityKey: capKey(ceiling),
          kind: 'light',
          action: { kind: 'toggle' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '1/0/1', shortData: 0 });
    expect(inst.stateOf(ceiling.key, capKey(ceiling))?.on).toBe(true);

    // Statusless light (no switchStatusGa) updates state on positive L_Data.con so toggle works immediately,
    // and rejects set_brightness because it only has 3.007 relative dimming (no 5.001).
    expect(
      await inst.act(
        actionRequest({
          deviceKey: reading.key,
          capabilityKey: capKey(reading),
          kind: 'light',
          action: { kind: 'set_brightness', brightness: 80 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unsupported' });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: reading.key,
          capabilityKey: capKey(reading),
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf(reading.key, capKey(reading))?.on).toBe(true);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: reading.key,
          capabilityKey: capKey(reading),
          kind: 'light',
          action: { kind: 'toggle' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '1/0/5', shortData: 0 });
    expect(inst.stateOf(reading.key, capKey(reading))?.on).toBe(false);

    expect(
      await inst.act(
        actionRequest({
          deviceKey: blind.key,
          capabilityKey: capKey(blind),
          kind: 'cover',
          action: { kind: 'set_cover', position: 100 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '2/0/3', payload: new Uint8Array([0]) });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: thermo.key,
          capabilityKey: capKey(thermo),
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 21.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: thermo.key,
          capabilityKey: capKey(thermo),
          kind: 'climate',
          action: { kind: 'set_climate_mode', mode: 'off' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '3/0/4', payload: new Uint8Array([4]) });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: nightScene.key,
          capabilityKey: capKey(nightScene),
          kind: 'scene',
          action: { kind: 'activate_scene' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '6/0/4', payload: new Uint8Array([2]) });

    // Action error codes: no_entity, read_only, unknown_state, out_of_range, unsupported.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'missing',
          capabilityKey: 'x',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'no_entity' });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: frontDoor.key,
          capabilityKey: capKey(frontDoor),
          kind: 'binary',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'read_only' });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: gate.key,
          capabilityKey: capKey(gate),
          kind: 'switch',
          action: { kind: 'toggle' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unknown_state' });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: thermo.key,
          capabilityKey: capKey(thermo),
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 90 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    expect(
      await inst.act(
        actionRequest({
          deviceKey: ceiling.key,
          capabilityKey: capKey(ceiling),
          kind: 'light',
          action: { kind: 'set_color', rgb: [255, 0, 0] },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unsupported' });

    // Gateway L_Data.con error -> failed/refused.
    gw.errorConfirm = true;
    expect(
      await inst.act(
        actionRequest({
          deviceKey: ceiling.key,
          capabilityKey: capKey(ceiling),
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
    gw.errorConfirm = false;

    // Missing L_Data.con -> not_confirmed.
    gw.dropConfirm = true;
    const unconfPromise = inst.act(
      actionRequest({
        deviceKey: ceiling.key,
        capabilityKey: capKey(ceiling),
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    await flushMicrotasks();
    ctx.advance(2500);
    expect(await unconfPromise).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
    gw.dropConfirm = false;

    // Ordinary light command retries ONCE with the same sequence number when first UDP ACK is dropped;
    // gateway deduplicates the repeat so only ONE bus write executes.
    const writesBeforeRetry = gw.receivedWrites.length;
    const rawBeforeRetry = gw.rawTunnelPackets.length;
    const dupsBeforeRetry = gw.duplicateRetries;
    gw.dropAcks = 1;
    const retryPromise = inst.act(
      actionRequest({
        deviceKey: ceiling.key,
        capabilityKey: capKey(ceiling),
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    await flushMicrotasks();
    ctx.advance(1100);
    await flushMicrotasks();
    expect(await retryPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.rawTunnelPackets.length - rawBeforeRetry).toBe(2);
    expect(gw.rawTunnelPackets.at(-1)?.seq).toBe(gw.rawTunnelPackets.at(-2)?.seq);
    expect(gw.duplicateRetries - dupsBeforeRetry).toBe(1);
    expect(gw.receivedWrites.length - writesBeforeRetry).toBe(1);

    // Door command NEVER resends when UDP ACK is dropped, and ACK timeout sends best-effort DISCONNECT_REQUEST!
    const writesBeforeDoor = gw.receivedWrites.length;
    const rawBeforeDoor = gw.rawTunnelPackets.length;
    const disconnectsBeforeDoor = gw.disconnects;
    gw.dropAcks = 5;
    const doorPromise = inst.act(
      actionRequest({
        deviceKey: garage.key,
        capabilityKey: capKey(garage),
        kind: 'cover',
        action: { kind: 'door', command: 'open' },
      }),
    );
    await flushMicrotasks();
    ctx.advance(1500);
    await flushMicrotasks();
    expect(await doorPromise).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
    expect(gw.rawTunnelPackets.length - rawBeforeDoor).toBe(1);
    expect(gw.receivedWrites.length - writesBeforeDoor).toBe(1);
    expect(gw.disconnects).toBe(disconnectsBeforeDoor + 1);
    gw.dropAcks = 0;

    // Wait for tunnel resync reconnect after door ACK timeout, then test pulse door switch open.
    ctx.advance(1500);
    await flushMicrotasks();
    expect(
      await inst.act(
        actionRequest({
          deviceKey: gate.key,
          capabilityKey: capKey(gate),
          kind: 'switch',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '5/0/4', shortData: 1 });

    await inst.stop();
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('completes setup with an unencrypted .knxproj (ETS 6 functions) and with a CSV export', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    net.addGateway({
      host: '192.0.2.25',
      port: 3671,
      name: 'ETS6 Gateway',
      individualAddress: '1.1.25',
      serialHex: '00ef26500625',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x25],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());

    // Unencrypted .knxproj with ETS 6 Function
    const projXml = `<?xml version="1.0" encoding="utf-8"?>
<KNX xmlns="http://knx.org/xml/project/21">
  <Project Id="P-01B1"><Installations><Installation>
    <GroupAddresses><GroupRanges><GroupRange Name="Lights">
      <GroupAddress Id="GA-1" Address="2049" Name="Sw" DatapointType="DPST-1-1"/>
      <GroupAddress Id="GA-2" Address="2050" Name="Fb" DatapointType="DPST-1-1"/>
    </GroupRange></GroupRanges></GroupAddresses>
    <Locations><Space Type="Room" Name="Kitchen">
      <Function Id="F-1" Name="Kitchen spots" Type="FT-1">
        <GroupAddressRef RefId="GA-1" Role="SwitchOnOff"/>
        <GroupAddressRef RefId="GA-2" Role="InfoOnOff"/>
      </Function>
    </Space></Locations>
  </Installation></Installations></Project>
</KNX>`;
    const knxproj = zipSync({ 'P-01B1/0.xml': enc.encode(projXml) });
    const s1 = await knx.beginSetup(ctx, { found: null, host: '192.0.2.25' });
    if (s1.kind !== 'step') throw new Error('expected step');
    const s2 = await knx.continueSetup(ctx, s1.state, {
      kind: 'file',
      name: 'home.knxproj',
      contentBase64: Buffer.from(knxproj).toString('base64'),
    });
    expect(s2.kind).toBe('step');
    if (s2.kind !== 'step' || s2.step.kind !== 'choose') return;
    expect(s2.step.choices).toEqual([
      { key: 'fn:F-1', name: 'Kitchen · Kitchen spots (1/0/1)', chosen: true },
    ]);

    // CSV export on the same interface
    const csv = `"Main";"Middle";"Sub";"Address";"DatapointType"\n"Lights";"";"";"1/-/-";""\n"";"Hall";"";"1/0/-";""\n"";"";"Hall lamp";"1/0/1";"DPST-1-1"`;
    const c2 = await knx.continueSetup(ctx, s1.state, {
      kind: 'file',
      name: 'addresses.csv',
      contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
    });
    expect(c2.kind).toBe('step');
    if (c2.kind !== 'step' || c2.step.kind !== 'choose') return;
    expect(c2.step.choices).toEqual([{ key: 'ga:1/0/1', name: 'Hall · Hall lamp (1/0/1)', chosen: true }]);
  });

  it('supports TCP tunnelling with split chunks, incrementing sequence counter without ACK, and clean DISCONNECT_REQUEST on stop', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.40',
      port: 3671,
      name: 'TCP Router',
      individualAddress: '1.1.2',
      serialHex: '00ef26500900',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x90],
      supportedFamilies: [
        [ServiceFamily.CORE, 2],
        [ServiceFamily.TUNNELLING, 2],
      ],
      splitTcpChunks: true,
    });
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'tunnel_tcp',
      host: '192.0.2.40',
      port: 3671,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      individualAddress: '1.1.2',
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      serialNumber: '00ef26500900',
      name: 'TCP Router',
      devices: [
        {
          key: 'ga:1/0/1',
          name: 'Hall light',
          suggestedRoom: 'Hall',
          capabilities: [
            {
              key: 'light:1/0/1',
              kind: 'light',
              name: 'Hall light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/1', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/2', dpt: '1.001' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);
    expect(rec.healths).toEqual([true]);

    net.pushBusTelegram(gw, '1/0/2', '1.001', true);
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: true });

    // Send 3 TCP tunnel writes and verify sequence counter increments 0, 1, 2 with zero TUNNELLING_ACK sent.
    for (const kind of ['turn_off', 'turn_on', 'turn_off'] as const) {
      const res = await inst.act(
        actionRequest({
          deviceKey: 'ga:1/0/1',
          capabilityKey: 'light:1/0/1',
          kind: 'light',
          action: { kind },
        }),
      );
      expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    }
    expect(gw.rawTunnelPackets.map((p) => p.seq)).toEqual([0, 1, 2]);
    expect(gw.tunnellingAcksFromClient).toBe(0);
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '1/0/1', shortData: 0 });

    // After gateway disconnect + reconnect, TCP sequence counter resets to 0.
    net.pushGatewayDisconnect(gw);
    await flushMicrotasks();
    ctx.advance(1_100);
    await flushMicrotasks();
    net.pushBusTelegram(gw, '1/0/2', '1.001', false);
    const afterReconnect = await inst.act(
      actionRequest({
        deviceKey: 'ga:1/0/1',
        capabilityKey: 'light:1/0/1',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    expect(afterReconnect).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.rawTunnelPackets.at(-1)?.seq).toBe(0);

    await inst.stop();
    expect(gw.disconnects).toBe(1);
    expect(net.openTcpSockets.size).toBe(0);
  });

  it('supports UDP multicast routing with distinct clientAddress, status confirmation, and ROUTING_BUSY', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'routing',
      host: '',
      port: 3671,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      individualAddress: '1.1.0',
      clientAddress: '15.15.200',
      serialNumber: '',
      name: 'KNX/IP Routing',
      devices: [
        {
          key: 'ga:1/0/1',
          name: 'Porch light',
          suggestedRoom: 'Porch',
          capabilities: [
            {
              key: 'light:1/0/1',
              kind: 'light',
              name: 'Porch light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/1', dpt: '1.001' },
              },
            },
          ],
        },
        {
          key: 'ga:1/0/10',
          name: 'Hall light',
          suggestedRoom: 'Hall',
          capabilities: [
            {
              key: 'light:1/0/10',
              kind: 'light',
              name: 'Hall light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/10', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/11', dpt: '1.001' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);
    expect(rec.healths).toEqual([true]);

    // Startup read uses clientAddress (15.15.200), never the router's individualAddress (1.1.0).
    ctx.advance(KNX_STARTUP_READ_PACE_MS);
    await flushMicrotasks();
    expect(net.routingReads[0]).toEqual({ source: '15.15.200', ga: '1/0/1' });

    // Own echoed multicast packet (from clientAddress) is ignored; router's own 1.1.0 telegram IS accepted!
    net.pushRoutingTelegram('1/0/1', '1.001', true, '15.15.200');
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toBeNull();
    net.pushRoutingTelegram('1/0/1', '1.001', true, '1.1.0');
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: true });

    // ROUTING_BUSY delays outgoing write; statusless capability updates state locally and returns not_confirmed.
    net.pushRoutingBusy(200);
    const actPromise = inst.act(
      actionRequest({
        deviceKey: 'ga:1/0/1',
        capabilityKey: 'light:1/0/1',
        kind: 'light',
        action: { kind: 'turn_off' },
      }),
    );
    await flushMicrotasks();
    expect(net.routingWrites).toHaveLength(0);
    ctx.advance(250);
    expect(await actPromise).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    expect(net.routingWrites).toHaveLength(1);
    expect(net.routingWrites[0]).toMatchObject({ source: '15.15.200', ga: '1/0/1', shortData: 0 });
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: false });

    // Capability with dedicated status GA returns done when status GA answers within timeout...
    const confirmedPromise = inst.act(
      actionRequest({
        deviceKey: 'ga:1/0/10',
        capabilityKey: 'light:1/0/10',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    await flushMicrotasks();
    net.pushRoutingTelegram('1/0/11', '1.001', true, '1.1.30');
    expect(await confirmedPromise).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('ga:1/0/10', 'light:1/0/10')).toMatchObject({ on: true });

    // ...and returns not_confirmed when the status GA does not answer within KNX_ROUTING_CONFIRM_TIMEOUT_MS.
    const timedOutPromise = inst.act(
      actionRequest({
        deviceKey: 'ga:1/0/10',
        capabilityKey: 'light:1/0/10',
        kind: 'light',
        action: { kind: 'turn_off' },
      }),
    );
    await flushMicrotasks();
    ctx.advance(KNX_ROUTING_CONFIRM_TIMEOUT_MS + 100);
    expect(await timedOutPromise).toEqual({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
      detail: null,
    });

    await inst.stop();
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('marks multicast routing unhealthy when startup reads go unanswered, rotates 30s probes, and recovers per telegram', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'routing',
      host: '',
      port: 3671,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      individualAddress: '1.1.0',
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      serialNumber: '',
      name: 'Silent Routing',
      devices: [
        {
          key: 'ga:1/0/1',
          name: 'Hall light',
          suggestedRoom: 'Hall',
          capabilities: [
            {
              key: 'light:1/0/1',
              kind: 'light',
              name: 'Hall light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/1', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/2', dpt: '1.001' },
              },
            },
          ],
        },
        {
          key: 'ga:1/0/3',
          name: 'Porch light',
          suggestedRoom: 'Porch',
          capabilities: [
            {
              key: 'light:1/0/3',
              kind: 'light',
              name: 'Porch light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/3', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/4', dpt: '1.001' },
              },
            },
          ],
        },
        {
          key: 'ga:2/0/3',
          name: 'South blind',
          suggestedRoom: 'Living',
          capabilities: [
            {
              key: 'cover:2/0/3',
              kind: 'cover',
              name: 'South blind',
              readOnly: false,
              deviceClass: 'blind',
              unit: null,
              matter: true,
              addresses: {
                positionGa: { ga: '2/0/3', dpt: '5.001' },
                positionStatusGa: { ga: '2/0/4', dpt: '5.001' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);
    expect(rec.healths).toEqual([true]);

    // Advance past all 3 paced startup reads + silence timeout with zero remote answers -> unhealthy.
    for (let i = 0; i < 4; i++) {
      ctx.advance(KNX_STARTUP_READ_PACE_MS);
      await flushMicrotasks();
    }
    expect(net.routingReads.map((r) => r.ga)).toEqual(['1/0/2', '1/0/4', '2/0/4']);
    ctx.advance(KNX_ROUTING_ANSWER_TIMEOUT_MS + 100);
    await flushMicrotasks();
    expect(rec.healths).toEqual([true, false]);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:1/0/1',
          capabilityKey: 'light:1/0/1',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_reached' });

    // Periodic 30 s probe rotates through every readable address rather than repeating only the first.
    const readsBeforeProbes = net.routingReads.length;
    for (let i = 0; i < 4; i++) {
      ctx.advance(KNX_ROUTING_PROBE_INTERVAL_MS);
      await flushMicrotasks();
    }
    expect(net.routingReads.slice(readsBeforeProbes).map((r) => r.ga)).toEqual([
      '1/0/2',
      '1/0/4',
      '2/0/4',
      '1/0/2',
    ]);

    // Remote bus telegram restores routing health immediately.
    net.pushRoutingTelegram('1/0/2', '1.001', true, '1.1.25');
    expect(rec.healths).toEqual([true, false, true]);
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: true, stale: false });

    await inst.stop();
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('disconnects before settling on ACK timeout so queued gate commands never drain, and reports sent-unACKed frames as not_confirmed', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.55',
      port: 3671,
      name: 'Queue Safety Gateway',
      individualAddress: '1.1.55',
      serialHex: '00ef26500955',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'tunnel_udp',
      host: '192.0.2.55',
      port: 3671,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      individualAddress: '1.1.55',
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      serialNumber: '00ef26500955',
      name: 'Queue Safety Gateway',
      devices: [
        {
          key: 'ga:1/0/1',
          name: 'Hall light',
          suggestedRoom: 'Hall',
          capabilities: [
            {
              key: 'light:1/0/1',
              kind: 'light',
              name: 'Hall light',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: { switchGa: { ga: '1/0/1', dpt: '1.001' } },
            },
          ],
        },
        {
          key: 'ga:7/0/1',
          name: 'Hoftor',
          suggestedRoom: 'Außen',
          capabilities: [
            {
              key: 'switch:7/0/1',
              kind: 'switch',
              name: 'Hoftor',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: { switchGa: { ga: '7/0/1', dpt: '1.001' } },
            },
          ],
        },
        {
          key: 'ga:2/4/1',
          name: 'Garage door',
          suggestedRoom: 'Garage',
          capabilities: [
            {
              key: 'cover:2/4/1',
              kind: 'cover',
              name: 'Garage door',
              readOnly: false,
              deviceClass: 'garage',
              unit: null,
              matter: true,
              addresses: { positionGa: { ga: '2/4/1', dpt: '5.001' } },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);

    // 1. Queue a gate command behind a light command whose UDP ACKs all drop.
    gw.dropAcks = 10;
    const discBefore = gw.disconnects;
    const lightPromise = inst.act(
      actionRequest({
        deviceKey: 'ga:1/0/1',
        capabilityKey: 'light:1/0/1',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    const gatePromise = inst.act(
      actionRequest({
        deviceKey: 'ga:7/0/1',
        capabilityKey: 'switch:7/0/1',
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    );
    await flushMicrotasks();
    // 1st attempt at t=0, retry at t=1000, ACK timeout + disconnect at t=2000.
    ctx.advance(1000);
    await flushMicrotasks();
    ctx.advance(1500);
    await flushMicrotasks();

    expect(await lightPromise).toEqual({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
      detail: null,
    });
    expect(await gatePromise).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    // Critical safety check: the queued gate command (7/0/1) NEVER went out on the wire!
    expect(gw.rawTunnelPackets.filter((p) => p.ga === '7/0/1')).toHaveLength(0);
    expect(gw.rawTunnelPackets.filter((p) => p.ga === '1/0/1')).toHaveLength(2);
    expect(gw.disconnects).toBe(discBefore + 1);

    // Reconnect and test:
    // 2. If gateway disconnects while a sent frame is still awaiting ACK, it settles as not_confirmed (never not_reached).
    gw.dropAcks = 0;
    ctx.advance(1100);
    await flushMicrotasks();
    gw.dropAcks = 5;
    const sentUnackedPromise = inst.act(
      actionRequest({
        deviceKey: 'ga:7/0/1',
        capabilityKey: 'switch:7/0/1',
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    );
    await flushMicrotasks();
    expect(gw.rawTunnelPackets.filter((p) => p.ga === '7/0/1')).toHaveLength(1);
    net.pushGatewayDisconnect(gw);
    await flushMicrotasks();
    expect(await sentUnackedPromise).toEqual({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
      detail: null,
    });

    // 3. Reconnect and verify statusless door-class cover position commands (both Whombat's own write and a
    //    remote bus device's GroupValue_Write) show closing/opening without fabricating position, while a
    //    GroupValue_Response reports the real position.
    gw.dropAcks = 0;
    ctx.advance(1100);
    await flushMicrotasks();
    const closeRes = await inst.act(
      actionRequest({
        deviceKey: 'ga:2/4/1',
        capabilityKey: 'cover:2/4/1',
        kind: 'cover',
        action: { kind: 'door', command: 'close' },
      }),
    );
    expect(closeRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('ga:2/4/1', 'cover:2/4/1')).toMatchObject({ coverState: 'closing' });
    expect(inst.stateOf('ga:2/4/1', 'cover:2/4/1')?.position).toBeUndefined();

    // Another bus device writes 0% (open) on the same position address -> opening, still no made-up position.
    net.pushBusTelegram(gw, '2/4/1', '5.001', 0, {
      apci: ApciType.GROUP_VALUE_WRITE,
      source: '1.1.30',
    });
    expect(inst.stateOf('ga:2/4/1', 'cover:2/4/1')).toMatchObject({ coverState: 'opening' });
    expect(inst.stateOf('ga:2/4/1', 'cover:2/4/1')?.position).toBeUndefined();

    // Actuator replies with GroupValue_Response 100% -> reports actual closed position.
    net.pushBusTelegram(gw, '2/4/1', '5.001', 100, {
      apci: ApciType.GROUP_VALUE_RESPONSE,
      source: '1.1.20',
    });
    expect(inst.stateOf('ga:2/4/1', 'cover:2/4/1')).toMatchObject({ position: 0, coverState: 'closed' });

    await inst.stop();
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('drops a queued gate telegram whose deadline passes or whose signal fires, and never resends past the deadline', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.56',
      port: 3671,
      name: 'Deadline Gateway',
      individualAddress: '1.1.56',
      serialHex: '00ef26500956',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x56],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const capability = (key: string, kind: 'light' | 'switch', name: string, ga: string) => ({
      key,
      kind,
      name,
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: { switchGa: { ga, dpt: '1.001' } },
    });
    const inst = await createKnxIntegration(net.transport()).start(
      ctx,
      {
        mode: 'tunnel_udp',
        host: '192.0.2.56',
        port: 3671,
        multicastAddress: KNX_MULTICAST_ADDRESS,
        individualAddress: '1.1.56',
        clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
        serialNumber: '00ef26500956',
        name: 'Deadline Gateway',
        devices: [
          {
            key: 'ga:1/0/1',
            name: 'Hall light',
            suggestedRoom: 'Hall',
            capabilities: [capability('light:1/0/1', 'light', 'Hall light', '1/0/1')],
          },
          {
            key: 'ga:7/0/1',
            name: 'Gate',
            suggestedRoom: 'Outside',
            capabilities: [capability('switch:7/0/1', 'switch', 'Gate', '7/0/1')],
          },
        ],
      },
      recordEvents(),
    );
    const light = (extra: { notAfter?: number } = {}) =>
      inst.act(
        actionRequest({
          deviceKey: 'ga:1/0/1',
          capabilityKey: 'light:1/0/1',
          kind: 'light',
          action: { kind: 'turn_on' },
          ...extra,
        }),
      );
    const gate = (extra: { notAfter?: number; signal?: AbortSignal }) =>
      inst.act(
        actionRequest({
          deviceKey: 'ga:7/0/1',
          capabilityKey: 'switch:7/0/1',
          kind: 'switch',
          action: { kind: 'door', command: 'open' },
          ...extra,
        }),
      );
    const packets = (ga: string) => gw.rawTunnelPackets.filter((p) => p.ga === ga).length;
    const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };
    // Let the startup reads of both addresses go first.
    for (let i = 0; i < 3; i++) {
      ctx.advance(KNX_STARTUP_READ_PACE_MS);
      await flushMicrotasks();
    }
    const gateReads = packets('7/0/1');

    // The light's first ACK is lost, so its resend goes at 1 s; the gate's deadline passes while it waits its turn.
    gw.dropAcks = 1;
    const first = light();
    const lateGate = gate({ notAfter: ctx.now() + 500 });
    await flushMicrotasks();
    ctx.advance(1000);
    await flushMicrotasks();
    expect(await first).toMatchObject({ outcome: 'done' });
    expect(await lateGate).toEqual(notReached);

    // Given up while it waits: it leaves the queue at once and never goes out.
    gw.dropAcks = 1;
    const second = light();
    const giveUp = new AbortController();
    const abandoned = gate({ signal: giveUp.signal });
    await flushMicrotasks();
    giveUp.abort();
    expect(await abandoned).toEqual(notReached);
    ctx.advance(1000);
    await flushMicrotasks();
    expect(await second).toMatchObject({ outcome: 'done' });
    expect(packets('7/0/1')).toBe(gateReads);

    // A light whose ACK is lost isn't sent again once its deadline passed: it may have switched, so not confirmed.
    gw.dropAcks = 5;
    const before = packets('1/0/1');
    const unacked = light({ notAfter: ctx.now() + 500 });
    await flushMicrotasks();
    ctx.advance(1000);
    await flushMicrotasks();
    expect(await unacked).toMatchObject({ outcome: 'not_confirmed' });
    expect(packets('1/0/1')).toBe(before + 1);

    await inst.stop();
  });

  it('recovers from heartbeat timeout (sending best-effort DISCONNECT_REQUEST), keeps stale until each telegram arrives, and stops on signal abort', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.50',
      port: 3671,
      name: 'Flaky Gateway',
      individualAddress: '1.1.50',
      serialHex: '00ef26500950',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x50],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'tunnel_udp',
      host: '192.0.2.50',
      port: 3671,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      individualAddress: '1.1.50',
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      serialNumber: '00ef26500950',
      name: 'Flaky Gateway',
      devices: [
        {
          key: 'ga:1/0/1',
          name: 'Desk lamp',
          suggestedRoom: 'Study',
          capabilities: [
            {
              key: 'light:1/0/1',
              kind: 'light',
              name: 'Desk lamp',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/1', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/2', dpt: '1.001' },
              },
            },
          ],
        },
        {
          key: 'ga:1/0/3',
          name: 'Wall sconce',
          suggestedRoom: 'Study',
          capabilities: [
            {
              key: 'light:1/0/3',
              kind: 'light',
              name: 'Wall sconce',
              readOnly: false,
              deviceClass: null,
              unit: null,
              matter: true,
              addresses: {
                switchGa: { ga: '1/0/3', dpt: '1.001' },
                switchStatusGa: { ga: '1/0/4', dpt: '1.001' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);
    net.pushBusTelegram(gw, '1/0/2', '1.001', true);
    net.pushBusTelegram(gw, '1/0/4', '1.001', false);
    // Corrupt/truncated UDP frame does not crash the instance.
    net.pushRawUdp(gw, new Uint8Array([0xff, 0x00, 0x01]));
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: true, stale: false });
    expect(inst.stateOf('ga:1/0/3', 'light:1/0/3')).toMatchObject({ on: false, stale: false });

    // Gateway stops answering heartbeats: 60s + 3x 10s timeouts -> sends best-effort DISCONNECT_REQUEST,
    // marks unhealthy and stale.
    const discBeforeHeartbeat = gw.disconnects;
    gw.answerHeartbeat = false;
    ctx.advance(90_500);
    await flushMicrotasks();
    expect(gw.disconnects).toBe(discBeforeHeartbeat + 1);
    expect(rec.healths).toEqual([true, false]);
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')?.stale).toBe(true);
    expect(inst.stateOf('ga:1/0/3', 'light:1/0/3')?.stale).toBe(true);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:1/0/1',
          capabilityKey: 'light:1/0/1',
          kind: 'light',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_reached' });

    // Gateway goes fully offline before first reconnect attempt (+1s fails after 3s connect timeout -> backs off to 2s).
    gw.online = false;
    ctx.advance(1_000);
    await flushMicrotasks();
    ctx.advance(3_100);
    await flushMicrotasks();
    expect(rec.healths).toEqual([true, false]);

    // Gateway comes back online -> second backoff reconnect (+2s) succeeds -> healthy again,
    // but states stay stale until each capability actually receives a fresh telegram.
    gw.online = true;
    gw.answerHeartbeat = true;
    ctx.advance(2_100);
    await flushMicrotasks();
    expect(rec.healths).toEqual([true, false, true]);
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')?.stale).toBe(true);
    expect(inst.stateOf('ga:1/0/3', 'light:1/0/3')?.stale).toBe(true);

    // One device answers -> only THAT device clears stale; the other stays stale until it reports.
    net.pushBusTelegram(gw, '1/0/2', '1.001', true);
    expect(inst.stateOf('ga:1/0/1', 'light:1/0/1')).toMatchObject({ on: true, stale: false });
    expect(inst.stateOf('ga:1/0/3', 'light:1/0/3')).toMatchObject({ on: false, stale: true });

    // Unsolicited DISCONNECT_REQUEST from gateway triggers disconnect + reconnect.
    net.pushGatewayDisconnect(gw);
    await flushMicrotasks();
    expect(rec.healths).toEqual([true, false, true, false]);
    ctx.advance(2000);
    await flushMicrotasks();
    expect(rec.healths).toEqual([true, false, true, false, true]);

    // Aborting ctx.signal tears down cleanly and sends DISCONNECT_REQUEST.
    const discBefore = gw.disconnects;
    ctx.abort();
    await flushMicrotasks();
    expect(gw.disconnects).toBe(discBefore + 1);
    expect(net.openUdpSockets.size).toBe(0);
  });

  it('drives setpoint-shift thermostats over DPT 6.010 and DPT 9.002 using recorded bus frames', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '203.0.113.55',
      port: KNX_DEFAULT_PORT,
      name: 'Heating KNX Gateway',
      individualAddress: '1.1.255',
      serialHex: '001122334455',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'tunnel_udp',
      host: gw.host,
      port: KNX_DEFAULT_PORT,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      serialNumber: '001122334455',
      individualAddress: gw.individualAddress,
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      name: 'Shift House',
      devices: [
        {
          key: 'ga:3/1/6',
          name: 'Living thermostat',
          suggestedRoom: 'Living room',
          capabilities: [
            {
              key: 'climate:3/1/6',
              kind: 'climate',
              name: 'Living thermostat',
              readOnly: false,
              deviceClass: null,
              unit: '°C',
              matter: true,
              min: 5,
              max: 35,
              step: 0.5,
              setpointShiftStep: 0.5,
              setpointShiftMin: -6,
              setpointShiftMax: 6,
              addresses: {
                temperatureGa: { ga: '3/1/1', dpt: '9.001' },
                setpointStatusGa: { ga: '3/1/3', dpt: '9.001' },
                setpointShiftGa: { ga: '3/1/6', dpt: '6.010' },
                setpointShiftStatusGa: { ga: '3/1/7', dpt: '6.010' },
              },
            },
          ],
        },
        {
          key: 'ga:3/2/6',
          name: 'Study thermostat',
          suggestedRoom: 'Study',
          capabilities: [
            {
              key: 'climate:3/2/6',
              kind: 'climate',
              name: 'Study thermostat',
              readOnly: false,
              deviceClass: null,
              unit: '°C',
              matter: true,
              min: 5,
              max: 35,
              step: 0.5,
              setpointShiftMin: -5,
              setpointShiftMax: 5,
              addresses: {
                temperatureGa: { ga: '3/2/1', dpt: '9.001' },
                setpointStatusGa: { ga: '3/2/3', dpt: '9.001' },
                setpointShiftGa: { ga: '3/2/6', dpt: '9.002' },
                setpointShiftStatusGa: { ga: '3/2/7', dpt: '9.002' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);

    // Before targetTemp and shift are heard from the bus, writing a shift refuses with unknown_state.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 22 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unknown_state' });
    expect(gw.receivedWrites).toHaveLength(0);

    // Startup reads include temperature, setpoint status, and setpoint shift status.
    for (let i = 0; i < 8; i++) {
      ctx.advance(KNX_STARTUP_READ_PACE_MS + 10);
      await flushMicrotasks();
    }
    expect(gw.receivedReads.map((r) => r.ga)).toEqual(
      expect.arrayContaining(['3/1/1', '3/1/3', '3/1/7', '3/2/1', '3/2/3', '3/2/7']),
    );

    // DPT 6.010 (0.5K step): bus reports effective target 21.5°C and shift +2 (+1.0K) -> baseTemp = 20.5°C.
    net.pushBusTelegram(gw, '3/1/1', '9.001', 20.8);
    net.pushBusTelegram(gw, '3/1/3', '9.001', 21.5);
    net.pushBusTelegram(gw, '3/1/7', '6.010', 2);
    expect(inst.stateOf('ga:3/1/6', 'climate:3/1/6')).toMatchObject({
      temperature: 20.8,
      targetTemp: 21.5,
    });

    // Set 22.0°C -> delta +1.5K -> +3 counts (0x03) on DPT 6.010.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 22.0 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '3/1/6', payload: new Uint8Array([0x03]) });

    // Set 19.0°C -> delta -1.5K -> -3 counts (0xfd) on DPT 6.010.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 19.0 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '3/1/6', payload: new Uint8Array([0xfd]) });

    // Out of shift bounds (+9.5K > +6K): rejected without sending a bus write.
    const countBefore = gw.receivedWrites.length;
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 30.0 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    expect(gw.receivedWrites).toHaveLength(countBefore);

    // DPT 9.002 (Kelvin float16): bus reports target 21.0°C and shift -0.5K -> baseTemp = 21.5°C.
    net.pushBusTelegram(gw, '3/2/3', '9.001', 21.0);
    net.pushBusTelegram(gw, '3/2/7', '9.002', -0.5);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/2/6',
          capabilityKey: 'climate:3/2/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 22.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({
      ga: '3/2/6',
      payload: encodeDpt('9.002', 1.0).payload,
    });

    await inst.stop();
  });

  it('computes base = target - shift only on write so target-before-shift and post-write reports never drift', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.10',
      port: 3671,
      name: 'KNX/IP Gateway',
      individualAddress: '1.1.254',
      serialHex: '001122334455',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const config: KnxConfig = {
      mode: 'tunnel_udp',
      host: gw.host,
      port: KNX_DEFAULT_PORT,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      serialNumber: '001122334455',
      individualAddress: gw.individualAddress,
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      name: 'Order House',
      devices: [
        {
          key: 'ga:3/1/6',
          name: 'Living thermostat',
          suggestedRoom: 'Living room',
          capabilities: [
            {
              key: 'climate:3/1/6',
              kind: 'climate',
              name: 'Living thermostat',
              readOnly: false,
              deviceClass: null,
              unit: '°C',
              matter: true,
              min: 15,
              max: 26,
              step: 0.5,
              setpointWriteMode: 'shift',
              setpointShiftStep: 0.5,
              setpointShiftMin: -6,
              setpointShiftMax: 6,
              addresses: {
                temperatureGa: { ga: '3/1/1', dpt: '9.001' },
                setpointStatusGa: { ga: '3/1/3', dpt: '9.001' },
                setpointShiftGa: { ga: '3/1/6', dpt: '6.010' },
                setpointShiftStatusGa: { ga: '3/1/7', dpt: '6.010' },
              },
            },
          ],
        },
      ],
    };

    const rec = recordEvents();
    const inst = await knx.start(ctx, config, rec);

    // 1. Shift arrives first without target -> must NOT fabricate targetTemp.
    net.pushBusTelegram(gw, '3/1/7', '6.010', 2); // +1.0K
    expect(inst.stateOf('ga:3/1/6', 'climate:3/1/6')?.targetTemp).toBeUndefined();

    // 2. Target arrives (21.0°C) -> base is 20.0°C (21.0 - 1.0).
    net.pushBusTelegram(gw, '3/1/3', '9.001', 21.0);
    expect(inst.stateOf('ga:3/1/6', 'climate:3/1/6')?.targetTemp).toBe(21.0);

    // 3. External change: actuator reports NEW target 22.0°C FIRST, then NEW shift +4 (+2.0K) second.
    //    Base temperature must stay 20.0°C (not drift to 21.0°C -> target 23.0°C).
    net.pushBusTelegram(gw, '3/1/3', '9.001', 22.0);
    net.pushBusTelegram(gw, '3/1/7', '6.010', 4);
    expect(inst.stateOf('ga:3/1/6', 'climate:3/1/6')?.targetTemp).toBe(22.0);

    // Next write to 21.5°C must compute base = 22.0 - 2.0 = 20.0 -> delta +1.5K -> +3 counts.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 21.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '3/1/6', payload: new Uint8Array([0x03]) });

    // 4. After Whombat's own write: actuator reports new target 21.5°C BEFORE the shift status response returns +3.
    net.pushBusTelegram(gw, '3/1/3', '9.001', 21.5);
    net.pushBusTelegram(gw, '3/1/7', '6.010', 3, { apci: ApciType.GROUP_VALUE_RESPONSE });
    expect(inst.stateOf('ga:3/1/6', 'climate:3/1/6')?.targetTemp).toBe(21.5);

    // Writing 20.0°C now must compute base = 21.5 - 1.5 = 20.0 -> delta 0K -> 0 counts (zero drift).
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 20.0 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({ ga: '3/1/6', payload: new Uint8Array([0x00]) });

    // 5. Absolute min/max temp bounds carried over from HA reject out-of-range shift writes even inside shift bounds.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/1/6',
          capabilityKey: 'climate:3/1/6',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 14.5 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });

    await inst.stop();
  });

  it('honors setpointWriteMode setpoint vs shift and rejects invalid configureConfig overrides', async () => {
    const ctx = fakeContext();
    const net = new FakeKnxNetwork(() => ctx.now());
    const gw = net.addGateway({
      host: '192.0.2.10',
      port: 3671,
      name: 'KNX/IP Gateway',
      individualAddress: '1.1.254',
      serialHex: '001122334455',
      mac: [0x00, 0x11, 0x22, 0x33, 0x44, 0x55],
      supportedFamilies: [
        [ServiceFamily.CORE, 1],
        [ServiceFamily.TUNNELLING, 1],
      ],
    });
    const knx = createKnxIntegration(net.transport());
    const baseConfig: KnxConfig = {
      mode: 'tunnel_udp',
      host: gw.host,
      port: KNX_DEFAULT_PORT,
      multicastAddress: KNX_MULTICAST_ADDRESS,
      serialNumber: '001122334455',
      individualAddress: gw.individualAddress,
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
      name: 'Dual Climate House',
      devices: [
        {
          key: 'ga:3/3/2',
          name: 'Dual thermostat',
          suggestedRoom: 'Hall',
          capabilities: [
            {
              key: 'climate:3/3/2',
              kind: 'climate',
              name: 'Dual thermostat',
              readOnly: false,
              deviceClass: null,
              unit: '°C',
              matter: true,
              min: 5,
              max: 35,
              step: 0.5,
              setpointShiftStep: 0.1,
              setpointShiftMin: -6,
              setpointShiftMax: 6,
              addresses: {
                temperatureGa: { ga: '3/3/1', dpt: '9.001' },
                setpointGa: { ga: '3/3/2', dpt: '9.001' },
                setpointStatusGa: { ga: '3/3/3', dpt: '9.001' },
                setpointShiftGa: { ga: '3/3/6', dpt: '6.010' },
                setpointShiftStatusGa: { ga: '3/3/7', dpt: '6.010' },
              },
            },
          ],
        },
      ],
    };

    // Apply setpoint mode (_None matched in HA) + HA min_temp/max_temp bounds.
    const setpointConfig = knx.configureConfig?.(baseConfig, {
      kind: 'knx_setpoint_shifts',
      overrides: [{ capabilityKey: 'climate:3/3/2', mode: 'setpoint', minTemp: 16, maxTemp: 24 }],
    }) as KnxConfig;

    const inst = await knx.start(ctx, setpointConfig, recordEvents());
    net.pushBusTelegram(gw, '3/3/3', '9.001', 20.0);
    net.pushBusTelegram(gw, '3/3/7', '6.010', 0);

    // Must write absolute setpoint to 3/3/2 (not shift to 3/3/6).
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/3/2',
          capabilityKey: 'climate:3/3/2',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 21.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.receivedWrites.at(-1)).toMatchObject({
      ga: '3/3/2',
      payload: encodeDpt('9.001', 21.5).payload,
    });

    // HA max_temp bound (24°C) rejects 25°C.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'ga:3/3/2',
          capabilityKey: 'climate:3/3/2',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 25.0 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    await inst.stop();

    // Unknown capability key fails configureConfig loudly.
    expect(() =>
      knx.configureConfig?.(baseConfig, {
        kind: 'knx_setpoint_shifts',
        overrides: [{ capabilityKey: 'climate:9/9/9', mode: 'shift', step: 0.5 }],
      }),
    ).toThrow(/Unknown KNX climate capability/);
  });
});
