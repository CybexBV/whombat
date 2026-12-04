// Sealed configuration, security key validation/generation, USB stick identification, and network address parsing
// for the native Z-Wave integration.
import { randomBytes } from 'node:crypto';
import type { HouseNativeFound } from '@whombat/core';
import { z } from 'zod';
import type { SerialDeviceInfo } from '../integration.js';

/** Z-Wave Serial API standard baud rate across 500, 700 and 800 series controllers. */
export const ZWAVE_SERIAL_BAUD_RATE = 115_200;

/** Common TCP serial bridge ports (ser2net, PoE Z-Wave adapters) declared in network needs. */
export const ZWAVE_DEFAULT_TCP_PORTS = [3333, 4001, 6638, 20108] as const;

/** The box's firewall lets the house service reach only the ports it declared, so a bridge must use one. */
export function isDeclaredBridgePort(port: number): boolean {
  return (ZWAVE_DEFAULT_TCP_PORTS as readonly number[]).includes(port);
}

const HEX_KEY_RE = /^[0-9a-fA-F]{32}$/;
const ALL_ZERO_KEY = '00000000000000000000000000000000';
const HOME_ID_RE = /^[0-9a-fA-F]{8}$/;

/** Canonical form field keys matching Home Assistant's Z-Wave JS and Z-Wave JS UI configuration screens. */
export const ZWAVE_KEY_FIELD_NAMES = [
  's0_legacy_key',
  's2_unauthenticated_key',
  's2_authenticated_key',
  's2_access_control_key',
  'lr_s2_authenticated_key',
  'lr_s2_access_control_key',
] as const;

export type ZwaveKeyFieldName = (typeof ZWAVE_KEY_FIELD_NAMES)[number];

/**
 * Required keys when moving an existing network from Home Assistant. S0 is required: without it every S0 device
 * (most older locks) stops answering. Long Range keys are optional; missing ones are made new.
 */
export const REQUIRED_MIGRATION_KEYS: ReadonlySet<ZwaveKeyFieldName> = new Set([
  's0_legacy_key',
  's2_unauthenticated_key',
  's2_authenticated_key',
  's2_access_control_key',
]);

export const ZwaveHexKeySchema = z
  .string()
  .regex(HEX_KEY_RE, 'Must be 32 hexadecimal characters')
  .transform((s) => s.toLowerCase())
  .refine((s) => s !== ALL_ZERO_KEY, 'Key must not be all zeroes');

export const ZwaveSecurityKeysSchema = z.object({
  s0Legacy: ZwaveHexKeySchema.optional(),
  s2Unauthenticated: ZwaveHexKeySchema.optional(),
  s2Authenticated: ZwaveHexKeySchema.optional(),
  s2AccessControl: ZwaveHexKeySchema.optional(),
  lrS2Authenticated: ZwaveHexKeySchema.optional(),
  lrS2AccessControl: ZwaveHexKeySchema.optional(),
});
export type ZwaveSecurityKeys = z.infer<typeof ZwaveSecurityKeysSchema>;

export const ZwaveTransportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('usb'),
    path: z.string().min(1).max(255),
    serialNumber: z.string().max(120).nullable().optional(),
    model: z.string().max(120).nullable().optional(),
  }),
  z.object({
    kind: z.literal('tcp'),
    host: z.string().min(1).max(255),
    port: z.number().int().min(1).max(65535),
  }),
]);
export type ZwaveTransport = z.infer<typeof ZwaveTransportSchema>;

export const ZwaveConfigSchema = z.object({
  transport: ZwaveTransportSchema,
  securityKeys: ZwaveSecurityKeysSchema,
  /** Controller 32-bit Home ID as 8 lower-case hex digits, when read during setup. */
  homeId: z
    .string()
    .regex(HOME_ID_RE)
    .transform((s) => s.toLowerCase())
    .nullable()
    .optional(),
});
export type ZwaveConfig = z.infer<typeof ZwaveConfigSchema>;

/** Generates six distinct cryptographically random 16-byte Z-Wave security keys (Classic + Long Range). */
export function generateSecurityKeys(): Required<ZwaveSecurityKeys> {
  const seen = new Set<string>([ALL_ZERO_KEY]);
  const next = randomKeySource(seen);
  return {
    s0Legacy: next(),
    s2Unauthenticated: next(),
    s2Authenticated: next(),
    s2AccessControl: next(),
    lrS2Authenticated: next(),
    lrS2AccessControl: next(),
  };
}

/**
 * Fills in the Long Range keys a moved network didn't have (Home Assistant only shows them on sticks and
 * versions that support Long Range). No device uses them yet, so new random ones lose nothing.
 */
export function withGeneratedLongRangeKeys(keys: ZwaveSecurityKeys): ZwaveSecurityKeys {
  const seen = new Set<string>([ALL_ZERO_KEY, ...Object.values(keys).filter((k): k is string => Boolean(k))]);
  const next = randomKeySource(seen);
  return {
    ...keys,
    lrS2Authenticated: keys.lrS2Authenticated ?? next(),
    lrS2AccessControl: keys.lrS2AccessControl ?? next(),
  };
}

/** Random 32-hex keys, each different from every key in `seen` (zwave-js refuses duplicate keys). */
function randomKeySource(seen: Set<string>): () => string {
  return (): string => {
    for (;;) {
      const hex = randomBytes(16).toString('hex');
      if (!seen.has(hex)) {
        seen.add(hex);
        return hex;
      }
    }
  };
}

/** Converts a 32-character hex key string to a 16-byte Uint8Array for zwave-js. */
export function hexKeyToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const trimmed = hex.trim();
  if (!HEX_KEY_RE.test(trimmed)) {
    throw new Error('Invalid Z-Wave security key format');
  }
  const buf = new ArrayBuffer(16);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < 16; i++) {
    bytes[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Converts sealed config keys into the buffer structures zwave-js Driver expects. */
export function toDriverSecurityKeys(keys: ZwaveSecurityKeys): {
  securityKeys: {
    S0_Legacy?: Uint8Array<ArrayBuffer>;
    S2_Unauthenticated?: Uint8Array<ArrayBuffer>;
    S2_Authenticated?: Uint8Array<ArrayBuffer>;
    S2_AccessControl?: Uint8Array<ArrayBuffer>;
  };
  securityKeysLongRange: {
    S2_Authenticated?: Uint8Array<ArrayBuffer>;
    S2_AccessControl?: Uint8Array<ArrayBuffer>;
  };
} {
  return {
    securityKeys: {
      ...(keys.s0Legacy ? { S0_Legacy: hexKeyToBytes(keys.s0Legacy) } : {}),
      ...(keys.s2Unauthenticated ? { S2_Unauthenticated: hexKeyToBytes(keys.s2Unauthenticated) } : {}),
      ...(keys.s2Authenticated ? { S2_Authenticated: hexKeyToBytes(keys.s2Authenticated) } : {}),
      ...(keys.s2AccessControl ? { S2_AccessControl: hexKeyToBytes(keys.s2AccessControl) } : {}),
    },
    securityKeysLongRange: {
      ...(keys.lrS2Authenticated ? { S2_Authenticated: hexKeyToBytes(keys.lrS2Authenticated) } : {}),
      ...(keys.lrS2AccessControl ? { S2_AccessControl: hexKeyToBytes(keys.lrS2AccessControl) } : {}),
    },
  };
}

export type ParseMigrationKeysResult =
  | { ok: true; keys: ZwaveSecurityKeys }
  | { ok: false; field: ZwaveKeyFieldName; reason: string };

/**
 * Validates security keys entered on the Home Assistant migration form.
 * Error details never echo any key characters.
 */
export function parseMigrationKeys(
  values: Record<string, string | number | boolean>,
): ParseMigrationKeysResult {
  const parsed: Partial<Record<ZwaveKeyFieldName, string>> = {};

  for (const field of ZWAVE_KEY_FIELD_NAMES) {
    const raw = values[field];
    if (raw === undefined || raw === null) {
      if (REQUIRED_MIGRATION_KEYS.has(field)) {
        return { ok: false, field, reason: `${field} is required (32 hexadecimal characters)` };
      }
      continue;
    }
    if (typeof raw !== 'string') {
      return { ok: false, field, reason: `${field} must be 32 hexadecimal characters` };
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (REQUIRED_MIGRATION_KEYS.has(field)) {
        return { ok: false, field, reason: `${field} is required (32 hexadecimal characters)` };
      }
      continue;
    }
    if (!HEX_KEY_RE.test(trimmed)) {
      return { ok: false, field, reason: `${field} must be 32 hexadecimal characters` };
    }
    const normalized = trimmed.toLowerCase();
    if (normalized === ALL_ZERO_KEY) {
      return { ok: false, field, reason: `${field} cannot be all zeroes` };
    }
    parsed[field] = normalized;
  }

  // Z-Wave JS requires all configured security keys (Classic and Long Range) to be unique.
  const seenKeys = new Map<string, ZwaveKeyFieldName>();
  for (const field of ZWAVE_KEY_FIELD_NAMES) {
    const key = parsed[field];
    if (!key) continue;
    const prev = seenKeys.get(key);
    if (prev) {
      return {
        ok: false,
        field,
        reason: `${field} must differ from ${prev}`,
      };
    }
    seenKeys.set(key, field);
  }

  return {
    ok: true,
    keys: {
      ...(parsed.s0_legacy_key ? { s0Legacy: parsed.s0_legacy_key } : {}),
      ...(parsed.s2_unauthenticated_key ? { s2Unauthenticated: parsed.s2_unauthenticated_key } : {}),
      ...(parsed.s2_authenticated_key ? { s2Authenticated: parsed.s2_authenticated_key } : {}),
      ...(parsed.s2_access_control_key ? { s2AccessControl: parsed.s2_access_control_key } : {}),
      ...(parsed.lr_s2_authenticated_key ? { lrS2Authenticated: parsed.lr_s2_authenticated_key } : {}),
      ...(parsed.lr_s2_access_control_key ? { lrS2AccessControl: parsed.lr_s2_access_control_key } : {}),
    },
  };
}

const HEX_RUN_32_RE = /(?:0x)?[0-9a-fA-F]{32,}/gi;

/** Masks any configured security key or any 32+-hex-digit run in text (log messages or error details). */
export function maskHexKeys(text: string, keys?: ZwaveSecurityKeys): string {
  let out = text;
  if (keys) {
    for (const key of Object.values(keys)) {
      if (key) {
        out = out.replaceAll(new RegExp(key, 'gi'), '[redacted]');
      }
    }
  }
  return out.replace(HEX_RUN_32_RE, '[redacted]');
}

/** Strips any configured security keys (or arbitrary 32+-hex runs) before surfacing an error detail. */
export function sanitizeDetail(text: string | null | undefined, keys?: ZwaveSecurityKeys): string | null {
  if (!text) return null;
  const cleaned = maskHexKeys(text, keys).replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 300) : null;
}

/** Formats a numeric 32-bit Home ID as 8 lower-case hex digits. */
export function formatHomeId(homeId: number): string {
  return (homeId >>> 0).toString(16).padStart(8, '0');
}

/** Formats a TCP host and port as a `tcp://host:port` URL accepted by zwave-js. */
export function formatTcpUrl(host: string, port: number): string {
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `tcp://${bracketed}:${port}`;
}

/**
 * Parses a typed target string: either a USB serial device path (`/dev/serial/...`) or a TCP `host:port`
 * (optionally prefixed with `tcp://`).
 */
export function parseTypedTarget(raw: string): ZwaveTransport | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/dev/')) {
    if (trimmed.length > 255 || /\s/.test(trimmed)) return null;
    return { kind: 'usb', path: trimmed, serialNumber: null, model: null };
  }

  const withoutScheme = trimmed.startsWith('tcp://') ? trimmed.slice('tcp://'.length) : trimmed;
  if (!withoutScheme || withoutScheme.includes('/') || /\s/.test(withoutScheme)) return null;

  let host: string;
  let portStr: string;
  if (withoutScheme.startsWith('[')) {
    const close = withoutScheme.indexOf(']:');
    if (close < 2) return null;
    host = withoutScheme.slice(1, close);
    portStr = withoutScheme.slice(close + 2);
  } else {
    const colon = withoutScheme.lastIndexOf(':');
    if (colon < 1 || withoutScheme.indexOf(':') !== colon) return null;
    host = withoutScheme.slice(0, colon);
    portStr = withoutScheme.slice(colon + 1);
  }

  if (!/^\d+$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!host || host.length > 255) return null;

  return { kind: 'tcp', host, port };
}

// ---------------------------------------------------------------------------------------------------------------
// USB Z-Wave stick recognition
// ---------------------------------------------------------------------------------------------------------------

export interface RecognizedZwaveStick {
  name: string;
  model: string;
}

const ZWAVE_HINT_RE =
  /\b(z-?stick|zst10|zst39|zwa-?2|z-?wave|zwave|uzb|aeotec|zooz|smartstick|homeseer|everspring|slusb)\b/i;

// Chips shared with Zigbee/Thread/smart-meter dongles are excluded when they advertise another radio or device.
const NON_ZWAVE_HINT_RE =
  /\b(zigbee|zbt-?1|zbt-?2|skyconnect|sonoff|conbee|raspbee|slaesh|ember|otbr|thread|matter|dsmr|p1|zigstar|tubeszb|slzb)\b/i;

function normalizeHexId(id: string | null | undefined): string {
  return (id ?? '').trim().toLowerCase().replace(/^0x/, '');
}

/**
 * Matches a plugged-in USB serial device against known 500/700/800-series Z-Wave USB controllers.
 * Returns null for unrelated USB serial devices (e.g. Zigbee dongles or P1 cables).
 */
export function identifyZwaveStick(dev: SerialDeviceInfo): RecognizedZwaveStick | null {
  const vid = normalizeHexId(dev.vendorId);
  const pid = normalizeHexId(dev.productId);
  const combined = `${dev.manufacturer ?? ''} ${dev.product ?? ''} ${dev.path}`;

  // Home Assistant Connect ZWA-2 (Nabu Casa 800-series Z-Wave antenna on ESP32-S3 USB bridge).
  if (vid === '303a' && pid === '4001') {
    return {
      name: dev.product?.trim() || 'Home Assistant Connect ZWA-2',
      model: 'Connect ZWA-2',
    };
  }

  // Sigma Designs / Silicon Labs dedicated Z-Wave CDC ACM controllers (Aeotec Z-Stick Gen5, Zooz ZST10 500, UZB).
  if (vid === '0658' && (pid === '0200' || pid === '0280')) {
    const product = dev.product?.trim();
    const model =
      product && !/^0200|0280$/.test(product)
        ? product
        : pid === '0280'
          ? 'Z-Wave UZB-7 Controller'
          : 'Z-Wave USB Controller (500 series)';
    return { name: model, model };
  }

  // Nortek HUSBZB-1 dual Zigbee + Z-Wave stick: interface 0 (if00) is the Z-Wave radio.
  if (vid === '10c4' && pid === '8a2a') {
    if (/if01/i.test(dev.path)) return null;
    return {
      name: 'Nortek HUSBZB-1 Z-Wave',
      model: 'HUSBZB-1',
    };
  }

  // Silicon Labs CP210x UART bridges (Aeotec Z-Stick 7, Zooz ZST10 700, Zooz ZST39 800 LR, HomeSeer SmartStick G8).
  // The same chip sits in Zigbee sticks, smart-meter cables and serial adapters, so only one that says it is
  // Z-Wave is listed; the owner can still type the path of a bare one.
  if (vid === '10c4' && pid === 'ea60') {
    if (NON_ZWAVE_HINT_RE.test(combined)) return null;
    const product = dev.product?.trim();
    if (/zst39/i.test(combined)) return { name: 'Zooz ZST39 800 LR', model: 'ZST39' };
    if (/zst10/i.test(combined)) return { name: 'Zooz ZST10 700', model: 'ZST10' };
    if (/z-?stick\s*7|zwa010/i.test(combined)) return { name: 'Aeotec Z-Stick 7', model: 'Z-Stick 7' };
    if (/z-?stick\s*10/i.test(combined)) return { name: 'Aeotec Z-Stick 10 Pro', model: 'Z-Stick 10 Pro' };
    if (ZWAVE_HINT_RE.test(combined)) {
      const label = product || 'Z-Wave USB Controller';
      return { name: label.slice(0, 120), model: label.slice(0, 120) };
    }
    return null;
  }

  // WCH CH9102 / CH340 or FTDI bridges only match when they carry an explicit Z-Wave product/path hint.
  if (
    ((vid === '1a86' && (pid === '55d4' || pid === '7523')) ||
      (vid === '0403' && (pid === '6001' || pid === '6015'))) &&
    ZWAVE_HINT_RE.test(combined) &&
    !NON_ZWAVE_HINT_RE.test(combined)
  ) {
    const label = dev.product?.trim() || 'Z-Wave USB Controller';
    return { name: label.slice(0, 120), model: label.slice(0, 120) };
  }

  return null;
}

/** Converts discovered USB serial devices into deduplicated `HouseNativeFound` entries. */
export function discoverZwaveSticks(devices: readonly SerialDeviceInfo[]): HouseNativeFound[] {
  const seen = new Set<string>();
  const found: HouseNativeFound[] = [];

  for (const dev of devices) {
    const stick = identifyZwaveStick(dev);
    if (!stick) continue;
    const key = dev.serialNumber?.trim()
      ? `usb:${normalizeHexId(dev.vendorId)}:${normalizeHexId(dev.productId)}:${dev.serialNumber.trim()}`
      : `usb-path:${dev.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      integration: 'zwave',
      key: key.slice(0, 200),
      name: stick.name.slice(0, 120),
      model: stick.model.slice(0, 120),
      host: dev.path.slice(0, 255),
      port: null,
      alreadySetUp: false,
    });
  }

  return found;
}
