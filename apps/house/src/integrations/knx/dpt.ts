// KNX Datapoint Type (DPT) normalization, encoding, and decoding (KNX Standard 03_07_02).
// Pure functions with no I/O so both tests and runtime share exact wire conversions.

export type KnxHvacMode = 'auto' | 'comfort' | 'standby' | 'eco' | 'frost_protection';
export type KnxHvacControlMode = 'auto' | 'heat' | 'cool' | 'off' | 'fan_only' | 'dry';

export interface KnxDimmingControl {
  /** 0 = decrease / darker, 1 = increase / brighter (or 0 = up, 1 = down for 3.008). */
  control: 0 | 1;
  /** 0 = break / stop, 1..7 = step intervals (1/1 down to 1/64). */
  stepCode: number;
}

export interface KnxSceneControl {
  /** Zero-based scene number (0..63, displayed 1..64 in ETS). */
  scene: number;
  learn: boolean;
}

export interface KnxRgbwValue {
  r?: number;
  g?: number;
  b?: number;
  w?: number;
}

export type DptValue =
  | boolean
  | number
  | string
  | KnxDimmingControl
  | KnxSceneControl
  | [number, number, number]
  | KnxRgbwValue;

export interface EncodedDpt {
  /** Low 6 bits packed into APCI byte 1 for short (<= 6-bit) DPTs; 0 for byte-aligned DPTs. */
  shortData: number;
  /** Extra payload bytes after APCI for >= 1-byte DPTs; empty for short DPTs. */
  payload: Uint8Array;
}

const HVAC_MODE_FROM_CODE: Readonly<Record<number, KnxHvacMode>> = {
  0: 'auto',
  1: 'comfort',
  2: 'standby',
  3: 'eco',
  4: 'frost_protection',
};

const HVAC_MODE_TO_CODE: Readonly<Record<string, number>> = {
  auto: 0,
  comfort: 1,
  heat: 1,
  standby: 2,
  eco: 3,
  night: 3,
  economy: 3,
  frost_protection: 4,
  building_protection: 4,
  off: 4,
};

const HVAC_CONTROL_FROM_CODE: Readonly<Record<number, KnxHvacControlMode>> = {
  0: 'auto',
  1: 'heat',
  3: 'cool',
  6: 'off',
  9: 'fan_only',
  14: 'dry',
};

const HVAC_CONTROL_TO_CODE: Readonly<Record<string, number>> = {
  auto: 0,
  heat: 1,
  cool: 3,
  off: 6,
  fan_only: 9,
  dry: 14,
};

/**
 * Normalizes an ETS or user DPT string (`DPST-1-1`, `DPT-5`, `9.001`, `DPT 14.056`, `13-10`) into
 * canonical form (`1.001`, `5`, `9.001`, `14.056`, `13.010`), or null if unrecognised.
 * When ETS lists multiple DPTs separated by spaces or commas, the first valid one is returned.
 */
export function normalizeDpt(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (/^\d{1,3}$/.test(trimmed)) {
    const main = Number.parseInt(trimmed, 10);
    return main >= 1 && main <= 999 ? String(main) : null;
  }
  const parts = trimmed.split(/[\s,;]+/).filter(Boolean);
  for (const token of parts) {
    // DPST-<main>-<sub>
    const dpst = /^DPST-(\d+)-(\d+)$/i.exec(token);
    if (dpst) {
      const main = Number.parseInt(dpst[1] as string, 10);
      const sub = Number.parseInt(dpst[2] as string, 10);
      if (main >= 1 && main <= 999 && sub >= 0 && sub <= 999) {
        return `${main}.${String(sub).padStart(3, '0')}`;
      }
    }
    // DPT-<main>
    const dptOnly = /^DPT-(\d+)$/i.exec(token);
    if (dptOnly) {
      const main = Number.parseInt(dptOnly[1] as string, 10);
      if (main >= 1 && main <= 999) return String(main);
    }
    // <main>.<sub> or <main>-<sub>, optionally prefixed with DPT
    const dotted = /^(?:DPT)?(\d+)[.-](\d+)$/i.exec(token);
    if (dotted) {
      const main = Number.parseInt(dotted[1] as string, 10);
      const sub = Number.parseInt(dotted[2] as string, 10);
      if (main >= 1 && main <= 999 && sub >= 0 && sub <= 999) {
        return `${main}.${String(sub).padStart(3, '0')}`;
      }
    }
    // Plain main number with DPT prefix (`DPT1`, `DPT9`)
    const prefixedMain = /^DPT(\d+)$/i.exec(token);
    if (prefixedMain) {
      const main = Number.parseInt(prefixedMain[1] as string, 10);
      if (main >= 1 && main <= 999) return String(main);
    }
  }
  return null;
}

/** Returns the numeric main DPT family (e.g. `9` for `'9.001'` or `'9'`), or null if invalid. */
export function dptMainType(dpt: string | null | undefined): number | null {
  const norm = normalizeDpt(dpt);
  if (!norm) return null;
  const dot = norm.indexOf('.');
  const main = Number.parseInt(dot >= 0 ? norm.slice(0, dot) : norm, 10);
  return Number.isSafeInteger(main) ? main : null;
}

/** True when the DPT fits in the 6-bit short APDU field (main types 1, 2, and 3). */
export function isShortApduDpt(dpt: string): boolean {
  const main = dptMainType(dpt);
  return main === 1 || main === 2 || main === 3;
}

/**
 * Encodes a floating-point value into KNX 2-byte float16 (DPT 9.xxx):
 * `(0.01 * M) * 2^E`, with 12-bit two's-complement mantissa and 4-bit unsigned exponent.
 * Clamps below `0x7FFF` (the KNX invalid-value sentinel).
 */
export function encodeDpt9(value: number): Uint8Array {
  if (!Number.isFinite(value)) {
    throw new RangeError('DPT 9 requires a finite number');
  }
  // Max valid positive DPT 9 is M=2046, E=15 (670433.28) because M=2047, E=15 is 0x7FFF (invalid sentinel).
  const clamped = Math.min(670433.28, Math.max(-671088.64, value));
  let m = clamped * 100;
  let e = 0;
  while ((m < -2048 || m > 2047) && e < 15) {
    m /= 2;
    e++;
  }
  let mantissa = Math.round(m);
  if (mantissa > 2047 && e < 15) {
    mantissa = Math.round(mantissa / 2);
    e++;
  }
  if (mantissa < -2048) mantissa = -2048;
  if (mantissa > 2047) mantissa = 2047;
  if (e === 15 && mantissa === 2047) mantissa = 2046;

  const sign = mantissa < 0 ? 1 : 0;
  const mBits = mantissa < 0 ? (mantissa + 2048) & 0x07ff : mantissa & 0x07ff;
  const raw = (sign << 15) | ((e & 0x0f) << 11) | mBits;
  return new Uint8Array([(raw >> 8) & 0xff, raw & 0xff]);
}

/** Decodes KNX 2-byte float16 (DPT 9.xxx); returns null for truncated data or the 0x7FFF invalid sentinel. */
export function decodeDpt9(bytes: Uint8Array): number | null {
  if (bytes.length < 2) return null;
  const raw = ((bytes[0] as number) << 8) | (bytes[1] as number);
  if (raw === 0x7fff) return null;
  const sign = (raw >> 15) & 1;
  const exp = (raw >> 11) & 0x0f;
  const mUnsigned = raw & 0x07ff;
  const mantissa = sign === 1 ? mUnsigned - 2048 : mUnsigned;
  const val = 0.01 * mantissa * 2 ** exp;
  return Math.round(val * 100) / 100;
}

/** Encodes a JavaScript value according to a KNX DPT string into short APCI bits or payload bytes. */
export function encodeDpt(dpt: string, value: unknown): EncodedDpt {
  const norm = normalizeDpt(dpt);
  if (!norm) throw new Error(`Unsupported KNX DPT: ${dpt}`);
  const main = dptMainType(norm);

  if (main === 1) {
    const bit = value === true || value === 1 || value === '1' || value === 'on' ? 1 : 0;
    return { shortData: bit, payload: new Uint8Array(0) };
  }

  if (main === 3) {
    const dim =
      typeof value === 'object' && value !== null
        ? (value as Partial<KnxDimmingControl>)
        : { control: 0 as const, stepCode: 0 };
    const control = dim.control ? 1 : 0;
    const step = Math.min(7, Math.max(0, Math.round(dim.stepCode ?? 0)));
    return { shortData: (control << 3) | (step & 0x07), payload: new Uint8Array(0) };
  }

  if (main === 5) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    let byte: number;
    if (norm === '5.001') {
      const pct = Math.min(100, Math.max(0, num));
      byte = Math.round((pct / 100) * 255);
    } else if (norm === '5.003') {
      const deg = Math.min(360, Math.max(0, num));
      byte = Math.round((deg / 360) * 255);
    } else {
      byte = Math.min(255, Math.max(0, Math.round(num)));
    }
    return { shortData: 0, payload: new Uint8Array([byte & 0xff]) };
  }

  if (main === 6) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    const i8 = Math.min(127, Math.max(-128, Math.round(num)));
    return { shortData: 0, payload: new Uint8Array([i8 & 0xff]) };
  }

  if (main === 7) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    const u16 = Math.min(65535, Math.max(0, Math.round(num)));
    return { shortData: 0, payload: new Uint8Array([(u16 >> 8) & 0xff, u16 & 0xff]) };
  }

  if (main === 9) {
    const num = Number(value);
    return { shortData: 0, payload: encodeDpt9(num) };
  }

  if (main === 12) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    const u32 = Math.min(0xffffffff, Math.max(0, Math.round(num))) >>> 0;
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, u32, false);
    return { shortData: 0, payload: out };
  }

  if (main === 13) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    const i32 = Math.min(2147483647, Math.max(-2147483648, Math.round(num))) | 0;
    const out = new Uint8Array(4);
    new DataView(out.buffer).setInt32(0, i32, false);
    return { shortData: 0, payload: out };
  }

  if (main === 14) {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new RangeError(`DPT ${norm} requires a finite number`);
    const out = new Uint8Array(4);
    new DataView(out.buffer).setFloat32(0, num, false);
    return { shortData: 0, payload: out };
  }

  if (main === 17) {
    const num = Math.min(63, Math.max(0, Math.round(Number(value))));
    return { shortData: 0, payload: new Uint8Array([num & 0x3f]) };
  }

  if (main === 18) {
    const sceneObj =
      typeof value === 'object' && value !== null
        ? (value as Partial<KnxSceneControl>)
        : { scene: Number(value), learn: false };
    const scene = Math.min(63, Math.max(0, Math.round(sceneObj.scene ?? 0)));
    const learn = sceneObj.learn ? 0x80 : 0x00;
    return { shortData: 0, payload: new Uint8Array([learn | (scene & 0x3f)]) };
  }

  if (norm === '20.102') {
    if (typeof value === 'number' && value in HVAC_MODE_FROM_CODE) {
      return { shortData: 0, payload: new Uint8Array([value]) };
    }
    const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
    const code = HVAC_MODE_TO_CODE[key];
    if (code === undefined) throw new RangeError(`Unsupported HVAC mode for DPT 20.102: ${String(value)}`);
    return { shortData: 0, payload: new Uint8Array([code]) };
  }

  if (norm === '20.105') {
    if (typeof value === 'number' && value in HVAC_CONTROL_FROM_CODE) {
      return { shortData: 0, payload: new Uint8Array([value]) };
    }
    const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
    const code = HVAC_CONTROL_TO_CODE[key];
    if (code === undefined) {
      throw new RangeError(`Unsupported HVAC control mode for DPT 20.105: ${String(value)}`);
    }
    return { shortData: 0, payload: new Uint8Array([code]) };
  }

  if (norm === '232.600') {
    if (!Array.isArray(value) || value.length !== 3) {
      throw new RangeError('DPT 232.600 requires an [r, g, b] tuple');
    }
    const [r, g, b] = value.map((c) => Math.min(255, Math.max(0, Math.round(Number(c)))));
    return { shortData: 0, payload: new Uint8Array([r ?? 0, g ?? 0, b ?? 0]) };
  }

  if (norm === '251.600') {
    const clampByte = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
    if (Array.isArray(value) && value.length === 4) {
      const [r, g, b, w] = value.map((c) => clampByte(Number(c)));
      return { shortData: 0, payload: new Uint8Array([r ?? 0, g ?? 0, b ?? 0, w ?? 0, 0, 0x0f]) };
    }
    if (typeof value === 'object' && value !== null) {
      const v = value as KnxRgbwValue;
      let mask = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let w = 0;
      if (v.r !== undefined) {
        mask |= 0x08;
        r = clampByte(v.r);
      }
      if (v.g !== undefined) {
        mask |= 0x04;
        g = clampByte(v.g);
      }
      if (v.b !== undefined) {
        mask |= 0x02;
        b = clampByte(v.b);
      }
      if (v.w !== undefined) {
        mask |= 0x01;
        w = clampByte(v.w);
      }
      return { shortData: 0, payload: new Uint8Array([r, g, b, w, 0, mask]) };
    }
    throw new RangeError('DPT 251.600 requires an [r, g, b, w] tuple or { r, g, b, w } object');
  }

  throw new Error(`Unsupported KNX DPT: ${norm}`);
}

/**
 * Decodes raw cEMI APDU short bits / payload bytes according to a KNX DPT string.
 * Never throws on malformed or truncated frames; returns null instead.
 */
export function decodeDpt(dpt: string, shortData: number, payload: Uint8Array): DptValue | null {
  const norm = normalizeDpt(dpt);
  if (!norm) return null;
  const main = dptMainType(norm);

  if (main === 1) {
    return (shortData & 0x01) === 1;
  }

  if (main === 3) {
    const control = ((shortData >> 3) & 0x01) as 0 | 1;
    const stepCode = shortData & 0x07;
    return { control, stepCode };
  }

  if (main === 5) {
    if (payload.length < 1) return null;
    const raw = payload[0] as number;
    if (norm === '5.001') return Math.round((raw / 255) * 100);
    if (norm === '5.003') return Math.round((raw / 255) * 360);
    return raw;
  }

  if (main === 6) {
    if (payload.length < 1) return null;
    const raw = payload[0] as number;
    return raw >= 128 ? raw - 256 : raw;
  }

  if (main === 7) {
    if (payload.length < 2) return null;
    return ((payload[0] as number) << 8) | (payload[1] as number);
  }

  if (main === 9) {
    return decodeDpt9(payload);
  }

  if (main === 12) {
    if (payload.length < 4) return null;
    return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, false);
  }

  if (main === 13) {
    if (payload.length < 4) return null;
    return new DataView(payload.buffer, payload.byteOffset, 4).getInt32(0, false);
  }

  if (main === 14) {
    if (payload.length < 4) return null;
    const val = new DataView(payload.buffer, payload.byteOffset, 4).getFloat32(0, false);
    if (!Number.isFinite(val)) return null;
    return Math.round(val * 1000) / 1000;
  }

  if (main === 17) {
    if (payload.length < 1) return null;
    return (payload[0] as number) & 0x3f;
  }

  if (main === 18) {
    if (payload.length < 1) return null;
    const raw = payload[0] as number;
    return { scene: raw & 0x3f, learn: (raw & 0x80) !== 0 };
  }

  if (norm === '20.102') {
    if (payload.length < 1) return null;
    return HVAC_MODE_FROM_CODE[payload[0] as number] ?? null;
  }

  if (norm === '20.105') {
    if (payload.length < 1) return null;
    return HVAC_CONTROL_FROM_CODE[payload[0] as number] ?? null;
  }

  if (norm === '232.600') {
    if (payload.length < 3) return null;
    return [payload[0] as number, payload[1] as number, payload[2] as number];
  }

  if (norm === '251.600') {
    if (payload.length < 6) return null;
    const mask = (payload[5] as number) & 0x0f;
    if (mask === 0) return null;
    const out: KnxRgbwValue = {};
    if (mask & 0x08) out.r = payload[0] as number;
    if (mask & 0x04) out.g = payload[1] as number;
    if (mask & 0x02) out.b = payload[2] as number;
    if (mask & 0x01) out.w = payload[3] as number;
    return out;
  }

  return null;
}

/** True when a normalized DPT is one this integration knows how to encode/decode. */
export function isSupportedDpt(dpt: string | null | undefined): boolean {
  const norm = normalizeDpt(dpt);
  if (!norm) return false;
  const main = dptMainType(norm);
  if (main === 20) return norm === '20.102' || norm === '20.105';
  if (main === 232) return norm === '232.600';
  if (main === 251) return norm === '251.600';
  return (
    main === 1 ||
    main === 3 ||
    main === 5 ||
    main === 6 ||
    main === 7 ||
    main === 9 ||
    main === 12 ||
    main === 13 ||
    main === 14 ||
    main === 17 ||
    main === 18
  );
}
