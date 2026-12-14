/** Experiments only. The original codec owns every diagnostic and infrequent message type. */
import { decodeUtf8 } from '../../../packages/core/src/text/utf8.ts';
import { DeflateError } from '../../../packages/protocol/src/deflate.ts';
import { SESSION_MAX_CONTROL_BYTES } from '../../../packages/protocol/src/limits.ts';
import {
  type DecodeResult,
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
  SessionEncodeError,
} from '../../../packages/protocol/src/session/codec.ts';
import {
  Accepted,
  type ApplianceMessage,
  type ClientMessage,
  ErrorMessage,
  EventMessage,
  Ping,
  Pong,
  RequestMessage,
  ResultMessage,
  type SessionMessage,
} from '../../../packages/protocol/src/session/messages.ts';

const encoder = new TextEncoder();
const resultHeader = ResultMessage.omit({ output: true });
const requestHeader = RequestMessage.omit({ input: true });
const errorHeader = ErrorMessage.omit({ details: true });

function plain(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
    return false;
  if ('toJSON' in value) return false;
  if (Object.hasOwn(value, 'constructor') && typeof value.constructor === 'function') return false;
  for (const key of Object.getOwnPropertySymbols(value)) {
    if (Object.prototype.propertyIsEnumerable.call(value, key)) return false;
  }
  return true;
}

/** Never build a clone. The depth limit also bounds recursion through a cycle. */
export function validateJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 256) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || !plain(value)) return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!(i in value) || !validateJsonValue(value[i], depth + 1)) return false;
    }
  } else {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (!Object.hasOwn(record, key) || !validateJsonValue(record[key], depth + 1)) return false;
    }
  }
  return true;
}

function validHeader(message: SessionMessage): boolean {
  switch (message.t) {
    case 'result':
      return resultHeader.safeParse(message).success;
    case 'request':
      return requestHeader.safeParse(message).success;
    case 'error':
      return errorHeader.safeParse(message).success;
    case 'event':
      return EventMessage.safeParse(message).success;
    case 'accepted':
      return Accepted.safeParse(message).success;
    case 'ping':
      return Ping.safeParse(message).success;
    case 'pong':
      return Pong.safeParse(message).success;
    default:
      return false;
  }
}

function checkedBytes(json: string, maxBytes: number): Uint8Array {
  const bytes = encoder.encode(json);
  if (bytes.length > maxBytes)
    throw new SessionEncodeError(`control message of ${bytes.length} bytes exceeds ${maxBytes}`);
  return bytes;
}

export function encodeSessionMessageFast(
  message: SessionMessage,
  maxBytes = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  if (validHeader(message) && hasBody(message) && validateJsonValue(message, -1)) {
    return checkedBytes(JSON.stringify(message), maxBytes);
  }
  return encodeSessionMessage(message, maxBytes);
}

// Competing implementation: validate and print each member as we visit it.
function writeJson(value: unknown, depth: number): string | undefined {
  if (depth > 256) return;
  if (value === null || typeof value !== 'object') {
    return validateJsonValue(value) ? JSON.stringify(value) : undefined;
  }
  if (!plain(value)) return;
  if (Array.isArray(value)) {
    let json = '[';
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) return;
      const member = writeJson(value[i], depth + 1);
      if (member === undefined) return;
      if (i) json += ',';
      json += member;
    }
    return `${json}]`;
  }
  const record = value as Record<string, unknown>;
  let json = '{';
  for (const key in record) {
    if (!Object.hasOwn(record, key)) return;
    const member = writeJson(record[key], depth + 1);
    if (member === undefined) return;
    if (json.length > 1) json += ',';
    json += `${JSON.stringify(key)}:${member}`;
  }
  return `${json}}`;
}

function hasBody(message: SessionMessage): boolean {
  if (message.t === 'result') return Object.prototype.propertyIsEnumerable.call(message, 'output');
  if (message.t === 'request') return Object.prototype.propertyIsEnumerable.call(message, 'input');
  if (message.t === 'error' && 'details' in message)
    return Object.prototype.propertyIsEnumerable.call(message, 'details');
  return true;
}

export function encodeSessionMessageRejectedJsStringify(
  message: SessionMessage,
  maxBytes = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  const json = validHeader(message) && hasBody(message) ? writeJson(message, -1) : undefined;
  return json === undefined ? encodeSessionMessage(message, maxBytes) : checkedBytes(json, maxBytes);
}

export function encodeSessionMessageRejectedReplacer(
  message: SessionMessage,
  maxBytes = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  if (validHeader(message) && hasBody(message)) {
    let json: string;
    try {
      json = JSON.stringify(message, function (this: Record<string, unknown>, key, value: unknown) {
        const original = this[key];
        if (
          original !== null && typeof original === 'object' ? !plain(original) : !validateJsonValue(original)
        ) {
          throw new TypeError('unsupported value');
        }
        return value;
      });
    } catch {
      return encodeSessionMessage(message, maxBytes);
    }
    return checkedBytes(json, maxBytes);
  }
  return encodeSessionMessage(message, maxBytes);
}

function strictDecoder() {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    if (decoder.decode(Uint8Array.of(0xef, 0xbb, 0xbf)) !== '\ufeff') return;
    for (const bytes of [
      [0xc0, 0x80],
      [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82],
    ]) {
      try {
        decoder.decode(Uint8Array.from(bytes));
        return;
      } catch {
        // Required: even an incomplete final character must fail.
      }
    }
    return decoder;
  } catch {
    return;
  }
}
const decoder = strictDecoder();

export function decodeUtf8Fast(bytes: Uint8Array): ReturnType<typeof decodeUtf8> {
  if (decoder) {
    try {
      return decoder.decode(bytes);
    } catch {
      /* Recover the precise failing offset below. */
    }
  }
  return decodeUtf8(bytes);
}

/** Only for the fresh tree from JSON.parse. A valid JSON numeral can overflow to infinity. */
export function sanitizeDecodedJson(value: unknown, depth = 0): boolean {
  if (depth > 256) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) if (!sanitizeDecodedJson(value[i], depth + 1)) return false;
  } else {
    const record = value as Record<string, unknown>;
    if (Object.hasOwn(record, '__proto__')) {
      const removed: unknown = Reflect.get(record, '__proto__');
      Reflect.deleteProperty(record, '__proto__');
      if (!sanitizeDecodedJson(removed, depth + 1)) return false;
    }
    for (const key in record) if (!sanitizeDecodedJson(record[key], depth + 1)) return false;
  }
  return true;
}

function parseFast(bytes: Uint8Array, maxBytes: number, client: boolean): SessionMessage | undefined {
  if (bytes.length > maxBytes) return;
  const text = decodeUtf8Fast(bytes);
  if (typeof text !== 'string') return;
  let raw: SessionMessage;
  try {
    raw = JSON.parse(text);
  } catch {
    return;
  }
  if (!raw || typeof raw !== 'object') return;
  if (!sanitizeDecodedJson(raw, -1)) return;
  // Reinsert the payload at its schema position after the nonrecursive header parse.
  switch (raw.t) {
    case 'ping':
      return Ping.safeParse(raw).data;
    case 'pong':
      return Pong.safeParse(raw).data;
    case 'request': {
      if (!client || !Object.hasOwn(raw, 'input')) return;
      const header = requestHeader.safeParse(raw).data;
      if (header) {
        const { deadlineMs, etag, ...rest } = header;
        return { ...rest, input: raw.input, deadlineMs, ...(etag === undefined ? {} : { etag }) };
      }
      return;
    }
    case 'result': {
      if (client || !Object.hasOwn(raw, 'output')) return;
      const header = resultHeader.safeParse(raw).data;
      if (header) {
        const { etag, notModified, ...rest } = header;
        return {
          ...rest,
          output: raw.output,
          ...(etag === undefined ? {} : { etag }),
          ...(notModified ? { notModified } : {}),
        };
      }
      return;
    }
    case 'error': {
      if (client) return;
      const header = errorHeader.safeParse(raw).data;
      if (header) return raw.details === undefined ? header : { ...header, details: raw.details };
      return;
    }
    case 'event':
      return client ? undefined : EventMessage.safeParse(raw).data;
    case 'accepted':
      return client ? undefined : Accepted.safeParse(raw).data;
    default:
      return;
  }
}

export function decodeClientMessageFast(
  bytes: Uint8Array,
  maxBytes = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ClientMessage> {
  const message = parseFast(bytes, maxBytes, true);
  return message ? { ok: true, message: message as ClientMessage } : decodeClientMessage(bytes, maxBytes);
}

export function decodeApplianceMessageFast(
  bytes: Uint8Array,
  maxBytes = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ApplianceMessage> {
  const message = parseFast(bytes, maxBytes, false);
  if (message) return { ok: true, message: message as ApplianceMessage };
  const result = decodeApplianceMessage(bytes, maxBytes);
  // Zod leaves event extension values opaque. A fallback must not reintroduce
  // a non-finite value or prototype key that the fast walk rejected. The rare
  // deep case uses a work list so valid nested events keep their original shape.
  if (result.ok && result.message.t === 'event') {
    const pending: unknown[] = [result.message.event];
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'number' && !Number.isFinite(value))
        return { ok: false, kind: 'invalid', error: 'event: Invalid input' };
      if (value && typeof value === 'object') {
        if (Object.hasOwn(value, '__proto__')) Reflect.deleteProperty(value, '__proto__');
        for (const key of Object.keys(value)) pending.push((value as Record<string, unknown>)[key]);
      }
    }
  }
  return result;
}

/* Raw DEFLATE. Table entries contain a symbol and its length. Lookahead can extend
 * into zero padding, but consuming even one bit beyond the input is an error. */
function corrupt(message: string): never {
  throw new DeflateError('corrupt', message);
}
interface Tree {
  entries: Uint16Array;
  mask: number;
}

function tree(lengths: Uint8Array, alphabet = false): Tree {
  const count = new Uint16Array(16);
  let longest = 0;
  for (const width of lengths) {
    if (width > longest) longest = width;
    count[width] = (count[width] as number) + 1;
  }
  // An all-zero distance alphabet is legal for a literal-only block.
  if (!longest) {
    if (alphabet) corrupt('empty code-length alphabet');
    return { entries: new Uint16Array(1), mask: 0 };
  }
  const next = new Uint16Array(16);
  let free = 1;
  let code = 0;
  for (let width = 1; width <= longest; width++) {
    next[width] = code;
    const used = count[width] as number;
    free = free * 2 - used;
    if (free < 0) corrupt('oversubscribed tree');
    code = (code + used) * 2;
  }
  if (free && (alphabet || longest !== 1)) corrupt('incomplete tree');
  const entries = new Uint16Array(1 << longest);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const width = lengths[symbol] as number;
    if (!width) continue;
    let forward = next[width] as number;
    next[width] = forward + 1;
    let reverse = 0;
    for (let bit = 0; bit < width; bit++) {
      reverse = (reverse << 1) | (forward & 1);
      forward >>>= 1;
    }
    const packed = (symbol << 4) | width;
    for (let i = reverse; i < entries.length; i += 1 << width) entries[i] = packed;
  }
  return { entries, mask: entries.length - 1 };
}

const fixedLiterals = tree(
  new Uint8Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280),
);
const fixedDistances = tree(new Uint8Array(32).fill(5));
const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const lengthBase = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195,
  227, 258,
];
const lengthExtra = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const distanceBase = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097,
  6145, 8193, 12289, 16385, 24577,
];

class BitReader {
  position = 0;
  readonly end: number;
  constructor(readonly input: Uint8Array) {
    this.end = input.length * 8;
  }

  private peek(): number {
    const i = Math.floor(this.position / 8);
    const bytes = this.input;
    // Out-of-range typed array reads become zero under bitwise operations.
    return (
      ((bytes[i] as number) | ((bytes[i + 1] as number) << 8) | ((bytes[i + 2] as number) << 16)) >>>
      (this.position & 7)
    );
  }

  take(width: number): number {
    if (!width) return 0;
    const value = this.peek() & ((1 << width) - 1);
    this.position += width;
    if (this.position > this.end) corrupt('truncated deflate stream');
    return value;
  }

  symbol(table: Tree): number {
    const entry = table.entries[this.peek() & table.mask] as number;
    if (!entry) corrupt('invalid Huffman code');
    this.position += entry & 15;
    if (this.position > this.end) corrupt('truncated Huffman code');
    return entry >>> 4;
  }

  dynamic(): [Tree, Tree] {
    const literals = this.take(5) + 257;
    const distances = this.take(5) + 1;
    const codes = this.take(4) + 4;
    if (literals > 286) corrupt('too many literal codes');
    const widths = new Uint8Array(19);
    for (let i = 0; i < codes; i++) widths[order[i] as number] = this.take(3);
    const alphabet = tree(widths, true);
    // One sequence, including repeats that straddle the two alphabets.
    const all = new Uint8Array(literals + distances);
    let at = 0;
    while (at < all.length) {
      const symbol = this.symbol(alphabet);
      if (symbol < 16) {
        all[at++] = symbol;
        continue;
      }
      if (symbol === 16 && at === 0) corrupt('missing previous length');
      const repeat = symbol === 16 ? 3 + this.take(2) : symbol === 17 ? 3 + this.take(3) : 11 + this.take(7);
      if (at + repeat > all.length) corrupt('too many code lengths');
      all.fill(symbol === 16 ? (all[at - 1] as number) : 0, at, at + repeat);
      at += repeat;
    }
    if (!all[256]) corrupt('missing end-of-block code');
    return [tree(all.subarray(0, literals)), tree(all.subarray(literals))];
  }
}

export function inflateRawLimitedFast(compressed: Uint8Array, maxOutputBytes: number): Uint8Array {
  if (!compressed.length) corrupt('empty deflate payload');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1)
    throw new DeflateError('too_large', 'invalid output limit');
  const reader = new BitReader(compressed);
  let output = new Uint8Array(Math.min(maxOutputBytes, Math.max(4096, compressed.length * 4)));
  let pos = 0;
  function grow(required: number) {
    if (required > maxOutputBytes)
      throw new DeflateError('too_large', `decompressed payload exceeds ${maxOutputBytes} bytes`);
    const bigger = new Uint8Array(Math.min(maxOutputBytes, Math.max(required, output.length * 2)));
    bigger.set(output);
    output = bigger;
  }
  let final = 0;
  do {
    final = reader.take(1);
    const type = reader.take(2);
    if (type === 3) corrupt('reserved block type');
    if (type === 0) {
      reader.position = Math.ceil(reader.position / 8) * 8;
      const length = reader.take(16);
      if (length !== (~reader.take(16) & 0xffff)) corrupt('invalid stored block length');
      const offset = reader.position / 8;
      if (offset + length > compressed.length) corrupt('truncated stored block');
      if (pos + length > output.length) grow(pos + length);
      output.set(compressed.subarray(offset, offset + length), pos);
      pos += length;
      reader.position += length * 8;
      continue;
    }
    let lit = fixedLiterals;
    let dist = fixedDistances;
    if (type === 2) [lit, dist] = reader.dynamic();
    for (;;) {
      const symbol = reader.symbol(lit);
      if (symbol < 256) {
        if (pos === output.length) grow(pos + 1);
        output[pos++] = symbol;
        continue;
      }
      if (symbol === 256) break;
      if (symbol > 285) corrupt('reserved length code');
      const index = symbol - 257;
      const length = (lengthBase[index] as number) + reader.take(lengthExtra[index] as number);
      const d = reader.symbol(dist);
      if (d >= 30) corrupt('reserved distance code');
      const distance = (distanceBase[d] as number) + reader.take(d < 4 ? 0 : (d >>> 1) - 1);
      if (distance > pos) corrupt('distance outside output window');
      const end = pos + length;
      if (end > output.length) grow(end);
      if (distance === 1) output.fill(output[pos - 1] as number, pos, end);
      else if (distance >= length) output.copyWithin(pos, pos - distance, end - distance);
      else for (let i = pos; i < end; i++) output[i] = output[i - distance] as number;
      pos = end;
    }
  } while (!final);
  return output.subarray(0, pos);
}
