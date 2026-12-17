/**
 * The boundary between the Pixel screens and the engines that talk to the phone (`transport/`, `maintenance/`,
 * `packages/`). Types only: the screens load an engine with `loadPixelEngine` when the owner asks for a session, so
 * none of the ADB, video or APK code is in the page until then. Fixture mode (no box, the mock world) gets a stand-in
 * Pixel with made-up readings for screenshots and tests; a box's session always gets the real engines.
 */
import type {
  PixelCallerSafetyContext,
  PixelMaintenanceClient,
  PixelNetworkProbeDescriptor,
  PixelUpdateReminderFile,
  PixelUpdateReminderInput,
} from './maintenance';
import type {
  PixelApkPlan,
  PixelApkProgress,
  PixelApkRunResult,
  PixelApkSafetyCheck,
  PixelApkTarget,
} from './packages';
import type { OpenPixelConsoleFn } from './transport';

/** This browser's own key for one Pixel: what Android shows when it asks. */
export interface PixelKey {
  fingerprint: string;
  createdAt: number;
}

/** The steps a request goes through before it is a session. */
export type OpenStep = 'key' | 'asking' | 'connecting' | 'authenticating' | 'approval';

export interface OpenSessionOptions {
  targetId: string;
  burrow: string;
  /** The signed owner action; resolves only when the server recorded it, without doubt. */
  runOwnerAction: (body: { action: 'adb_browser'; target: string }) => Promise<void>;
  openConsole: OpenPixelConsoleFn;
  /** The page's newest facts, read again before every check. */
  getSafetyContext: () => PixelCallerSafetyContext | undefined;
  getRootAccess: () => boolean | null;
  onStep: (step: OpenStep, key: PixelKey | null) => void;
  signal: AbortSignal;
}

export type SessionEnd = 'client_closed' | 'expired' | 'key_deleted' | 'remote_closed' | 'transport_error';

export interface PixelVideoSize {
  width: number;
  height: number;
}

export interface ScreenHandlers {
  onSize: (size: PixelVideoSize) => void;
  /** The stream stopped by itself; `code` is the engine's, when it gave one. */
  onEnded: (code: string | null) => void;
}

/** The remote screen once it streams. Input reaches Android only through `attachPointer` and the key calls. */
export interface PixelScreen {
  readonly size: PixelVideoSize;
  /** Taps, swipes and scrolling on the canvas; returns the detach, which also lets go of anything held. */
  attachPointer(allowInput: () => boolean): () => void;
  keyDown(event: KeyboardEvent): boolean;
  keyUp(event: KeyboardEvent): boolean;
  releaseAll(): void;
  back(): void;
  home(): void;
  recents(): void;
  notifications(): void;
  quickSettings(): void;
  collapse(): void;
  /** A short piece of text for a phone's on-screen keyboard; false when nothing could be sent. */
  sendText(text: string): boolean;
  /** Stops the stream and clears the canvas. */
  close(): Promise<void>;
}

export interface ApkPlanOptions {
  file: File;
  target: PixelApkTarget;
  safety: PixelApkSafetyCheck;
  signal: AbortSignal;
  onProgress: (progress: PixelApkProgress) => void;
}

export interface ApkRunOptions {
  plan: PixelApkPlan;
  safety: PixelApkSafetyCheck;
  signal: AbortSignal;
  onProgress: (progress: PixelApkProgress) => void;
}

export interface PixelEngineSession {
  readonly startedAt: number;
  readonly expiresAt: number;
  limitDeadline(until: number): void;
  readonly key: PixelKey;
  readonly maintenance: PixelMaintenanceClient;
  /** Resolves once the session is over, however it ended. */
  readonly ended: Promise<{ reason: SessionEnd; code: string | null }>;
  close(): Promise<void>;
  /** Starts the screen on `canvas` with the bundled, checked screen server. */
  startScreen(canvas: HTMLCanvasElement, handlers: ScreenHandlers, signal: AbortSignal): Promise<PixelScreen>;
  planApk(options: ApkPlanOptions): Promise<PixelApkPlan>;
  runApk(options: ApkRunOptions): Promise<PixelApkRunResult>;
  discardApk(plan: PixelApkPlan): void;
  apkBusy(): boolean;
}

export interface PixelEngine {
  /** Whether this browser can show the phone's video (WebCodecs H.264). */
  screenSupported(): Promise<boolean>;
  keyInfo(targetId: string): Promise<PixelKey | null>;
  forgetKey(targetId: string): Promise<void>;
  open(options: OpenSessionOptions): Promise<PixelEngineSession>;
  buildReminder(input: PixelUpdateReminderInput): PixelUpdateReminderFile;
  validateFileName(name: string): { ok: true; name: string } | { ok: false; reason: string };
  readonly probes: readonly PixelNetworkProbeDescriptor[];
  readonly defaultProbes: readonly string[];
  readonly limits: { fileBytes: number; fileCount: number; apkBytes: number; nameLength: number };
}

/** The real engines, or the fixture world's stand-in Pixel when the app runs without a box. */
export function loadPixelEngine(fixtures: boolean): Promise<PixelEngine> {
  return fixtures
    ? import('./fixtureEngine').then((m) => m.fixtureEngine())
    : import('./realEngine').then((m) => m.realEngine());
}
