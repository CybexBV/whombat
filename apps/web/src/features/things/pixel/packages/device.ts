/**
 * The phone side of APK repair and update. Only fixed scripts run, built here; the one variable part, an
 * application id or the installed APK's path, is validated against a strict pattern and has come from Android's
 * own package list. Every output is size-capped and parsed strictly; anything unexpected is a failed read.
 * The Gateway lookup, service and line readings are the appliance's adbcheck scripts, character for character.
 */

import type { Adb } from '@yume-chan/adb';
import { closeProcess, withAdbHandle } from '../adbHandle';
import { equalBytes, throwIfAborted, u64 } from './bytes';
import { fail, isPixelApkError, PixelApkError } from './errors';
import { GATEWAY_PACKAGE_SHA256, packageDigest } from './inspect';
import { PACKAGE_NAME } from './manifest';
import { readSigningBlock, verifyApkSignatures } from './signature';
import { findZipEnd } from './zip';

declare const fixedScript: unique symbol;
/** A script built in this file. Nothing outside it can make one. */
export type FixedScript = string & { readonly [fixedScript]: true };
const script = (text: string) => text as FixedScript;

export interface ShellRunOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly maxStdoutBytes: number;
  /** Bytes for stdin (the APK for an install). */
  readonly stdin?: Uint8Array;
  /** A stdin write that takes longer than this aborts the run. */
  readonly stallMs?: number;
  readonly onStdinProgress?: (sentBytes: number) => void;
}

export interface ShellResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
}

/** The only door to the phone this module uses. Tests provide a fake; production wraps the session's Adb. */
export interface PixelApkShell {
  run(command: FixedScript, options: ShellRunOptions): Promise<ShellResult>;
}

const STDIN_CHUNK_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

/** The parts of the library's streams used here, so its own stream types fit. */
interface ByteSource {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; releaseLock(): void };
}
interface ByteSink {
  getWriter(): { write(chunk: Uint8Array): Promise<void>; close(): Promise<void>; releaseLock(): void };
}

async function readCapped(
  stream: ByteSource,
  max: number,
  onOverflow: () => void,
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      length += value.length;
      if (length > max) {
        onOverflow();
        return null;
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Wraps the browser session's Adb. Requires Android's shell protocol (exit codes, binary-safe output). */
export function adbApkShell(adb: Adb): PixelApkShell {
  return {
    async run(command, options) {
      const shell = adb.subprocess.shellProtocol;
      if (!shell?.isSupported) fail('shell_unsupported');
      throwIfAborted(options.signal);
      const controller = new AbortController();
      let reason: 'aborted' | 'timeout' | 'device_output_invalid' | null = null;
      const stop = (why: 'aborted' | 'timeout' | 'device_output_invalid') => {
        reason ??= why;
        controller.abort();
      };
      // Settles as soon as the run is stopped, even if a stream below never does.
      const stopped = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => reject(new PixelApkError(reason ?? 'aborted')), {
          once: true,
        });
      });
      stopped.catch(() => {});
      const onAbort = () => stop('aborted');
      options.signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => stop('timeout'), options.timeoutMs);
      try {
        return await withAdbHandle(
          controller.signal,
          () => shell.spawn([command]),
          closeProcess,
          async (process) => {
            const overflow = () => stop('device_output_invalid');
            const [out, , exitCode, writeFailed] = await Promise.all([
              readCapped(process.stdout, options.maxStdoutBytes, overflow).catch(() => null),
              readCapped(process.stderr, MAX_STDERR_BYTES, overflow).catch(() => null),
              process.exited,
              options.stdin
                ? writeStdin(process.stdin, options, stop, stopped, controller.signal).then(
                    () => false,
                    () => true,
                  )
                : false,
            ]);
            if (reason) fail(reason);
            if (out === null) fail('device_output_invalid');
            // PackageManager can reject an APK and close stdin before the last chunk.
            // A broken pipe alone proves neither failure nor success.
            if (writeFailed && parseInstallReply(exitCode, out).kind !== 'failure') fail('session_closed');
            return { exitCode, stdout: out };
          },
        );
      } catch (error) {
        if (reason) fail(reason);
        if (isPixelApkError(error)) throw error;
        return fail('session_closed');
      } finally {
        clearTimeout(timer);
        options.signal.removeEventListener('abort', onAbort);
        controller.abort();
      }
    },
  };
}

async function writeStdin(
  stdin: ByteSink,
  options: ShellRunOptions,
  stop: (why: 'timeout') => void,
  stopped: Promise<never>,
  signal: AbortSignal,
): Promise<void> {
  const bytes = options.stdin as Uint8Array;
  const writer = stdin.getWriter();
  try {
    for (let offset = 0; offset < bytes.length; offset += STDIN_CHUNK_BYTES) {
      const chunk = bytes.slice(offset, Math.min(offset + STDIN_CHUNK_BYTES, bytes.length));
      const stall = setTimeout(() => stop('timeout'), options.stallMs ?? 30_000);
      try {
        signal.throwIfAborted();
        await Promise.race([writer.write(chunk), stopped]);
      } finally {
        clearTimeout(stall);
      }
      try {
        options.onStdinProgress?.(Math.min(offset + chunk.length, bytes.length));
      } catch {
        // A caller's progress display must not stop an install halfway.
      }
    }
    // Android may already have closed the pipe after consuming the declared size.
    await Promise.race([writer.close(), stopped]).catch(() => {});
  } finally {
    writer.releaseLock();
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true });
function text(bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    return fail('device_output_invalid');
  }
}

// --- Fixed scripts --------------------------------------------------------------------------------------------

// Mirrors appliance/network/linkgateway/adbcheck/check.go. Keep both in step.
const SETUP = 'exec 2>/dev/null; set -o pipefail || exit 1; ';
const LOOKUP =
  SETUP +
  `pkg=$(cmd package list packages --user 0 .link.gateway | sed -nE 's/^package:([a-z][a-z0-9_.]*\\.link\\.gateway)$/\\1/p') || exit 1; ` +
  `if [ -z "$pkg" ]; then echo missing; exit 0; fi; ` +
  `digest=$(printf '%s' "$pkg" | sha256sum) || exit 1; ` +
  `[ "\${digest%% *}" = ${GATEWAY_PACKAGE_SHA256} ] || exit 1; `;
const FILTER = " | sed -nE '";
export const GATEWAY_LOOKUP = script(`${LOOKUP}echo "package=$pkg"`);
export const GATEWAY_SERVICE = script(
  LOOKUP +
    `dumpsys -t 2 activity services "$pkg"/.pairing.RecoveryService` +
    FILTER +
    `s/^ACTIVITY MANAGER SERVICES \\(dumpsys activity services\\)$/services/p;` +
    `s/^  \\(nothing\\)$/empty/p;` +
    `s/^  User 0 active services:$/active/p;` +
    `s|^  \\* ServiceRecord\\{[[:xdigit:]]+ u0 [a-z0-9_.]+\\.link\\.gateway/([a-z0-9_.]+\\.link\\.gateway)?\\.pairing\\.RecoveryService[ }].*$|gateway|p;` +
    `s/^[[:space:]]+app=ProcessRecord\\{.*$/process/p'`,
);
export const LINE_STATE = script(
  SETUP +
    'dumpsys -t 2 telephony.registry' +
    FILTER +
    `s/^[[:space:]]*Phone Id=([0-9]+)$/phone=\\1/p;` +
    `s/^[[:space:]]*mCallState=([0-9]+)$/call=\\1/p;` +
    `s/^[[:space:]]*mDefaultPhoneId=-?[0-9]+$/end/p;` +
    `/^[[:space:]]*(Phone Id|mCallState|mDefaultPhoneId)/s/.*/invalid/p'`,
);
export const SDK_LEVEL = script(`${SETUP}getprop ro.build.version.sdk`);

/** A package id that passed Android's own name rule; safe inside single quotes and as one shell word. */
export type CheckedPackage = string & { readonly __checkedPackage: true };
export function checkedPackage(name: string): CheckedPackage {
  if (!PACKAGE_NAME.test(name)) fail('device_output_invalid');
  return name as CheckedPackage;
}

/** The base APK path Android reported, under /data/app, without dot segments. */
export type CheckedPath = string & { readonly __checkedPath: true };
const APP_PATH = /^\/data\/app\/(?:[A-Za-z0-9_=~.+-]{1,255}\/){1,2}base\.apk$/;
export function checkedPath(path: string): CheckedPath {
  if (!APP_PATH.test(path) || path.split('/').some((part) => part === '.' || part === '..')) {
    fail('package_location_unsupported');
  }
  return path as CheckedPath;
}

export function listPackageScript(pkg: CheckedPackage, thirdPartyOnly: boolean): FixedScript {
  return script(
    `${SETUP}cmd package list packages --user 0 --show-versioncode ${thirdPartyOnly ? '-3 ' : ''}'${pkg}'`,
  );
}
export function packagePathScript(pkg: CheckedPackage): FixedScript {
  return script(`${SETUP}cmd package path --user 0 '${pkg}'`);
}
export function versionNameScript(pkg: CheckedPackage): FixedScript {
  return script(
    `${SETUP}dumpsys -t 2 package '${pkg}'${FILTER}s/^[[:space:]]*versionName=([0-9A-Za-z][0-9A-Za-z._+-]{0,39})$/\\1/p'`,
  );
}
/** The installed APK's last bytes hold its Central Directory and signing block: a short read first. */
export const INSTALLED_TAIL_BYTES = 8 * 1024 * 1024;
const TAIL_STEPS = [256 * 1024, INSTALLED_TAIL_BYTES] as const;
export function tailScript(path: CheckedPath, bytes: number = INSTALLED_TAIL_BYTES): FixedScript {
  if (!TAIL_STEPS.includes(bytes as (typeof TAIL_STEPS)[number])) fail('device_output_invalid');
  return script(`${SETUP}tail -c ${bytes} '${path}'`);
}
/**
 * Streams exactly `size` bytes from stdin into PackageManager. No downgrade, test-only, permission-grant or
 * verifier-bypass flag; `--pkg` binds the session to the reviewed id. Output is a status word or a failure code.
 */
export function installScript(pkg: CheckedPackage, size: number): FixedScript {
  if (!Number.isSafeInteger(size) || size <= 0) fail('apk_unreadable');
  return script(`cmd package install --user 0 --pkg '${pkg}' -S ${size} 2>&1`);
}

// --- Reads ----------------------------------------------------------------------------------------------------

export interface ReadContext {
  readonly shell: PixelApkShell;
  readonly signal: AbortSignal;
  readonly subtle?: SubtleCrypto;
}

const READ_TIMEOUT_MS = 10_000;
const SMALL_OUTPUT = 64 * 1024;
const LIST_OUTPUT = 512 * 1024;

async function read(ctx: ReadContext, command: FixedScript, max = SMALL_OUTPUT, timeoutMs = READ_TIMEOUT_MS) {
  try {
    return await ctx.shell.run(command, { signal: ctx.signal, timeoutMs, maxStdoutBytes: max });
  } catch (error) {
    if (
      error instanceof PixelApkError &&
      ['aborted', 'session_closed', 'shell_unsupported'].includes(error.code)
    ) {
      throw error;
    }
    return fail('device_read_failed');
  }
}

function lines(output: string): string[] {
  if (output === '') return [];
  if (!output.endsWith('\n')) fail('device_output_invalid');
  return output.slice(0, -1).split('\n');
}

/** Resolves Link Gateway's id by digest, on the phone and again here. */
export async function resolveGateway(ctx: ReadContext, packageSha256: string): Promise<CheckedPackage> {
  const { exitCode, stdout } = await read(ctx, GATEWAY_LOOKUP);
  // A second match or a lookalike makes the digest check on the phone exit 1.
  if (exitCode !== 0) fail('gateway_ambiguous');
  const out = text(stdout);
  if (out === 'missing\n') fail('gateway_not_found');
  const match = /^package=([a-z][a-z0-9_.]*\.link\.gateway)\n$/.exec(out);
  if (!match?.[1]) fail('device_output_invalid');
  if ((await packageDigest(match[1], ctx.subtle)) !== packageSha256) fail('gateway_ambiguous');
  return checkedPackage(match[1]);
}

/** The installed version code for user 0, or null when the package is not in that list. */
export async function installedVersion(
  ctx: ReadContext,
  pkg: CheckedPackage,
  thirdPartyOnly: boolean,
): Promise<number | null> {
  const { exitCode, stdout } = await read(ctx, listPackageScript(pkg, thirdPartyOnly), LIST_OUTPUT);
  if (exitCode !== 0) fail('device_read_failed');
  let version: number | null = null;
  for (const line of lines(text(stdout))) {
    const match = /^package:([A-Za-z0-9_.]+) versionCode:(\d{1,16})$/.exec(line);
    if (!match) fail('device_output_invalid');
    if (match[1] !== pkg) continue;
    if (version !== null) fail('device_output_invalid');
    version = Number(match[2]);
    if (!Number.isSafeInteger(version)) fail('device_output_invalid');
  }
  return version;
}

/** The one base APK. Splits or a location outside /data/app are refused. */
export async function installedPath(ctx: ReadContext, pkg: CheckedPackage): Promise<CheckedPath> {
  const { exitCode, stdout } = await read(ctx, packagePathScript(pkg));
  if (exitCode !== 0) fail('device_read_failed');
  const found = lines(text(stdout));
  if (found.length === 0) fail('package_not_installed');
  if (found.length > 1) fail('package_has_splits');
  const match = /^package:(\/.+)$/.exec(found[0] ?? '');
  if (!match?.[1]) fail('device_output_invalid');
  return checkedPath(match[1]);
}

export async function installedVersionName(ctx: ReadContext, pkg: CheckedPackage): Promise<string | null> {
  try {
    const { exitCode, stdout } = await read(ctx, versionNameScript(pkg));
    const found = exitCode === 0 ? lines(text(stdout)) : [];
    return found.length === 1 ? (found[0] ?? null) : null;
  } catch (error) {
    if (error instanceof PixelApkError && (error.code === 'aborted' || error.code === 'session_closed'))
      throw error;
    return null;
  }
}

/** Verifies the installed APK's own signing block and returns its one signer's certificate digest. */
export async function installedSigner(ctx: ReadContext, path: CheckedPath): Promise<string> {
  for (const size of TAIL_STEPS) {
    let tail: Uint8Array;
    try {
      const { exitCode, stdout } = await read(ctx, tailScript(path, size), size, 60_000);
      if (exitCode !== 0) fail('installed_signer_unreadable');
      tail = stdout;
    } catch (error) {
      if (error instanceof PixelApkError && (error.code === 'aborted' || error.code === 'session_closed'))
        throw error;
      return fail('installed_signer_unreadable');
    }
    try {
      // Map the tail to file offsets: the Central Directory ends where the end record starts.
      const end = findZipEnd(tail, 'derive');
      const footer = end.cdOffset - end.base - 24;
      const blockStart = footer >= 0 ? end.cdOffset - u64(tail, footer) - 8 : -1;
      if (blockStart < end.base) {
        // Only a whole file read can prove the block is missing; otherwise read more of it.
        if (tail.length === size) continue;
        fail('installed_signer_unreadable');
      }
      const block = readSigningBlock(tail, end.cdOffset, end.base);
      if (!block) fail('installed_signer_unreadable');
      const facts = await verifyApkSignatures({
        bytes: tail,
        base: end.base,
        cdOffset: end.cdOffset,
        eocdOffset: end.eocdOffset,
        block,
        verifyContent: false,
        subtle: ctx.subtle ?? globalThis.crypto.subtle,
        signal: ctx.signal,
      });
      return facts.signerSha256;
    } catch (error) {
      if (error instanceof PixelApkError && error.code === 'aborted') throw error;
      if (error instanceof PixelApkError && error.code === 'apk_signer_rotation_unsupported') throw error;
      return fail('installed_signer_unreadable');
    }
  }
  return fail('installed_signer_unreadable');
}

export async function deviceSdk(ctx: ReadContext): Promise<number> {
  const { exitCode, stdout } = await read(ctx, SDK_LEVEL);
  const match = /^(\d{2,3})\n$/.exec(text(stdout));
  if (exitCode !== 0 || !match) fail('device_output_invalid');
  return Number(match[1]);
}

/** Every modem idle: true; any call or ringing: false; partial or odd output: null (as adbcheck.idle). */
export function parseLine(output: string): boolean | null {
  const parts = output.split('\n');
  if (
    (parts.length !== 4 && parts.length !== 6) ||
    parts[parts.length - 2] !== 'end' ||
    parts.at(-1) !== ''
  ) {
    return null;
  }
  if (parts[0] !== 'phone=0' || (parts.length === 6 && parts[2] !== 'phone=1')) return null;
  let idle = true;
  for (let i = 1; i < parts.length - 2; i += 2) {
    switch (parts[i]) {
      case 'call=0':
        break;
      case 'call=1':
      case 'call=2':
        idle = false;
        break;
      default:
        return null;
    }
  }
  return idle;
}

export async function lineIdle(ctx: ReadContext): Promise<boolean | null> {
  try {
    const { exitCode, stdout } = await read(ctx, LINE_STATE);
    if (exitCode !== 0) return null;
    return parseLine(new TextDecoder().decode(stdout));
  } catch (error) {
    if (error instanceof PixelApkError && (error.code === 'aborted' || error.code === 'session_closed'))
      throw error;
    return null;
  }
}

/** Gateway's recovery service: running, stopped, or null when the reading is incomplete (as adbcheck.running). */
export async function gatewayRunning(ctx: ReadContext): Promise<boolean | null> {
  try {
    const { exitCode, stdout } = await read(ctx, GATEWAY_SERVICE);
    if (exitCode !== 0) return null;
    const out = new TextDecoder().decode(stdout);
    if (out === 'services\nactive\ngateway\nprocess\n') return true;
    if (out === 'services\nempty\n') return false;
    return null;
  } catch (error) {
    if (error instanceof PixelApkError && error.code === 'aborted') throw error;
    return null;
  }
}

export type InstallReply =
  | { readonly kind: 'success' }
  | { readonly kind: 'failure'; readonly code: string | null }
  | { readonly kind: 'unclear' };

/** PackageManager prints `Success`, or `Failure [INSTALL_…` with a reason we never pass on. */
export function parseInstallReply(exitCode: number, stdout: Uint8Array): InstallReply {
  let out: string;
  try {
    out = decoder.decode(stdout);
  } catch {
    return { kind: 'unclear' };
  }
  const failure = /^Failure \[([A-Z][A-Z0-9_]{0,63})/m.exec(out);
  if (failure) return { kind: 'failure', code: failure[1] ?? null };
  if (/^Error: /m.test(out)) return { kind: 'failure', code: null };
  if (exitCode === 0 && /^Success\r?$/m.test(out)) return { kind: 'success' };
  return { kind: 'unclear' };
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return equalBytes(a, b);
}
