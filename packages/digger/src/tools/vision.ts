/**
 * Digger's `vision_analyze` tool: loads an image from a workspace path, a fresh browser screenshot
 * path (under `$HERMES_HOME/cache/whombat-browser`), a `data:` URL, or (when network access is on)
 * an SSRF-checked `http(s)` URL.
 *
 * Matches Hermes's behaviour under Whombat:
 * - On vision-capable main models (Claude, GPT-5/Codex), uses the native fast path: validates magic
 *   bytes, optionally crops `[x1, y1, x2, y2]` before downscaling, enforces history-reuse sizing
 *   (1568 px long edge / 256 KiB target), guards against duplicate re-embeds and per-session repeat
 *   loops, and attaches a `ModelImageBlock` on `MultimodalToolResult.contentBlocks`.
 * - On non-vision routes, calls an optional auxiliary `ModelTransport` to describe the image, or
 *   refuses honestly when no vision backend is available.
 * - Enforces strict path confinement: allows workspace/allowed roots and explicit media-cache
 *   folders (for browser screenshots) while blocking the rest of `$HERMES_HOME`, credential stores,
 *   `.env` files, symlink escapes, and private/metadata SSRF targets.
 */
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  buildImageScaleNote,
  type ImageProcessor,
  MAX_BASE64_IMAGE_BYTES,
  MAX_IMAGE_SIDE,
  MAX_RAW_IMAGE_BYTES,
  prepareImageForModel,
  VISION_EMBED_MAX_DIMENSION,
  VISION_EMBED_TARGET_BYTES,
} from '../attachments/image';
import { collectCompletion, type ModelContentBlock, type ModelTransport } from '../model/types.js';
import { makeToolResult } from './output';
import {
  canonicalizeExistingPrefixSync,
  isBlockedEnvFile,
  isInsideDir,
  PathGuardError,
  resolveWithSymlinks,
  SKILLS_HUB_DIR,
  SKILLS_STATE_DIR,
} from './paths';
import type { DiggerTool, ToolContext, ToolResult } from './types';

export const VISION_TOOL_NAME = 'vision_analyze';

/** Hard raw-byte ingest cap for local files, data URLs and HTTP downloads (50 MiB). */
export const VISION_MAX_INGEST_BYTES = 50 * 1024 * 1024;
/** Default history-reuse byte budget for natively embedded tool images (256 KiB). */
export const VISION_DEFAULT_EMBED_TARGET_BYTES = VISION_EMBED_TARGET_BYTES;
export const VISION_MIN_EMBED_TARGET_BYTES = 64 * 1024;
export const VISION_MAX_EMBED_TARGET_BYTES = 4 * 1024 * 1024;
/** Default per-image repeat cap for delegated subagents (0 = unlimited for main turns). */
export const VISION_SUBAGENT_REPEAT_CAP = 3;

const MAX_REPEAT_KEYS = 4096;
const MAX_REDIRECTS = 5;
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

/** Subdirectories inside `$HERMES_HOME` that hold media/screenshots vision may read. */
const MEDIA_CACHE_SUBDIRS = ['cache/whombat-browser', 'cache/vision', 'cache/images', 'images'] as const;

const HOME_CREDENTIAL_FILES = [
  '.netrc',
  '_netrc',
  '.pgpass',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
] as const;

const HOME_CREDENTIAL_DIRS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.config/gh',
  '.config/gcloud',
] as const;

/** A `ToolResult` carrying provider-neutral multimodal content blocks for the model tool-result message. */
export interface MultimodalToolResult extends ToolResult {
  readonly contentBlocks: readonly ModelContentBlock[];
}

export function isMultimodalToolResult(result: ToolResult): result is MultimodalToolResult {
  return (
    'contentBlocks' in result &&
    Array.isArray((result as Partial<MultimodalToolResult>).contentBlocks) &&
    ((result as Partial<MultimodalToolResult>).contentBlocks?.length ?? 0) > 0
  );
}

/** Returns the content to place on `ModelToolResultMessage.content`: multimodal blocks when present, else text. */
export function toolResultModelContent(result: ToolResult): string | readonly ModelContentBlock[] {
  return isMultimodalToolResult(result) ? result.contentBlocks : result.output;
}

/** Per-session tracker that bounds repeated native embeds of the same image across turns. */
export class VisionRepeatTracker {
  readonly #counts = new Map<string, number>();

  #key(sessionId: string, imageKey: string): string {
    return `${sessionId}\0${imageKey}`;
  }

  /** Atomically checks and reserves one embed slot. Returns `null` if allowed, or current count if refused. */
  reserve(sessionId: string, imageKey: string, cap: number): number | null {
    if (cap <= 0) return null;
    const key = this.#key(sessionId, imageKey);
    const count = this.#counts.get(key) ?? 0;
    if (count >= cap) return count;
    this.#record(key, count + 1);
    return null;
  }

  record(sessionId: string, imageKey: string): void {
    const key = this.#key(sessionId, imageKey);
    this.#record(key, (this.#counts.get(key) ?? 0) + 1);
  }

  release(sessionId: string, imageKey: string): void {
    const key = this.#key(sessionId, imageKey);
    const count = this.#counts.get(key) ?? 0;
    if (count > 1) this.#counts.set(key, count - 1);
    else this.#counts.delete(key);
  }

  count(sessionId: string, imageKey: string): number {
    return this.#counts.get(this.#key(sessionId, imageKey)) ?? 0;
  }

  #record(key: string, next: number): void {
    this.#counts.delete(key);
    this.#counts.set(key, next);
    while (this.#counts.size > MAX_REPEAT_KEYS) {
      const oldest = this.#counts.keys().next().value;
      if (oldest === undefined) break;
      this.#counts.delete(oldest);
    }
  }
}

export interface VisionToolOptions {
  /** True when the active main model accepts image blocks in tool results (default `true`). */
  nativeVision?: boolean;
  /** Optional auxiliary vision transport used when `nativeVision` is false. */
  auxiliaryTransport?: ModelTransport;
  /** Model id for `auxiliaryTransport` when `nativeVision` is false. */
  auxiliaryModel?: string;
  /** History-reuse byte budget for native embeds (clamped 64 KiB..4 MiB, default 256 KiB). */
  embedTargetBytes?: number;
  /** History-reuse longest-side target for native embeds (default 1568 px). */
  embedMaxDimension?: number;
  /** Maximum native embeds of the same image per session (0 = unlimited; default 3 for subagents, 0 for main). */
  maxCallsPerImage?: number;
  /** Marks this tool as running inside a delegated subagent (applies default repeat cap of 3). */
  isSubagent?: boolean;
  /** Session identifier scoping repeat limits. */
  sessionId?: string;
  /** Shared repeat tracker (defaults to an instance local to this tool). */
  repeatTracker?: VisionRepeatTracker;
  /** Canonical paths of images already natively attached on the active user turn (prevents duplicate embed). */
  nativeTurnImages?: ReadonlySet<string> | (() => ReadonlySet<string>);
  /** Additional directories (e.g. fresh screenshot directories) allowed for vision reads. */
  mediaCacheDirs?: readonly string[];
  /** Allow fetching remote http(s) URLs when `ctx.network` is true (default `true`). */
  allowRemoteUrls?: boolean;
  /** Custom SSRF-checked URL fetcher override (primarily for tests). */
  fetchUrl?: (url: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Buffer>;
  /** Custom DNS lookup override (for deterministic SSRF tests). */
  dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  /** Optional external image processor for cropping/resizing non-PNG formats. */
  imageProcessor?: ImageProcessor;
}

const EXPLICIT_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function clampEmbedTargetBytes(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return VISION_DEFAULT_EMBED_TARGET_BYTES;
  return Math.max(VISION_MIN_EMBED_TARGET_BYTES, Math.min(VISION_MAX_EMBED_TARGET_BYTES, Math.floor(raw)));
}

function resolveRepeatCap(options: VisionToolOptions): number {
  if (typeof options.maxCallsPerImage === 'number' && Number.isFinite(options.maxCallsPerImage)) {
    return Math.max(0, Math.floor(options.maxCallsPerImage));
  }
  return options.isSubagent ? VISION_SUBAGENT_REPEAT_CAP : 0;
}

function visionError(message: string, error: 'error' | 'denied' | 'cancelled' = 'error'): ToolResult {
  const payload = { success: false, error: message };
  return makeToolResult({
    ok: false,
    output: JSON.stringify(payload),
    error,
    structured: payload,
  });
}

function parseRegion(
  raw: unknown,
): { ok: true; region: [number, number, number, number] | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, region: null };
  if (
    !Array.isArray(raw) ||
    raw.length !== 4 ||
    !raw.every((v) => typeof v === 'number' && Number.isFinite(v))
  ) {
    return {
      ok: false,
      message:
        'Invalid region: expected [x1, y1, x2, y2] as four numbers (pixel coordinates in the original image).',
    };
  }
  return { ok: true, region: [raw[0] as number, raw[1] as number, raw[2] as number, raw[3] as number] };
}

/* SSRF guards for optional remote HTTP(S) image fetches ------------------------------------------------------------ */

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIp(ip: string): boolean {
  const clean =
    ip
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .split('%')[0] ?? '';
  const version = isIP(clean);
  if (version === 4) return isPrivateIpv4(clean);
  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    const mappedV4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(clean);
    if (mappedV4?.[1]) return isPrivateIpv4(mappedV4[1]);
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(clean)) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafeRemoteImageUrl(
  rawUrl: string,
  dnsLookup?: (hostname: string) => Promise<readonly string[]>,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PathGuardError('invalid', 'Invalid image URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PathGuardError('forbidden', 'Only http:// and https:// image URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new PathGuardError('forbidden', 'Blocked: image URL must not embed credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new PathGuardError('forbidden', `Blocked: private or local image URL (${host || 'unknown'}).`);
  }
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) {
    if (isPrivateIp(host)) {
      throw new PathGuardError('forbidden', `Blocked: private or internal IP address (${host}).`);
    }
    return parsed;
  }
  let addresses: readonly string[];
  try {
    if (dnsLookup) {
      addresses = await dnsLookup(host);
    } else {
      const records = await lookup(host, { all: true });
      addresses = records.map((r) => r.address);
    }
  } catch {
    throw new PathGuardError('forbidden', `Could not resolve hostname '${host}'.`);
  }
  if (!addresses.length || addresses.some((addr) => isPrivateIp(addr))) {
    throw new PathGuardError('forbidden', `Blocked: '${host}' resolves to a private or internal address.`);
  }
  return parsed;
}

async function downloadRemoteImage(
  rawUrl: string,
  options: {
    signal: AbortSignal;
    maxBytes: number;
    dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  },
): Promise<Buffer> {
  let currentUrl = rawUrl;
  const timeoutCtrl = new AbortController();
  const timer = setTimeout(() => timeoutCtrl.abort(), DEFAULT_HTTP_TIMEOUT_MS);
  timer.unref?.();
  const combinedSignal = AbortSignal.any([options.signal, timeoutCtrl.signal]);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertSafeRemoteImageUrl(currentUrl, options.dnsLookup);
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'image/*,*/*;q=0.8' },
        signal: combinedSignal,
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!loc || hop === MAX_REDIRECTS) {
          throw new Error('Too many redirects while downloading image.');
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status} while downloading image.`);
      }

      const contentLength = Number(res.headers.get('content-length') ?? '');
      if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`Image too large (${contentLength} bytes, limit ${options.maxBytes} bytes).`);
      }

      if (!res.body) {
        throw new Error('Remote image response had no body.');
      }

      const chunks: Buffer[] = [];
      let total = 0;
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > options.maxBytes) {
            throw new Error(`Image too large (exceeds ${options.maxBytes} bytes).`);
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks, total);
    }
    throw new Error('Too many redirects while downloading image.');
  } finally {
    clearTimeout(timer);
  }
}

/* Local path confinement for vision (workspace + readOnly + browser/media cache dirs) ------------------------------ */

function mediaCacheRootsOf(ctx: ToolContext, extraDirs?: readonly string[]): string[] {
  const env = ctx.env ?? process.env;
  const hermesHomeRaw = ctx.hermesHome ?? env.HERMES_HOME?.trim();
  const roots: string[] = [];
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    const hermesHome = canonicalizeExistingPrefixSync(hermesHomeRaw);
    for (const sub of MEDIA_CACHE_SUBDIRS) {
      roots.push(canonicalizeExistingPrefixSync(join(hermesHome, sub)));
    }
  }
  for (const dir of extraDirs ?? []) {
    if (dir && isAbsolute(dir)) roots.push(canonicalizeExistingPrefixSync(dir));
  }
  return [...new Set(roots)];
}

async function resolveVisionLocalPath(
  rawPath: string,
  ctx: ToolContext,
  extraMediaDirs?: readonly string[],
): Promise<string> {
  const env = ctx.env ?? process.env;
  const commandsHome = ctx.commandsHome ?? env.WHOMBAT_COMMANDS_HOME?.trim() ?? undefined;
  const hermesHomeRaw = ctx.hermesHome ?? env.HERMES_HOME?.trim() ?? undefined;
  const cwdResolved = canonicalizeExistingPrefixSync(ctx.cwd);

  const { resolved, hops } = await resolveWithSymlinks(rawPath, cwdResolved, commandsHome);
  const mediaRoots = mediaCacheRootsOf(ctx, extraMediaDirs);

  // 1. Inside `$HERMES_HOME`: allow only media/screenshot cache dirs and read-only skills (never `.whombat`/`.hub`).
  let insideProfileAllowed = false;
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    const hermesHome = canonicalizeExistingPrefixSync(hermesHomeRaw);
    const skillsDir = join(hermesHome, 'skills');
    const skillsStateDir = join(skillsDir, SKILLS_STATE_DIR);
    const skillsHubDir = join(skillsDir, SKILLS_HUB_DIR);

    for (const candidate of [resolved, ...hops]) {
      if (isInsideDir(candidate, skillsStateDir) || isInsideDir(candidate, skillsHubDir)) {
        throw new PathGuardError(
          'forbidden',
          'That folder is Whombat’s own profile data and cannot be read with vision_analyze.',
        );
      }
      if (isInsideDir(candidate, hermesHome)) {
        const okMedia = mediaRoots.some((root) => isInsideDir(candidate, root));
        const okSkill = isInsideDir(candidate, skillsDir);
        if (okMedia || okSkill) {
          if (candidate === resolved) insideProfileAllowed = true;
        } else {
          throw new PathGuardError(
            'forbidden',
            'That folder is Whombat’s own (memory, sessions and sign-ins) and cannot be read with vision_analyze.',
          );
        }
      }
    }
  }

  // 2. Explicit forbidden paths (CLI sign-in homes, etc.).
  if (ctx.forbiddenPaths?.length) {
    const forbidden = ctx.forbiddenPaths
      .filter((p) => p && isAbsolute(p))
      .map((p) => canonicalizeExistingPrefixSync(p));
    for (const candidate of [resolved, ...hops]) {
      if (forbidden.some((root) => isInsideDir(candidate, root))) {
        throw new PathGuardError(
          'forbidden',
          'That folder is private to Whombat’s sign-ins or runtime and cannot be read with vision_analyze.',
        );
      }
    }
  }

  // 3. Home credential stores and `.env` files.
  const homeRoots = new Set<string>([canonicalizeExistingPrefixSync(homedir())]);
  if (commandsHome?.trim().startsWith('/')) {
    homeRoots.add(canonicalizeExistingPrefixSync(commandsHome.trim()));
  }
  for (const home of homeRoots) {
    for (const file of HOME_CREDENTIAL_FILES) {
      if (resolved === canonicalizeExistingPrefixSync(join(home, file))) {
        throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a protected credential file.`);
      }
    }
    for (const dir of HOME_CREDENTIAL_DIRS) {
      if (isInsideDir(resolved, canonicalizeExistingPrefixSync(join(home, dir)))) {
        throw new PathGuardError(
          'forbidden',
          `Access denied: '${rawPath}' is inside a protected credential directory.`,
        );
      }
    }
  }
  if (isBlockedEnvFile(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' is a secret-bearing environment file.`,
    );
  }

  // 4. Containment inside allowed workspace roots, readOnlyRoots, or explicit media/screenshot cache roots.
  const writableRootsRaw =
    ctx.allowedRoots && ctx.allowedRoots.length > 0
      ? [...ctx.allowedRoots]
      : [cwdResolved, ...(commandsHome && isAbsolute(commandsHome) ? [commandsHome] : [])];
  const writableRoots = writableRootsRaw.map((r) => canonicalizeExistingPrefixSync(r));
  const readOnlyRoots = (ctx.readOnlyRoots ?? []).map((r) => canonicalizeExistingPrefixSync(r));

  const permitted =
    insideProfileAllowed ||
    writableRoots.some((root) => isInsideDir(resolved, root)) ||
    readOnlyRoots.some((root) => isInsideDir(resolved, root)) ||
    mediaRoots.some((root) => isInsideDir(resolved, root));

  if (!permitted) {
    throw new PathGuardError(
      'outside',
      `Read denied: '${rawPath}' resolves outside the allowed folders and screenshot caches for this turn.`,
    );
  }

  return resolved;
}

async function readLocalImageBounded(resolvedPath: string, maxBytes: number): Promise<Buffer> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    // Non-blocking, so a named pipe is opened at once and refused below instead of waiting for a writer forever.
    handle = await open(resolvedPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await handle.stat();
    if (!st.isFile()) {
      throw new PathGuardError('invalid', `Image path is not a regular file: '${resolvedPath}'.`);
    }
    if (st.size > maxBytes) {
      throw new Error(`Image exceeds maximum ingest size (${st.size} bytes, limit ${maxBytes} bytes).`);
    }
    const readCap = maxBytes + 1;
    const chunks: Buffer[] = [];
    let total = 0;
    const step = Math.min(256 * 1024, Math.max(4096, readCap));
    while (total < readCap) {
      const want = Math.min(step, readCap - total);
      const buf = Buffer.allocUnsafe(want);
      const { bytesRead } = await handle.read(buf, 0, want, total);
      if (bytesRead <= 0) break;
      chunks.push(buf.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > maxBytes) {
      throw new Error(`Image exceeds maximum ingest size (${maxBytes} bytes).`);
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle?.close().catch(() => {});
  }
}

function decodeDataUrl(raw: string, maxBytes: number): Buffer {
  const comma = raw.indexOf(',');
  if (comma === -1) {
    throw new Error('Malformed data: URL.');
  }
  const header = raw.slice(0, comma).toLowerCase();
  if (!header.includes(';base64')) {
    throw new Error('data: URL must be base64-encoded.');
  }
  const payload = raw.slice(comma + 1).replace(/\s+/g, '');
  if (Math.floor((payload.length * 3) / 4) > maxBytes) {
    throw new Error(`data: URL exceeds maximum size (${maxBytes} bytes).`);
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.length % 4 === 1) {
    throw new Error('Invalid base64 payload in data: URL.');
  }
  const decoded = Buffer.from(payload, 'base64');
  if (decoded.length > maxBytes) {
    throw new Error(`data: URL exceeds maximum size (${maxBytes} bytes).`);
  }
  return decoded;
}

function filePathFromUri(src: string): string {
  if (!src.toLowerCase().startsWith('file://')) return src;
  let parsed: URL;
  try {
    parsed = new URL(src);
  } catch {
    throw new PathGuardError('invalid', `Invalid file:// URI: '${src}'.`);
  }
  if (parsed.hostname && parsed.hostname !== 'localhost') {
    throw new PathGuardError('forbidden', 'Remote file:// URIs are not allowed.');
  }
  return decodeURIComponent(parsed.pathname);
}

interface LoadedImageSource {
  bytes: Buffer;
  /** Stable deduplication key (canonical path, URL without fragment, or data-URL hash). */
  imageKey: string;
  /** Canonical local path when loaded from disk (for `ToolResult.paths` and turn-image dedup). */
  resolvedPath?: string;
}

async function loadVisionSource(
  rawSource: string,
  ctx: ToolContext,
  options: VisionToolOptions,
): Promise<LoadedImageSource> {
  const src = rawSource.trim();
  if (!src) {
    throw new PathGuardError('invalid', 'image_url is required.');
  }
  if (src.startsWith('data:')) {
    const bytes = decodeDataUrl(src, VISION_MAX_INGEST_BYTES);
    const digest = createHash('sha256').update(src, 'utf8').digest('hex').slice(0, 32);
    return { bytes, imageKey: `data:${digest}` };
  }
  if (/^https?:\/\//i.test(src)) {
    if (!ctx.network || options.allowRemoteUrls === false) {
      throw new PathGuardError(
        'forbidden',
        'Remote image URLs are not available when network access is off for this turn.',
      );
    }
    const fetcher = options.fetchUrl;
    const bytes = fetcher
      ? await (async () => {
          await assertSafeRemoteImageUrl(src, options.dnsLookup);
          return fetcher(src, { signal: ctx.signal, maxBytes: VISION_MAX_INGEST_BYTES });
        })()
      : await downloadRemoteImage(src, {
          signal: ctx.signal,
          maxBytes: VISION_MAX_INGEST_BYTES,
          ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
        });
    return { bytes, imageKey: `url:${src.split('#', 1)[0]}` };
  }
  if (EXPLICIT_SCHEME_RE.test(src) && !src.toLowerCase().startsWith('file://')) {
    throw new PathGuardError(
      'invalid',
      'Unrecognized image source scheme. Use a local file path, a file:// URI, an http(s) URL, or a data: URL.',
    );
  }

  const candidatePath = filePathFromUri(src);
  const resolvedPath = await resolveVisionLocalPath(candidatePath, ctx, options.mediaCacheDirs);
  const bytes = await readLocalImageBounded(resolvedPath, VISION_MAX_INGEST_BYTES);
  return { bytes, imageKey: `file:${resolvedPath}`, resolvedPath };
}

/**
 * Builds a native multimodal tool result for a fresh browser screenshot (matching Hermes's
 * `_native_screenshot_result` used by Whombat's `browser_vision`), resized to the history-reuse
 * budget. Returns `null` when native vision is disabled or the screenshot cannot be prepared.
 */
export async function createBrowserScreenshotResult(
  metadata: Record<string, unknown>,
  screenshotPath: string,
  options: {
    nativeVision?: boolean;
    embedTargetBytes?: number;
    embedMaxDimension?: number;
    imageProcessor?: ImageProcessor;
  } = {},
): Promise<MultimodalToolResult | null> {
  if (options.nativeVision === false) return null;
  try {
    const bytes = await readLocalImageBounded(screenshotPath, VISION_MAX_INGEST_BYTES);
    const targetBytes = clampEmbedTargetBytes(options.embedTargetBytes);
    const prepared = await prepareImageForModel(bytes, {
      targetRawBytes: Math.floor((targetBytes * 3) / 4),
      targetBase64Bytes: targetBytes,
      targetMaxDimension: options.embedMaxDimension ?? VISION_EMBED_MAX_DIMENSION,
      hardMaxRawBytes: MAX_RAW_IMAGE_BYTES,
      hardMaxBase64Bytes: MAX_BASE64_IMAGE_BYTES,
      hardMaxDimension: MAX_IMAGE_SIDE,
      ...(options.imageProcessor ? { processor: options.imageProcessor } : {}),
    });
    if (!prepared.ok) return null;
    const metaJson = JSON.stringify(metadata);
    const scaleNote = buildImageScaleNote(prepared.scaleInfo, prepared.cropOffset);
    const attachedText =
      `${metaJson}\n\nThe screenshot from this call is attached — inspect it with your native vision.` +
      (scaleNote ? `\n\nNote: ${scaleNote}` : '');
    const base = makeToolResult({
      ok: true,
      output: metaJson,
      paths: [screenshotPath],
      structured: { ...metadata, native_vision: true, size_bytes: prepared.rawBytes },
    });
    return {
      ...base,
      contentBlocks: [
        { type: 'text', text: attachedText },
        { type: 'image', mediaType: prepared.mediaType, data: prepared.base64 },
      ],
    };
  } catch {
    return null;
  }
}

/** Creates Digger's `vision_analyze` tool matching Hermes's schema and Whombat's confinement rules. */
export function createVisionTool(options: VisionToolOptions = {}): DiggerTool {
  const nativeVision = options.nativeVision ?? true;
  const tracker = options.repeatTracker ?? new VisionRepeatTracker();
  const embedTargetBytes = clampEmbedTargetBytes(options.embedTargetBytes);
  const embedMaxDimension = options.embedMaxDimension ?? VISION_EMBED_MAX_DIMENSION;
  const repeatCap = resolveRepeatCap(options);

  return {
    name: VISION_TOOL_NAME,
    description:
      'Load an image into the conversation so you can see it. Call it any time the user references an image ' +
      'or you want to inspect a local image file or browser screenshot — then answer from what you see.',
    category: 'read',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        image_url: {
          type: 'string',
          description: 'Local file path, browser screenshot path, http(s) URL, or data: URL to load.',
        },
        question: {
          type: 'string',
          description: 'Your question or request about the image.',
        },
        region: {
          type: 'array',
          items: { type: 'integer' },
          minItems: 4,
          maxItems: 4,
          description:
            'Optional [x1, y1, x2, y2] crop in ORIGINAL-image pixel coordinates, applied before any downscaling ' +
            'so the crop keeps full resolution. Load the full image first, then re-call with a region to zoom ' +
            'into small text or fine detail.',
        },
      },
      required: ['image_url', 'question'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return visionError('Interrupted.', 'cancelled');
      }
      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {};
      const rawUrl = typeof args.image_url === 'string' ? args.image_url.trim() : '';
      if (!rawUrl) {
        return visionError('image_url is required.');
      }
      const question = typeof args.question === 'string' ? args.question.trim() : '';
      const parsedRegion = parseRegion(args.region);
      if (!parsedRegion.ok) {
        return visionError(parsedRegion.message);
      }
      const region = parsedRegion.region;

      // Load and validate source under path/SSRF guards.
      let loaded: LoadedImageSource;
      try {
        loaded = await loadVisionSource(rawUrl, ctx, options);
      } catch (err) {
        if (ctx.signal.aborted) return visionError('Interrupted.', 'cancelled');
        if (err instanceof PathGuardError) {
          return visionError(err.message, err.code === 'invalid' ? 'error' : 'denied');
        }
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return visionError(`Image file not found: '${rawUrl}'.`);
        }
        return visionError(err instanceof Error ? err.message : String(err));
      }

      if (ctx.signal.aborted) {
        return visionError('Interrupted.', 'cancelled');
      }

      const sessionKey = options.sessionId ?? ctx.turnSession ?? ctx.dispatchId;

      if (nativeVision) {
        // Avoid re-embedding an image already attached natively to the current user message (unless cropping).
        const nativeSet =
          typeof options.nativeTurnImages === 'function'
            ? options.nativeTurnImages()
            : options.nativeTurnImages;
        if (region === null && loaded.resolvedPath && nativeSet?.has(loaded.resolvedPath)) {
          const payload = {
            success: true,
            already_in_context: true,
            message:
              'This image is already attached natively to the current user message — you can see it now. ' +
              'Answer with your built-in vision; pass a `region` to zoom into part of it.',
          };
          return makeToolResult({
            ok: true,
            output: JSON.stringify(payload),
            structured: payload,
            paths: [loaded.resolvedPath],
          });
        }

        // Enforce per-session repeat cap atomically (slot released on failure).
        const refusedAt = tracker.reserve(sessionKey, loaded.imageKey, repeatCap);
        if (refusedAt !== null) {
          return visionError(
            `vision_analyze refused: this image has already been loaded into context ${refusedAt} time(s) ` +
              'in this session (region crops of the same file count too), and every native load re-sends ' +
              `the full image on each later API call. Answer from what you can already see, or ask the user. (limit = ${repeatCap})`,
            'denied',
          );
        }

        let embedded = false;
        try {
          const prepared = await prepareImageForModel(loaded.bytes, {
            targetRawBytes: Math.floor((embedTargetBytes * 3) / 4),
            targetBase64Bytes: embedTargetBytes,
            targetMaxDimension: embedMaxDimension,
            hardMaxRawBytes: MAX_RAW_IMAGE_BYTES,
            hardMaxBase64Bytes: MAX_BASE64_IMAGE_BYTES,
            hardMaxDimension: MAX_IMAGE_SIDE,
            ...(region ? { region } : {}),
            ...(options.imageProcessor ? { processor: options.imageProcessor } : {}),
          });
          if (!prepared.ok) {
            return visionError(prepared.message);
          }

          embedded = true;
          if (repeatCap <= 0) {
            tracker.record(sessionKey, loaded.imageKey);
          }

          let textPart =
            'Image loaded into your context — you can see it natively now. ' +
            'Use your built-in vision to answer the user.';
          if (question) textPart += `\n\nQuestion: ${question}`;
          if (prepared.scaleNote) textPart += `\n\nNote: ${prepared.scaleNote}`;

          const summary = `Image attached natively for the main model (${(prepared.rawBytes / 1024).toFixed(1)} KB, ${prepared.width}x${prepared.height}). Answer using built-in vision.`;
          const base = makeToolResult({
            ok: true,
            output: summary,
            ...(loaded.resolvedPath ? { paths: [loaded.resolvedPath] } : {}),
            structured: {
              success: true,
              native_vision: true,
              media_type: prepared.mediaType,
              size_bytes: prepared.rawBytes,
              width: prepared.width,
              height: prepared.height,
              ...(prepared.scaleNote ? { scale_note: prepared.scaleNote } : {}),
            },
          });
          const multimodal: MultimodalToolResult = {
            ...base,
            contentBlocks: [
              { type: 'text', text: textPart },
              { type: 'image', mediaType: prepared.mediaType, data: prepared.base64 },
            ],
          };
          return multimodal;
        } finally {
          if (repeatCap > 0 && !embedded) {
            tracker.release(sessionKey, loaded.imageKey);
          }
        }
      }

      // Non-vision main model fallback: use auxiliary vision transport if configured, else refuse honestly.
      if (!options.auxiliaryTransport || !options.auxiliaryModel) {
        return visionError(
          'This model cannot see images directly and no auxiliary vision model is configured.',
        );
      }

      const prepared = await prepareImageForModel(loaded.bytes, {
        targetRawBytes: MAX_RAW_IMAGE_BYTES,
        targetBase64Bytes: MAX_BASE64_IMAGE_BYTES,
        targetMaxDimension: MAX_IMAGE_SIDE,
        hardMaxRawBytes: MAX_RAW_IMAGE_BYTES,
        hardMaxBase64Bytes: MAX_BASE64_IMAGE_BYTES,
        hardMaxDimension: MAX_IMAGE_SIDE,
        ...(region ? { region } : {}),
        ...(options.imageProcessor ? { processor: options.imageProcessor } : {}),
      });
      if (!prepared.ok) {
        return visionError(prepared.message);
      }

      const fullPrompt = question
        ? `Fully describe and explain everything about this image, then answer the following question:\n\n${question}`
        : 'Fully describe and explain everything about this image.';

      try {
        const completion = await collectCompletion(
          options.auxiliaryTransport.stream({
            model: options.auxiliaryModel,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: fullPrompt },
                  { type: 'image', mediaType: prepared.mediaType, data: prepared.base64 },
                ],
              },
            ],
            cache: { oneShot: true },
            signal: ctx.signal,
          }),
        );
        const analysisText = completion.text.trim() || 'The vision model returned an empty analysis.';
        const combined = prepared.scaleNote ? `[${prepared.scaleNote}] ${analysisText}` : analysisText;
        const payload: Record<string, unknown> = {
          success: true,
          analysis: combined,
          ...(prepared.scaleNote ? { scale_note: prepared.scaleNote } : {}),
        };
        return makeToolResult({
          ok: true,
          output: JSON.stringify(payload, null, 2),
          structured: payload,
          ...(loaded.resolvedPath ? { paths: [loaded.resolvedPath] } : {}),
        });
      } catch (err) {
        if (ctx.signal.aborted) return visionError('Interrupted.', 'cancelled');
        return visionError(`Error analyzing image: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  };
}
