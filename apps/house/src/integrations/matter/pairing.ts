// Matter pairing-code parsing (11-/21-digit manual codes and `MT:` QR payloads), commissionable mDNS record
// parsing, Thread IPv6 reachability detection, and real matter.js error-class classification for commissioning.
import './bootstrap.js';
import {
  AddressUnreachableError,
  DeviceNotDiscoveredError,
  DiscoveryIncompleteError,
  NetworkUnreachableError,
  NoAddressAvailableError,
  NoResponseTimeoutError,
  PromiseTimeoutError,
  TimeoutError,
} from '@matter/main';
import {
  CommissioningTimeoutError,
  DeviceAlreadyCommissionedToThisFabricError,
  DeviceAttestationError,
  FabricTableFullError,
  FailsafeExpiredError,
  MaximumCommissionedFabricsReachedError,
  PairRetransmissionLimitReachedError,
  PasscodeMismatchError,
  PeerUnreachableError,
  PeerUnresponsiveError,
  RetransmissionLimitReachedError,
} from '@matter/main/protocol';
import {
  DiscoveryCapabilitiesSchema,
  isValidPasscode,
  ManualPairingCodeCodec,
  QrPairingCodeCodec,
  Status,
  StatusResponseError,
} from '@matter/main/types';
import type { HouseSetupErrorCode } from '@whombat/core';
import type { MdnsService } from '../integration.js';

export interface ParsedPairingCode {
  kind: 'manual' | 'qr';
  /** Normalized pairing code string (digits-only for manual codes, trimmed `MT:...` for QR codes). */
  raw: string;
  passcode: number;
  /** 12-bit discriminator (present for QR codes and 21-digit manual codes when encoded). */
  discriminator?: number;
  /** 4-bit short discriminator (present for 11- and 21-digit manual codes). */
  shortDiscriminator?: number;
  vendorId?: number;
  productId?: number;
  /** True when a QR payload advertises BLE commissioning without on-IP-network discovery. */
  bleOnly: boolean;
}

export interface CommissionableMdnsRecord {
  instanceName: string;
  host: string;
  addresses: string[];
  port: number;
  /** 12-bit discriminator from TXT `D`, when advertised. */
  discriminator: number | null;
  /** Commissioning mode from TXT `CM` (0 = closed, 1 = basic, 2 = enhanced / multi-admin). */
  commissioningMode: number;
  vendorId: number | null;
  productId: number | null;
  deviceType: number | null;
  deviceName: string | null;
  rotatingId: string | null;
}

export type ParsePairingCodeResult = { ok: true; parsed: ParsedPairingCode } | { ok: false; detail: string };

/**
 * Parses either a Matter QR payload (`MT:...`) or an 11-/21-digit manual pairing code (spaces and hyphens allowed),
 * validating the Verhoeff check digit and Matter passcode rules via matter.js's own codecs.
 */
export function parseMatterPairingCode(input: string): ParsePairingCodeResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, detail: 'Empty pairing code.' };
  }

  if (/^mt:/i.test(trimmed)) {
    // Matter QR payloads use uppercase Base-38 (`0-9`, `A-Z`, `-`, `.`).
    const normalized = trimmed.toUpperCase();
    try {
      const entries = QrPairingCodeCodec.decode(normalized);
      const first = entries[0];
      if (!first) {
        return { ok: false, detail: 'QR payload contains no commissioning data.' };
      }
      if (!isValidPasscode(first.passcode)) {
        return { ok: false, detail: 'Invalid Matter setup passcode.' };
      }
      const caps = DiscoveryCapabilitiesSchema.decode(first.discoveryCapabilities);
      const bleOnly = Boolean(caps.ble) && !caps.onIpNetwork;
      return {
        ok: true,
        parsed: {
          kind: 'qr',
          raw: normalized,
          passcode: first.passcode,
          discriminator: first.discriminator,
          ...(first.vendorId !== undefined ? { vendorId: first.vendorId } : {}),
          ...(first.productId !== undefined ? { productId: first.productId } : {}),
          bleOnly,
        },
      };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : 'Invalid Matter QR code.' };
    }
  }

  // Manual code: allow spaces or hyphens (e.g. `3497-011-2332` or `3497 011 2332`).
  const digits = trimmed.replace(/[\s-]+/g, '');
  if (!/^\d{11}$|^\d{21}$/.test(digits)) {
    return {
      ok: false,
      detail: 'Expected an 11- or 21-digit Matter pairing code or an MT: QR payload.',
    };
  }

  try {
    const decoded = ManualPairingCodeCodec.decode(digits);
    if (!isValidPasscode(decoded.passcode)) {
      return { ok: false, detail: 'Invalid Matter setup passcode.' };
    }
    return {
      ok: true,
      parsed: {
        kind: 'manual',
        raw: digits,
        passcode: decoded.passcode,
        ...(decoded.discriminator !== undefined ? { discriminator: decoded.discriminator } : {}),
        ...(decoded.shortDiscriminator !== undefined
          ? { shortDiscriminator: decoded.shortDiscriminator }
          : {}),
        ...(decoded.vendorId !== undefined ? { vendorId: decoded.vendorId } : {}),
        ...(decoded.productId !== undefined ? { productId: decoded.productId } : {}),
        bleOnly: false,
      },
    };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'Invalid Matter manual pairing code.' };
  }
}

/** Parses one `_matterc._udp` mDNS service entry into typed Matter discovery fields. */
export function parseCommissionableMdns(svc: MdnsService): CommissionableMdnsRecord {
  const txt = svc.txt ?? {};
  const parseIntOrNull = (v: string | undefined): number | null => {
    if (!v || !/^\d+$/.test(v.trim())) return null;
    const n = Number.parseInt(v.trim(), 10);
    return Number.isSafeInteger(n) ? n : null;
  };

  let vendorId: number | null = null;
  let productId: number | null = null;
  if (txt.VP) {
    const [vPart, pPart] = txt.VP.split('+');
    vendorId = parseIntOrNull(vPart);
    productId = parseIntOrNull(pPart);
  }

  const discriminator = parseIntOrNull(txt.D);
  const commissioningMode = parseIntOrNull(txt.CM) ?? 0;
  const deviceType = parseIntOrNull(txt.DT);
  const deviceName = txt.DN?.trim() ? txt.DN.trim() : null;
  const rotatingId = txt.RI?.trim() ? txt.RI.trim() : null;

  return {
    instanceName: svc.name,
    host: svc.host,
    addresses: svc.addresses,
    port: svc.port,
    discriminator,
    commissioningMode,
    vendorId,
    productId,
    deviceType,
    deviceName,
    rotatingId,
  };
}

/** True when an mDNS commissionable advertisement could match the given pairing code. */
export function matchesPairingCode(record: CommissionableMdnsRecord, code: ParsedPairingCode): boolean {
  if (code.discriminator !== undefined && record.discriminator !== null) {
    if (record.discriminator !== code.discriminator) return false;
  } else if (code.shortDiscriminator !== undefined && record.discriminator !== null) {
    if (record.discriminator >> 8 !== code.shortDiscriminator) return false;
  }
  if (code.vendorId !== undefined && record.vendorId !== null && code.vendorId !== record.vendorId) {
    return false;
  }
  if (code.productId !== undefined && record.productId !== null && code.productId !== record.productId) {
    return false;
  }
  return true;
}

/** True when `address` is a bare IPv4 literal (not IPv4-mapped IPv6). */
export function isIpv4Address(address: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(address.trim());
}

/** True when `address` is an IPv6 address literal (optionally bracketed or with `%zone`). */
export function isIpv6Address(address: string): boolean {
  const bare = stripIpv6Decorations(address);
  return bare.includes(':');
}

/** Strips `[...]`, zone index (`%eth0`), and whitespace from an IPv6 literal. */
export function stripIpv6Decorations(address: string): string {
  let s = address.trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  return s.toLowerCase();
}

/**
 * True when `address` is an IPv6 Unique Local Address (`fc00::/7`, typically `fd00::/8` — the Off-Mesh
 * Routable prefix assigned by Thread Border Routers such as Apple HomePod, Apple TV, Google Nest, and OTBR).
 */
export function isIpv6Ula(address: string): boolean {
  const bare = stripIpv6Decorations(address);
  if (!bare.includes(':')) return false;
  const first = bare.split(':')[0] ?? '';
  if (!first || first.length > 4 || !/^[0-9a-f]+$/.test(first)) return false;
  const value = Number.parseInt(first, 16);
  return (value & 0xfe00) === 0xfc00;
}

/** True when `address` is an IPv6 link-local address (`fe80::/10`). */
export function isIpv6LinkLocal(address: string): boolean {
  const bare = stripIpv6Decorations(address);
  if (!bare.includes(':')) return false;
  const first = bare.split(':')[0] ?? '';
  if (!first || first.length > 4 || !/^[0-9a-f]+$/.test(first)) return false;
  const value = Number.parseInt(first, 16);
  return (value & 0xffc0) === 0xfe80;
}

/** True when `address` is a routable non-link-local IPv6 address (ULA `fc00::/7` or GUA `2000::/3`). */
export function isRoutableIpv6(address: string): boolean {
  const bare = stripIpv6Decorations(address);
  if (!bare.includes(':') || bare === '::1' || bare === '::') return false;
  if (isIpv6LinkLocal(bare)) return false;
  const first = bare.split(':')[0] ?? '';
  if (!first || first.length > 4 || !/^[0-9a-f]+$/.test(first)) return false;
  const value = Number.parseInt(first, 16);
  // ULA (fc00::/7) or GUA (2000::/3).
  return (value & 0xfe00) === 0xfc00 || (value & 0xe000) === 0x2000;
}

/**
 * Detects whether a set of discovered/typed addresses looks like a Matter-over-Thread device:
 * Thread nodes have no IPv4 address on the home LAN and are advertised by a Thread Border Router's SRP/mDNS
 * proxy using an IPv6 ULA (`fd00::/8`) or routable IPv6 prefix (often alongside `_meshcop._udp`).
 */
export function isLikelyThreadTarget(input: {
  addresses: readonly string[];
  hasThreadBorderRouter?: boolean;
}): boolean {
  const nonEmpty = input.addresses.map((a) => a.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return false;
  if (nonEmpty.some(isIpv4Address)) return false;
  const ipv6s = nonEmpty.filter(isIpv6Address);
  if (ipv6s.length === 0) return false;
  if (ipv6s.some(isIpv6Ula)) return true;
  if (input.hasThreadBorderRouter && ipv6s.some(isRoutableIpv6)) return true;
  return false;
}

/** Flattens an error together with its `.cause` chain and `.errors` (for AggregateError / MatterAggregateError). */
export function walkErrorChain(error: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<unknown>();
  const visit = (item: unknown): void => {
    if (item === null || item === undefined || seen.has(item)) return;
    seen.add(item);
    out.push(item);
    if (item instanceof Error) {
      const withNested = item as Error & { cause?: unknown; errors?: unknown[] };
      if (withNested.cause !== undefined) visit(withNested.cause);
      if (Array.isArray(withNested.errors)) {
        for (const sub of withNested.errors) visit(sub);
      }
    }
  };
  visit(error);
  return out;
}

/** Builds a concise user-facing detail line from an error (truncated to 300 chars). */
export function extractErrorDetail(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === 'string') return error.slice(0, 300) || null;
  if (error instanceof Error) {
    const msg = error.message.trim();
    if (msg) return msg.slice(0, 300);
    const chain = walkErrorChain(error);
    for (const item of chain) {
      if (item instanceof Error && item.message.trim()) {
        return item.message.trim().slice(0, 300);
      }
    }
    return error.name.slice(0, 300) || null;
  }
  const text = String(error).trim();
  return text ? text.slice(0, 300) : null;
}

function getErrnoCode(chain: readonly unknown[]): string | null {
  for (const item of chain) {
    if (item && typeof item === 'object' && typeof (item as { code?: unknown }).code === 'string') {
      return (item as { code: string }).code;
    }
  }
  return null;
}

const UNREACHABLE_ERRNO = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'ECONNREFUSED']);

/**
 * Classifies a commissioning failure into Whombat's `HouseSetupErrorCode` using real matter.js error classes
 * (`PasscodeMismatchError`, `PeerUnreachableError`, `DeviceNotDiscoveredError`, `StatusResponseError`, …)
 * and standard Node.js network errno codes.
 */
export function classifyCommissionError(
  error: unknown,
  context: {
    likelyThread: boolean;
    foundCandidate: boolean;
  },
): { errorCode: HouseSetupErrorCode; detail: string | null } {
  const chain = walkErrorChain(error);
  const detail = extractErrorDetail(error);

  for (const item of chain) {
    if (item instanceof DeviceAlreadyCommissionedToThisFabricError) {
      return { errorCode: 'already_set_up', detail };
    }
  }

  for (const item of chain) {
    if (item instanceof PasscodeMismatchError) {
      return { errorCode: 'wrong_code', detail };
    }
  }

  for (const item of chain) {
    if (
      item instanceof FabricTableFullError ||
      item instanceof MaximumCommissionedFabricsReachedError ||
      item instanceof DeviceAttestationError ||
      item instanceof FailsafeExpiredError
    ) {
      return { errorCode: 'refused', detail };
    }
    if (item instanceof StatusResponseError) {
      if (item.code === Status.Timeout || item.code === Status.NoCommandResponse) {
        return {
          errorCode: context.likelyThread
            ? 'thread_not_reached'
            : context.foundCandidate
              ? 'timed_out'
              : 'not_found',
          detail,
        };
      }
      return { errorCode: 'refused', detail };
    }
  }

  for (const item of chain) {
    if (item instanceof DeviceNotDiscoveredError) {
      return {
        errorCode: context.likelyThread ? 'thread_not_reached' : 'not_found',
        detail,
      };
    }
  }

  for (const item of chain) {
    if (
      item instanceof PeerUnreachableError ||
      item instanceof NetworkUnreachableError ||
      item instanceof AddressUnreachableError ||
      item instanceof NoAddressAvailableError
    ) {
      return {
        errorCode: context.likelyThread ? 'thread_not_reached' : 'not_reached',
        detail,
      };
    }
  }

  for (const item of chain) {
    if (
      item instanceof CommissioningTimeoutError ||
      item instanceof DiscoveryIncompleteError ||
      item instanceof NoResponseTimeoutError ||
      item instanceof TimeoutError ||
      item instanceof PromiseTimeoutError ||
      item instanceof PeerUnresponsiveError ||
      item instanceof RetransmissionLimitReachedError ||
      item instanceof PairRetransmissionLimitReachedError
    ) {
      return {
        errorCode: context.likelyThread
          ? 'thread_not_reached'
          : context.foundCandidate
            ? 'timed_out'
            : 'not_found',
        detail,
      };
    }
  }

  const errno = getErrnoCode(chain);
  if (errno && UNREACHABLE_ERRNO.has(errno)) {
    return {
      errorCode: context.likelyThread ? 'thread_not_reached' : 'not_reached',
      detail,
    };
  }
  if (errno === 'ETIMEDOUT') {
    return {
      errorCode: context.likelyThread
        ? 'thread_not_reached'
        : context.foundCandidate
          ? 'timed_out'
          : 'not_found',
      detail,
    };
  }

  return { errorCode: 'failed', detail };
}
