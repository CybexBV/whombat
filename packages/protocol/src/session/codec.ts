/** Encoding and decoding of CONTROL payloads (UTF-8 JSON, ≤ 64 KiB). */
import { RealtimeEvent } from '@whombat/core/contracts';
import type { JsonValue } from '@whombat/core/domain';
import { z } from 'zod';
import { utf8Decode, utf8Encode } from '../bytes.js';
import { SESSION_MAX_CONTROL_BYTES } from '../limits.js';
import {
  APPLIANCE_MESSAGE_TYPES,
  ApplianceMessage,
  CLIENT_MESSAGE_TYPES,
  ClientMessage,
  ErrorMessage,
  type EventMessage,
  Outcome,
  RequestMessage,
  ResultMessage,
  type SessionMessage,
  StreamDone,
} from './messages.js';
import { decodeTolerant } from './tolerant.js';

export type DecodeResult<T> =
  | { ok: true; message: T }
  /** A well-formed message of a type this side doesn't know (a newer minor): ignore it. */
  | { ok: false; kind: 'unknown_type'; t: string }
  /** Not JSON, too large, or schema violation: answer `error{invalid_message}` and close. */
  | { ok: false; kind: 'invalid'; error: string };

export class SessionEncodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionEncodeError';
  }
}

const MAX_JSON_VALUE_DEPTH = 512;

/**
 * Strictly validates a JSON value equivalently to `@whombat/core/domain`'s `JsonValue` schema
 * without recursive Zod union overhead. Only freshly `JSON.parse`d objects pass `stripProto = true`
 * so own `__proto__` keys are stripped identically to `z.record(z.string(), JsonValue)` without
 * ever mutating caller-owned objects during encoding.
 */
function isValidJsonValue(value: unknown, stripProto: boolean, depth = 0): boolean {
  if (depth > MAX_JSON_VALUE_DEPTH) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!isValidJsonValue(value[i], stripProto, depth + 1)) return false;
    }
    return true;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const obj = value as Record<string, unknown>;
  // Encoded inputs may carry enumerable symbol keys; `JSON.parse` cannot produce symbols.
  if (!stripProto) {
    const symbols = Object.getOwnPropertySymbols(obj);
    for (let i = 0; i < symbols.length; i++) {
      if (Object.prototype.propertyIsEnumerable.call(obj, symbols[i] as symbol)) return false;
    }
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string;
    if (key === '__proto__') {
      if (stripProto) delete obj[key];
      continue;
    }
    if (!isValidJsonValue(obj[key], stripProto, depth + 1)) return false;
  }
  return true;
}

type FastSchemaMap = Readonly<Record<string, z.ZodType>>;

interface FastSchemaTables {
  client: FastSchemaMap;
  appliance: FastSchemaMap;
}

function buildFastSchemas(stripProto: boolean): FastSchemaTables {
  const value = z.custom<JsonValue>((x) => isValidJsonValue(x, stripProto));
  return {
    client: {
      request: RequestMessage.extend({ input: value }),
    },
    appliance: {
      result: ResultMessage.extend({ output: value }),
      error: ErrorMessage.extend({ details: value.optional() }),
      outcome: Outcome.extend({
        result: Outcome.shape.result.unwrap().extend({ output: value }).optional(),
      }),
      stream_done: StreamDone.extend({ output: value.optional() }),
    },
  };
}

let fastEncodeTables: FastSchemaTables | undefined;
let fastDecodeTables: FastSchemaTables | undefined;

function getFastEncodeTables(): FastSchemaTables {
  if (!fastEncodeTables) fastEncodeTables = buildFastSchemas(false);
  return fastEncodeTables;
}

function getFastDecodeTables(): FastSchemaTables {
  if (!fastDecodeTables) fastDecodeTables = buildFastSchemas(true);
  return fastDecodeTables;
}

function lookupSchema(table: FastSchemaMap, t: string): z.ZodType | undefined {
  return Object.hasOwn(table, t) ? table[t] : undefined;
}

/** Validates and encodes a message as a CONTROL payload. Throws `SessionEncodeError`. */
export function encodeSessionMessage(
  message: SessionMessage,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  const t = message.t;
  const tables = getFastEncodeTables();
  const fast = lookupSchema(tables.client, t) ?? lookupSchema(tables.appliance, t);
  if (!fast?.safeParse(message).success) {
    const asClient = CLIENT_MESSAGE_TYPES.has(t) ? ClientMessage.safeParse(message) : null;
    const asAppliance =
      asClient?.success || !APPLIANCE_MESSAGE_TYPES.has(t) ? null : ApplianceMessage.safeParse(message);
    if (!asClient?.success && !asAppliance?.success) {
      const issue = (asAppliance ?? asClient)?.error?.issues[0];
      throw new SessionEncodeError(
        `invalid ${t}: ${issue ? `${issue.path.join('.')} ${issue.message}` : 'unknown type'}`,
      );
    }
  }
  const bytes = utf8Encode(JSON.stringify(message));
  if (bytes.length > maxBytes)
    throw new SessionEncodeError(`control message of ${bytes.length} bytes exceeds ${maxBytes}`);
  return bytes;
}

function decodeWith<T>(
  payload: Uint8Array,
  known: ReadonlySet<string>,
  fastSide: 'client' | 'appliance',
  parse: (
    raw: unknown,
  ) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } },
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<T> {
  if (payload.length > maxBytes) return { ok: false, kind: 'invalid', error: 'too large' };
  let raw: unknown;
  try {
    raw = JSON.parse(utf8Decode(payload));
  } catch {
    return { ok: false, kind: 'invalid', error: 'not UTF-8 JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, kind: 'invalid', error: 'not an object' };
  const t = (raw as { t?: unknown }).t;
  if (typeof t !== 'string' || !/^[a-z_]{1,32}$/.test(t))
    return { ok: false, kind: 'invalid', error: 'bad t' };
  if (!known.has(t)) return { ok: false, kind: 'unknown_type', t };
  const fast = lookupSchema(getFastDecodeTables()[fastSide], t);
  if (fast) {
    const fastParsed = fast.safeParse(raw);
    if (fastParsed.success) return { ok: true, message: fastParsed.data as T };
  }
  const parsed = parse(raw);
  if (!parsed.success)
    return { ok: false, kind: 'invalid', error: `${t}: ${parsed.error.issues[0]?.message}` };
  return { ok: true, message: parsed.data };
}

/** Appliance side: decodes a message from the client. */
export function decodeClientMessage(
  payload: Uint8Array,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ClientMessage> {
  return decodeWith(payload, CLIENT_MESSAGE_TYPES, 'client', (raw) => ClientMessage.safeParse(raw), maxBytes);
}

/** Client side: decodes a message from the appliance. */
export function decodeApplianceMessage(
  payload: Uint8Array,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ApplianceMessage> {
  return decodeWith(
    payload,
    APPLIANCE_MESSAGE_TYPES,
    'appliance',
    (raw) => ApplianceMessage.safeParse(raw),
    maxBytes,
  );
}

/**
 * The typed application event of an `event` message, or null for a type this client doesn't know. Decoded tolerantly
 * (CT-136): an unknown member inside a known event (a new card kind on `message.created`) is left out as
 * `decodeTolerant` does; an event it can't repair that way is null too.
 */
export function parseRealtimeEvent(message: EventMessage): RealtimeEvent | null {
  const parsed = decodeTolerant(RealtimeEvent, message.event);
  return parsed.ok ? parsed.data : null;
}
