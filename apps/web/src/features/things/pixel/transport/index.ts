/**
 * Public TypeScript API for the Pixel browser ADB and scrcpy transport engine.
 *
 * No UI components, copy, or arbitrary shell runner are exported here.
 * Step-2 management functions consume `PixelAdbSession.adb` directly; remote screen UI consumes
 * `startPixelScreen`, `PixelH264Decoder`, and `PixelInputAdapter`.
 */

export type { Adb, AdbBanner } from '@yume-chan/adb';
export { AndroidKeyCode, AndroidKeyEventMeta } from '@yume-chan/scrcpy';

export {
  DEFAULT_ADB_APPROVAL_TIMEOUT_MS,
  DEFAULT_ADB_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_ADB_READ_TIME_LIMIT_MS,
  DEFAULT_INITIAL_DELAYED_ACK_BYTES,
  DEFAULT_MAX_SESSION_DURATION_MS,
  type ExpectedPixelDevice,
  hasActivePixelAdbSession,
  type OpenPixelAdbSessionOptions,
  openPixelAdbSession,
  PixelAdbSession,
  type PixelAdbSessionState,
  type PixelAdbSessionStateDetail,
  type PixelSessionCloseInfo,
  type PixelSessionCloseReason,
} from './adbSession';

export {
  ADB_HEADER_BYTES,
  ADB_MAX_PAYLOAD_BYTES,
  type ConsoleAdbConnectionHandle,
  type ConsoleAdbConnectionOptions,
  type ConsoleAdbConnectionStats,
  createConsoleAdbConnection,
  DEFAULT_BACKPRESSURE_POLL_MS,
  DEFAULT_CONSOLE_CHUNK_BYTES,
  DEFAULT_MAX_CLOSED_STREAM_HISTORY,
  DEFAULT_MAX_INBOUND_QUEUE_BYTES,
  DEFAULT_MAX_OUTBOUND_BUFFERED_BYTES,
  DEFAULT_MAX_PRE_AUTH_IGNORED_PACKETS,
  DEFAULT_MAX_REPEATED_CLSE,
  DEFAULT_OUTBOUND_BACKPRESSURE_TIMEOUT_MS,
  DEFAULT_STALE_DRAIN_MAX_BYTES,
  DEFAULT_STALE_DRAIN_MAX_TOTAL_MS,
  DEFAULT_STALE_DRAIN_QUIET_MS,
} from './consoleAdbConnection';

export {
  assertSecureCryptoContext,
  checkBrowserSupport,
  checkH264WebCodecsSupport,
  type H264SupportResult,
  isPixelTransportError,
  type PixelBrowserEnv,
  type PixelBrowserSupport,
  PixelTransportError,
  type PixelTransportErrorCode,
} from './errors';

export {
  type AttachCanvasInputOptions,
  DEFAULT_MAX_INPUT_QUEUE,
  MAX_ACTIVE_KEYS,
  MAX_ACTIVE_POINTERS,
  type MappedVideoPoint,
  mapClientPointToVideo,
  mapDomButtonsToAndroid,
  mapDomCodeToAndroidKeyCode,
  mapDomMetaToAndroid,
  type PixelControlWriter,
  PixelInputAdapter,
  type PixelInputAdapterOptions,
  type PixelInputStats,
} from './inputAdapter';

export {
  type CreatePixelAuthOptions,
  createPixelAuthBundle,
  deletePixelAdbKey,
  type EnsurePixelAdbKeyOptions,
  ensurePixelAdbKey,
  getPixelAdbKeyInfo,
  listPixelAdbKeys,
  type PixelAdbKeyInfo,
  type PixelAuthBundle,
  type PixelKeyStoreOptions,
  watchPixelAdbKeyDeletion,
} from './keys';

export {
  DEFAULT_SCRCPY_BIT_RATE,
  DEFAULT_SCRCPY_MAX_FPS,
  DEFAULT_SCRCPY_MAX_SIZE,
  DEFAULT_SCRCPY_START_TIMEOUT_MS,
  type LoadScrcpyServerOptions,
  loadScrcpyServerBytes,
  PixelScreenSession,
  type PixelScreenState,
  SCRCPY_DEVICE_SERVER_PATH,
  SCRCPY_MAX_SERVER_BYTES,
  SCRCPY_SERVER_ASSET_PATH,
  SCRCPY_SERVER_SHA256,
  SCRCPY_SERVER_VERSION,
  type ScrcpyClientLike,
  type ScrcpyRuntimeAdapter,
  type StartPixelScreenOptions,
  startPixelScreen,
  type VerifiedScrcpyServer,
  type VerifyScrcpyServerOptions,
  verifyScrcpyServerBytes,
} from './scrcpySession';

export {
  DEFAULT_CONSOLE_OPEN_TIMEOUT_MS,
  type OpenPixelConsoleFn,
  PIXEL_BROWSER_ACTION,
  PIXEL_CONSOLE_SESSION_PREFIX,
  PIXEL_SOCKET_STATE,
  type PixelConsoleCloseEvent,
  type PixelConsoleErrorEvent,
  type PixelConsoleErrorInfo,
  type PixelConsoleMessageEvent,
  type PixelConsoleOpenEvent,
  type PixelConsoleSocket,
  type PixelConsoleTarget,
  type PixelConsoleTicketResult,
  type PixelOwnerActionFn,
  type PixelOwnerActionPayload,
  type RequestPixelConsoleOptions,
  requestPixelConsoleSocket,
  sha256Utf8Hex,
  type WaitForConsoleOpenOptions,
  waitForConsoleOpen,
} from './ticket';

export {
  DEFAULT_MAX_DECODE_QUEUE_SIZE,
  PixelH264Decoder,
  type PixelH264DecoderOptions,
  type PixelVideoSize,
  type PixelVideoStats,
  parseH264ConfigPacket,
} from './videoDecoder';
