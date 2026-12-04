// Minimal Protobuf v3 wire encoder and decoder for ESPHome's native API (`api.proto`).
// Handles varints, 32-bit fixed integers, IEEE 754 float32, strings, bytes, packed/unpacked
// repeated varints, and safely skips unknown fields so future firmware stays compatible.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export class ProtobufError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtobufError';
  }
}

/** Encodes a non-negative 32-bit integer as an unsigned protobuf base-128 varint. */
export function encodeVaruint(value: number): Uint8Array {
  let v = value >>> 0;
  const out: number[] = [];
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return new Uint8Array(out);
}

/**
 * Decodes an unsigned 32-bit varint starting at `offset`.
 * Returns `null` if the buffer ends before the varint terminates (partial TCP chunk).
 */
export function decodeVaruint(buf: Uint8Array, offset: number): { value: number; bytesRead: number } | null {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos] as number;
    pos += 1;
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      if (result > 0xffffffff) {
        throw new ProtobufError('Varuint exceeds 32-bit unsigned range');
      }
      return { value: result >>> 0, bytesRead: pos - offset };
    }
    shift += 7;
    if (shift >= 35) {
      throw new ProtobufError('Varuint too long');
    }
  }
  return null;
}

export class ProtoWriter {
  private readonly chunks: Uint8Array[] = [];
  private totalLength = 0;

  private push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalLength += bytes.length;
  }

  private writeTag(fieldNumber: number, wireType: number): void {
    this.push(encodeVaruint(((fieldNumber << 3) | wireType) >>> 0));
  }

  private writeVarintBigInt(value: bigint): void {
    let v = BigInt.asUintN(64, value);
    const out: number[] = [];
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    this.push(new Uint8Array(out));
  }

  uint32(fieldNumber: number, value: number, force = false): this {
    const v = value >>> 0;
    if (!force && v === 0) return this;
    this.writeTag(fieldNumber, 0);
    this.push(encodeVaruint(v));
    return this;
  }

  int32(fieldNumber: number, value: number, force = false): this {
    const v = value | 0;
    if (!force && v === 0) return this;
    this.writeTag(fieldNumber, 0);
    if (v >= 0) {
      this.push(encodeVaruint(v));
    } else {
      // Negative protobuf int32 values are sign-extended to 64-bit two's complement.
      this.writeVarintBigInt(BigInt(v));
    }
    return this;
  }

  bool(fieldNumber: number, value: boolean, force = false): this {
    if (!force && !value) return this;
    this.writeTag(fieldNumber, 0);
    this.push(new Uint8Array([value ? 1 : 0]));
    return this;
  }

  fixed32(fieldNumber: number, value: number, force = false): this {
    const v = value >>> 0;
    if (!force && v === 0) return this;
    this.writeTag(fieldNumber, 5);
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, v, true);
    this.push(buf);
    return this;
  }

  float(fieldNumber: number, value: number, force = false): this {
    if (!force && value === 0 && !Object.is(value, -0)) return this;
    this.writeTag(fieldNumber, 5);
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setFloat32(0, value, true);
    this.push(buf);
    return this;
  }

  string(fieldNumber: number, value: string, force = false): this {
    if (!force && value.length === 0) return this;
    const encoded = textEncoder.encode(value);
    this.writeTag(fieldNumber, 2);
    this.push(encodeVaruint(encoded.length));
    this.push(encoded);
    return this;
  }

  bytes(fieldNumber: number, value: Uint8Array, force = false): this {
    if (!force && value.length === 0) return this;
    this.writeTag(fieldNumber, 2);
    this.push(encodeVaruint(value.length));
    this.push(value);
    return this;
  }

  message(fieldNumber: number, encoded: Uint8Array): this {
    this.writeTag(fieldNumber, 2);
    this.push(encodeVaruint(encoded.length));
    this.push(encoded);
    return this;
  }

  packedVarints(fieldNumber: number, values: readonly number[]): this {
    if (values.length === 0) return this;
    const inner = new ProtoWriter();
    for (const v of values) {
      if (v >= 0) {
        inner.push(encodeVaruint(v));
      } else {
        inner.writeVarintBigInt(BigInt(v | 0));
      }
    }
    const payload = inner.finish();
    this.writeTag(fieldNumber, 2);
    this.push(encodeVaruint(payload.length));
    this.push(payload);
    return this;
  }

  finish(): Uint8Array {
    if (this.chunks.length === 0) return new Uint8Array(0);
    if (this.chunks.length === 1) return this.chunks[0] as Uint8Array;
    const out = new Uint8Array(this.totalLength);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

export class ProtoReader {
  private readonly buf: Uint8Array;
  private offset = 0;
  private readonly view: DataView;

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get hasMore(): boolean {
    return this.offset < this.buf.length;
  }

  readTag(): { field: number; wireType: number } | null {
    if (this.offset >= this.buf.length) return null;
    const tag = this.readUint32();
    const field = tag >>> 3;
    const wireType = tag & 0x07;
    if (field === 0) {
      throw new ProtobufError('Invalid protobuf field number 0');
    }
    return { field, wireType };
  }

  private readVarint64(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i += 1) {
      if (this.offset >= this.buf.length) {
        throw new ProtobufError('Truncated varint');
      }
      const byte = BigInt(this.buf[this.offset] as number);
      this.offset += 1;
      result |= (byte & 0x7fn) << shift;
      if ((byte & 0x80n) === 0n) {
        return result;
      }
      shift += 7n;
    }
    throw new ProtobufError('Varint exceeds 10 bytes');
  }

  readUint32(): number {
    return Number(BigInt.asUintN(32, this.readVarint64()));
  }

  readInt32(): number {
    return Number(BigInt.asIntN(32, this.readVarint64()));
  }

  readBool(): boolean {
    return this.readVarint64() !== 0n;
  }

  readFixed32(): number {
    if (this.offset + 4 > this.buf.length) {
      throw new ProtobufError('Truncated fixed32');
    }
    const val = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readFloat(): number {
    if (this.offset + 4 > this.buf.length) {
      throw new ProtobufError('Truncated float');
    }
    const val = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return val;
  }

  readBytes(): Uint8Array {
    const len = this.readUint32();
    if (len < 0 || this.offset + len > this.buf.length) {
      throw new ProtobufError('Truncated length-delimited field');
    }
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readString(): string {
    return textDecoder.decode(this.readBytes());
  }

  /** Reads either a single varint (wireType 0) or a packed repeated varint list (wireType 2). */
  readRepeatedVarint(wireType: number, out: number[]): void {
    if (wireType === 0) {
      out.push(this.readUint32());
      return;
    }
    if (wireType === 2) {
      const sub = new ProtoReader(this.readBytes());
      while (sub.hasMore) {
        out.push(sub.readUint32());
      }
      return;
    }
    this.skip(wireType);
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint64();
        return;
      case 1:
        if (this.offset + 8 > this.buf.length) {
          throw new ProtobufError('Truncated 64-bit field');
        }
        this.offset += 8;
        return;
      case 2: {
        const len = this.readUint32();
        if (this.offset + len > this.buf.length) {
          throw new ProtobufError('Truncated length-delimited field');
        }
        this.offset += len;
        return;
      }
      case 5:
        if (this.offset + 4 > this.buf.length) {
          throw new ProtobufError('Truncated 32-bit field');
        }
        this.offset += 4;
        return;
      default:
        throw new ProtobufError(`Unsupported protobuf wire type ${wireType}`);
    }
  }
}
