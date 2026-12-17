/**
 * Test only: builds small synthetic APKs (binary manifest, ZIP, APK Signature Scheme v2/v3) with throwaway keys,
 * independently of the code under test (Node's zlib for CRC and deflate, its own digests and DER). Never imported
 * by application code.
 */

import { webcrypto } from 'node:crypto';
import { deflateRawSync, crc32 as zlibCrc32 } from 'node:zlib';

export const subtle = webcrypto.subtle as unknown as SubtleCrypto;
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';

// --- little helpers -------------------------------------------------------------------------------------------

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
function le(bytes: number, value: number | bigint): Uint8Array {
  const out = new Uint8Array(bytes);
  const view = new DataView(out.buffer);
  if (bytes === 2) view.setUint16(0, Number(value), true);
  else if (bytes === 4) view.setUint32(0, Number(value) >>> 0, true);
  else view.setBigUint64(0, BigInt(value), true);
  return out;
}
const u16 = (v: number) => le(2, v);
const u32 = (v: number) => le(4, v);
const u64 = (v: number) => le(8, v);
const lp = (v: Uint8Array) => concat(u32(v.length), v);
const lpAll = (items: Uint8Array[]) => lp(concat(...items.map(lp)));
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)));
}

// --- binary manifest ------------------------------------------------------------------------------------------

export interface FixtureAttr {
  readonly ns: 'android' | null;
  readonly name: string;
  /** Resource id in the resource map; 0 for none. */
  readonly resId: number;
  readonly type: number;
  readonly data?: number;
  readonly raw?: string;
}

export interface ManifestSpec {
  readonly package: string;
  readonly versionCode: number;
  readonly versionName?: string;
  readonly minSdk?: number;
  readonly targetSdk?: number;
  readonly debuggable?: boolean;
  readonly testOnly?: boolean;
  /** Replaces the default manifest attributes after `package`. */
  readonly manifestAttrs?: readonly FixtureAttr[];
}

export const T = { string: 0x03, intDec: 0x10, bool: 0x12, reference: 0x01 } as const;
export const ID = {
  versionCode: 0x0101021b,
  versionName: 0x0101021c,
  minSdkVersion: 0x0101020c,
  targetSdkVersion: 0x01010270,
  debuggable: 0x0101000f,
  testOnly: 0x01010272,
} as const;

interface FixtureElement {
  readonly name: string;
  readonly attrs: readonly FixtureAttr[];
  readonly children?: readonly FixtureElement[];
}

export function buildManifest(spec: ManifestSpec): Uint8Array {
  const manifestAttrs: FixtureAttr[] = [
    { ns: null, name: 'package', resId: 0, type: T.string, raw: spec.package },
    ...(spec.manifestAttrs ?? [
      { ns: 'android', name: 'versionCode', resId: ID.versionCode, type: T.intDec, data: spec.versionCode },
      ...(spec.versionName
        ? [
            {
              ns: 'android',
              name: 'versionName',
              resId: ID.versionName,
              type: T.string,
              raw: spec.versionName,
            } as const,
          ]
        : []),
    ]),
  ];
  const sdkAttrs: FixtureAttr[] = [
    {
      ns: 'android',
      name: 'minSdkVersion',
      resId: ID.minSdkVersion,
      type: T.intDec,
      data: spec.minSdk ?? 29,
    },
    {
      ns: 'android',
      name: 'targetSdkVersion',
      resId: ID.targetSdkVersion,
      type: T.intDec,
      data: spec.targetSdk ?? 35,
    },
  ];
  const appAttrs: FixtureAttr[] = [];
  if (spec.debuggable !== undefined) {
    appAttrs.push({
      ns: 'android',
      name: 'debuggable',
      resId: ID.debuggable,
      type: T.bool,
      data: spec.debuggable ? -1 : 0,
    });
  }
  if (spec.testOnly !== undefined) {
    appAttrs.push({
      ns: 'android',
      name: 'testOnly',
      resId: ID.testOnly,
      type: T.bool,
      data: spec.testOnly ? -1 : 0,
    });
  }
  return encodeXml({
    name: 'manifest',
    attrs: manifestAttrs,
    children: [
      { name: 'uses-sdk', attrs: sdkAttrs },
      { name: 'application', attrs: appAttrs, children: [{ name: 'activity', attrs: [] }] },
    ],
  });
}

function encodeXml(root: FixtureElement): Uint8Array {
  // Attribute names with resource ids come first so the resource map lines up with the pool.
  const withId: { name: string; resId: number }[] = [];
  const others: string[] = [];
  const visit = (el: FixtureElement) => {
    for (const a of el.attrs) {
      if (a.resId && !withId.some((w) => w.name === a.name && w.resId === a.resId)) {
        withId.push({ name: a.name, resId: a.resId });
      }
    }
    for (const c of el.children ?? []) visit(c);
  };
  visit(root);
  const strings: string[] = withId.map((w) => w.name);
  const index = (s: string, resId = 0): number => {
    if (resId) return withId.findIndex((w) => w.name === s && w.resId === resId);
    let at = strings.indexOf(s, withId.length);
    if (at < 0) {
      others.push(s);
      strings.push(s);
      at = strings.length - 1;
    }
    return at;
  };
  const NONE = 0xffffffff;
  const chunks: Uint8Array[] = [];
  const nsIndex = () => index(ANDROID_NS);
  const prefix = index('android');
  chunks.push(concat(u16(0x0100), u16(16), u32(24), u32(1), u32(NONE), u32(prefix), u32(nsIndex())));
  const emit = (el: FixtureElement) => {
    const attrs = el.attrs.map((a) => {
      const ns = a.ns === 'android' ? nsIndex() : NONE;
      const name = index(a.name, a.resId);
      const raw = a.raw !== undefined ? index(a.raw) : NONE;
      const data = a.type === T.string ? raw : (a.data ?? 0);
      return concat(u32(ns), u32(name), u32(raw), u16(8), new Uint8Array([0, a.type]), u32(data));
    });
    const ext = concat(
      u32(NONE),
      u32(index(el.name)),
      u16(20),
      u16(20),
      u16(attrs.length),
      u16(0),
      u16(0),
      u16(0),
    );
    const body = concat(ext, ...attrs);
    chunks.push(concat(u16(0x0102), u16(16), u32(16 + body.length), u32(1), u32(NONE), body));
    for (const c of el.children ?? []) emit(c);
    chunks.push(concat(u16(0x0103), u16(16), u32(24), u32(1), u32(NONE), u32(NONE), u32(index(el.name))));
  };
  emit(root);
  chunks.push(concat(u16(0x0101), u16(16), u32(24), u32(1), u32(NONE), u32(prefix), u32(nsIndex())));

  const encoded = strings.map((s) => {
    const chars = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i += 1) new DataView(chars.buffer).setUint16(i * 2, s.charCodeAt(i), true);
    return concat(u16(s.length), chars, u16(0));
  });
  const offsets: number[] = [];
  let at = 0;
  for (const e of encoded) {
    offsets.push(at);
    at += e.length;
  }
  let data = concat(...encoded);
  if (data.length % 4) data = concat(data, new Uint8Array(4 - (data.length % 4)));
  const stringsStart = 28 + offsets.length * 4;
  const pool = concat(
    u16(0x0001),
    u16(28),
    u32(stringsStart + data.length),
    u32(strings.length),
    u32(0),
    u32(0),
    u32(stringsStart),
    u32(0),
    ...offsets.map(u32),
    data,
  );
  const map = concat(u16(0x0180), u16(8), u32(8 + withId.length * 4), ...withId.map((w) => u32(w.resId)));
  const body = concat(pool, map, ...chunks);
  return concat(u16(0x0003), u16(8), u32(8 + body.length), body);
}

// --- ZIP ------------------------------------------------------------------------------------------------------

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly deflate?: boolean;
  /** Lie about the uncompressed size (decompression bomb tests). */
  readonly declaredSize?: number;
}

export function buildZip(entries: readonly ZipEntry[], comment = new Uint8Array()): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const body = entry.deflate ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const crc = zlibCrc32(entry.data) >>> 0;
    const size = entry.declaredSize ?? entry.data.length;
    const common = concat(
      u16(20),
      u16(0),
      u16(method),
      u16(0),
      u16(0),
      u32(crc),
      u32(body.length),
      u32(size),
    );
    const local = concat(u32(0x04034b50), common, u16(name.length), u16(0), name, body);
    centrals.push(
      concat(
        u32(0x02014b50),
        u16(20),
        common,
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ),
    );
    locals.push(local);
    offset += local.length;
  }
  const cd = concat(...centrals);
  const eocd = concat(
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(cd.length),
    u32(offset),
    u16(comment.length),
    comment,
  );
  return concat(...locals, cd, eocd);
}

// --- keys, certificates, signing ------------------------------------------------------------------------------

function der(tag: number, ...content: Uint8Array[]): Uint8Array {
  const body = concat(...content);
  const n = body.length;
  const length =
    n < 0x80
      ? new Uint8Array([n])
      : n < 0x100
        ? new Uint8Array([0x81, n])
        : new Uint8Array([0x82, n >> 8, n & 0xff]);
  return concat(new Uint8Array([tag]), length, body);
}

let serial = 1;
function certificate(spki: Uint8Array, label: string): Uint8Array {
  const name = der(
    0x30,
    der(
      0x31,
      der(0x30, der(0x06, new Uint8Array([0x55, 0x04, 0x03])), der(0x0c, new TextEncoder().encode(label))),
    ),
  );
  const time = der(0x17, new TextEncoder().encode('260101000000Z'));
  const algorithm = der(0x30, der(0x06, new Uint8Array([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, new Uint8Array([2]))),
    der(0x02, new Uint8Array([serial++])),
    algorithm,
    name,
    der(0x30, time, time),
    name,
    spki,
  );
  return der(0x30, tbs, algorithm, der(0x03, new Uint8Array(65)));
}

export interface FixtureSigner {
  readonly kind: 'ec' | 'rsa';
  readonly privateKey: CryptoKey;
  readonly spki: Uint8Array;
  readonly cert: Uint8Array;
  readonly certSha256: string;
}

export async function makeSigner(kind: 'ec' | 'rsa' = 'ec', label = 'fixture'): Promise<FixtureSigner> {
  const pair = (
    kind === 'ec'
      ? await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      : await subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify'],
        )
  ) as CryptoKeyPair;
  const spki = new Uint8Array(await subtle.exportKey('spki', pair.publicKey));
  const cert = certificate(spki, label);
  return { kind, privateKey: pair.privateKey, spki, cert, certSha256: await sha256Hex(cert) };
}

function derInteger(raw: Uint8Array): Uint8Array {
  let v = raw;
  while (v.length > 1 && v[0] === 0) v = v.subarray(1);
  if ((v[0] ?? 0) & 0x80) v = concat(new Uint8Array([0]), v);
  return der(0x02, v);
}

async function sign(
  signer: FixtureSigner,
  data: Uint8Array,
): Promise<{ algorithm: number; signature: Uint8Array }> {
  if (signer.kind === 'ec') {
    const raw = new Uint8Array(
      await subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        signer.privateKey,
        data as Uint8Array<ArrayBuffer>,
      ),
    );
    return {
      algorithm: 0x0201,
      signature: der(0x30, derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32))),
    };
  }
  const sig = new Uint8Array(
    await subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signer.privateKey, data as Uint8Array<ArrayBuffer>),
  );
  return { algorithm: 0x0103, signature: sig };
}

async function chunked(sections: Uint8Array[]): Promise<Uint8Array> {
  const digests: Uint8Array[] = [];
  for (const s of sections) {
    for (let o = 0; o < s.length; o += 1 << 20) {
      const chunk = s.subarray(o, Math.min(o + (1 << 20), s.length));
      digests.push(
        new Uint8Array(
          await subtle.digest(
            'SHA-256',
            concat(new Uint8Array([0xa5]), u32(chunk.length), chunk) as Uint8Array<ArrayBuffer>,
          ),
        ),
      );
    }
  }
  const top = concat(new Uint8Array([0x5a]), u32(digests.length), ...digests);
  return new Uint8Array(await subtle.digest('SHA-256', top as Uint8Array<ArrayBuffer>));
}

export interface SignOptions {
  readonly v2?: readonly FixtureSigner[];
  readonly v3?: readonly FixtureSigner[];
  readonly v3Attrs?: readonly { id: number; value: Uint8Array }[];
  readonly v2Attrs?: readonly { id: number; value: Uint8Array }[];
  readonly v31?: boolean;
  /** Use another key's public key in the signer record (certificate mismatch). */
  readonly publicKeyOf?: FixtureSigner;
  readonly v3Sdk?: { min: number; max: number };
  /** Flip the last bit of each signature. */
  readonly corruptSignature?: boolean;
}

export const IDS = {
  v2: 0x7109871a,
  v3: 0xf05368c0,
  v31: 0x1b93ad61,
  rotation: 0x3ba06f8c,
  stripping: 0xbeeff00d,
};

export async function signZip(zip: Uint8Array, options: SignOptions): Promise<Uint8Array> {
  const eocdAt = zip.length - 22;
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const cdOffset = view.getUint32(eocdAt + 16, true);
  const contents = zip.subarray(0, cdOffset);
  const cd = zip.subarray(cdOffset, eocdAt);
  const eocd = zip.slice(eocdAt);
  const digest = await chunked([contents, cd, eocd]);

  const signerRecord = async (
    signer: FixtureSigner,
    v3: boolean,
    attrs: readonly { id: number; value: Uint8Array }[],
  ) => {
    const sdk = options.v3Sdk ?? { min: 24, max: 0x7fffffff };
    const algorithm = signer.kind === 'ec' ? 0x0201 : 0x0103;
    const signedData = concat(
      lpAll([concat(u32(algorithm), lp(digest))]),
      lpAll([signer.cert]),
      ...(v3 ? [u32(sdk.min), u32(sdk.max)] : []),
      lpAll(attrs.map((a) => concat(u32(a.id), a.value))),
    );
    const sig = await sign(signer, signedData);
    const last = sig.signature.length - 1;
    if (options.corruptSignature) sig.signature[last] = (sig.signature[last] ?? 0) ^ 1;
    return concat(
      lp(signedData),
      ...(v3 ? [u32(sdk.min), u32(sdk.max)] : []),
      lpAll([concat(u32(sig.algorithm), lp(sig.signature))]),
      lp((options.publicKeyOf ?? signer).spki),
    );
  };

  const pairs: Uint8Array[] = [];
  const pair = (id: number, value: Uint8Array) => pairs.push(concat(u64(value.length + 4), u32(id), value));
  if (options.v2?.length) {
    const records = await Promise.all(options.v2.map((s) => signerRecord(s, false, options.v2Attrs ?? [])));
    pair(IDS.v2, lpAll(records));
  }
  if (options.v3?.length) {
    const records = await Promise.all(options.v3.map((s) => signerRecord(s, true, options.v3Attrs ?? [])));
    pair(IDS.v3, lpAll(records));
  }
  if (options.v31 && options.v3?.[0]) pair(IDS.v31, lpAll([await signerRecord(options.v3[0], true, [])]));
  const body = concat(...pairs);
  const size = body.length + 8 + 16;
  const block = concat(u64(size), body, u64(size), new TextEncoder().encode('APK Sig Block 42'));
  new DataView(eocd.buffer).setUint32(16, cdOffset + block.length, true);
  return concat(contents, block, cd, eocd);
}

export interface ApkSpec extends ManifestSpec {
  readonly signer: FixtureSigner;
  readonly schemes?: readonly ('v2' | 'v3')[];
  readonly extra?: readonly ZipEntry[];
  readonly manifestBytes?: Uint8Array;
  readonly manifestEntry?: Partial<ZipEntry>;
}

export async function buildApk(spec: ApkSpec): Promise<Uint8Array> {
  const manifest = spec.manifestBytes ?? buildManifest(spec);
  const zip = buildZip([
    { name: 'AndroidManifest.xml', data: manifest, deflate: true, ...spec.manifestEntry },
    { name: 'classes.dex', data: new TextEncoder().encode('dex\n035\0 synthetic'), deflate: false },
    ...(spec.extra ?? []),
  ]);
  const schemes = spec.schemes ?? ['v2', 'v3'];
  return signZip(zip, {
    v2: schemes.includes('v2') ? [spec.signer] : [],
    v3: schemes.includes('v3') ? [spec.signer] : [],
  });
}
