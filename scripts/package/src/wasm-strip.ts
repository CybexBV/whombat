/**
 * Strips the debug custom `"name"` section from a WebAssembly binary while preserving the header and every other
 * section byte-for-byte. Deterministic and dependency-free.
 */

const WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const UTF8 = new TextDecoder('utf-8', { fatal: true });

function readVarU32(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length && shift < 35) {
    const byte = bytes[pos++] as number;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  throw new Error(`invalid WebAssembly LEB128 u32 at offset ${offset}`);
}

/** Validates a WebAssembly binary via Node's runtime `WebAssembly.validate`. */
export function validateWasm(bytes: Uint8Array): boolean {
  const wasm = (globalThis as { WebAssembly?: { validate(b: Uint8Array): boolean } }).WebAssembly;
  if (!wasm) throw new Error('WebAssembly runtime is unavailable');
  return wasm.validate(bytes);
}

/**
 * Removes custom `"name"` sections (section id 0, name `"name"`) from `bytes` and validates the resulting module.
 */
export function stripWasmNameSection(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < WASM_HEADER.length) throw new Error('truncated WebAssembly module');
  for (let i = 0; i < WASM_HEADER.length; i++) {
    if (bytes[i] !== WASM_HEADER[i]) throw new Error('invalid WebAssembly header');
  }

  const kept: Uint8Array[] = [bytes.subarray(0, WASM_HEADER.length)];
  let total = WASM_HEADER.length;
  let pos = WASM_HEADER.length;

  while (pos < bytes.byteLength) {
    const sectionStart = pos;
    const sectionId = bytes[pos++] as number;
    const { value: payloadSize, next: payloadStart } = readVarU32(bytes, pos);
    const sectionEnd = payloadStart + payloadSize;
    if (sectionEnd > bytes.byteLength) {
      throw new Error(`WebAssembly section ${sectionId} exceeds module length`);
    }

    let drop = false;
    if (sectionId === 0) {
      const { value: nameLen, next: nameStart } = readVarU32(bytes, payloadStart);
      if (nameStart + nameLen > sectionEnd) {
        throw new Error('WebAssembly custom section name exceeds section length');
      }
      const name = UTF8.decode(bytes.subarray(nameStart, nameStart + nameLen));
      if (name === 'name') drop = true;
    }

    if (!drop) {
      const slice = bytes.subarray(sectionStart, sectionEnd);
      kept.push(slice);
      total += slice.byteLength;
    }
    pos = sectionEnd;
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const slice of kept) {
    out.set(slice, at);
    at += slice.byteLength;
  }
  if (!validateWasm(out)) {
    throw new Error('WebAssembly module failed validation after stripping custom name section');
  }
  return out;
}
