// Core types, persisted config schema, and injectable transport shapes for the Shelly integration.
import { z } from 'zod';

export type ShellyGeneration = 1 | 2 | 3 | 4;

/**
 * Sealed instance config kept by the house service across restarts.
 * One instance represents one reachable Shelly device (plus any BLU sensors it gateways).
 */
export const ShellyConfigSchema = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(80),
  /** Uppercase 12-hex MAC without separators, used as stable unique key. */
  mac: z.string().regex(/^[0-9A-F]{12}$/),
  deviceId: z.string().min(1).max(128),
  generation: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  model: z.string().min(1).max(120),
  app: z.string().max(120).nullable().default(null),
  name: z.string().min(1).max(120),
  authEnabled: z.boolean().default(false),
  username: z.string().max(120).nullable().default(null),
  password: z.string().max(256).nullable().default(null),
  /** True for battery-powered sleeping devices (H&T, Flood, Smoke, Door/Window, Button1, Motion). */
  sleepy: z.boolean().default(false),
  /** Expected wake interval in seconds; null for mains-powered devices. */
  wakeIntervalSec: z.number().int().positive().nullable().default(null),
  /** Per-device secret path token configured on sleeping Gen2+ devices for outbound WebSocket pushes. */
  outboundWsToken: z.string().min(16).max(128).nullable().default(null),
  /** Full outbound WebSocket push URL written into a sleeping Gen2+ device during setup. */
  outboundWsUrl: z.string().max(300).nullable().default(null),
});
export type ShellyConfig = z.infer<typeof ShellyConfigSchema>;

/** Normalized device identity returned by `GET /shelly` across Gen1 and Gen2/3/4. */
export interface ShellyDeviceInfo {
  generation: ShellyGeneration;
  mac: string;
  deviceId: string;
  model: string;
  app: string | null;
  name: string | null;
  authEnabled: boolean;
  authDomain: string | null;
  profile: string | null;
  firmware: string | null;
  sleepMode: boolean;
}

/** Parsed CoIoT v2 multicast status frame from a Gen1 device (`224.0.1.187:5683`). */
export interface CoIotPacket {
  deviceType: string;
  /** Normalized 12-hex MAC (`longid: 1`) or 6-hex short MAC suffix (`longid: 0`). */
  mac: string;
  protocolVersion: number;
  validity: number | null;
  serial: number | null;
  /** Tuples of `[channel, sensorId, value]` from the CoIoT `G` payload. */
  values: [number, number, number | string][];
  /** Optional sender IPv4 address from the UDP datagram (`rinfo.address`), used to disambiguate short ids. */
  remoteAddress?: string;
}

/** Minimal WebSocket shape so production uses Node's built-in `WebSocket` and tests pass a fake socket. */
export interface ShellyWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onOpen(fn: () => void): void;
  onMessage(fn: (data: string) => void): void;
  onClose(fn: (code: number, reason: string) => void): void;
  onError(fn: (err: Error) => void): void;
}

export const WS_OPEN = 1;

/** Ref-counted CoIoT multicast listener shared across Gen1 instances in the same process. */
export interface ShellyCoIotHub {
  subscribe(
    mac: string,
    onPacket: (packet: CoIotPacket) => void,
    opts?: { getHost?: () => string },
  ): () => void;
}

/** Registration for one sleeping Gen2+ device pushing over Shelly's outbound WebSocket. */
export interface OutboundWsRegistration {
  token: string;
  deviceId: string;
  mac: string;
  onFrame: (frame: Record<string, unknown>) => void;
  /** Called once the shared outbound WebSocket listener is bound and accepting connections. */
  onListening?: () => void;
  /** Called if the shared outbound WebSocket listener fails to bind asynchronously (e.g. EADDRINUSE). */
  onListenError?: (err: Error) => void;
}

/** Ref-counted outbound WebSocket listener shared across sleeping Gen2+ Shelly instances. */
export interface ShellyOutboundWsHub {
  register(port: number, entry: OutboundWsRegistration): () => void;
}

/** Optional runtime transport overrides (tests inject fake WebSocket, CoIoT, and outbound WS hubs). */
export interface ShellyTransports {
  createWebSocket?: (url: string) => ShellyWebSocket;
  coiotHub?: ShellyCoIotHub | null;
  outboundWsHub?: ShellyOutboundWsHub | null;
  /** Poll interval override for tests (defaults to 15s for Gen1). */
  gen1PollIntervalMs?: number;
  /** Fallback HTTP poll interval for Gen2+ while WS is down (defaults to 30s). */
  gen2FallbackPollMs?: number;
  /** Initial WebSocket reconnect delay in ms (defaults to 2s, doubling up to 60s). */
  reconnectBaseMs?: number;
  /** Maximum WebSocket reconnect delay in ms (defaults to 60s). */
  reconnectMaxMs?: number;
  /** Keepalive send interval on idle Gen2+ WebSockets in ms (defaults to 60s). */
  wsKeepaliveMs?: number;
  /** Maximum wait after a keepalive before closing a silent Gen2+ WebSocket (defaults to 10s). */
  wsKeepaliveTimeoutMs?: number;
  /** Minimum interval between mDNS rediscovery probes when a device stops answering (defaults to 60s). */
  rediscoverThrottleMs?: number;
  /** Interval between retry attempts after Gen2+ HTTP 401 auth revocation (defaults to 5 min). */
  authRetryMs?: number;
  /** Initial retry delay after a late outbound WebSocket listen error (defaults to 5s, doubling up to 5 min). */
  listenRetryBaseMs?: number;
  /** Maximum retry delay after repeated outbound WebSocket listen errors (defaults to 5 min). */
  listenRetryMaxMs?: number;
  /** Sleepy-device check tick in ms (defaults to 30s). */
  sleepCheckIntervalMs?: number;
}
