/**
 * Review, then a confirmed run. A plan is a frozen summary for the owner; the APK bytes, the session and the
 * readings it was made from stay in a private record the caller cannot change. A run takes the plan once,
 * checks the phone and the owner's page again, streams the very bytes that were verified into PackageManager,
 * and then reads back what Android installed. It never retries: a run whose reply was lost is `unconfirmed`.
 */

import type { PixelAdbSession } from '../transport/adbSession';
import { sha256Hex, subtleOrFail, throwIfAborted } from './bytes';
import {
  adbApkShell,
  type CheckedPackage,
  type CheckedPath,
  checkedPackage,
  deviceSdk,
  gatewayRunning,
  installedPath,
  installedSigner,
  installedVersion,
  installedVersionName,
  installScript,
  lineIdle,
  type PixelApkShell,
  parseInstallReply,
  type ReadContext,
  resolveGateway,
} from './device';
import { fail, isPixelApkError, PixelApkError } from './errors';
import {
  assertInstallableApk,
  GATEWAY_PACKAGE_SHA256,
  GATEWAY_SIGNER_SHA256,
  inspectApkBytes,
  type PixelApkInspection,
  packageDigest,
  readApkBytes,
} from './inspect';

export const PIXEL_APK_PLAN_TTL_MS = 5 * 60_000;
export const PIXEL_APK_SAFETY_MAX_AGE_MS = 15_000;
/** The install needs at least this much of the session left. */
export const PIXEL_APK_MIN_SESSION_MS = 60_000;
const SESSION_MARGIN_MS = 15_000;
const INSTALL_MAX_MS = 8 * 60_000;
const INSTALL_STALL_MS = 30_000;
const POST_CHECK_MS = 45_000;
const GATEWAY_POLL_MS = 3_000;
const GATEWAY_POLL_TRIES = 6;

export type PixelApkTarget =
  | { readonly kind: 'gateway' }
  | { readonly kind: 'app'; readonly packageName?: string };

/** A fresh read of the owner's page (`page.pixel`), made just now for this check. */
export interface PixelApkSafety {
  /** `Date.now()` when the page state was read. */
  readonly checkedAt: number;
  readonly manage: boolean;
  readonly idle: boolean;
  readonly backup: boolean;
  /** Daemon saw a stopped, installed Gateway with an idle line; allows Gateway repair only. */
  readonly offlineRecovery?: boolean;
}
export type PixelApkSafetyCheck = (signal: AbortSignal) => Promise<PixelApkSafety | null>;

export type PixelApkPhase =
  | 'reading_file'
  | 'checking_file'
  | 'checking_phone'
  | 'sending'
  | 'installing'
  | 'verifying';
export interface PixelApkProgress {
  readonly phase: PixelApkPhase;
  readonly sentBytes?: number;
  readonly totalBytes?: number;
}

export interface PixelApkPlan {
  readonly id: string;
  readonly mode: 'gateway_repair' | 'app_update';
  /** The app's id for an app update; null for Link Gateway, whose id stays private. */
  readonly packageName: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly deviceSdk: number;
  readonly apk: {
    readonly sha256: string;
    readonly sizeBytes: number;
    readonly versionCode: number;
    readonly versionName: string | null;
    readonly minSdk: number;
    readonly targetSdk: number | null;
    readonly signerSha256: string;
  };
  readonly installed: {
    readonly versionCode: number;
    readonly versionName: string | null;
    readonly signerSha256: string;
  };
  readonly change: 'reinstall_same_version' | 'newer_version';
  readonly keepsAppData: true;
  readonly grantsPermissions: false;
  readonly restartsApp: true;
}

export interface PixelApkConfirmation {
  readonly planId: string;
  readonly apkSha256: string;
}

export type PixelApkInstallFailure =
  | 'version_downgrade'
  | 'signature_mismatch'
  | 'invalid_apk'
  | 'insufficient_storage'
  | 'verification_failed'
  | 'blocked_by_android'
  | 'older_sdk'
  | 'unknown';

export interface PixelApkAfter {
  readonly versionCode: number | null;
  /** The installed app has the APK's version and signer, as a single base APK. */
  readonly matchesApk: boolean | null;
  /** Android put a new copy in place (its code path changed). */
  readonly replaced: boolean | null;
  /** The reviewed install is still in place (same path and version). */
  readonly unchanged: boolean | null;
  /** Gateway's recovery service after a Gateway repair; null for apps or when unknown. */
  readonly gatewayRunning: boolean | null;
  readonly lineIdle: boolean | null;
}

export interface PixelApkRunResult {
  readonly outcome: 'installed' | 'failed' | 'unconfirmed';
  readonly failure: PixelApkInstallFailure | null;
  readonly after: PixelApkAfter;
}

/** What the run needs that the owner must not be able to edit. */
interface PlanRecord {
  readonly session: PixelAdbSession;
  readonly shell: PixelApkShell;
  readonly subtle: SubtleCrypto;
  readonly pkg: CheckedPackage;
  readonly path: CheckedPath;
  readonly gateway: boolean;
  readonly gatewayPins: GatewayPins;
  readonly installedVersion: number;
  readonly apkVersion: number;
  readonly signer: string;
  bytes: Uint8Array | null;
  used: boolean;
  readonly expiryTimer: ReturnType<typeof setTimeout>;
  readonly dropCleanup: () => void;
}

const records = new WeakMap<PixelApkPlan, PlanRecord>();
const busy = new Set<string>();

/** True while a review or run holds the phone for this session target. */
export function hasActivePixelApkTask(targetId: string): boolean {
  return busy.has(targetId.trim());
}

interface GatewayPins {
  readonly packageSha256: string;
  readonly signerSha256: string;
}

/** Test seams. Production callers use the defaults. */
export interface PixelApkInternals {
  readonly shell?: PixelApkShell;
  readonly subtle?: SubtleCrypto;
  readonly gatewayPins?: GatewayPins;
  readonly now?: () => number;
}

export interface PlanPixelApkInstallOptions {
  readonly session: PixelAdbSession;
  readonly apk: Blob | Uint8Array;
  readonly target: PixelApkTarget;
  readonly safety: PixelApkSafetyCheck;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PixelApkProgress) => void;
}

export interface RunPixelApkInstallOptions {
  readonly session: PixelAdbSession;
  readonly plan: PixelApkPlan;
  readonly confirmation: PixelApkConfirmation;
  readonly safety: PixelApkSafetyCheck;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PixelApkProgress) => void;
}

function wipe(record: PlanRecord): void {
  record.bytes?.fill(0);
  record.bytes = null;
}

/** Ends the plan's hold on the APK copy. Safe to call more than once. */
export function discardPixelApkPlan(plan: PixelApkPlan): void {
  const record = records.get(plan);
  if (!record) return;
  record.used = true;
  wipe(record);
  clearTimeout(record.expiryTimer);
  record.dropCleanup();
}

function assertSession(session: PixelAdbSession): void {
  if (session.state !== 'ready' || session.remainingMs <= 0) fail('session_closed');
}

/** Holds one task per target and aborts it when the session closes. */
async function withTask<T>(
  session: PixelAdbSession,
  outer: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const key = session.targetId.trim();
  if (busy.has(key)) fail('busy');
  throwIfAborted(outer);
  assertSession(session);
  busy.add(key);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  outer?.addEventListener('abort', onAbort, { once: true });
  const dropCleanup = session.registerCleanup(() => controller.abort());
  try {
    return await task(controller.signal);
  } catch (error) {
    if (isPixelApkError(error)) {
      if (error.code === 'aborted' && !outer?.aborted && session.state !== 'ready') fail('session_closed');
      throw error;
    }
    if (controller.signal.aborted) fail(outer?.aborted ? 'aborted' : 'session_closed');
    throw error;
  } finally {
    dropCleanup();
    outer?.removeEventListener('abort', onAbort);
    busy.delete(key);
  }
}

function requireFreshRead(checkedAt: number, now: () => number): void {
  const age = now() - checkedAt;
  if (!(age >= -1_000 && age <= PIXEL_APK_SAFETY_MAX_AGE_MS)) fail('safety_stale');
}

async function checkSafety(
  check: PixelApkSafetyCheck,
  ctx: ReadContext,
  gateway: boolean,
  now: () => number,
): Promise<number> {
  let safety: PixelApkSafety | null;
  try {
    safety = await check(ctx.signal);
  } catch {
    return fail('safety_unavailable');
  }
  throwIfAborted(ctx.signal);
  if (!safety || typeof safety.checkedAt !== 'number') fail('safety_unavailable');
  requireFreshRead(safety.checkedAt, now);
  if (safety.manage !== true) fail('not_allowed');
  if (safety.backup !== false) fail('backup_active');
  // Offline approval is only for a stopped Gateway. It might have recovered since the page was read.
  if (safety.offlineRecovery === true) {
    if (!gateway || (await gatewayRunning(ctx)) !== false) fail('not_idle');
  } else if (safety.idle !== true) fail('not_idle');
  return safety.checkedAt;
}

async function requireLineIdle(ctx: ReadContext): Promise<void> {
  const idle = await lineIdle(ctx);
  if (idle === null) fail('line_unknown');
  if (!idle) fail('line_busy');
}

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Reads the target from the phone: the package, its version, one base APK and that APK's signer. */
async function readTarget(
  ctx: ReadContext,
  target: PixelApkTarget,
  apk: PixelApkInspection,
  pins: GatewayPins,
) {
  let pkg: CheckedPackage;
  let version: number | null;
  if (target.kind === 'gateway') {
    pkg = await resolveGateway(ctx, pins.packageSha256);
    if (pkg !== apk.packageName) fail('apk_package_mismatch');
    version = await installedVersion(ctx, pkg, false);
    if (version === null) fail('package_not_installed');
  } else {
    pkg = checkedPackage(apk.packageName);
    version = await installedVersion(ctx, pkg, true);
    if (version === null) {
      fail(
        (await installedVersion(ctx, pkg, false)) === null ? 'package_not_installed' : 'package_not_user_app',
      );
    }
  }
  const path = await installedPath(ctx, pkg);
  const signer = await installedSigner(ctx, path);
  if (target.kind === 'gateway' && signer !== pins.signerSha256) fail('apk_signer_mismatch');
  return { pkg, version, path, signer };
}

/**
 * Checks the owner's APK and the phone and returns a plan to show before anything changes. Nothing is
 * written to the phone. The plan holds a private copy of the APK until it is run, discarded or expires.
 */
export async function planPixelApkInstall(
  options: PlanPixelApkInstallOptions,
  internals: PixelApkInternals = {},
): Promise<PixelApkPlan> {
  const { session, target } = options;
  const now = internals.now ?? Date.now;
  const subtle = subtleOrFail(internals.subtle);
  const pins = internals.gatewayPins ?? {
    packageSha256: GATEWAY_PACKAGE_SHA256,
    signerSha256: GATEWAY_SIGNER_SHA256,
  };
  const gateway = target.kind === 'gateway';
  if (target.kind !== 'gateway' && target.kind !== 'app') fail('apk_package_mismatch');

  return withTask(session, options.signal, async (signal) => {
    const progress = (phase: PixelApkPhase) => report(options.onProgress, { phase });
    progress('reading_file');
    let bytes: Uint8Array | null = await readApkBytes(options.apk, signal);
    try {
      progress('checking_file');
      const apk = await inspectApkBytes(bytes, { signal, subtle });
      assertInstallableApk(apk);
      const isGatewayPackage = (await packageDigest(apk.packageName, subtle)) === pins.packageSha256;
      if (gateway) {
        if (!isGatewayPackage) fail('apk_package_mismatch');
        if (apk.signerSha256 !== pins.signerSha256) fail('apk_signer_mismatch');
      } else {
        if (isGatewayPackage) fail('apk_is_gateway');
        if (target.packageName !== undefined && target.packageName !== apk.packageName) {
          fail('apk_package_mismatch');
        }
      }

      progress('checking_phone');
      const shell = internals.shell ?? adbApkShell(session.adb);
      const ctx: ReadContext = { shell, signal, subtle };
      await checkSafety(options.safety, ctx, gateway, now);
      const sdk = await deviceSdk(ctx);
      if (apk.minSdk > sdk || (apk.v3Sdk && (sdk < apk.v3Sdk.min || sdk > apk.v3Sdk.max))) {
        fail('apk_sdk_unsupported');
      }
      const installed = await readTarget(ctx, target, apk, pins);
      if (installed.signer !== apk.signerSha256) fail('apk_signer_mismatch');
      if (gateway ? apk.versionCode < installed.version : apk.versionCode <= installed.version) {
        fail(apk.versionCode < installed.version ? 'apk_version_older' : 'apk_version_not_newer');
      }
      const versionName = await installedVersionName(ctx, installed.pkg);
      await requireLineIdle(ctx);
      assertSession(session);

      const createdAt = now();
      const expiresAt = Math.min(createdAt + PIXEL_APK_PLAN_TTL_MS, session.expiresAt);
      const plan: PixelApkPlan = Object.freeze({
        id: randomId(),
        mode: gateway ? 'gateway_repair' : 'app_update',
        packageName: gateway ? null : installed.pkg,
        createdAt,
        expiresAt,
        deviceSdk: sdk,
        apk: Object.freeze({
          sha256: apk.sha256,
          sizeBytes: apk.sizeBytes,
          versionCode: apk.versionCode,
          versionName: apk.versionName,
          minSdk: apk.minSdk,
          targetSdk: apk.targetSdk,
          signerSha256: apk.signerSha256,
        }),
        installed: Object.freeze({
          versionCode: installed.version,
          versionName,
          signerSha256: installed.signer,
        }),
        change: apk.versionCode === installed.version ? 'reinstall_same_version' : 'newer_version',
        keepsAppData: true,
        grantsPermissions: false,
        restartsApp: true,
      } as const);

      const held = bytes;
      bytes = null;
      let record: PlanRecord | null = null;
      const expire = () => {
        if (record) discardPixelApkPlan(plan);
      };
      record = {
        session,
        shell,
        subtle,
        pkg: installed.pkg,
        path: installed.path,
        gateway,
        gatewayPins: pins,
        installedVersion: installed.version,
        apkVersion: apk.versionCode,
        signer: apk.signerSha256,
        bytes: held,
        used: false,
        expiryTimer: setTimeout(expire, Math.max(0, expiresAt - createdAt)),
        dropCleanup: session.registerCleanup(expire),
      };
      records.set(plan, record);
      return plan;
    } finally {
      bytes?.fill(0);
    }
  });
}

function report(
  listener: ((progress: PixelApkProgress) => void) | undefined,
  progress: PixelApkProgress,
): void {
  try {
    listener?.(progress);
  } catch {
    // Progress is display only.
  }
}

function failureFrom(code: string | null): PixelApkInstallFailure {
  switch (code) {
    case 'INSTALL_FAILED_VERSION_DOWNGRADE':
      return 'version_downgrade';
    case 'INSTALL_FAILED_UPDATE_INCOMPATIBLE':
    case 'INSTALL_FAILED_SHARED_USER_INCOMPATIBLE':
    case 'INSTALL_PARSE_FAILED_NO_CERTIFICATES':
    case 'INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES':
      return 'signature_mismatch';
    case 'INSTALL_FAILED_INVALID_APK':
    case 'INSTALL_PARSE_FAILED_NOT_APK':
    case 'INSTALL_PARSE_FAILED_BAD_MANIFEST':
    case 'INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION':
    case 'INSTALL_PARSE_FAILED_BAD_PACKAGE_NAME':
    case 'INSTALL_PARSE_FAILED_MANIFEST_MALFORMED':
    case 'INSTALL_PARSE_FAILED_MANIFEST_EMPTY':
      return 'invalid_apk';
    case 'INSTALL_FAILED_INSUFFICIENT_STORAGE':
    case 'INSTALL_FAILED_MEDIA_UNAVAILABLE':
      return 'insufficient_storage';
    case 'INSTALL_FAILED_VERIFICATION_FAILURE':
    case 'INSTALL_FAILED_VERIFICATION_TIMEOUT':
      return 'verification_failed';
    case 'INSTALL_FAILED_USER_RESTRICTED':
    case 'INSTALL_FAILED_ABORTED':
    case 'INSTALL_FAILED_INTERNAL_ERROR':
    case 'INSTALL_FAILED_DEPRECATED_SDK_VERSION':
      return 'blocked_by_android';
    case 'INSTALL_FAILED_OLDER_SDK':
      return 'older_sdk';
    default:
      return 'unknown';
  }
}

/** Reads back what is installed now. Any read that fails leaves its field unknown. */
async function readAfter(ctx: ReadContext, record: PlanRecord): Promise<PixelApkAfter> {
  const unknown = {
    versionCode: null,
    matchesApk: null,
    replaced: null,
    unchanged: null,
    gatewayRunning: null,
    lineIdle: null,
  };
  try {
    const version = await installedVersion(ctx, record.pkg, false);
    let path: CheckedPath | null = null;
    try {
      path = await installedPath(ctx, record.pkg);
    } catch (error) {
      if (isPixelApkError(error) && error.code === 'aborted') throw error;
    }
    let signer: string | null = null;
    if (path !== null) {
      try {
        signer = await installedSigner(ctx, path);
      } catch (error) {
        if (isPixelApkError(error) && error.code === 'aborted') throw error;
      }
    }
    const replaced = path === null ? null : path !== record.path;
    const matchesApk =
      version === null || signer === null ? null : version === record.apkVersion && signer === record.signer;
    const unchanged =
      version === null || path === null ? null : version === record.installedVersion && !replaced;
    let running: boolean | null = null;
    if (record.gateway) {
      // Android restarts nothing by itself; report what the recovery service does, without starting it.
      for (let i = 0; i < GATEWAY_POLL_TRIES; i += 1) {
        running = await gatewayRunning(ctx);
        if (running === true) break;
        await new Promise((resolve) => setTimeout(resolve, GATEWAY_POLL_MS));
        throwIfAborted(ctx.signal);
      }
    }
    return {
      versionCode: version,
      matchesApk,
      replaced,
      unchanged,
      gatewayRunning: running,
      lineIdle: await lineIdle(ctx),
    };
  } catch {
    return unknown;
  }
}

/**
 * Installs a reviewed plan after the owner confirmed it. Throws only when nothing was sent to Android; once the
 * APK is on its way the result says what happened, and `unconfirmed` must not be retried automatically.
 */
export async function runPixelApkInstall(
  options: RunPixelApkInstallOptions,
  internals: PixelApkInternals = {},
): Promise<PixelApkRunResult> {
  const { plan, session } = options;
  const now = internals.now ?? Date.now;
  const record = records.get(plan);
  if (!record || record.used || !record.bytes) fail(record?.used ? 'plan_used' : 'plan_expired');
  if (record.session !== session) fail('plan_session_mismatch');
  if (options.confirmation?.planId !== plan.id || options.confirmation.apkSha256 !== plan.apk.sha256) {
    fail('confirmation_required');
  }
  if (now() >= plan.expiresAt) {
    discardPixelApkPlan(plan);
    fail('plan_expired');
  }
  // Single use from here on, whatever happens next.
  record.used = true;
  clearTimeout(record.expiryTimer);
  const bytes = record.bytes;

  try {
    return await withTask(session, options.signal, async (signal) => {
      const ctx: ReadContext = { shell: record.shell, signal, subtle: record.subtle };
      report(options.onProgress, { phase: 'checking_phone' });
      if ((await sha256Hex(record.subtle, bytes)) !== plan.apk.sha256) fail('changed_since_review');
      if (record.gateway) {
        const pkg = await resolveGateway(ctx, record.gatewayPins.packageSha256);
        if (pkg !== record.pkg) fail('changed_since_review');
      }
      const version = await installedVersion(ctx, record.pkg, !record.gateway);
      if (version !== record.installedVersion) fail('changed_since_review');
      if ((await installedPath(ctx, record.pkg)) !== record.path) fail('changed_since_review');
      const checkedAt = await checkSafety(options.safety, ctx, record.gateway, now);
      // The line is the last thing read before the APK goes out, as in the appliance's own checks.
      await requireLineIdle(ctx);
      assertSession(session);
      if (now() >= plan.expiresAt) fail('plan_expired');
      requireFreshRead(checkedAt, now);
      const budget = Math.min(session.remainingMs - SESSION_MARGIN_MS, INSTALL_MAX_MS);
      if (budget < PIXEL_APK_MIN_SESSION_MS - SESSION_MARGIN_MS) fail('session_too_short');
      throwIfAborted(signal);

      // From here on the change may happen: report, never throw.
      report(options.onProgress, { phase: 'sending', sentBytes: 0, totalBytes: bytes.length });
      let reply: ReturnType<typeof parseInstallReply> = { kind: 'unclear' };
      let lost = false;
      try {
        const result = await record.shell.run(installScript(record.pkg, bytes.length), {
          signal,
          timeoutMs: budget,
          maxStdoutBytes: 16 * 1024,
          stdin: bytes,
          stallMs: INSTALL_STALL_MS,
          onStdinProgress: (sentBytes) => {
            report(options.onProgress, {
              phase: sentBytes >= bytes.length ? 'installing' : 'sending',
              sentBytes,
              totalBytes: bytes.length,
            });
          },
        });
        reply = parseInstallReply(result.exitCode, result.stdout);
      } catch {
        lost = true;
      }

      report(options.onProgress, { phase: 'verifying' });
      let after: PixelApkAfter = {
        versionCode: null,
        matchesApk: null,
        replaced: null,
        unchanged: null,
        gatewayRunning: null,
        lineIdle: null,
      };
      if (!signal.aborted && session.state === 'ready') {
        const check = new AbortController();
        const stop = () => check.abort();
        signal.addEventListener('abort', stop, { once: true });
        const timer = setTimeout(stop, POST_CHECK_MS);
        try {
          after = await readAfter({ ...ctx, signal: check.signal }, record);
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', stop);
        }
      }
      // A same-version reinstall shows only in the new code path, so require it.
      if (!lost && reply.kind === 'success' && after.matchesApk === true && after.replaced === true) {
        return { outcome: 'installed', failure: null, after };
      }
      if (!lost && reply.kind === 'failure') {
        return { outcome: 'failed', failure: failureFrom(reply.code), after };
      }
      return { outcome: 'unconfirmed', failure: null, after };
    });
  } catch (error) {
    if (error instanceof PixelApkError) throw error;
    return fail('session_closed');
  } finally {
    discardPixelApkPlan(plan);
  }
}
