/**
 * Stateless per-frame box→client raw DEFLATE (`0x06 controlDeflate`) compression policy and helpers.
 *
 * Security rule (CRIME/BREACH defense in depth): compression is ONLY enabled on an explicit allowlist of
 * non-secret read operations and non-secret realtime event types — never on Vault, enrollment, recovery,
 * passkeys, backup credentials, diagnostics, sealed shares, provider sign-ins, or any `secret` operation.
 * Compression is strictly stateless per frame (no cross-frame dictionary or stream state).
 */
import { promisify } from 'node:util';
import { deflateRaw as deflateRawCb, deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  DeflateError,
  SESSION_MAX_CONTROL_BYTES,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
} from '@whombat/protocol';

const deflateRawAsync = promisify(deflateRawCb);

/** Minimum uncompressed payload size before attempting raw DEFLATE. */
export const WIRE_COMPRESS_MIN_BYTES = 512;
/** Minimum byte savings required to emit a compressed frame instead of plain CONTROL. */
const WIRE_COMPRESS_MIN_SAVINGS = 16;
/** Maximum export payload size compressed synchronously; larger exports run off-thread via zlib. */
const EXPORT_SYNC_COMPRESS_MAX_BYTES = 256 * 1024;
/** Maximum export payload size compressed at all (64 MiB export ceiling). */
const EXPORT_MAX_COMPRESS_BYTES = 64 * 1024 * 1024;

/**
 * Explicit allowlist of non-secret, non-mixed-trust read operations eligible for box→client stateless raw DEFLATE.
 * Excludes Vault, enrollment, recovery, passkeys, backup credentials, diagnostics, sealed shares, provider sign-ins,
 * Finance (which mixes external invoice/email text with IBANs/tax filings), search queries, message bodies, audit
 * entries (which may include Vault details), and approvals/inbox views (which may include decrypted connection call
 * argument previews).
 */
export const COMPRESSIBLE_READ_OPS: ReadonlySet<string> = new Set([
  'home.overview',
  'home.shell',
  'conversations.bootstrap',
  'conversations.list',
  'conversations.handoffs',
  'chats.list',
  'chats.threads',
  'chats.unread',
  'chats.runtime',
  'automations.list',
  'automations.runs',
  'automations.run',
  'automations.get',
  'automations.templates',
  'automations.samples',
  'hosts.fleet',
  'hosts.getServer',
  'hosts.serverMetrics',
  'hosts.listGuests',
  'hosts.getGuest',
  'hosts.guestMetrics',
  'hosts.listAlerts',
  'hosts.listMaintenance',
  'hosts.listChecks',
  'hosts.listEnrollments',
  'hosts.status',
  'hosts.serverSettings',
  'hosts.manageRead',
  'hosts.getTask',
  'hosts.addressChange',
  'things.page',
  'things.watch',
  'things.history',
  'things.exposure',
  'things.infrastructure',
  'things.security',
  'widgets.list',
  'changes.list',
  'watch.list',
  'prs.list',
  'prs.get',
  'runs.list',
  'runs.get',
  'channels.list',
  'channels.people',
  'files.list',
  'files.summary',
  'overview.views',
  'overview.figures',
  'desk.screen.views',
  'desk.screens',
  'desk.get',
  'desk.widgets',
  'desk.preview',
  'looks.get',
  'looksAhead.get',
  'protected.get',
  'usage.list',
  'services.list',
  'repos.list',
  'github.repos',
  'github.status',
]);

/**
 * Explicit allowlist of non-secret realtime event types eligible for stateless raw DEFLATE.
 * Excludes frames enriched with private details (`audit.appended` Vault detail, `approval.updated` decrypted
 * connection call previews, `message.created`/`message.updated` message bodies and approval cards).
 */
export const COMPRESSIBLE_EVENT_TYPES: ReadonlySet<string> = new Set([
  'hosts.server',
  'hosts.metrics',
  'hosts.alert',
  'automation.updated',
  'automation.run.updated',
  'conversation.handoffs',
  'plan.updated',
  'run.updated',
  'run.log',
  'pr.updated',
  'activity.updated',
]);

export function mayCompressOp(op: string | undefined): boolean {
  return op !== undefined && COMPRESSIBLE_READ_OPS.has(op);
}

export function mayCompressEvent(eventType: string | undefined): boolean {
  return eventType !== undefined && COMPRESSIBLE_EVENT_TYPES.has(eventType);
}

/**
 * Compresses a UTF-8 JSON CONTROL payload with stateless RFC 1951 raw DEFLATE (level 1) if it is above
 * the threshold, within the decompressed ceiling, saves bytes, and fits within `SESSION_MAX_CONTROL_BYTES`.
 * Returns `null` when plain CONTROL should be sent instead (or when even compressed bytes exceed 64 KiB).
 */
export function compressControlPayload(utf8Payload: Uint8Array): Uint8Array | null {
  if (
    utf8Payload.length < WIRE_COMPRESS_MIN_BYTES ||
    utf8Payload.length > SESSION_MAX_DECOMPRESSED_CONTROL_BYTES
  )
    return null;
  const compressed = deflateRawSync(utf8Payload, { level: 1 });
  if (
    compressed.length > SESSION_MAX_CONTROL_BYTES ||
    compressed.length >= utf8Payload.length - WIRE_COMPRESS_MIN_SAVINGS
  )
    return null;
  return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength);
}

/** Compresses a JSON export stream body with stateless raw DEFLATE if it saves bytes (async above 256 KiB). */
export async function compressExportPayload(utf8Payload: Uint8Array): Promise<Uint8Array | null> {
  if (utf8Payload.length < WIRE_COMPRESS_MIN_BYTES || utf8Payload.length > EXPORT_MAX_COMPRESS_BYTES)
    return null;
  const compressed =
    utf8Payload.length <= EXPORT_SYNC_COMPRESS_MAX_BYTES
      ? deflateRawSync(utf8Payload, { level: 1 })
      : await deflateRawAsync(utf8Payload, { level: 1 });
  if (compressed.length >= utf8Payload.length - WIRE_COMPRESS_MIN_SAVINGS) return null;
  return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength);
}

/**
 * Server-only Node zlib bounded raw DEFLATE decompression, equivalent to `@whombat/protocol`'s
 * portable `inflateRawLimited` with identical input validation, hard output limit enforcement
 * (`maxOutputLength`), and `DeflateError('too_large' | 'corrupt')` error semantics.
 */
export function inflateRawLimitedServer(compressed: Uint8Array, maxOutputBytes: number): Uint8Array {
  if (compressed.length === 0) throw new DeflateError('corrupt', 'empty deflate payload');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1)
    throw new DeflateError('too_large', 'invalid output limit');
  try {
    const out = inflateRawSync(compressed, { maxOutputLength: maxOutputBytes });
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (err) {
    if ((err as { code?: string })?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new DeflateError('too_large', `decompressed payload exceeds ${maxOutputBytes} bytes`);
    }
    throw new DeflateError('corrupt', err instanceof Error ? err.message : 'corrupt deflate stream');
  }
}
