// KNXnet/IP wire protocol codec (KNX Standard 03_08_01, 03_08_02 Core, 03_08_04 Tunnelling,
// 03_08_05 Routing, 03_06_03 cEMI). Pure TypeScript binary encoder/decoder with TCP stream framing.

export const KNX_MULTICAST_ADDRESS = '224.0.23.12';
export const KNX_DEFAULT_PORT = 3671;
/** Declared UDP port bound by KNX/IP discovery so unicast SEARCH_RESPONSE packets pass the house firewall without colliding with routing on 3671. */
export const KNX_DISCOVERY_PORT = 3672;
export const KNXNETIP_HEADER_SIZE = 6;
export const KNXNETIP_VERSION = 0x10;
export const MAX_KNX_FRAME_BYTES = 8192;

export const ServiceType = {
  SEARCH_REQUEST: 0x0201,
  SEARCH_RESPONSE: 0x0202,
  DESCRIPTION_REQUEST: 0x0203,
  DESCRIPTION_RESPONSE: 0x0204,
  CONNECT_REQUEST: 0x0205,
  CONNECT_RESPONSE: 0x0206,
  CONNECTIONSTATE_REQUEST: 0x0207,
  CONNECTIONSTATE_RESPONSE: 0x0208,
  DISCONNECT_REQUEST: 0x0209,
  DISCONNECT_RESPONSE: 0x020a,
  SEARCH_REQUEST_EXTENDED: 0x020b,
  SEARCH_RESPONSE_EXTENDED: 0x020c,
  TUNNELLING_REQUEST: 0x0420,
  TUNNELLING_ACK: 0x0421,
  ROUTING_INDICATION: 0x0530,
  ROUTING_LOST_MESSAGE: 0x0531,
  ROUTING_BUSY: 0x0532,
  SECURE_WRAPPER: 0x0950,
} as const;

export const KnxStatus = {
  E_NO_ERROR: 0x00,
  E_HOST_PROTOCOL_TYPE: 0x01,
  E_VERSION_NOT_SUPPORTED: 0x02,
  E_SEQUENCE_NUMBER: 0x04,
  E_CONNECTION_ID: 0x21,
  E_CONNECTION_TYPE: 0x22,
  E_CONNECTION_OPTION: 0x23,
  E_NO_MORE_CONNECTIONS: 0x24,
  E_NO_MORE_UNIQUE_CONNECTIONS: 0x25,
  E_DATA_CONNECTION: 0x26,
  E_KNX_CONNECTION: 0x27,
  E_AUTHORISATION_ERROR: 0x28,
  E_TUNNELLING_LAYER: 0x29,
} as const;

const KNX_STATUS_NAMES: Readonly<Record<number, string>> = {
  0: 'E_NO_ERROR',
  1: 'E_HOST_PROTOCOL_TYPE',
  2: 'E_VERSION_NOT_SUPPORTED',
  4: 'E_SEQUENCE_NUMBER',
  33: 'E_CONNECTION_ID',
  34: 'E_CONNECTION_TYPE',
  35: 'E_CONNECTION_OPTION',
  36: 'E_NO_MORE_CONNECTIONS',
  37: 'E_NO_MORE_UNIQUE_CONNECTIONS',
  38: 'E_DATA_CONNECTION',
  39: 'E_KNX_CONNECTION',
  40: 'E_AUTHORISATION_ERROR',
  41: 'E_TUNNELLING_LAYER',
};

export function knxStatusName(code: number): string {
  return KNX_STATUS_NAMES[code] ?? `KNX_STATUS_0x${code.toString(16).padStart(2, '0')}`;
}

export const HostProtocol = {
  IPV4_UDP: 0x01,
  IPV4_TCP: 0x02,
} as const;

export const ServiceFamily = {
  CORE: 0x02,
  DEVICE_MANAGEMENT: 0x03,
  TUNNELLING: 0x04,
  ROUTING: 0x05,
  REMOTE_LOGGING: 0x06,
  REMOTE_DIAG_CONFIG: 0x07,
  OBJECT_SERVER: 0x08,
  SECURITY: 0x09,
} as const;

export const DibType = {
  DEVICE_INFO: 0x01,
  SUPP_SVC_FAMILIES: 0x02,
  TUNNELLING_INFO: 0x07,
  SECURED_SERVICE_FAMILIES: 0x08,
} as const;

export const CemiMessageCode = {
  L_DATA_REQ: 0x11,
  L_DATA_IND: 0x29,
  L_DATA_CON: 0x2e,
} as const;

export const ApciType = {
  GROUP_VALUE_READ: 0x0000,
  GROUP_VALUE_RESPONSE: 0x0040,
  GROUP_VALUE_WRITE: 0x0080,
} as const;

export interface KnxHPAI {
  protocol: 1 | 2;
  host: string;
  port: number;
}

export interface KnxDeviceInfoDib {
  medium: number;
  deviceStatus: number;
  individualAddress: string;
  projectInstallationId: number;
  serialNumber: string;
  multicastAddress: string;
  macAddress: string;
  friendlyName: string;
}

export interface KnxDescriptionDibs {
  deviceInfo: KnxDeviceInfoDib | null;
  /** Map from ServiceFamily id to advertised protocol version. */
  supportedFamilies: Map<number, number>;
  /** Map from ServiceFamily id to secured version (present on IP Secure interfaces). */
  securedFamilies: Map<number, number>;
  /** Max APDU length from DIB 0x07 (if present). */
  maxApduLength: number | null;
}

export interface KnxCemiTelegram {
  messageCode: number;
  /** True when L_Data.con reports a negative confirmation (ctrl1 bit 0 set). */
  confirmError: boolean;
  sourceAddress: string;
  destinationAddress: string;
  isGroupAddress: boolean;
  apci: number;
  shortData: number;
  payload: Uint8Array;
}

// ---------------------------------------------------------------------------------------------------------------
// Address encoding and parsing
// ---------------------------------------------------------------------------------------------------------------

/** Formats a 16-bit KNX group address in canonical 3-level form (`main/middle/sub`). */
export function formatGroupAddress(raw: number): string {
  const u16 = raw & 0xffff;
  const main = (u16 >> 11) & 0x1f;
  const middle = (u16 >> 8) & 0x07;
  const sub = u16 & 0xff;
  return `${main}/${middle}/${sub}`;
}

/**
 * Parses a KNX group address from 3-level (`1/0/2`), 2-level (`1/258`), or integer (`2050`) form
 * into its 16-bit integer value (`1..65535`), or null if invalid.
 */
export function parseGroupAddress(input: string | number): number | null {
  if (typeof input === 'number') {
    if (!Number.isInteger(input) || input < 1 || input > 65535) return null;
    return input;
  }
  const s = input.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number.parseInt(s, 10);
    return n >= 1 && n <= 65535 ? n : null;
  }
  const three = /^(\d+)\/(\d+)\/(\d+)$/.exec(s);
  if (three) {
    const main = Number.parseInt(three[1] as string, 10);
    const middle = Number.parseInt(three[2] as string, 10);
    const sub = Number.parseInt(three[3] as string, 10);
    if (main < 0 || main > 31 || middle < 0 || middle > 7 || sub < 0 || sub > 255) return null;
    const raw = (main << 11) | (middle << 8) | sub;
    return raw >= 1 ? raw : null;
  }
  const two = /^(\d+)\/(\d+)$/.exec(s);
  if (two) {
    const main = Number.parseInt(two[1] as string, 10);
    const sub = Number.parseInt(two[2] as string, 10);
    if (main < 0 || main > 31 || sub < 0 || sub > 2047) return null;
    const raw = (main << 11) | sub;
    return raw >= 1 ? raw : null;
  }
  return null;
}

/** Normalizes any valid group address notation into canonical 3-level `m/mid/sub`, or null. */
export function normalizeGroupAddress(input: string | number): string | null {
  const raw = parseGroupAddress(input);
  return raw === null ? null : formatGroupAddress(raw);
}

/** Formats a 16-bit KNX individual address (`area.line.device`). */
export function formatIndividualAddress(raw: number): string {
  const u16 = raw & 0xffff;
  const area = (u16 >> 12) & 0x0f;
  const line = (u16 >> 8) & 0x0f;
  const device = u16 & 0xff;
  return `${area}.${line}.${device}`;
}

/** Parses a KNX individual address (`1.1.0`) or 16-bit integer into `0..65535`, or null. */
export function parseIndividualAddress(input: string | number): number | null {
  if (typeof input === 'number') {
    return Number.isInteger(input) && input >= 0 && input <= 65535 ? input : null;
  }
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(input.trim());
  if (!m) return null;
  const area = Number.parseInt(m[1] as string, 10);
  const line = Number.parseInt(m[2] as string, 10);
  const device = Number.parseInt(m[3] as string, 10);
  if (area < 0 || area > 15 || line < 0 || line > 15 || device < 0 || device > 255) return null;
  return (area << 12) | (line << 8) | device;
}

// ---------------------------------------------------------------------------------------------------------------
// IPv4 & HPAI helpers
// ---------------------------------------------------------------------------------------------------------------

export function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number.parseInt(p, 10);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0] as number, octets[1] as number, octets[2] as number, octets[3] as number];
}

export function isMulticastIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  return octets !== null && octets[0] >= 224 && octets[0] <= 239;
}

export function encodeHPAI(hpai: KnxHPAI): Uint8Array {
  const octets = parseIpv4(hpai.host) ?? [0, 0, 0, 0];
  return new Uint8Array([
    0x08,
    hpai.protocol,
    octets[0],
    octets[1],
    octets[2],
    octets[3],
    (hpai.port >> 8) & 0xff,
    hpai.port & 0xff,
  ]);
}

export function decodeHPAI(buf: Uint8Array, offset: number): KnxHPAI | null {
  if (offset + 8 > buf.length) return null;
  const len = buf[offset];
  const proto = buf[offset + 1];
  if (len !== 8 || (proto !== HostProtocol.IPV4_UDP && proto !== HostProtocol.IPV4_TCP)) return null;
  const host = `${buf[offset + 2]}.${buf[offset + 3]}.${buf[offset + 4]}.${buf[offset + 5]}`;
  const port = ((buf[offset + 6] as number) << 8) | (buf[offset + 7] as number);
  return { protocol: proto, host, port };
}

// ---------------------------------------------------------------------------------------------------------------
// KNXnet/IP frame envelope
// ---------------------------------------------------------------------------------------------------------------

export function wrapKnxFrame(serviceType: number, body: Uint8Array): Uint8Array {
  const totalLength = KNXNETIP_HEADER_SIZE + body.length;
  const out = new Uint8Array(totalLength);
  out[0] = KNXNETIP_HEADER_SIZE;
  out[1] = KNXNETIP_VERSION;
  out[2] = (serviceType >> 8) & 0xff;
  out[3] = serviceType & 0xff;
  out[4] = (totalLength >> 8) & 0xff;
  out[5] = totalLength & 0xff;
  out.set(body, KNXNETIP_HEADER_SIZE);
  return out;
}

export interface ParsedKnxFrame {
  serviceType: number;
  body: Uint8Array;
}

export function parseKnxFrame(raw: Uint8Array): ParsedKnxFrame | null {
  if (raw.length < KNXNETIP_HEADER_SIZE) return null;
  const headerLen = raw[0] as number;
  const version = raw[1] as number;
  if (headerLen !== KNXNETIP_HEADER_SIZE || version !== KNXNETIP_VERSION) return null;
  const serviceType = ((raw[2] as number) << 8) | (raw[3] as number);
  const totalLength = ((raw[4] as number) << 8) | (raw[5] as number);
  if (totalLength < KNXNETIP_HEADER_SIZE || totalLength > raw.length) return null;
  return { serviceType, body: raw.subarray(KNXNETIP_HEADER_SIZE, totalLength) };
}

/** Buffers streaming TCP bytes and yields complete KNXnet/IP frames. */
export class KnxTcpFramer {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): { frames: Uint8Array[]; overflow: boolean } {
    if (chunk.length === 0) return { frames: [], overflow: false };
    const combined = new Uint8Array(this.buffer.length + chunk.length);
    combined.set(this.buffer, 0);
    combined.set(chunk, this.buffer.length);
    this.buffer = combined;

    const frames: Uint8Array[] = [];
    let offset = 0;
    while (this.buffer.length - offset >= KNXNETIP_HEADER_SIZE) {
      const headerLen = this.buffer[offset] as number;
      const version = this.buffer[offset + 1] as number;
      const totalLength = ((this.buffer[offset + 4] as number) << 8) | (this.buffer[offset + 5] as number);
      if (
        headerLen !== KNXNETIP_HEADER_SIZE ||
        version !== KNXNETIP_VERSION ||
        totalLength < KNXNETIP_HEADER_SIZE ||
        totalLength > MAX_KNX_FRAME_BYTES
      ) {
        this.buffer = new Uint8Array(0);
        return { frames, overflow: true };
      }
      if (this.buffer.length - offset < totalLength) break;
      frames.push(this.buffer.slice(offset, offset + totalLength));
      offset += totalLength;
    }

    if (offset > 0) {
      this.buffer = this.buffer.slice(offset);
    }
    if (this.buffer.length > MAX_KNX_FRAME_BYTES) {
      this.buffer = new Uint8Array(0);
      return { frames, overflow: true };
    }
    return { frames, overflow: false };
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// DIBs & Discovery / Description frames
// ---------------------------------------------------------------------------------------------------------------

function bytesToHex(bytes: Uint8Array, sep = ''): string {
  const parts: string[] = [];
  for (const b of bytes) parts.push(b.toString(16).padStart(2, '0'));
  return parts.join(sep);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function parseDibs(buf: Uint8Array, startOffset = 0): KnxDescriptionDibs {
  let deviceInfo: KnxDeviceInfoDib | null = null;
  const supportedFamilies = new Map<number, number>();
  const securedFamilies = new Map<number, number>();
  let maxApduLength: number | null = null;

  let offset = startOffset;
  while (offset + 2 <= buf.length) {
    const structLen = buf[offset] as number;
    const dibType = buf[offset + 1] as number;
    if (structLen < 2 || offset + structLen > buf.length) break;
    const dib = buf.subarray(offset, offset + structLen);

    if (dibType === DibType.DEVICE_INFO && structLen >= 54) {
      const medium = dib[2] as number;
      const deviceStatus = dib[3] as number;
      const indAddr = formatIndividualAddress(((dib[4] as number) << 8) | (dib[5] as number));
      const projectInstallationId = ((dib[6] as number) << 8) | (dib[7] as number);
      const serialNumber = bytesToHex(dib.subarray(8, 14));
      const multicastAddress = `${dib[14]}.${dib[15]}.${dib[16]}.${dib[17]}`;
      const macAddress = bytesToHex(dib.subarray(18, 24), ':');
      const nameBytes = dib.subarray(24, 54);
      const nulIdx = nameBytes.indexOf(0);
      const friendlyName = utf8Decoder.decode(nulIdx >= 0 ? nameBytes.subarray(0, nulIdx) : nameBytes).trim();
      deviceInfo = {
        medium,
        deviceStatus,
        individualAddress: indAddr,
        projectInstallationId,
        serialNumber,
        multicastAddress,
        macAddress,
        friendlyName,
      };
    } else if (dibType === DibType.SUPP_SVC_FAMILIES) {
      for (let i = 2; i + 1 < structLen; i += 2) {
        supportedFamilies.set(dib[i] as number, dib[i + 1] as number);
      }
    } else if (dibType === DibType.SECURED_SERVICE_FAMILIES) {
      for (let i = 2; i + 1 < structLen; i += 2) {
        securedFamilies.set(dib[i] as number, dib[i + 1] as number);
      }
    } else if (dibType === DibType.TUNNELLING_INFO && structLen >= 4) {
      maxApduLength = ((dib[2] as number) << 8) | (dib[3] as number);
    }

    offset += structLen;
  }

  return { deviceInfo, supportedFamilies, securedFamilies, maxApduLength };
}

export function buildSearchRequest(hpai: KnxHPAI): Uint8Array {
  return wrapKnxFrame(ServiceType.SEARCH_REQUEST, encodeHPAI(hpai));
}

/** Extended search request (KNXnet/IP v2) asking for Device Info, Supported Families, Tunnelling Info, and Secured Families. */
export function buildSearchRequestExtended(hpai: KnxHPAI): Uint8Array {
  const hpaiBytes = encodeHPAI(hpai);
  // SRP: Request DIBs (type 0x04, mandatory bit = 0) requesting 0x01, 0x02, 0x07, 0x08 (6 bytes total).
  const srp = new Uint8Array([
    0x06,
    0x04,
    DibType.DEVICE_INFO,
    DibType.SUPP_SVC_FAMILIES,
    DibType.TUNNELLING_INFO,
    DibType.SECURED_SERVICE_FAMILIES,
  ]);
  const body = new Uint8Array(hpaiBytes.length + srp.length);
  body.set(hpaiBytes, 0);
  body.set(srp, hpaiBytes.length);
  return wrapKnxFrame(ServiceType.SEARCH_REQUEST_EXTENDED, body);
}

export function buildDescriptionRequest(hpai: KnxHPAI): Uint8Array {
  return wrapKnxFrame(ServiceType.DESCRIPTION_REQUEST, encodeHPAI(hpai));
}

export function parseSearchResponse(body: Uint8Array): { hpai: KnxHPAI; dibs: KnxDescriptionDibs } | null {
  const hpai = decodeHPAI(body, 0);
  if (!hpai) return null;
  const dibs = parseDibs(body, 8);
  return { hpai, dibs };
}

export function parseDescriptionResponse(body: Uint8Array): KnxDescriptionDibs {
  return parseDibs(body, 0);
}

// ---------------------------------------------------------------------------------------------------------------
// Connection management frames (CONNECT, CONNECTIONSTATE, DISCONNECT)
// ---------------------------------------------------------------------------------------------------------------

export function buildConnectRequest(controlHpai: KnxHPAI, dataHpai: KnxHPAI): Uint8Array {
  // CRI: length 4, TUNNEL_CONNECTION (0x04), TUNNEL_LINKLAYER (0x02), reserved (0x00).
  const cri = new Uint8Array([0x04, 0x04, 0x02, 0x00]);
  const body = new Uint8Array(8 + 8 + 4);
  body.set(encodeHPAI(controlHpai), 0);
  body.set(encodeHPAI(dataHpai), 8);
  body.set(cri, 16);
  return wrapKnxFrame(ServiceType.CONNECT_REQUEST, body);
}

export interface ConnectResponse {
  channelId: number;
  status: number;
  dataEndpoint: KnxHPAI | null;
  individualAddress: string | null;
}

export function parseConnectResponse(body: Uint8Array): ConnectResponse | null {
  if (body.length < 2) return null;
  const channelId = body[0] as number;
  const status = body[1] as number;
  if (status !== KnxStatus.E_NO_ERROR) {
    return { channelId, status, dataEndpoint: null, individualAddress: null };
  }
  const dataEndpoint = decodeHPAI(body, 2);
  let individualAddress: string | null = null;
  if (body.length >= 14 && body[10] === 4 && body[11] === 0x04) {
    individualAddress = formatIndividualAddress(((body[12] as number) << 8) | (body[13] as number));
  }
  return { channelId, status, dataEndpoint, individualAddress };
}

export function buildConnectionStateRequest(channelId: number, controlHpai: KnxHPAI): Uint8Array {
  const body = new Uint8Array(10);
  body[0] = channelId & 0xff;
  body[1] = 0x00;
  body.set(encodeHPAI(controlHpai), 2);
  return wrapKnxFrame(ServiceType.CONNECTIONSTATE_REQUEST, body);
}

export function parseConnectionStateResponse(body: Uint8Array): { channelId: number; status: number } | null {
  if (body.length < 2) return null;
  return { channelId: body[0] as number, status: body[1] as number };
}

export function buildDisconnectRequest(channelId: number, controlHpai: KnxHPAI): Uint8Array {
  const body = new Uint8Array(10);
  body[0] = channelId & 0xff;
  body[1] = 0x00;
  body.set(encodeHPAI(controlHpai), 2);
  return wrapKnxFrame(ServiceType.DISCONNECT_REQUEST, body);
}

export function buildDisconnectResponse(
  channelId: number,
  status: number = KnxStatus.E_NO_ERROR,
): Uint8Array {
  return wrapKnxFrame(ServiceType.DISCONNECT_RESPONSE, new Uint8Array([channelId & 0xff, status & 0xff]));
}

export function parseDisconnectRequest(body: Uint8Array): { channelId: number } | null {
  if (body.length < 2) return null;
  return { channelId: body[0] as number };
}

// ---------------------------------------------------------------------------------------------------------------
// cEMI & Tunnelling / Routing frames
// ---------------------------------------------------------------------------------------------------------------

export function buildCemiGroupTelegram(opts: {
  messageCode: number;
  sourceAddress?: string;
  destinationAddress: string;
  apci: number;
  shortData?: number;
  payload?: Uint8Array;
}): Uint8Array {
  const src = parseIndividualAddress(opts.sourceAddress ?? '0.0.0') ?? 0;
  const dst = parseGroupAddress(opts.destinationAddress);
  if (dst === null) throw new Error(`Invalid KNX group address: ${opts.destinationAddress}`);
  const payload = opts.payload ?? new Uint8Array(0);
  const shortData = (opts.shortData ?? 0) & 0x3f;
  const npduLen = 1 + payload.length;
  const out = new Uint8Array(11 + payload.length);
  out[0] = opts.messageCode & 0xff;
  out[1] = 0x00; // Additional info length = 0
  // Ctrl1: standard frame (0x80) | no repeat (0x20) | non-system broadcast (0x10) | low priority (0x0C) = 0xBC
  out[2] = 0xbc;
  // Ctrl2: group address flag (0x80) | hop count 6 (0x60) | standard frame format (0x00) = 0xE0
  out[3] = 0xe0;
  out[4] = (src >> 8) & 0xff;
  out[5] = src & 0xff;
  out[6] = (dst >> 8) & 0xff;
  out[7] = dst & 0xff;
  out[8] = npduLen & 0xff;
  out[9] = (opts.apci >> 8) & 0x03;
  out[10] = (opts.apci & 0xc0) | shortData;
  if (payload.length > 0) out.set(payload, 11);
  return out;
}

export function parseCemi(raw: Uint8Array): KnxCemiTelegram | null {
  if (raw.length < 2) return null;
  const messageCode = raw[0] as number;
  const addInfoLen = raw[1] as number;
  const base = 2 + addInfoLen;
  // Need ctrl1, ctrl2, src(2), dst(2), npduLen, tpci/apci(2) = 9 bytes minimum.
  if (base + 9 > raw.length) return null;
  const ctrl1 = raw[base] as number;
  const ctrl2 = raw[base + 1] as number;
  const isGroupAddress = (ctrl2 & 0x80) !== 0;
  const confirmError = messageCode === CemiMessageCode.L_DATA_CON && (ctrl1 & 0x01) !== 0;
  const srcRaw = ((raw[base + 2] as number) << 8) | (raw[base + 3] as number);
  const dstRaw = ((raw[base + 4] as number) << 8) | (raw[base + 5] as number);
  const npduLen = raw[base + 6] as number;
  if (npduLen < 1 || base + 8 + npduLen > raw.length) return null;

  const tpciApciHi = raw[base + 7] as number;
  const tpciApciLo = raw[base + 8] as number;
  const apci = ((tpciApciHi & 0x03) << 8) | (tpciApciLo & 0xc0);
  const shortData = tpciApciLo & 0x3f;
  const extraLen = npduLen - 1;
  const payload = extraLen > 0 ? raw.slice(base + 9, base + 9 + extraLen) : new Uint8Array(0);

  return {
    messageCode,
    confirmError,
    sourceAddress: formatIndividualAddress(srcRaw),
    destinationAddress: isGroupAddress ? formatGroupAddress(dstRaw) : formatIndividualAddress(dstRaw),
    isGroupAddress,
    apci,
    shortData,
    payload,
  };
}

export function buildTunnellingRequest(channelId: number, seq: number, cemi: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + cemi.length);
  body[0] = 0x04;
  body[1] = channelId & 0xff;
  body[2] = seq & 0xff;
  body[3] = 0x00;
  body.set(cemi, 4);
  return wrapKnxFrame(ServiceType.TUNNELLING_REQUEST, body);
}

export function parseTunnellingRequest(
  body: Uint8Array,
): { channelId: number; seq: number; cemi: KnxCemiTelegram } | null {
  if (body.length < 4 || body[0] !== 4) return null;
  const channelId = body[1] as number;
  const seq = body[2] as number;
  const cemi = parseCemi(body.subarray(4));
  if (!cemi) return null;
  return { channelId, seq, cemi };
}

export function buildTunnellingAck(
  channelId: number,
  seq: number,
  status: number = KnxStatus.E_NO_ERROR,
): Uint8Array {
  return wrapKnxFrame(
    ServiceType.TUNNELLING_ACK,
    new Uint8Array([0x04, channelId & 0xff, seq & 0xff, status & 0xff]),
  );
}

export function parseTunnellingAck(
  body: Uint8Array,
): { channelId: number; seq: number; status: number } | null {
  if (body.length < 4 || body[0] !== 4) return null;
  return {
    channelId: body[1] as number,
    seq: body[2] as number,
    status: body[3] as number,
  };
}

export function buildRoutingIndication(cemi: Uint8Array): Uint8Array {
  return wrapKnxFrame(ServiceType.ROUTING_INDICATION, cemi);
}

export function parseRoutingIndication(body: Uint8Array): KnxCemiTelegram | null {
  return parseCemi(body);
}

export function parseRoutingBusy(body: Uint8Array): { waitTimeMs: number } | null {
  if (body.length < 6 || body[0] !== 6) return null;
  const waitTimeMs = ((body[2] as number) << 8) | (body[3] as number);
  return { waitTimeMs };
}
