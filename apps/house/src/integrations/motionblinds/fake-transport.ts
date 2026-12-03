// In-memory fake UDP transport and recorded Motion Blinds gateway simulator for unit tests.
// Uses only RFC 5737 example addresses (192.0.2.0/24, 198.51.100.0/24) and example MACs; never touches the network.
import {
  type BlindData,
  computeAccessToken,
  isDualMotorDeviceType,
  MOTION_DEVICE_TYPE,
  MOTION_OPERATION,
  MOTIONBLINDS_COMMAND_PORT,
  MOTIONBLINDS_MULTICAST_GROUP,
  MOTIONBLINDS_MULTICAST_PORT,
  normalizeMac,
} from './protocol.js';
import type { UdpPacket, UdpSocketHandle, UdpTransport } from './transport.js';

export interface SentUdpRecord {
  payload: string;
  parsed: Record<string, unknown> | null;
  address: string;
  port: number;
}

class FakeSocket implements UdpSocketHandle {
  readonly messageHandlers = new Set<(packet: UdpPacket) => void>();
  readonly errorHandlers = new Set<(err: Error) => void>();
  closed = false;

  constructor(
    private readonly onSendFn: (
      socket: FakeSocket,
      payload: string,
      address: string,
      port: number,
    ) => Promise<void>,
    private readonly onCloseFn: (socket: FakeSocket) => void,
  ) {}

  send(payload: string, address: string, port: number): Promise<void> {
    if (this.closed) return Promise.reject(new Error('UDP socket is closed'));
    return this.onSendFn(this, payload, address, port);
  }

  onMessage(handler: (packet: UdpPacket) => void): void {
    this.messageHandlers.add(handler);
  }

  onError(handler: (err: Error) => void): void {
    this.errorHandlers.add(handler);
  }

  deliver(packet: UdpPacket): void {
    if (this.closed) return;
    for (const h of this.messageHandlers) h(packet);
  }

  emitError(err: Error): void {
    if (this.closed) return;
    for (const h of this.errorHandlers) h(err);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.messageHandlers.clear();
    this.errorHandlers.clear();
    this.onCloseFn(this);
    return Promise.resolve();
  }
}

export interface FakeBlindSpec {
  mac: string;
  deviceType: string;
  data: BlindData;
  /** When true, ReadDevice requests for this blind are dropped (simulates an unreachable blind). */
  dropReads?: boolean;
  /** Custom actionResult refusal returned on WriteDevice for this blind. */
  refuseWritesWith?: string;
}

export interface FakeMotionGatewayOptions {
  host: string;
  port?: number;
  mac: string;
  deviceType?: string;
  key: string;
  token: string;
  blinds?: FakeBlindSpec[];
  /** Include the bridge entry itself in GetDeviceListAck.data (true by default for bridge deviceTypes). */
  includeSelfInList?: boolean;
}

/** Recorded-reply simulator for one Motion Blinds gateway behind `FakeUdpTransport`. */
export class FakeMotionGateway {
  readonly host: string;
  readonly port: number;
  readonly mac: string;
  readonly deviceType: string;
  key: string;
  token: string;
  online = true;
  dropWrites = false;
  ignoreBridgeWrites = false;
  refuseAllWritesWith: string | null = null;
  sendError: Error | null = null;
  readonly includeSelfInList: boolean;
  readonly blinds: Map<string, FakeBlindSpec>;
  readonly received: Record<string, unknown>[] = [];

  constructor(opts: FakeMotionGatewayOptions) {
    this.host = opts.host;
    this.port = opts.port ?? MOTIONBLINDS_COMMAND_PORT;
    this.mac = opts.mac;
    this.deviceType = opts.deviceType ?? MOTION_DEVICE_TYPE.WifiBridgeLegacy;
    this.key = opts.key;
    this.token = opts.token;
    this.includeSelfInList =
      opts.includeSelfInList ??
      (this.deviceType === MOTION_DEVICE_TYPE.WifiBridgeLegacy ||
        this.deviceType === MOTION_DEVICE_TYPE.WifiBridge);
    this.blinds = new Map();
    for (const b of opts.blinds ?? []) {
      this.blinds.set(normalizeMac(b.mac), { ...b, data: { ...b.data } });
    }
  }

  handleRequest(req: Record<string, unknown>): Record<string, unknown> | null {
    this.received.push(req);
    if (!this.online) return null;
    const msgType = req.msgType;
    const msgID = typeof req.msgID === 'string' ? req.msgID : undefined;

    if (msgType === 'GetDeviceList') {
      const data: { mac: string; deviceType: string }[] = [];
      if (this.includeSelfInList) {
        data.push({ mac: this.mac, deviceType: this.deviceType });
      }
      for (const b of this.blinds.values()) {
        data.push({ mac: b.mac, deviceType: b.deviceType });
      }
      return {
        msgType: 'GetDeviceListAck',
        mac: this.mac,
        deviceType: this.deviceType,
        ProtocolVersion: '0.9',
        token: this.token,
        ...(msgID ? { msgID } : {}),
        data,
      };
    }

    if (msgType === 'ReadDevice') {
      const mac = typeof req.mac === 'string' ? normalizeMac(req.mac) : '';
      const blind = this.blinds.get(mac);
      if (!blind || blind.dropReads) return null;
      return {
        msgType: 'ReadDeviceAck',
        mac: blind.mac,
        deviceType: blind.deviceType,
        ...(msgID ? { msgID } : {}),
        data: { ...blind.data },
      };
    }

    if (msgType === 'WriteDevice') {
      if (this.dropWrites) return null;
      const mac = typeof req.mac === 'string' ? normalizeMac(req.mac) : '';
      const isSelfBridge = mac === normalizeMac(this.mac) && !this.blinds.has(mac);
      if (isSelfBridge && this.ignoreBridgeWrites) return null;

      const accessToken = typeof req.AccessToken === 'string' ? req.AccessToken : '';
      const expected = computeAccessToken(this.token, this.key);
      if (accessToken !== expected) {
        return {
          msgType: 'WriteDeviceAck',
          mac: typeof req.mac === 'string' ? req.mac : this.mac,
          deviceType: typeof req.deviceType === 'string' ? req.deviceType : this.deviceType,
          ...(msgID ? { msgID } : {}),
          token: this.token,
          actionResult: 'AccessToken error',
        };
      }

      if (this.refuseAllWritesWith) {
        return {
          msgType: 'WriteDeviceAck',
          mac: typeof req.mac === 'string' ? req.mac : this.mac,
          deviceType: typeof req.deviceType === 'string' ? req.deviceType : this.deviceType,
          ...(msgID ? { msgID } : {}),
          actionResult: this.refuseAllWritesWith,
        };
      }

      if (isSelfBridge) {
        return {
          msgType: 'WriteDeviceAck',
          mac: this.mac,
          deviceType: this.deviceType,
          ...(msgID ? { msgID } : {}),
          actionResult: 'Success',
        };
      }

      const blind = this.blinds.get(mac);
      if (!blind) {
        return {
          msgType: 'WriteDeviceAck',
          mac: typeof req.mac === 'string' ? req.mac : '',
          deviceType: typeof req.deviceType === 'string' ? req.deviceType : '10000000',
          ...(msgID ? { msgID } : {}),
          actionResult: 'Mac error',
        };
      }
      if (blind.refuseWritesWith) {
        return {
          msgType: 'WriteDeviceAck',
          mac: blind.mac,
          deviceType: blind.deviceType,
          ...(msgID ? { msgID } : {}),
          actionResult: blind.refuseWritesWith,
        };
      }

      const payloadData = (req.data ?? {}) as Record<string, unknown>;
      // Return current state in WriteDeviceAck (before physical move finishes, just like a real bridge) while
      // updating the blind's target state so a follow-up ReadDevice sees where the blind moved.
      const before = { ...blind.data };
      const dual = isDualMotorDeviceType(blind.deviceType) || blind.data.type === 9 || blind.data.type === 17;
      if (dual) {
        if (payloadData.operation_T === MOTION_OPERATION.OpenUp) {
          blind.data.operation_T = MOTION_OPERATION.OpenUp;
          blind.data.currentPosition_T = 0;
        } else if (payloadData.operation_T === MOTION_OPERATION.CloseDown) {
          blind.data.operation_T = MOTION_OPERATION.CloseDown;
          blind.data.currentPosition_T = 100;
        } else if (payloadData.operation_T === MOTION_OPERATION.Stop) {
          blind.data.operation_T = MOTION_OPERATION.Stop;
        }
        if (typeof payloadData.targetPosition_T === 'number') {
          blind.data.currentPosition_T = payloadData.targetPosition_T;
        }
        if (payloadData.operation_B === MOTION_OPERATION.OpenUp) {
          blind.data.operation_B = MOTION_OPERATION.OpenUp;
          blind.data.currentPosition_B = 0;
        } else if (payloadData.operation_B === MOTION_OPERATION.CloseDown) {
          blind.data.operation_B = MOTION_OPERATION.CloseDown;
          blind.data.currentPosition_B = 100;
        } else if (payloadData.operation_B === MOTION_OPERATION.Stop) {
          blind.data.operation_B = MOTION_OPERATION.Stop;
        }
        if (typeof payloadData.targetPosition_B === 'number') {
          blind.data.currentPosition_B = payloadData.targetPosition_B;
        }
      } else {
        if (payloadData.operation === MOTION_OPERATION.OpenUp) {
          blind.data.operation = MOTION_OPERATION.OpenUp;
          blind.data.currentPosition = 0;
        } else if (payloadData.operation === MOTION_OPERATION.CloseDown) {
          blind.data.operation = MOTION_OPERATION.CloseDown;
          blind.data.currentPosition = 100;
        } else if (payloadData.operation === MOTION_OPERATION.Stop) {
          blind.data.operation = MOTION_OPERATION.Stop;
        }
        if (typeof payloadData.targetPosition === 'number') {
          blind.data.currentPosition = payloadData.targetPosition;
        }
        if (typeof payloadData.targetAngle === 'number') {
          blind.data.currentAngle = payloadData.targetAngle;
        }
      }

      return {
        msgType: 'WriteDeviceAck',
        mac: blind.mac,
        deviceType: blind.deviceType,
        ...(msgID ? { msgID } : {}),
        data: before,
      };
    }

    return null;
  }

  makeHeartbeat(overrides: Partial<{ token: string; numberOfDevices: number; RSSI: number }> = {}): string {
    return JSON.stringify({
      msgType: 'Heartbeat',
      mac: this.mac,
      deviceType: this.deviceType,
      token: overrides.token ?? this.token,
      data: {
        currentState: 1,
        numberOfDevices: overrides.numberOfDevices ?? this.blinds.size,
        RSSI: overrides.RSSI ?? -46,
      },
    });
  }

  makeReport(blindMac: string, dataOverrides?: Partial<BlindData>): string {
    const blind = this.blinds.get(normalizeMac(blindMac));
    if (!blind) throw new Error(`Unknown blind ${blindMac}`);
    if (dataOverrides) Object.assign(blind.data, dataOverrides);
    return JSON.stringify({
      msgType: 'Report',
      mac: blind.mac,
      deviceType: blind.deviceType,
      data: { ...blind.data },
    });
  }
}

export class FakeUdpTransport implements UdpTransport {
  readonly openClientSockets = new Set<FakeSocket>();
  readonly openMulticastSockets = new Set<FakeSocket>();
  readonly sent: SentUdpRecord[] = [];
  readonly gateways: FakeMotionGateway[] = [];
  failNextMulticastOpens = 0;
  defaultSendError: Error | null = null;
  /** Optional custom hook invoked before gateway dispatch (return payloads to deliver back to the sender socket). */
  customResponder?: (
    req: SentUdpRecord,
  ) => (string | { payload: string; address: string; port?: number })[] | undefined;

  addGateway(gw: FakeMotionGateway): void {
    this.gateways.push(gw);
  }

  async openClient(): Promise<UdpSocketHandle> {
    const sock = new FakeSocket(
      async (sender, payload, address, port) => {
        let parsed: Record<string, unknown> | null = null;
        try {
          const obj = JSON.parse(payload);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsed = obj as Record<string, unknown>;
          }
        } catch {
          parsed = null;
        }
        const record: SentUdpRecord = { payload, parsed, address, port };
        this.sent.push(record);

        if (this.defaultSendError) throw this.defaultSendError;

        if (this.customResponder) {
          const custom = this.customResponder(record);
          if (custom !== undefined) {
            for (const item of custom) {
              const pkt =
                typeof item === 'string'
                  ? { payload: item, address, port }
                  : { payload: item.payload, address: item.address, port: item.port ?? port };
              queueMicrotask(() => sender.deliver(pkt));
            }
            return;
          }
        }

        if (!parsed) return;

        if (address === MOTIONBLINDS_MULTICAST_GROUP && port === MOTIONBLINDS_COMMAND_PORT) {
          for (const gw of this.gateways) {
            const reply = gw.handleRequest(parsed);
            if (reply) {
              queueMicrotask(() =>
                sender.deliver({ payload: JSON.stringify(reply), address: gw.host, port: gw.port }),
              );
            }
          }
          return;
        }

        const gw = this.gateways.find((g) => g.host === address && g.port === port);
        if (!gw) return;
        if (gw.sendError) throw gw.sendError;
        const reply = gw.handleRequest(parsed);
        if (reply) {
          queueMicrotask(() =>
            sender.deliver({ payload: JSON.stringify(reply), address: gw.host, port: gw.port }),
          );
        }
      },
      (s) => {
        this.openClientSockets.delete(s);
      },
    );
    this.openClientSockets.add(sock);
    return sock;
  }

  async openMulticast(_group: string, _port: number): Promise<UdpSocketHandle> {
    if (this.failNextMulticastOpens > 0) {
      this.failNextMulticastOpens--;
      throw new Error('simulated EADDRINUSE on multicast bind');
    }
    const sock = new FakeSocket(
      async () => undefined,
      (s) => {
        this.openMulticastSockets.delete(s);
      },
    );
    this.openMulticastSockets.add(sock);
    return sock;
  }

  /** Delivers a raw UDP datagram to every open multicast listener socket (simulates 238.0.0.18:32101 traffic). */
  pushMulticast(payload: string, address = '192.0.2.50', port = MOTIONBLINDS_MULTICAST_PORT): void {
    for (const sock of [...this.openMulticastSockets]) {
      sock.deliver({ payload, address, port });
    }
  }

  /** Simulates a runtime socket error on all open multicast listeners. */
  emitMulticastError(err: Error): void {
    for (const sock of [...this.openMulticastSockets]) {
      sock.emitError(err);
    }
  }
}

/** Flushes queued microtasks so async socket callbacks and sequential reads settle in tests without sleeping. */
export async function flushMicrotasks(rounds = 80): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

/** Advances a fake clock in small steps (flushing microtasks between steps) until `promise` settles. */
export async function settleWithFakeClock<T>(
  advance: (ms: number) => void,
  promise: Promise<T>,
  stepMs = 50,
  maxSteps = 200,
): Promise<T> {
  let settled = false;
  const monitored = promise.finally(() => {
    settled = true;
  });
  for (let i = 0; i < maxSteps && !settled; i++) {
    await flushMicrotasks(40);
    if (settled) break;
    advance(stepMs);
  }
  return monitored;
}
