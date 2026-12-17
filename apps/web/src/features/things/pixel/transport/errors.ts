/**
 * Structured error codes and browser capability checks for the Pixel browser transport.
 * Everything here stays free of user-facing UI copy and never embeds tokens or private key bytes.
 */

export type PixelTransportErrorCode =
  | 'insecure_context'
  | 'crypto_unavailable'
  | 'storage_unavailable'
  | 'webcodecs_unsupported'
  | 'console_unavailable'
  | 'session_already_active'
  | 'connect_timeout'
  | 'auth_timeout'
  | 'approval_timeout'
  | 'unauthorized'
  | 'stale_stream_noise'
  | 'protocol_error'
  | 'inbound_buffer_overflow'
  | 'outbound_backpressure_timeout'
  | 'device_mismatch'
  | 'server_hash_mismatch'
  | 'server_asset_invalid'
  | 'scrcpy_start_timeout'
  | 'scrcpy_exited'
  | 'decoder_error'
  | 'session_expired'
  | 'session_closed'
  | 'aborted';

export class PixelTransportError extends Error {
  readonly code: PixelTransportErrorCode;

  constructor(code: PixelTransportErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PixelTransportError';
    this.code = code;
  }
}

export function isPixelTransportError(value: unknown): value is PixelTransportError {
  return value instanceof PixelTransportError;
}

/** Injectable browser environment view so capability and secure-context checks stay unit-testable. */
export interface PixelBrowserEnv {
  readonly isSecureContext?: boolean;
  readonly crypto?: Crypto;
  readonly indexedDB?: IDBFactory;
  readonly VideoDecoder?: typeof VideoDecoder;
  readonly EncodedVideoChunk?: typeof EncodedVideoChunk;
  readonly location?: Pick<Location, 'origin' | 'hostname'>;
  readonly navigator?: Pick<Navigator, 'maxTouchPoints'>;
}

export interface PixelBrowserSupport {
  /** True when the page runs in a browser secure context (HTTPS or localhost). */
  readonly secureContext: boolean;
  /** True when SubtleCrypto and getRandomValues are available. */
  readonly webCrypto: boolean;
  /** True when IndexedDB is available for origin-scoped ADB key storage. */
  readonly indexedDb: boolean;
  /** True when browser WebCodecs VideoDecoder and EncodedVideoChunk are present. */
  readonly webCodecs: boolean;
  /** True when the browser can open an ADB session (does not require WebCodecs). */
  readonly adbSupported: boolean;
  /** True when the browser has synchronous prerequisites for remote screen decoding. */
  readonly screenSupported: boolean;
  /** True when the device exposes touch points (useful for phone/tablet browser layouts). */
  readonly touchCapable: boolean;
  /** Error codes describing why ADB or screen support is unavailable, if any. */
  readonly reasons: readonly PixelTransportErrorCode[];
}

export interface H264SupportResult {
  readonly supported: boolean;
  readonly hardwareAccelerated: boolean;
  readonly codec: string;
}

/** Default H.264 Baseline 3.1 profile string used to probe browser WebCodecs H.264 decoding. */
const DEFAULT_H264_PROBE_CODEC = 'avc1.42E01F';

export function resolveBrowserEnv(env?: PixelBrowserEnv): PixelBrowserEnv {
  return {
    isSecureContext: env?.isSecureContext ?? globalThis.isSecureContext,
    crypto: env?.crypto ?? globalThis.crypto,
    indexedDB: env?.indexedDB ?? globalThis.indexedDB,
    VideoDecoder: env?.VideoDecoder ?? globalThis.VideoDecoder,
    EncodedVideoChunk: env?.EncodedVideoChunk ?? globalThis.EncodedVideoChunk,
    location: env?.location ?? globalThis.location,
    navigator: env?.navigator ?? globalThis.navigator,
  };
}

/** Inspect browser capabilities required for ADB sessions and H.264 WebCodecs remote screen. */
export function checkBrowserSupport(env?: PixelBrowserEnv): PixelBrowserSupport {
  const resolved = resolveBrowserEnv(env);
  const secureContext = resolved.isSecureContext === true;
  const webCrypto =
    Boolean(resolved.crypto?.subtle) && typeof resolved.crypto?.getRandomValues === 'function';
  const indexedDb = Boolean(resolved.indexedDB && typeof resolved.indexedDB.open === 'function');
  const webCodecs =
    typeof resolved.VideoDecoder === 'function' && typeof resolved.EncodedVideoChunk === 'function';
  const touchCapable = (resolved.navigator?.maxTouchPoints ?? 0) > 0;

  const reasons: PixelTransportErrorCode[] = [];
  if (!secureContext) reasons.push('insecure_context');
  if (!webCrypto) reasons.push('crypto_unavailable');
  if (!indexedDb) reasons.push('storage_unavailable');
  if (!webCodecs) reasons.push('webcodecs_unsupported');

  const adbSupported = secureContext && webCrypto && indexedDb;
  const screenSupported = adbSupported && webCodecs;

  return {
    secureContext,
    webCrypto,
    indexedDb,
    webCodecs,
    adbSupported,
    screenSupported,
    touchCapable,
    reasons,
  };
}

/** Refuse to proceed unless the page is a secure context with WebCrypto available. */
export function assertSecureCryptoContext(env?: PixelBrowserEnv): Crypto {
  const resolved = resolveBrowserEnv(env);
  if (resolved.isSecureContext !== true) {
    throw new PixelTransportError(
      'insecure_context',
      'Pixel browser transport requires a secure browser context.',
    );
  }
  if (!resolved.crypto?.subtle || typeof resolved.crypto.getRandomValues !== 'function') {
    throw new PixelTransportError('crypto_unavailable', 'WebCrypto is unavailable in this browser.');
  }
  return resolved.crypto;
}

/** Probe whether WebCodecs can decode Annex-B H.264 in this browser (including mobile browsers). */
export async function checkH264WebCodecsSupport(
  codec: string = DEFAULT_H264_PROBE_CODEC,
  env?: PixelBrowserEnv,
): Promise<H264SupportResult> {
  const resolved = resolveBrowserEnv(env);
  if (
    resolved.isSecureContext !== true ||
    typeof resolved.VideoDecoder !== 'function' ||
    typeof resolved.VideoDecoder.isConfigSupported !== 'function'
  ) {
    return { supported: false, hardwareAccelerated: false, codec };
  }

  try {
    const hw = await resolved.VideoDecoder.isConfigSupported({
      codec,
      hardwareAcceleration: 'prefer-hardware',
      optimizeForLatency: true,
    });
    if (hw.supported) {
      return { supported: true, hardwareAccelerated: true, codec };
    }
  } catch {
    // Fall back to browser default acceleration preference when hardware probe rejects.
  }

  try {
    const fallback = await resolved.VideoDecoder.isConfigSupported({
      codec,
      hardwareAcceleration: 'no-preference',
      optimizeForLatency: true,
    });
    return { supported: fallback.supported === true, hardwareAccelerated: false, codec };
  } catch {
    return { supported: false, hardwareAccelerated: false, codec };
  }
}
