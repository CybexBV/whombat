/**
 * APK Signature Scheme v2 and v3 verification in the browser, following Android's own verifier
 * (ApkSignatureSchemeV2Verifier / V3Verifier): the signature over the signed data, the certificate's public key,
 * the algorithm lists, and the chunked content digests over the whole archive. Exactly one signer, no key
 * rotation, no v1-only APKs. Android's PackageManager verifies everything again when it installs.
 */

import {
  equalBytes,
  lengthPrefixed,
  lengthPrefixedItems,
  sha256Hex,
  slice,
  throwIfAborted,
  u32,
  u64,
  view,
} from './bytes';
import { certificatePublicKey, ecdsaDerToRaw, publicKeyKind } from './der';
import { fail } from './errors';

export const V2_BLOCK_ID = 0x7109871a;
export const V3_BLOCK_ID = 0xf05368c0;
export const V31_BLOCK_ID = 0x1b93ad61;
const PROOF_OF_ROTATION_ATTR = 0x3ba06f8c;
const ROTATION_MIN_SDK_ATTR = 0x559f8b02;
const STRIPPING_PROTECTION_ATTR = 0xbeeff00d;
const MAGIC = new TextEncoder().encode('APK Sig Block 42');
export const MAX_SIGNING_BLOCK_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;

type Verify = 'pss' | 'pkcs1' | 'ecdsa' | 'dsa';
type Content = 'sha256' | 'sha512' | 'verity';
const ALGORITHMS = new Map<number, { verify: Verify; hash: 'SHA-256' | 'SHA-512'; content: Content }>([
  [0x0101, { verify: 'pss', hash: 'SHA-256', content: 'sha256' }],
  [0x0102, { verify: 'pss', hash: 'SHA-512', content: 'sha512' }],
  [0x0103, { verify: 'pkcs1', hash: 'SHA-256', content: 'sha256' }],
  [0x0104, { verify: 'pkcs1', hash: 'SHA-512', content: 'sha512' }],
  [0x0201, { verify: 'ecdsa', hash: 'SHA-256', content: 'sha256' }],
  [0x0202, { verify: 'ecdsa', hash: 'SHA-512', content: 'sha512' }],
  [0x0301, { verify: 'dsa', hash: 'SHA-256', content: 'sha256' }],
  [0x0421, { verify: 'pkcs1', hash: 'SHA-256', content: 'verity' }],
  [0x0423, { verify: 'ecdsa', hash: 'SHA-256', content: 'verity' }],
  [0x0425, { verify: 'dsa', hash: 'SHA-256', content: 'verity' }],
]);

export interface SigningBlock {
  /** Absolute offset where the block starts; the signed ZIP contents end here. */
  readonly start: number;
  readonly pairs: ReadonlyMap<number, Uint8Array>;
}

/**
 * The APK Signing Block sits right before the Central Directory. `base` is the absolute offset of `bytes[0]`
 * when only a file's tail is in memory. Returns null when there is no block (unsigned or v1 only).
 */
export function readSigningBlock(bytes: Uint8Array, cdOffset: number, base = 0): SigningBlock | null {
  const footer = cdOffset - base - 24;
  if (footer < 8) return null;
  if (!equalBytes(slice(bytes, footer + 8, footer + 24), MAGIC)) return null;
  const size = u64(bytes, footer);
  if (size < 24 || size > MAX_SIGNING_BLOCK_BYTES) fail('apk_malformed');
  const start = cdOffset - base - size - 8;
  if (start < 0) fail(base === 0 ? 'apk_malformed' : 'installed_signer_unreadable');
  if (u64(bytes, start) !== size) fail('apk_malformed');
  const pairs = new Map<number, Uint8Array>();
  let offset = start + 8;
  while (offset < footer) {
    const length = u64(bytes, offset);
    if (length < 4 || offset + 8 + length > footer) fail('apk_malformed');
    const id = u32(bytes, offset + 8);
    // Android takes the first block of each kind; a second one is ambiguous here.
    if (pairs.has(id)) fail('apk_malformed');
    pairs.set(id, slice(bytes, offset + 12, offset + 8 + length));
    offset += 8 + length;
  }
  if (offset !== footer) fail('apk_malformed');
  return { start: start + base, pairs };
}

interface ParsedSigner {
  readonly signedData: Uint8Array;
  readonly digests: readonly { algorithm: number; digest: Uint8Array }[];
  readonly signatures: readonly { algorithm: number; signature: Uint8Array }[];
  readonly certificate: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly attributes: readonly { id: number; value: Uint8Array }[];
  readonly sdk: { min: number; max: number } | null;
}

function readPairs<T>(items: Uint8Array[], map: (item: Uint8Array) => T): T[] {
  return items.map(map);
}

function parseSigner(signer: Uint8Array, v3: boolean): ParsedSigner {
  const signedPart = lengthPrefixed(signer, 0);
  let offset = signedPart.next;
  let outerSdk: { min: number; max: number } | null = null;
  if (v3) {
    outerSdk = { min: u32(signer, offset), max: u32(signer, offset + 4) };
    offset += 8;
  }
  const signaturesPart = lengthPrefixed(signer, offset);
  const keyPart = lengthPrefixed(signer, signaturesPart.next);
  if (keyPart.next !== signer.length) fail('apk_malformed');

  const signedData = signedPart.value;
  const digestsPart = lengthPrefixed(signedData, 0);
  const certsPart = lengthPrefixed(signedData, digestsPart.next);
  offset = certsPart.next;
  let sdk: { min: number; max: number } | null = null;
  if (v3) {
    sdk = { min: u32(signedData, offset), max: u32(signedData, offset + 4) };
    offset += 8;
    if (!outerSdk || outerSdk.min !== sdk.min || outerSdk.max !== sdk.max || sdk.min > sdk.max) {
      fail('apk_signature_invalid');
    }
  }
  // apksigner adds a reserved empty field after the attributes; Android ignores anything there, and it is
  // covered by the signature, so it cannot change what was signed.
  const attrsPart = lengthPrefixed(signedData, offset);

  const digests = readPairs(lengthPrefixedItems(digestsPart.value, 16), (item) => ({
    algorithm: u32(item, 0),
    digest: lengthPrefixed(item, 4).value,
  }));
  const signatures = readPairs(lengthPrefixedItems(signaturesPart.value, 16), (item) => ({
    algorithm: u32(item, 0),
    signature: lengthPrefixed(item, 4).value,
  }));
  const certificates = lengthPrefixedItems(certsPart.value, 16);
  const attributes = readPairs(lengthPrefixedItems(attrsPart.value, 32), (item) => ({
    id: u32(item, 0),
    value: slice(item, 4, item.length),
  }));
  const certificate = certificates[0];
  if (!certificate || signatures.length === 0) fail('apk_signature_invalid');
  return {
    signedData,
    digests,
    signatures,
    certificate,
    publicKey: keyPart.value,
    attributes,
    sdk,
  };
}

async function verifySignature(
  subtle: SubtleCrypto,
  signer: ParsedSigner,
  algorithm: { verify: Verify; hash: 'SHA-256' | 'SHA-512' },
  signature: Uint8Array,
): Promise<boolean> {
  const kind = publicKeyKind(signer.publicKey);
  const key = signer.publicKey as Uint8Array<ArrayBuffer>;
  const data = signer.signedData as Uint8Array<ArrayBuffer>;
  try {
    if (algorithm.verify === 'pkcs1' || algorithm.verify === 'pss') {
      if (kind.kind !== 'rsa') return false;
      const name = algorithm.verify === 'pkcs1' ? 'RSASSA-PKCS1-v1_5' : 'RSA-PSS';
      const imported = await subtle.importKey('spki', key, { name, hash: algorithm.hash }, false, ['verify']);
      const params =
        algorithm.verify === 'pss' ? { name, saltLength: algorithm.hash === 'SHA-256' ? 32 : 64 } : { name };
      return await subtle.verify(params, imported, signature as Uint8Array<ArrayBuffer>, data);
    }
    if (algorithm.verify === 'ecdsa') {
      if (kind.kind !== 'ec') return false;
      const imported = await subtle.importKey('spki', key, { name: 'ECDSA', namedCurve: kind.curve }, false, [
        'verify',
      ]);
      const raw = ecdsaDerToRaw(signature, kind.size) as Uint8Array<ArrayBuffer>;
      return await subtle.verify({ name: 'ECDSA', hash: algorithm.hash }, imported, raw, data);
    }
  } catch {
    return false;
  }
  return false;
}

/** Android's chunked digest: 1 MiB chunks of each section, each hashed with a prefix, then hashed together. */
export async function chunkedDigest(
  subtle: SubtleCrypto,
  hash: 'SHA-256' | 'SHA-512',
  sections: readonly Uint8Array[],
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const size = hash === 'SHA-256' ? 32 : 64;
  let count = 0;
  for (const section of sections) count += Math.ceil(section.length / CHUNK_BYTES);
  const joined = new Uint8Array(5 + count * size);
  joined[0] = 0x5a;
  view(joined).setUint32(1, count, true);
  const buffer = new Uint8Array(5 + CHUNK_BYTES);
  let index = 0;
  for (const section of sections) {
    for (let offset = 0; offset < section.length; offset += CHUNK_BYTES) {
      throwIfAborted(signal);
      const chunk = section.subarray(offset, Math.min(offset + CHUNK_BYTES, section.length));
      buffer[0] = 0xa5;
      view(buffer).setUint32(1, chunk.length, true);
      buffer.set(chunk, 5);
      const digest = await subtle.digest(hash, buffer.subarray(0, 5 + chunk.length));
      joined.set(new Uint8Array(digest), 5 + index * size);
      index += 1;
    }
  }
  return new Uint8Array(await subtle.digest(hash, joined));
}

export interface ApkSignatureFacts {
  readonly schemes: readonly ('v2' | 'v3')[];
  /** SHA-256 of the one signer's certificate, lower-case hex, as `apksigner` prints it. */
  readonly signerSha256: string;
  /** The v3 signer's platform range, or null without v3. */
  readonly v3Sdk: { readonly min: number; readonly max: number } | null;
}

export interface VerifySignaturesInput {
  readonly bytes: Uint8Array;
  /** Absolute offset of bytes[0] (non-zero when only the tail of an installed APK was read). */
  readonly base: number;
  readonly cdOffset: number;
  readonly eocdOffset: number;
  readonly block: SigningBlock;
  /** False only for an installed APK, whose contents Android already verified and which is not in memory. */
  readonly verifyContent: boolean;
  readonly subtle: SubtleCrypto;
  readonly signal?: AbortSignal;
}

async function checkSigner(
  input: VerifySignaturesInput,
  signer: ParsedSigner,
  digestCache: Map<string, Uint8Array>,
): Promise<string> {
  const { subtle } = input;
  const digestIds = signer.digests.map((d) => d.algorithm);
  const signatureIds = signer.signatures.map((s) => s.algorithm);
  if (digestIds.length !== signatureIds.length || digestIds.some((id, i) => id !== signatureIds[i])) {
    fail('apk_signature_invalid');
  }
  if (!equalBytes(certificatePublicKey(signer.certificate), signer.publicKey)) fail('apk_signature_invalid');

  let verified = 0;
  for (const entry of signer.signatures) {
    throwIfAborted(input.signal);
    const algorithm = ALGORITHMS.get(entry.algorithm);
    if (!algorithm || algorithm.verify === 'dsa') continue;
    if (!(await verifySignature(subtle, signer, algorithm, entry.signature))) fail('apk_signature_invalid');
    verified += 1;
  }
  if (verified === 0) fail('apk_signature_unsupported');

  if (input.verifyContent) {
    let checked = 0;
    for (const entry of signer.digests) {
      const algorithm = ALGORITHMS.get(entry.algorithm);
      if (!algorithm || algorithm.content === 'verity') continue;
      const hash = algorithm.content === 'sha256' ? 'SHA-256' : 'SHA-512';
      let computed = digestCache.get(hash);
      if (!computed) {
        computed = await chunkedDigest(subtle, hash, contentSections(input), input.signal);
        digestCache.set(hash, computed);
      }
      if (!equalBytes(computed, entry.digest)) fail('apk_digest_mismatch');
      checked += 1;
    }
    if (checked === 0) fail('apk_signature_unsupported');
  }
  return sha256Hex(subtle, signer.certificate);
}

function contentSections(input: VerifySignaturesInput): Uint8Array[] {
  const { bytes, block, cdOffset, eocdOffset } = input;
  const eocd = bytes.slice(eocdOffset);
  // The End of Central Directory is digested as if the signing block were absent.
  view(eocd).setUint32(16, block.start, true);
  return [bytes.subarray(0, block.start), bytes.subarray(cdOffset, eocdOffset), eocd];
}

function singleSigner(block: Uint8Array, v3: boolean): ParsedSigner {
  const list = lengthPrefixed(block, 0);
  if (list.next !== block.length) fail('apk_malformed');
  const signers = lengthPrefixedItems(list.value, 8);
  if (signers.length === 0) fail('apk_signature_invalid');
  if (signers.length > 1) fail('apk_multiple_signers');
  return parseSigner(signers[0] as Uint8Array, v3);
}

/** Verifies the v2 and v3 blocks and returns the single signer's certificate digest. */
export async function verifyApkSignatures(input: VerifySignaturesInput): Promise<ApkSignatureFacts> {
  const { pairs } = input.block;
  if (pairs.has(V31_BLOCK_ID)) fail('apk_signer_rotation_unsupported');
  const v2Block = pairs.get(V2_BLOCK_ID);
  const v3Block = pairs.get(V3_BLOCK_ID);
  if (!v2Block && !v3Block) fail('apk_unsigned');

  const digestCache = new Map<string, Uint8Array>();
  const schemes: ('v2' | 'v3')[] = [];
  let signerSha256: string | null = null;
  let v3Sdk: { min: number; max: number } | null = null;

  if (v3Block) {
    const signer = singleSigner(v3Block, true);
    if (signer.attributes.some((a) => a.id === PROOF_OF_ROTATION_ATTR || a.id === ROTATION_MIN_SDK_ATTR)) {
      fail('apk_signer_rotation_unsupported');
    }
    signerSha256 = await checkSigner(input, signer, digestCache);
    v3Sdk = signer.sdk;
    schemes.push('v3');
  }
  if (v2Block) {
    const signer = singleSigner(v2Block, false);
    const stripping = signer.attributes.find((a) => a.id === STRIPPING_PROTECTION_ATTR);
    if (stripping && stripping.value.length >= 4 && u32(stripping.value, 0) === 3 && !v3Block) {
      fail('apk_signature_invalid');
    }
    const v2Signer = await checkSigner(input, signer, digestCache);
    if (signerSha256 !== null && v2Signer !== signerSha256) fail('apk_multiple_signers');
    signerSha256 = v2Signer;
    schemes.unshift('v2');
  }
  if (signerSha256 === null) return fail('apk_unsigned');
  return { schemes, signerSha256, v3Sdk };
}
