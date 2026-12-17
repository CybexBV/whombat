/**
 * Reads the few facts the checks need from a compiled (binary XML) AndroidManifest.xml: the package, version,
 * SDK levels, and whether the APK is a split, debuggable or test-only. Android reads some attributes by name and
 * others by resource id, so each attribute must agree on both or the manifest counts as ambiguous. Values that
 * would need resource resolution are refused instead of guessed.
 */

import { slice, u16, u32 } from './bytes';
import { fail } from './errors';

const RES_STRING_POOL = 0x0001;
const RES_XML = 0x0003;
const RES_XML_START_NAMESPACE = 0x0100;
const RES_XML_END_NAMESPACE = 0x0101;
const RES_XML_START_ELEMENT = 0x0102;
const RES_XML_END_ELEMENT = 0x0103;
const RES_XML_CDATA = 0x0104;
const RES_XML_RESOURCE_MAP = 0x0180;
const NO_INDEX = 0xffffffff;
const UTF8_FLAG = 0x100;
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';

const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;

const MAX_STRINGS = 65_536;
const MAX_STRING_BYTES = 64 * 1024;
const MAX_DEPTH = 64;
const MAX_ELEMENTS = 100_000;

/** Attributes the checks read. `strict` ids are long-standing public ids; the rest match by name or id. */
const ATTRS = {
  versionCode: { id: 0x0101021b, strict: true },
  versionName: { id: 0x0101021c, strict: true },
  minSdkVersion: { id: 0x0101020c, strict: true },
  targetSdkVersion: { id: 0x01010270, strict: true },
  debuggable: { id: 0x0101000f, strict: true },
  testOnly: { id: 0x01010272, strict: true },
  versionCodeMajor: { id: 0x01010576, strict: false },
  isFeatureSplit: { id: 0x0101055b, strict: false },
  isSplitRequired: { id: 0x01010591, strict: false },
  requiredSplitTypes: { id: 0, strict: false },
  splitTypes: { id: 0, strict: false },
  configForSplit: { id: 0, strict: false },
} as const;
type AttrName = keyof typeof ATTRS;

export interface ManifestFacts {
  readonly packageName: string;
  /** Android's long version code: versionCodeMajor << 32 | versionCode. */
  readonly versionCode: number;
  /** Display only; null when absent or not a plain short version string. */
  readonly versionName: string | null;
  readonly minSdk: number;
  readonly targetSdk: number | null;
  /** Any split marker: a split APK, a feature split, or a base that requires splits. */
  readonly split: boolean;
  readonly debuggable: boolean;
  readonly testOnly: boolean;
}

/** Android's own package name rule (PackageParser.validateName with a required dot). */
export const PACKAGE_NAME = /^(?=.{3,255}$)[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/;

class StringPool {
  readonly #bytes: Uint8Array;
  readonly #offsets: number[];
  readonly #stringsStart: number;
  readonly #utf8: boolean;
  readonly #cache = new Map<number, string>();

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    const headerSize = u16(bytes, 2, 'apk_manifest_invalid');
    const count = u32(bytes, 8, 'apk_manifest_invalid');
    const flags = u32(bytes, 16, 'apk_manifest_invalid');
    this.#stringsStart = u32(bytes, 20, 'apk_manifest_invalid');
    if (count > MAX_STRINGS || headerSize < 28) fail('apk_manifest_invalid');
    this.#utf8 = (flags & UTF8_FLAG) !== 0;
    this.#offsets = [];
    for (let i = 0; i < count; i += 1)
      this.#offsets.push(u32(bytes, headerSize + i * 4, 'apk_manifest_invalid'));
  }

  get size(): number {
    return this.#offsets.length;
  }

  get(index: number): string {
    const cached = this.#cache.get(index);
    if (cached !== undefined) return cached;
    const relative = this.#offsets[index];
    if (relative === undefined) fail('apk_manifest_invalid');
    const start = this.#stringsStart + relative;
    const value = this.#utf8 ? this.#readUtf8(start) : this.#readUtf16(start);
    this.#cache.set(index, value);
    return value;
  }

  #length8(offset: number): { length: number; next: number } {
    const first = this.#bytes[offset];
    if (first === undefined) fail('apk_manifest_invalid');
    if (first & 0x80) {
      const second = this.#bytes[offset + 1];
      if (second === undefined) fail('apk_manifest_invalid');
      return { length: ((first & 0x7f) << 8) | second, next: offset + 2 };
    }
    return { length: first, next: offset + 1 };
  }

  #readUtf8(offset: number): string {
    const chars = this.#length8(offset);
    const bytes = this.#length8(chars.next);
    if (bytes.length > MAX_STRING_BYTES) fail('apk_manifest_invalid');
    const raw = slice(this.#bytes, bytes.next, bytes.next + bytes.length, 'apk_manifest_invalid');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      return fail('apk_manifest_invalid');
    }
  }

  #readUtf16(offset: number): string {
    let length = u16(this.#bytes, offset, 'apk_manifest_invalid');
    let start = offset + 2;
    if (length & 0x8000) {
      length = ((length & 0x7fff) << 16) | u16(this.#bytes, start, 'apk_manifest_invalid');
      start += 2;
    }
    if (length * 2 > MAX_STRING_BYTES) fail('apk_manifest_invalid');
    const raw = slice(this.#bytes, start, start + length * 2, 'apk_manifest_invalid');
    try {
      return new TextDecoder('utf-16le', { fatal: true }).decode(raw);
    } catch {
      return fail('apk_manifest_invalid');
    }
  }
}

interface Attribute {
  readonly ns: string | null;
  readonly name: string;
  readonly resId: number;
  readonly raw: string | null;
  readonly type: number;
  readonly data: number;
}

function matchAttr(attr: Attribute, key: AttrName): boolean {
  const spec = ATTRS[key];
  const byName = attr.ns === ANDROID_NS && attr.name === key;
  const byId = spec.id !== 0 && attr.resId === spec.id;
  if (!byName && !byId) return false;
  if (spec.strict && byName !== byId && !(byName && attr.resId === 0)) fail('apk_manifest_ambiguous');
  return true;
}

function intValue(attr: Attribute): number {
  if (attr.type !== TYPE_INT_DEC && attr.type !== TYPE_INT_HEX) fail('apk_manifest_unsupported');
  return attr.data | 0;
}

function boolValue(attr: Attribute): boolean {
  if (attr.type !== TYPE_INT_BOOLEAN) fail('apk_manifest_unsupported');
  return attr.data !== 0;
}

function stringValue(attr: Attribute): string {
  if (attr.type !== TYPE_STRING || attr.raw === null) fail('apk_manifest_unsupported');
  return attr.raw;
}

/** Collects the matching attribute of each wanted name; a second match is ambiguous. */
function pick(attrs: readonly Attribute[], keys: readonly AttrName[]): Partial<Record<AttrName, Attribute>> {
  const found: Partial<Record<AttrName, Attribute>> = {};
  for (const attr of attrs) {
    for (const key of keys) {
      if (!matchAttr(attr, key)) continue;
      if (found[key]) fail('apk_manifest_ambiguous');
      found[key] = attr;
    }
  }
  return found;
}

export function parseManifest(bytes: Uint8Array): ManifestFacts {
  if (u16(bytes, 0, 'apk_manifest_invalid') !== RES_XML) fail('apk_manifest_invalid');
  const headerSize = u16(bytes, 2, 'apk_manifest_invalid');
  const total = u32(bytes, 4, 'apk_manifest_invalid');
  if (total !== bytes.length || headerSize < 8) fail('apk_manifest_invalid');

  let pool: StringPool | null = null;
  let resourceIds: number[] = [];
  const str = (index: number): string | null => {
    if (index === NO_INDEX) return null;
    if (!pool) fail('apk_manifest_invalid');
    return pool.get(index);
  };

  let depth = 0;
  let elements = 0;
  let manifestAttrs: Attribute[] | null = null;
  let usesSdk: Attribute[] | null = null;
  let application: Attribute[] | null = null;
  let inManifest = false;

  let offset = headerSize;
  while (offset < bytes.length) {
    const type = u16(bytes, offset, 'apk_manifest_invalid');
    const chunkHeader = u16(bytes, offset + 2, 'apk_manifest_invalid');
    const size = u32(bytes, offset + 4, 'apk_manifest_invalid');
    if (size < 8 || chunkHeader < 8 || chunkHeader > size) fail('apk_manifest_invalid');
    const chunk = slice(bytes, offset, offset + size, 'apk_manifest_invalid');
    switch (type) {
      case RES_STRING_POOL:
        if (pool) fail('apk_manifest_invalid');
        pool = new StringPool(chunk);
        break;
      case RES_XML_RESOURCE_MAP: {
        const ids: number[] = [];
        for (let at = chunkHeader; at + 4 <= size; at += 4) ids.push(u32(chunk, at, 'apk_manifest_invalid'));
        resourceIds = ids;
        break;
      }
      case RES_XML_START_NAMESPACE:
      case RES_XML_END_NAMESPACE:
      case RES_XML_CDATA:
        break;
      case RES_XML_START_ELEMENT: {
        elements += 1;
        depth += 1;
        if (depth > MAX_DEPTH || elements > MAX_ELEMENTS) fail('apk_manifest_invalid');
        const ext = chunkHeader;
        const ns = str(u32(chunk, ext, 'apk_manifest_invalid'));
        const name = str(u32(chunk, ext + 4, 'apk_manifest_invalid'));
        const attrStart = u16(chunk, ext + 8, 'apk_manifest_invalid');
        const attrSize = u16(chunk, ext + 10, 'apk_manifest_invalid');
        const attrCount = u16(chunk, ext + 12, 'apk_manifest_invalid');
        if (attrSize < 20) fail('apk_manifest_invalid');
        const wanted =
          (depth === 1 && name === 'manifest') ||
          (depth === 2 && inManifest && (name === 'uses-sdk' || name === 'application'));
        if (depth === 1) {
          if (ns !== null || name !== 'manifest' || manifestAttrs) fail('apk_manifest_invalid');
          inManifest = true;
        }
        if (!wanted) break;
        if (ns !== null) fail('apk_manifest_ambiguous');
        const attrs: Attribute[] = [];
        for (let i = 0; i < attrCount; i += 1) {
          const at = ext + attrStart + i * attrSize;
          const nameIndex = u32(chunk, at + 4, 'apk_manifest_invalid');
          const rawIndex = u32(chunk, at + 8, 'apk_manifest_invalid');
          const dataType = chunk[at + 15];
          if (dataType === undefined) fail('apk_manifest_invalid');
          attrs.push({
            ns: str(u32(chunk, at, 'apk_manifest_invalid')),
            name: str(nameIndex) ?? '',
            resId: resourceIds[nameIndex] ?? 0,
            raw: str(rawIndex),
            type: dataType,
            data: u32(chunk, at + 16, 'apk_manifest_invalid'),
          });
        }
        if (name === 'manifest') manifestAttrs = attrs;
        else if (name === 'uses-sdk') {
          if (usesSdk) fail('apk_manifest_ambiguous');
          usesSdk = attrs;
        } else {
          if (application) fail('apk_manifest_ambiguous');
          application = attrs;
        }
        break;
      }
      case RES_XML_END_ELEMENT:
        depth -= 1;
        if (depth < 0) fail('apk_manifest_invalid');
        if (depth === 0) inManifest = false;
        break;
      default:
        fail('apk_manifest_invalid');
    }
    offset += size;
  }
  if (depth !== 0 || !manifestAttrs || !pool) fail('apk_manifest_invalid');

  const packageAttrs = manifestAttrs.filter((a) => a.ns === null && a.name === 'package');
  if (packageAttrs.length !== 1)
    fail(packageAttrs.length === 0 ? 'apk_manifest_invalid' : 'apk_manifest_ambiguous');
  const packageName = stringValue(packageAttrs[0] as Attribute);
  if (!PACKAGE_NAME.test(packageName)) fail('apk_manifest_invalid');

  const split =
    manifestAttrs.some((a) => a.ns === null && a.name === 'split') ||
    manifestAttrs.some((a) => a.name === 'configForSplit');
  const m = pick(manifestAttrs, [
    'versionCode',
    'versionCodeMajor',
    'versionName',
    'isFeatureSplit',
    'requiredSplitTypes',
    'splitTypes',
    'configForSplit',
  ]);
  if (!m.versionCode) fail('apk_manifest_invalid');
  const low = intValue(m.versionCode) >>> 0;
  const major = m.versionCodeMajor ? intValue(m.versionCodeMajor) >>> 0 : 0;
  // Keep the long version code exact as a JavaScript number.
  if (major > 0x1fffff) fail('apk_manifest_unsupported');
  const versionCode = major * 2 ** 32 + low;
  let versionName: string | null = null;
  if (m.versionName && m.versionName.type === TYPE_STRING && m.versionName.raw !== null) {
    versionName = VERSION_NAME.test(m.versionName.raw) ? m.versionName.raw : null;
  }

  const sdk = pick(usesSdk ?? [], ['minSdkVersion', 'targetSdkVersion']);
  // A codename (preview SDK) is a string; such an APK only installs on that preview.
  const minSdk = sdk.minSdkVersion ? intValue(sdk.minSdkVersion) : 1;
  const targetSdk = sdk.targetSdkVersion ? intValue(sdk.targetSdkVersion) : null;
  if (minSdk < 1 || minSdk > 1000 || (targetSdk !== null && (targetSdk < 1 || targetSdk > 1000))) {
    fail('apk_manifest_unsupported');
  }

  const app = pick(application ?? [], ['debuggable', 'testOnly', 'isSplitRequired']);
  return {
    packageName,
    versionCode,
    versionName,
    minSdk,
    targetSdk,
    split:
      split ||
      (m.isFeatureSplit ? boolValue(m.isFeatureSplit) : false) ||
      Boolean(m.requiredSplitTypes || m.splitTypes || m.configForSplit) ||
      (app.isSplitRequired ? boolValue(app.isSplitRequired) : false),
    debuggable: app.debuggable ? boolValue(app.debuggable) : false,
    testOnly: app.testOnly ? boolValue(app.testOnly) : false,
  };
}
