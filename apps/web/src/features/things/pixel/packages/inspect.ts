/**
 * Offline APK inspection: everything that can be checked without the phone. Reads the owner's file once into
 * a private copy, verifies its v2/v3 signature and content digests, and reads the manifest facts.
 */

import { sha256Hex, subtleOrFail, throwIfAborted, toHex, utf8 } from './bytes';
import { fail } from './errors';
import { type ManifestFacts, parseManifest } from './manifest';
import { type ApkSignatureFacts, readSigningBlock, verifyApkSignatures } from './signature';
import { findZipEnd, readCentralDirectory, readManifestEntry } from './zip';

/** Larger files are refused before they are read. */
export const PIXEL_APK_MAX_BYTES = 200 * 1024 * 1024;
const MIN_APK_BYTES = 128;

/**
 * SHA-256 of Link Gateway's application id, the same pin as the appliance's adbcheck. The id itself names a
 * private organization and stays on the phone.
 */
export const GATEWAY_PACKAGE_SHA256 = '07753460de21e629627642d9cae83c11510756409752b112c1b8424c5bf6542c';
/** SHA-256 of Link Gateway's release signing certificate. */
export const GATEWAY_SIGNER_SHA256 = 'cb083d74536c8dc2b09a39d849d5840dd6b58c6370e821019b98c7e78ebd3c35';

export interface PixelApkInspection extends ManifestFacts, ApkSignatureFacts {
  /** SHA-256 of the whole file, lower-case hex. */
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface InspectOptions {
  readonly signal?: AbortSignal;
  /** Test seam; defaults to the page's WebCrypto. */
  readonly subtle?: SubtleCrypto;
}

/** Copies the owner's file into memory this module alone holds, so nothing can change it after the checks. */
export async function readApkBytes(apk: Blob | Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  throwIfAborted(signal);
  const size = apk instanceof Uint8Array ? apk.byteLength : apk.size;
  if (size > PIXEL_APK_MAX_BYTES) fail('apk_too_large');
  if (size < MIN_APK_BYTES) fail('apk_too_small');
  let bytes: Uint8Array;
  if (apk instanceof Uint8Array) {
    bytes = apk.slice();
  } else {
    try {
      bytes = new Uint8Array(await apk.arrayBuffer());
    } catch {
      return fail('apk_unreadable');
    }
  }
  throwIfAborted(signal);
  if (bytes.length !== size) fail('apk_unreadable');
  return bytes;
}

/** Inspects bytes this module owns (see `readApkBytes`). */
export async function inspectApkBytes(
  bytes: Uint8Array,
  options: InspectOptions = {},
): Promise<PixelApkInspection> {
  const subtle = subtleOrFail(options.subtle);
  const { signal } = options;
  const end = findZipEnd(bytes);
  const entries = readCentralDirectory(bytes, end);
  const block = readSigningBlock(bytes, end.cdOffset);
  if (!block) fail('apk_unsigned');
  const signature = await verifyApkSignatures({
    bytes,
    base: 0,
    cdOffset: end.cdOffset,
    eocdOffset: end.eocdOffset,
    block,
    verifyContent: true,
    subtle,
    signal,
  });
  // Inflate only after the signature proved the archive is the signer's own.
  const manifest = parseManifest(await readManifestEntry(bytes, entries, block.start, signal));
  throwIfAborted(signal);
  return { ...manifest, ...signature, sha256: await sha256Hex(subtle, bytes), sizeBytes: bytes.length };
}

/** Offline check of an APK file the owner picked, before any phone is involved. */
export async function inspectPixelApk(
  apk: Blob | Uint8Array,
  options: InspectOptions = {},
): Promise<PixelApkInspection> {
  return inspectApkBytes(await readApkBytes(apk, options.signal), options);
}

/** Reasons this module never installs an APK, whatever the phone says. */
export function assertInstallableApk(apk: PixelApkInspection): void {
  if (apk.split) fail('apk_split_unsupported');
  if (apk.testOnly) fail('apk_test_only');
  if (apk.debuggable) fail('apk_debuggable');
}

export async function packageDigest(packageName: string, subtle?: SubtleCrypto): Promise<string> {
  return toHex(
    new Uint8Array(
      await subtleOrFail(subtle).digest('SHA-256', utf8(packageName) as Uint8Array<ArrayBuffer>),
    ),
  );
}

export interface PixelGatewayApkCheck {
  /** The APK's application id is Link Gateway's pinned id. */
  readonly packageMatches: boolean;
  /** Signed only by Link Gateway's pinned release certificate. */
  readonly signerMatches: boolean;
  /** Neither a split, test-only nor debuggable build. */
  readonly installable: boolean;
  readonly versionCode: number;
  readonly versionName: string | null;
  readonly minSdk: number;
  readonly targetSdk: number | null;
  readonly sha256: string;
  readonly sizeBytes: number;
}

/**
 * Checks a local Gateway release artifact offline and says only whether it matches the pins, so the private
 * application id is never printed. Throws `PixelApkError` for a file that is not a validly signed APK.
 */
export async function checkGatewayApk(
  apk: Blob | Uint8Array,
  options: InspectOptions = {},
): Promise<PixelGatewayApkCheck> {
  const inspection = await inspectPixelApk(apk, options);
  return {
    packageMatches: (await packageDigest(inspection.packageName, options.subtle)) === GATEWAY_PACKAGE_SHA256,
    signerMatches: inspection.signerSha256 === GATEWAY_SIGNER_SHA256,
    installable: !inspection.split && !inspection.testOnly && !inspection.debuggable,
    versionCode: inspection.versionCode,
    versionName: inspection.versionName,
    minSdk: inspection.minSdk,
    targetSdk: inspection.targetSdk,
    sha256: inspection.sha256,
    sizeBytes: inspection.sizeBytes,
  };
}
