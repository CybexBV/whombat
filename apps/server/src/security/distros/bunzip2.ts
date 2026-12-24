/**
 * Unpacks bzip2, which Node doesn't have: Ubuntu and Red Hat publish their advisory lists only like this. One block
 * (at most 900 kB before its run lengths) at a time, so a list of 50 MB is never in memory whole and the server gets
 * a turn between blocks. Every block's checksum is checked; anything wrong throws. Pure.
 */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let c = i << 24;
  for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
  return c >>> 0;
});

const bad = (what: string) => new Error(`bzip2: ${what}`);

class Bits {
  #at = 0;
  #have = 0;
  #held = 0;

  constructor(readonly input: Uint8Array) {}

  /** The next `n` (at most 24) bits. */
  read(n: number): number {
    while (this.#have < n) {
      if (this.#at >= this.input.length) throw bad('ended early');
      this.#held = ((this.#held << 8) | (this.input[this.#at++] as number)) >>> 0;
      this.#have += 8;
    }
    this.#have -= n;
    const out = (this.#held >>> this.#have) & ((1 << n) - 1);
    this.#held &= (1 << this.#have) - 1;
    return out;
  }

  read32(): number {
    return ((this.read(16) << 16) | this.read(16)) >>> 0;
  }

  /** Skips to the next whole byte; false at the end of the input. */
  nextStream(): boolean {
    this.#have = 0;
    this.#held = 0;
    return this.#at < this.input.length;
  }
}

interface Codes {
  /** Per length: the largest code of it (-1 for none), and what to add to a code for its place in `symbols`. */
  limit: Int32Array;
  offset: Int32Array;
  symbols: Uint16Array;
}

function readCodes(bits: Bits, size: number): Codes {
  const lengths = new Uint8Array(size);
  let length = bits.read(5);
  for (let i = 0; i < size; i++) {
    for (;;) {
      if (length < 1 || length > 20) throw bad('a code length');
      if (!bits.read(1)) break;
      length += bits.read(1) ? -1 : 1;
    }
    lengths[i] = length;
  }
  const limit = new Int32Array(21).fill(-1);
  const offset = new Int32Array(21);
  const symbols = new Uint16Array(size);
  let code = 0;
  let place = 0;
  for (let l = 1; l <= 20; l++) {
    offset[l] = place - code;
    const first = place;
    for (let s = 0; s < size; s++) if (lengths[s] === l) symbols[place++] = s;
    code += place - first;
    if (place > first) limit[l] = code - 1;
    code <<= 1;
  }
  return { limit, offset, symbols };
}

function symbolOf(bits: Bits, codes: Codes): number {
  let code = 0;
  for (let l = 1; l <= 20; l++) {
    code = (code << 1) | bits.read(1);
    if (code <= (codes.limit[l] as number)) {
      const s = codes.symbols[code + (codes.offset[l] as number)];
      if (s === undefined) break;
      return s;
    }
  }
  throw bad('a code');
}

/** Reads a block's Huffman codes, move-to-front list and zero runs. Returns the bytes as sorted by the packer. */
function readSorted(bits: Bits, sorted: Uint32Array, counts: Uint32Array): number {
  const used = bits.read(16);
  const front: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (!(used & (0x8000 >> i))) continue;
    const row = bits.read(16);
    for (let j = 0; j < 16; j++) if (row & (0x8000 >> j)) front.push(i * 16 + j);
  }
  if (!front.length) throw bad('an empty block');
  const tables = bits.read(3);
  const selectorCount = bits.read(15);
  if (tables < 2 || tables > 6 || selectorCount < 1) throw bad('its tables');
  const order = Array.from({ length: tables }, (_, i) => i);
  const selectors = new Uint8Array(selectorCount);
  for (let i = 0; i < selectorCount; i++) {
    let j = 0;
    while (bits.read(1)) if (++j >= tables) throw bad('a selector');
    const [t] = order.splice(j, 1) as [number];
    order.unshift(t);
    selectors[i] = t;
  }
  const end = front.length + 1;
  const codes = Array.from({ length: tables }, () => readCodes(bits, end + 1));

  let size = 0;
  let run = 0;
  let weight = 1;
  for (let group = 0; ; group++) {
    const table = codes[selectors[group] as number];
    if (group >= selectorCount || !table) throw bad('too few selectors');
    for (let i = 0; i < 50; i++) {
      const s = symbolOf(bits, table);
      if (s <= 1) {
        run += weight << s;
        weight <<= 1;
        if (run > sorted.length) throw bad('a run');
        continue;
      }
      if (run) {
        const byte = front[0] as number;
        if (size + run > sorted.length) throw bad('a block that is too large');
        sorted.fill(byte, size, size + run);
        size += run;
        counts[byte] = (counts[byte] as number) + run;
        run = 0;
        weight = 1;
      }
      if (s === end) return size;
      if (size >= sorted.length) throw bad('a block that is too large');
      const byte = front[s - 1] as number;
      front.copyWithin(1, 0, s - 1);
      front[0] = byte;
      sorted[size++] = byte;
      counts[byte] = (counts[byte] as number) + 1;
    }
  }
}

/** The unpacked bytes, a block at a time. A chunk is only good until the next one is asked for. */
export function* bunzip2(input: Uint8Array): Generator<Uint8Array> {
  const bits = new Bits(input);
  let out = new Uint8Array(1 << 20);
  do {
    if (bits.read(24) !== 0x425a68) throw bad('not a bzip2 file');
    const level = bits.read(8) - 0x30;
    if (level < 1 || level > 9) throw bad('its level');
    const sorted = new Uint32Array(level * 100_000);
    let whole = 0;
    for (;;) {
      const mark = bits.read(24) * 0x1000000 + bits.read(24);
      const crc = bits.read32();
      if (mark === 0x177245385090) {
        if (crc !== whole) throw bad('a checksum');
        break;
      }
      if (mark !== 0x314159265359) throw bad('a block');
      if (bits.read(1)) throw bad('an old kind of block');
      const start = bits.read(24);
      const counts = new Uint32Array(256);
      const size = readSorted(bits, sorted, counts);
      if (start >= size) throw bad('where a block starts');

      // Undo the sort: the high 24 bits of each entry become where the next byte is.
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        const n = counts[i] as number;
        counts[i] = sum;
        sum += n;
      }
      for (let i = 0; i < size; i++) {
        const byte = (sorted[i] as number) & 255;
        const to = counts[byte] as number;
        counts[byte] = to + 1;
        sorted[to] = ((sorted[to] as number) | (i << 8)) >>> 0;
      }

      let at = (sorted[start] as number) >>> 8;
      let length = 0;
      let same = 0;
      let last = -1;
      let check = 0xffffffff;
      for (let i = 0; i < size; i++) {
        const entry = sorted[at] as number;
        const byte = entry & 255;
        at = entry >>> 8;
        // After four the same, the next byte says how many more follow.
        const times = same === 4 ? byte : 1;
        const value = same === 4 ? last : byte;
        if (length + times > out.length) {
          const larger = new Uint8Array(out.length * 2);
          larger.set(out);
          out = larger;
        }
        for (let k = 0; k < times; k++) {
          out[length++] = value;
          check = ((check << 8) ^ (CRC_TABLE[((check >>> 24) ^ value) & 255] as number)) >>> 0;
        }
        if (same === 4) {
          same = 0;
          last = -1;
        } else if (byte === last) same++;
        else {
          last = byte;
          same = 1;
        }
      }
      if (~check >>> 0 !== crc) throw bad('a checksum');
      whole = (((whole << 1) | (whole >>> 31)) ^ crc) >>> 0;
      yield out.subarray(0, length);
    }
  } while (bits.nextStream());
}
