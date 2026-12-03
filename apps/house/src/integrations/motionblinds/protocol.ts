// Coulisse Motion Blinds local UDP API protocol constants, schemas, AccessToken crypto, and value conversions.
// Documented by Coulisse's MOTION WLAN Integration Protocol (UDP port 32100 commands, 238.0.0.18:32101 multicast
// reports and heartbeats; also spoken by compatible Wi-Fi bridges sold under Connector, Brel Home and other brands).
import { createCipheriv } from 'node:crypto';
import { z } from 'zod';

/** UDP port the gateway listens on for unicast commands and multicast GetDeviceList discovery. */
export const MOTIONBLINDS_COMMAND_PORT = 32100;

/** Multicast group and UDP port where gateways broadcast Report and Heartbeat packets (and receive discovery). */
export const MOTIONBLINDS_MULTICAST_GROUP = '238.0.0.18';
export const MOTIONBLINDS_MULTICAST_PORT = 32101;

/** Hardware deviceType identifiers reported in GetDeviceListAck, ReadDeviceAck, Report and Heartbeat. */
export const MOTION_DEVICE_TYPE = {
  WifiBridgeLegacy: '02000001',
  WifiBridge: '02000002',
  BlindRf: '10000000',
  TdbuBlindRf: '10000001',
  DoubleRollerRf: '10000002',
  WifiCurtain: '22000000',
  WifiTubularBlind: '22000002',
  WifiGarageGate: '22000005',
} as const;

/** Blind category integers reported in `data.type` (named after the documented protocol & motionblinds library). */
export const BLIND_TYPE = {
  RollerBlind: 1,
  VenetianBlind: 2,
  RomanBlind: 3,
  HoneycombBlind: 4,
  ShangriLaBlind: 5,
  RollerShutter: 6,
  RollerGate: 7,
  Awning: 8,
  TopDownBottomUp: 9,
  DayNightBlind: 10,
  DimmingBlind: 11,
  Curtain: 12,
  CurtainLeft: 13,
  CurtainRight: 14,
  RollerTiltMotor: 15,
  DoubleRoller: 17,
  VerticalBlindLeft: 21,
  WoodShutter: 22,
  DualShade: 27,
  VerticalBlind: 28,
  VerticalBlindRight: 29,
  Switch: 43,
  TriangleBlind: 57,
} as const;

export type BlindTypeCode = (typeof BLIND_TYPE)[keyof typeof BLIND_TYPE];

/** Operation codes sent in WriteDevice `data.operation` (or `operation_T` / `operation_B`). */
export const MOTION_OPERATION = {
  CloseDown: 0,
  OpenUp: 1,
  Stop: 2,
  /** Single-impulse command supported by some direct Wi-Fi garage gate controllers (`22000005`). */
  Impulse: 3,
  StatusQuery: 5,
} as const;

export type MotionOperation = (typeof MOTION_OPERATION)[keyof typeof MOTION_OPERATION];

/** Power mode reported in `data.voltageMode`. */
export const VOLTAGE_MODE = {
  AC: 0,
  DC: 1,
} as const;

/** Radio communication mode reported in `data.wirelessMode`. */
export const WIRELESS_MODE = {
  UniDirectional: 0,
  BiDirectional: 1,
  BiDirectionalMechanicalLimits: 2,
  WiFi: 3,
  BiDirectionalWithLimitState: 4,
} as const;

/** Blind types that physically support slat/vane tilt via `currentAngle` / `targetAngle` (or `currentPosition` on WoodShutter). */
export const TILT_BLIND_TYPES: ReadonlySet<number> = new Set([
  BLIND_TYPE.VenetianBlind,
  BLIND_TYPE.ShangriLaBlind,
  BLIND_TYPE.DayNightBlind,
  BLIND_TYPE.DimmingBlind,
  BLIND_TYPE.RollerTiltMotor,
  BLIND_TYPE.DoubleRoller,
  BLIND_TYPE.VerticalBlindLeft,
  BLIND_TYPE.WoodShutter,
  BLIND_TYPE.DualShade,
  BLIND_TYPE.VerticalBlind,
  BLIND_TYPE.VerticalBlindRight,
]);

/** Blind types that support slat tilt only (no lift/position travel). */
export const TILT_ONLY_BLIND_TYPES: ReadonlySet<number> = new Set([BLIND_TYPE.WoodShutter]);

/** Blind types driven by two independent motors (`_T` and `_B`). DoubleRoller (17) is a single motor with tilt. */
export const DUAL_MOTOR_BLIND_TYPES: ReadonlySet<number> = new Set([
  BLIND_TYPE.TopDownBottomUp,
  BLIND_TYPE.TriangleBlind,
]);

/** Normalizes a Motion Blinds MAC address to lowercase hex without separators. */
export function normalizeMac(mac: string): string {
  return mac.replace(/[:-]/g, '').trim().toLowerCase();
}

/** True when `deviceType` identifies a Wi-Fi bridge/gateway rather than a controllable blind motor. */
export function isBridgeDeviceType(deviceType: string): boolean {
  const code = deviceType.trim();
  return (
    code === MOTION_DEVICE_TYPE.WifiBridgeLegacy ||
    code === MOTION_DEVICE_TYPE.WifiBridge ||
    code.startsWith('02')
  );
}

/** True when `deviceType` identifies a TDBU dual-motor RF blind (`10000001`). DoubleRoller (`10000002`) is single-motor. */
export function isDualMotorDeviceType(deviceType: string): boolean {
  return deviceType.trim() === MOTION_DEVICE_TYPE.TdbuBlindRf;
}

/** Maximum slat/vane angle in degrees for a blind type (90° for Shangri-La and Double Roller, 180° for others). */
export function blindMaxAngle(blindType: number | null, deviceType: string): number {
  if (
    blindType === BLIND_TYPE.ShangriLaBlind ||
    blindType === BLIND_TYPE.DoubleRoller ||
    deviceType.trim() === MOTION_DEVICE_TYPE.DoubleRollerRf
  ) {
    return 90;
  }
  return 180;
}

/**
 * Computes the 32-character uppercase hex AccessToken required by `WriteDevice` commands:
 * AES-128-ECB encrypting the gateway's 16-byte `token` with the 16-byte API key from the Motion app,
 * without padding.
 */
export function computeAccessToken(token: string, key: string): string {
  const keyBuf = Buffer.from(key, 'utf8');
  if (keyBuf.length !== 16) {
    throw new RangeError('Motion Blinds API key must be exactly 16 bytes.');
  }
  const tokenBuf = Buffer.from(token, 'utf8');
  if (tokenBuf.length !== 16) {
    throw new RangeError('Motion Blinds gateway token must be exactly 16 bytes.');
  }
  const cipher = createCipheriv('aes-128-ecb', keyBuf, null);
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(tokenBuf), cipher.final()]);
  return encrypted.toString('hex').toUpperCase();
}

/** Formats a UTC timestamp `ms` as the 17-digit `YYYYMMDDHHmmssSSS` message id Motion gateways expect. */
export function formatMsgId(ms: number): string {
  const d = new Date(ms);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return (
    String(d.getUTCFullYear()) +
    pad2(d.getUTCMonth() + 1) +
    pad2(d.getUTCDate()) +
    pad2(d.getUTCHours()) +
    pad2(d.getUTCMinutes()) +
    pad2(d.getUTCSeconds()) +
    pad3(d.getUTCMilliseconds())
  );
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Converts a gateway position (0 = fully open, 100 = fully closed) into Whombat's convention (100 = open, 0 = closed). */
export function gatewayToWhombatPosition(rawPosition: number): number {
  return clamp(Math.round(100 - rawPosition), 0, 100);
}

/** Converts Whombat's position (100 = open, 0 = closed) into the gateway's scale (0 = open, 100 = closed). */
export function whombatToGatewayPosition(position: number): number {
  return clamp(Math.round(100 - position), 0, 100);
}

/**
 * Converts a gateway slat angle (`0..maxAngle` degrees) into Whombat's tilt percentage (0–100), matching Home
 * Assistant's bridge (`100 - angle * 100 / maxAngle`: 0° -> 100, half -> 50, maxAngle -> 0).
 */
export function gatewayAngleToWhombatTilt(rawAngle: number, maxAngle = 180): number {
  return clamp(Math.round(100 - (rawAngle * 100) / maxAngle), 0, 100);
}

/**
 * Converts Whombat's tilt percentage (0–100) into the gateway's slat angle (`0..maxAngle` degrees), matching Home
 * Assistant's bridge (`maxAngle - tilt * maxAngle / 100`: 100 -> 0°, 50 -> half, 0 -> maxAngle).
 */
export function whombatTiltToGatewayAngle(tilt: number, maxAngle = 180): number {
  return clamp(Math.round(maxAngle - (tilt * maxAngle) / 100), 0, maxAngle);
}

/** Raw battery values at or above 100 V (10000 centivolts) indicate a mains-powered AC motor, not a battery. */
export const MAINS_BATTERY_LEVEL_THRESHOLD = 10_000;

/**
 * Converts a Motion Blinds centivolt `batteryLevel` into a 0–100 percentage, or null for AC/mains motors
 * (`<= 0` or `>= 10000`, i.e. 100 V+). Uses documented 2-cell (6.2–8.4 V), 3-cell (10.4–12.6 V) and
 * 4-cell (14.6–16.8 V) lithium pack curves.
 */
export function batteryLevelToPercent(rawLevel: number): number | null {
  if (!Number.isFinite(rawLevel) || rawLevel <= 0 || rawLevel >= MAINS_BATTERY_LEVEL_THRESHOLD) {
    return null;
  }
  const volts = rawLevel / 100;
  let ratio: number;
  if (volts <= 9.4) {
    // 2-cell lithium pack (6.2 V empty – 8.4 V full)
    ratio = (volts - 6.2) / (8.4 - 6.2);
  } else if (volts <= 13.6) {
    // 3-cell lithium pack (10.4 V empty – 12.6 V full)
    ratio = (volts - 10.4) / (12.6 - 10.4);
  } else {
    // 4-cell lithium pack (14.6 V empty – 16.8 V full)
    ratio = (volts - 14.6) / (16.8 - 14.6);
  }
  return clamp(Math.round(ratio * 100), 0, 100);
}

/** Some gateway firmwares encode numeric fields as decimal strings; accept both finite numbers and numeric strings. */
const numericField = z.preprocess((v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}, z.number().optional());

export const DeviceListEntrySchema = z
  .object({
    mac: z.string().min(1),
    deviceType: z.string().min(1),
  })
  .passthrough();
export type DeviceListEntry = z.infer<typeof DeviceListEntrySchema>;

export const BlindDataSchema = z
  .object({
    type: numericField,
    operation: numericField,
    currentPosition: numericField,
    currentAngle: numericField,
    currentState: numericField,
    voltageMode: numericField,
    batteryLevel: numericField,
    wirelessMode: numericField,
    RSSI: numericField,
    // Dual-motor (Top-Down Bottom-Up & TriangleBlind) fields:
    operation_T: numericField,
    operation_B: numericField,
    currentPosition_T: numericField,
    currentPosition_B: numericField,
    currentState_T: numericField,
    currentState_B: numericField,
    voltageMode_T: numericField,
    voltageMode_B: numericField,
    batteryLevel_T: numericField,
    batteryLevel_B: numericField,
  })
  .passthrough();
export type BlindData = z.infer<typeof BlindDataSchema>;

export const HeartbeatDataSchema = z
  .object({
    currentState: numericField,
    numberOfDevices: numericField,
    RSSI: numericField,
  })
  .passthrough();
export type HeartbeatData = z.infer<typeof HeartbeatDataSchema>;

export const GetDeviceListAckSchema = z
  .object({
    msgType: z.literal('GetDeviceListAck'),
    mac: z.string().min(1),
    deviceType: z.string().min(1),
    fwVersion: z.string().optional(),
    ProtocolVersion: z.string().optional(),
    msgID: z.string().optional(),
    token: z.string().min(1),
    data: z.array(DeviceListEntrySchema).default([]),
  })
  .passthrough();
export type GetDeviceListAck = z.infer<typeof GetDeviceListAckSchema>;

export const ReadDeviceAckSchema = z
  .object({
    msgType: z.literal('ReadDeviceAck'),
    mac: z.string().min(1),
    deviceType: z.string().min(1),
    msgID: z.string().optional(),
    actionResult: z.string().optional(),
    data: BlindDataSchema.optional(),
  })
  .passthrough();
export type ReadDeviceAck = z.infer<typeof ReadDeviceAckSchema>;

export const WriteDeviceAckSchema = z
  .object({
    msgType: z.literal('WriteDeviceAck'),
    mac: z.string().min(1),
    deviceType: z.string().min(1),
    msgID: z.string().optional(),
    token: z.string().optional(),
    actionResult: z.string().optional(),
    data: BlindDataSchema.optional(),
  })
  .passthrough();
export type WriteDeviceAck = z.infer<typeof WriteDeviceAckSchema>;

export const ReportMessageSchema = z
  .object({
    msgType: z.literal('Report'),
    mac: z.string().min(1),
    deviceType: z.string().min(1),
    msgID: z.string().optional(),
    data: BlindDataSchema.optional(),
  })
  .passthrough();
export type ReportMessage = z.infer<typeof ReportMessageSchema>;

export const HeartbeatMessageSchema = z
  .object({
    msgType: z.literal('Heartbeat'),
    mac: z.string().min(1),
    deviceType: z.string().min(1),
    token: z.string().optional(),
    data: HeartbeatDataSchema.optional(),
  })
  .passthrough();
export type HeartbeatMessage = z.infer<typeof HeartbeatMessageSchema>;

export type MotionIncomingMessage =
  | GetDeviceListAck
  | ReadDeviceAck
  | WriteDeviceAck
  | ReportMessage
  | HeartbeatMessage;

/** Parses one JSON UDP datagram into a typed Motion Blinds message, or returns null when malformed or unknown. */
export function parseMotionMessage(raw: string): MotionIncomingMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const msgType = (parsed as { msgType?: unknown }).msgType;
  switch (msgType) {
    case 'GetDeviceListAck': {
      const res = GetDeviceListAckSchema.safeParse(parsed);
      return res.success ? res.data : null;
    }
    case 'ReadDeviceAck': {
      const res = ReadDeviceAckSchema.safeParse(parsed);
      return res.success ? res.data : null;
    }
    case 'WriteDeviceAck': {
      const res = WriteDeviceAckSchema.safeParse(parsed);
      return res.success ? res.data : null;
    }
    case 'Report': {
      const res = ReportMessageSchema.safeParse(parsed);
      return res.success ? res.data : null;
    }
    case 'Heartbeat': {
      const res = HeartbeatMessageSchema.safeParse(parsed);
      return res.success ? res.data : null;
    }
    default:
      return null;
  }
}

/** True when a WriteDeviceAck's `actionResult` indicates an AccessToken refusal. */
export function isAccessTokenError(actionResult: string | undefined): boolean {
  return typeof actionResult === 'string' && /access\s*token/i.test(actionResult);
}

/** True when a WriteDeviceAck's `actionResult` indicates a refusal rather than acceptance. */
export function isActionRefusal(actionResult: string | undefined): boolean {
  if (!actionResult) return false;
  const trimmed = actionResult.trim();
  if (!trimmed) return false;
  return !/^(ok|success|succeeded)$/i.test(trimmed);
}

/** Outbound `data` payload for `WriteDevice`. */
export interface WriteDeviceData {
  operation?: MotionOperation;
  targetPosition?: number;
  targetAngle?: number;
  operation_T?: MotionOperation;
  operation_B?: MotionOperation;
  targetPosition_T?: number;
  targetPosition_B?: number;
}

/** Human-readable model label for a gateway's `deviceType`. */
export function gatewayModelName(deviceType: string): string {
  switch (deviceType.trim()) {
    case MOTION_DEVICE_TYPE.WifiBridgeLegacy:
    case MOTION_DEVICE_TYPE.WifiBridge:
      return 'Wi-Fi Bridge';
    case MOTION_DEVICE_TYPE.WifiCurtain:
      return 'Wi-Fi Curtain Motor';
    case MOTION_DEVICE_TYPE.WifiTubularBlind:
      return 'Wi-Fi Blind Motor';
    case MOTION_DEVICE_TYPE.WifiGarageGate:
      return 'Wi-Fi Garage Gate';
    default:
      return 'Wi-Fi Bridge';
  }
}

/** Default gateway display name using the last 4 hex characters of its MAC. */
export function gatewayDisplayName(deviceType: string, mac: string): string {
  const norm = normalizeMac(mac);
  const tail = norm.slice(-4).toUpperCase();
  const base = isBridgeDeviceType(deviceType) ? 'Motion Blinds' : gatewayModelName(deviceType);
  return tail ? `${base} (${tail})` : base;
}
