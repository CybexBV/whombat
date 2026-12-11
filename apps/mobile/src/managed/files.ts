/**
 * Files on the phone through the appliance session (AP-13, AP-12): uploads read the picked file by offset
 * through an expo-file-system file handle (one chunk in JS memory at a time — never the whole file, never
 * base64), and resources are streamed from the session into cache files that `<Image>` and the share sheet open
 * (`file://`), namespaced by cache scope so a sign-out or revocation deletes them all.
 *
 * The native file API is injected (`FileApi`) so the logic is unit-tested in Node.
 */
import {
  type ApplianceSession,
  type ChunkSource,
  type ResourceRef,
  resourceKey,
  StreamError,
} from '@whombat/client/session';
import { mobileTranslator } from '../i18n/translate';

export interface FileHandleLike {
  offset: number | null;
  readBytes(length: number): Uint8Array;
  writeBytes(bytes: Uint8Array): void;
  close(): void;
}

export interface FileApi {
  /** Opens `uri` for reading (`r`) or truncating write (`w`). */
  open(uri: string, mode: 'r' | 'w'): FileHandleLike;
  exists(uri: string): boolean;
  /** Creates the directory (and parents); no-op when it exists. */
  mkdir(uri: string): void;
  /** Deletes a file or directory tree; no-op when absent. */
  remove(uri: string): void;
  /** Moves a file to `to` (replacing it). */
  move(from: string, to: string): Promise<void>;
  /** The app's cache directory URI (ends with `/`). */
  cacheDir(): string;
}

/** A `ChunkSource` over a local file: the handle opens on the first read, seeks, reads `length` bytes. */
export function fileChunkSource(
  api: FileApi,
  file: { uri: string; name: string; type: string; size: number },
  locale?: string | null,
): ChunkSource & { close(): void } {
  let handle: FileHandleLike | null = null;
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    async read(offset, length) {
      handle ??= api.open(file.uri, 'r');
      handle.offset = offset;
      const bytes = handle.readBytes(length);
      if (bytes.byteLength !== length) throw new Error(mobileTranslator(locale).t('managed2.files.changed'));
      return bytes;
    },
    close() {
      handle?.close();
      handle = null;
    },
  };
}

const ROOT = 'whombat-resources/';

function safe(part: string): string {
  return part.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120);
}

function cachePaths(api: FileApi, ref: ResourceRef, options: { scope: string; name: string }) {
  const dir = `${api.cacheDir()}${ROOT}${safe(options.scope)}/${safe(resourceKey(ref))}/`;
  return { dir, target: `${dir}${safe(options.name) || 'file'}` };
}

/** The directory a resource's cache files are in: removing it drops them (a thing page's old pictures, AP-4652). */
export function resourceCacheDir(api: FileApi, ref: ResourceRef, scope: string): string {
  return cachePaths(api, ref, { scope, name: '' }).dir;
}

/** The resource's complete cache file when it is already there (no request), else null. */
export function cachedResourceFile(
  api: FileApi,
  ref: ResourceRef,
  options: { scope: string; name: string },
): string | null {
  const { target } = cachePaths(api, ref, options);
  return api.exists(target) ? target : null;
}

let partCounter = 0;

function uniquePartPath(target: string): string {
  partCounter += 1;
  return `${target}.part.${partCounter}`;
}

function abortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isLostStream(error: unknown): boolean {
  return error instanceof StreamError && error.code === 'lost';
}

interface InFlightDownload {
  promise: Promise<string>;
  controller: AbortController;
  waiters: number;
}

const inFlightByApi = new WeakMap<FileApi, Map<string, InFlightDownload>>();

async function streamResourceOnce(
  api: FileApi,
  session: ApplianceSession,
  ref: ResourceRef,
  dir: string,
  target: string,
  options: { signal?: AbortSignal; maxBytes?: number; locale?: string | null },
): Promise<string> {
  if (options.signal?.aborted) throw abortError(options.signal);
  api.mkdir(dir);
  const part = uniquePartPath(target);
  const stream = await session.openResource(ref, options.signal ? { signal: options.signal } : {});
  const onAbort = () => stream.cancel();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  let out: FileHandleLike | null = null;
  let closed = false;
  const closeOut = () => {
    if (closed || !out) return;
    closed = true;
    out.close();
  };
  let written = 0;
  try {
    out = api.open(part, 'w');
    if (options.signal?.aborted) {
      stream.cancel();
      throw abortError(options.signal);
    }
    for await (const chunk of stream.chunks) {
      if (options.signal?.aborted) {
        stream.cancel();
        throw abortError(options.signal);
      }
      written += chunk.byteLength;
      if (options.maxBytes !== undefined && written > options.maxBytes) {
        stream.cancel();
        throw new Error(mobileTranslator(options.locale).t('managed2.files.tooLarge'));
      }
      out.writeBytes(chunk);
    }
    if (options.signal?.aborted) throw abortError(options.signal);
    closeOut();
    await api.move(part, target);
    return target;
  } catch (error) {
    stream.cancel();
    closeOut();
    api.remove(part);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}

async function streamResourceWithRetry(
  api: FileApi,
  session: ApplianceSession,
  ref: ResourceRef,
  dir: string,
  target: string,
  options: { signal?: AbortSignal; maxBytes?: number; locale?: string | null },
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await streamResourceOnce(api, session, ref, dir, target, options);
    } catch (error) {
      if (attempt === 0 && !options.signal?.aborted && isLostStream(error)) continue;
      throw error;
    }
  }
}

/**
 * Streams a resource into `cache/whombat-resources/<scope>/<key>/<name>` and returns its `file://` URI. An
 * existing complete file is reused, concurrent callers for the same target share one in-flight download, each
 * attempt writes to a unique `.part.<nonce>` file before moving into place, and a lost stream retries once.
 */
export async function resourceToCacheFile(
  api: FileApi,
  session: ApplianceSession,
  ref: ResourceRef,
  options: { scope: string; name: string; signal?: AbortSignal; maxBytes?: number; locale?: string | null },
): Promise<string> {
  if (options.signal?.aborted) throw abortError(options.signal);
  const { dir, target } = cachePaths(api, ref, options);
  if (api.exists(target)) return target;

  let active = inFlightByApi.get(api);
  if (!active) {
    active = new Map();
    inFlightByApi.set(api, active);
  }
  let entry = active.get(target);
  if (!entry) {
    const controller = new AbortController();
    const map = active;
    const download = streamResourceWithRetry(api, session, ref, dir, target, {
      signal: controller.signal,
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      ...(options.locale !== undefined ? { locale: options.locale } : {}),
    }).finally(() => {
      if (map.get(target) === entry) map.delete(target);
    });
    // Prevent unhandled rejections if all waiting callers abort before the stream finishes unwinding.
    download.catch(() => {});
    entry = { promise: download, controller, waiters: 0 };
    active.set(target, entry);
  }

  const current = entry;
  current.waiters += 1;
  const signal = options.signal;
  if (!signal) {
    try {
      return await current.promise;
    } finally {
      current.waiters -= 1;
    }
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const release = () => {
      if (settled) return false;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      current.waiters -= 1;
      return true;
    };
    const onAbort = () => {
      if (!release()) return;
      if (current.waiters === 0) {
        // Evict immediately so a quick reopen does not inherit the cancelled in-flight download.
        if (active.get(target) === current) active.delete(target);
        current.controller.abort(signal.reason);
      }
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    current.promise.then(
      (uri) => {
        if (release()) resolve(uri);
      },
      (error) => {
        if (release()) reject(error);
      },
    );
  });
}

async function streamRangeOnce(
  api: FileApi,
  session: ApplianceSession,
  ref: ResourceRef,
  range: { start: number; end: number },
  where: { dir: string; target: string; signal?: AbortSignal; locale?: string | null },
): Promise<string> {
  if (where.signal?.aborted) throw abortError(where.signal);
  const want = range.end - range.start;
  api.mkdir(where.dir);
  const part = uniquePartPath(where.target);
  const stream = await session.openResource(ref, {
    range,
    ...(where.signal ? { signal: where.signal } : {}),
  });
  const onAbort = () => stream.cancel();
  where.signal?.addEventListener('abort', onAbort, { once: true });
  let out: FileHandleLike | null = null;
  let closed = false;
  const closeOut = () => {
    if (closed || !out) return;
    closed = true;
    out.close();
  };
  let written = 0;
  try {
    out = api.open(part, 'w');
    if (where.signal?.aborted) {
      stream.cancel();
      throw abortError(where.signal);
    }
    for await (const chunk of stream.chunks) {
      if (where.signal?.aborted) {
        stream.cancel();
        throw abortError(where.signal);
      }
      written += chunk.byteLength;
      if (written > want) {
        stream.cancel();
        throw new Error(mobileTranslator(where.locale).t('managed2.files.notTheFile'));
      }
      out.writeBytes(chunk);
    }
    if (where.signal?.aborted) throw abortError(where.signal);
    if (written !== want) throw new Error(mobileTranslator(where.locale).t('managed2.files.cutShort'));
    closeOut();
    await api.move(part, where.target);
    return where.target;
  } catch (error) {
    stream.cancel();
    closeOut();
    api.remove(part);
    throw error;
  } finally {
    where.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Streams `[start, end)` of a resource into the file `target` in the directory `dir` (a file of a page set, shared from
 * its viewer) and returns its URI: exactly that many bytes, through a unique `.part.<nonce>` file, retrying once on a
 * lost stream, or the copy is removed and the download refused.
 */
export async function rangeToFile(
  api: FileApi,
  session: ApplianceSession,
  ref: ResourceRef,
  range: { start: number; end: number },
  where: { dir: string; target: string; signal?: AbortSignal; locale?: string | null },
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await streamRangeOnce(api, session, ref, range, where);
    } catch (error) {
      if (attempt === 0 && !where.signal?.aborted && isLostStream(error)) continue;
      throw error;
    }
  }
}

/** Deletes every cached resource (sign-out, revocation, account or appliance switch: AP-17). */
export function clearResourceFiles(api: FileApi): void {
  api.remove(`${api.cacheDir()}${ROOT}`);
}
