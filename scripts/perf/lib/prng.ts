/**
 * Deterministic seeded PRNG (xoshiro128**) and fixture helpers for reproducible benchmarks.
 * Uses only RFC 5737 / RFC 1918 example ranges (`10.100.0.0/16`, `example.com`).
 */
export class SeededRng {
  #s0: number;
  #s1: number;
  #s2: number;
  #s3: number;

  constructor(seed: number) {
    let x = seed >>> 0;
    const nextSeed = (): number => {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.#s0 = nextSeed() || 1;
    this.#s1 = nextSeed() || 2;
    this.#s2 = nextSeed() || 3;
    this.#s3 = nextSeed() || 4;
  }

  /** Unsigned 32-bit integer in [0, 2^32 - 1]. */
  u32(): number {
    const result = Math.imul(rotl(Math.imul(this.#s1, 5), 7), 9) >>> 0;
    const t = (this.#s1 << 9) >>> 0;
    this.#s2 ^= this.#s0;
    this.#s3 ^= this.#s1;
    this.#s1 ^= this.#s2;
    this.#s0 ^= this.#s3;
    this.#s2 ^= t;
    this.#s3 = rotl(this.#s3, 11);
    return result;
  }

  /** Float in [0, 1). */
  next(): number {
    return this.u32() / 0x100000000;
  }

  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return min + (this.u32() % (max - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    return items[this.u32() % items.length] as T;
  }

  bytes(len: number): Uint8Array {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i += 4) {
      const v = this.u32();
      out[i] = v & 0xff;
      if (i + 1 < len) out[i + 1] = (v >>> 8) & 0xff;
      if (i + 2 < len) out[i + 2] = (v >>> 16) & 0xff;
      if (i + 3 < len) out[i + 3] = (v >>> 24) & 0xff;
    }
    return out;
  }

  hex(byteLen: number): string {
    const b = this.bytes(byteLen);
    let out = '';
    for (let i = 0; i < b.length; i++) {
      out += (b[i] as number).toString(16).padStart(2, '0');
    }
    return out;
  }

  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.u32() % (i + 1);
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  }
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}
