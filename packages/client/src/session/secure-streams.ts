/** A secure session's downloads, exports and uploads (`createSecureSession` in `secure.ts` is the core they run on). */

import { bytesToHex } from '@noble/hashes/utils.js';
import { SESSION_MAX_STREAM_CREDIT } from '@whombat/protocol';
import { type Frame, STREAM_RESET } from '@whombat/protocol/frame';
import type { ClientMessage } from '@whombat/protocol/session';

/**
 * Target DATA payload size: fits in a single 65,514-byte Noise transport record together with the 9-byte session frame
 * header (65,504 + 9 = 65,513), avoiding the 31-byte runt record that 65,536-byte frames caused.
 */
export const STREAM_DATA_CHUNK_BYTES = 65_504;
/** Default upload chunk size (1 MiB): lets uploads pipeline across server fsync and database updates. */
export const DEFAULT_UPLOAD_CHUNK_BYTES = 1024 * 1024;
/**
 * Default target credit window for downloads larger than the initial 256 KiB grant (2 MiB). Actual extra credit
 * granted across concurrent streams is bounded by `c.sendBudget - maxBulkStreams * c.initialCredit` so paused
 * streams can never exhaust either a new box's 4 MiB or an older box's 2 MiB send budget.
 */
export const DEFAULT_DOWNLOAD_WINDOW_BYTES = 2 * 1024 * 1024;
/** Maximum bytes consumed before returning a batched CREDIT frame on bulk downloads. */
const DOWNLOAD_CREDIT_BATCH_MAX = 256 * 1024;

import { abortError, type Conn, refused, resetName } from './secure-conn';
import type { SecureSessionOptions } from './secure-policy';
import {
  type ChunkSource,
  type ResourceMeta,
  type ResourceRef,
  type ResourceStream,
  type RunningHash,
  StreamError,
  type UploadStreamOptions,
  type UploadTarget,
} from './types';

/** What the streams use of the session's core (`createSecureSession`). */
export interface StreamsCore {
  options: SecureSessionOptions;
  bulkSlot: (signal?: AbortSignal) => Promise<() => void>;
  bulkConnection: (signal?: AbortSignal) => Promise<Conn>;
  waitOpen: (signal?: AbortSignal) => Promise<void>;
  send: (c: Conn, message: ClientMessage) => boolean;
  sendFrame: (c: Conn, frame: Frame) => boolean;
  newHash: () => RunningHash;
  sha256Hex: (bytes: Uint8Array) => string;
}

/** Downloads, exports and chunked resumable uploads, on the bulk connection with credit flow control. */
export function createStreams(core: StreamsCore) {
  const { options, bulkSlot, bulkConnection, waitOpen, send, sendFrame, newHash, sha256Hex } = core;
  /** Extra download credit above `initialCredit` currently reserved across open streams on each bulk connection. */
  const downloadExtraUsed = new WeakMap<Conn, number>();

  async function openResource(
    ref: ResourceRef,
    openOptions: { range?: { start: number; end?: number }; signal?: AbortSignal } = {},
  ): Promise<ResourceStream> {
    const release = await bulkSlot(openOptions.signal);
    let c: Conn;
    try {
      c = await bulkConnection(openOptions.signal);
      if (openOptions.signal?.aborted) throw abortError();
    } catch (error) {
      release();
      throw error;
    }
    const stream = c.nextStream;
    c.nextStream += 2;
    const queue: Uint8Array[] = [];
    const hasher = newHash();
    let received = 0;
    let reservedExtra = 0;
    let summary: { size: number; sha256: string } | null = null;
    let ended = false;
    let failure: Error | null = null;
    let wake: (() => void) | null = null;
    let opened: ((meta: ResourceMeta) => void) | null = null;
    let openFailed: ((e: Error) => void) | null = null;
    const signalWake = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const cleanup = () => {
      if (reservedExtra > 0) {
        const left = Math.max(0, (downloadExtraUsed.get(c) ?? 0) - reservedExtra);
        if (left > 0) downloadExtraUsed.set(c, left);
        else downloadExtraUsed.delete(c);
        reservedExtra = 0;
      }
      c.streams.delete(stream);
      release();
      openOptions.signal?.removeEventListener('abort', cancel);
    };
    const fail = (e: Error) => {
      failure = e;
      cleanup();
      openFailed?.(e);
      signalWake();
    };
    c.streams.set(stream, {
      onControl(m) {
        const r = refused(m);
        if (r) {
          fail(r);
          return;
        }
        if (m.t === 'opened' && m.meta.kind === 'download')
          opened?.({
            contentType: m.meta.contentType,
            size: m.meta.range.end - m.meta.range.start,
            name: m.meta.name ?? null,
            sha256: m.meta.sha256 ?? null,
          });
        else if (m.t === 'opened' && m.meta.kind === 'export')
          opened?.({
            contentType: m.meta.contentType,
            size: m.meta.size ?? null,
            name: m.meta.name ?? null,
            sha256: null,
            ...(m.meta.encoding ? { encoding: m.meta.encoding } : {}),
            ...(m.meta.rawSize !== undefined ? { rawSize: m.meta.rawSize } : {}),
          });
        else if (m.t === 'stream_done') summary = { size: m.size, sha256: m.sha256 };
      },
      onFrame(frame) {
        if (frame.type === 'data') {
          queue.push(frame.payload);
          received += frame.payload.byteLength;
          hasher.update(frame.payload);
        } else if (frame.type === 'end') {
          ended = true;
          // END closes one direction; finish ours too so the appliance can release this stream.
          sendFrame(c, { type: 'end', streamId: stream });
          cleanup();
          const s = summary as { size: number; sha256: string } | null;
          if (s && (s.size !== received || s.sha256 !== bytesToHex(hasher.digest())))
            failure = new StreamError('integrity', 'The download was damaged in transit.');
        } else if (frame.type === 'reset') {
          const name = resetName(frame.code);
          fail(new StreamError(name === 'notFound' ? 'not_found' : name, `Download failed (${name}).`));
        }
        signalWake();
      },
      onLost(reason) {
        fail(new StreamError('lost', `The connection dropped (${reason}).`));
      },
    });
    const cancel = () => {
      if (!c.streams.has(stream)) return;
      fail(abortError());
      sendFrame(c, { type: 'reset', streamId: stream, code: STREAM_RESET.cancelled });
    };
    const range = openOptions.range && { range: openOptions.range };
    const spec =
      ref.kind === 'attachment'
        ? {
            kind: 'download' as const,
            resource: {
              type: 'attachment' as const,
              burrow: ref.burrow,
              attachmentId: ref.attachmentId,
              variant: ref.variant ?? ('original' as const),
            },
            ...range,
          }
        : ref.kind === 'backup-file'
          ? {
              kind: 'download' as const,
              resource: { type: 'backup-file' as const, burrow: ref.burrow, backupFileId: ref.backupFileId },
              ...range,
            }
          : ref.kind === 'thing-image'
            ? {
                kind: 'download' as const,
                // A picture on a thing's page (contracts 0.121, CT-1000; app service-dashboards.md AP-4537).
                resource: {
                  type: 'thing-image' as const,
                  burrow: ref.burrow,
                  thing: ref.thing,
                  ref: ref.ref,
                },
              }
            : ref.kind === 'finance-document'
              ? {
                  kind: 'download' as const,
                  // An original in the finance archive (session minor 30; Whombat finance.md).
                  resource: {
                    type: 'finance-document' as const,
                    burrow: ref.burrow,
                    documentId: ref.documentId,
                  },
                  ...range,
                }
              : {
                  kind: 'export' as const,
                  op: ref.op,
                  input: ref.input as never,
                  ...(ref.acceptEncoding ? { acceptEncoding: ref.acceptEncoding } : {}),
                };
    let meta: ResourceMeta;
    try {
      meta = await new Promise<ResourceMeta>((resolve, reject) => {
        opened = resolve;
        openFailed = reject;
        openOptions.signal?.addEventListener('abort', cancel, { once: true });
        if (openOptions.signal?.aborted) cancel();
        else if (!send(c, { t: 'open', stream, spec }))
          fail(new StreamError('lost', 'The connection dropped.'));
      });
    } catch (error) {
      cleanup();
      throw error;
    } finally {
      opened = null;
      openFailed = null;
    }
    const desiredWindow = Math.min(
      SESSION_MAX_STREAM_CREDIT,
      Math.max(c.initialCredit, options.downloadWindowBytes ?? DEFAULT_DOWNLOAD_WINDOW_BYTES),
    );
    const maxStreams = Math.max(1, options.maxBulkStreams ?? 6);
    // Reserve `initialCredit` for every concurrent bulk slot so paused streams can never exhaust the box's shared
    // send budget (2 MiB on older boxes, 4 MiB on boxes advertising `connectionSendBudget`).
    const maxConnectionExtra = Math.max(0, c.sendBudget - maxStreams * c.initialCredit);
    const targetWindow =
      desiredWindow > c.initialCredit && (meta.size === null || meta.size > c.initialCredit)
        ? meta.size !== null
          ? Math.min(desiredWindow, meta.size)
          : desiredWindow
        : c.initialCredit;
    async function* chunks(): AsyncIterable<Uint8Array> {
      let effectiveWindow = c.initialCredit;
      let uncredited = 0;
      try {
        for (;;) {
          const next = queue.shift();
          if (next) {
            yield next;
            if (!c.streams.has(stream)) continue;
            uncredited += next.byteLength;
            // Expand toward `targetWindow` whenever connection-wide extra credit is available (starting after chunk 0
            // is accepted, and stepping up automatically if an earlier concurrent download finishes).
            if (effectiveWindow < targetWindow) {
              const used = downloadExtraUsed.get(c) ?? 0;
              const take = Math.min(targetWindow - effectiveWindow, Math.max(0, maxConnectionExtra - used));
              if (take > 0) {
                reservedExtra += take;
                downloadExtraUsed.set(c, used + take);
                const grant = take + uncredited;
                uncredited = 0;
                effectiveWindow += take;
                sendFrame(c, { type: 'credit', streamId: stream, credit: grant });
                continue;
              }
            }
            const creditBatch = Math.max(
              1,
              Math.min(DOWNLOAD_CREDIT_BATCH_MAX, Math.floor(effectiveWindow / 4)),
            );
            // Batch CREDIT replies per quarter-window (capped at 256 KiB) to avoid sending one per 64 KiB frame.
            if (uncredited >= creditBatch) {
              const grant = uncredited;
              uncredited = 0;
              sendFrame(c, { type: 'credit', streamId: stream, credit: grant });
            }
            continue;
          }
          if (failure) throw failure;
          if (ended) return;
          // Flush any partial consumed credit before waiting so an active reader never stalls below the batch threshold.
          if (uncredited > 0 && c.streams.has(stream)) {
            const grant = uncredited;
            uncredited = 0;
            sendFrame(c, { type: 'credit', streamId: stream, credit: grant });
          }
          await new Promise<void>((r) => {
            wake = r;
          });
        }
      } finally {
        // A failed file sink or a consumer that stops early must release the peer and the bulk slot.
        cancel();
      }
    }
    return {
      meta,
      chunks: chunks(),
      cancel,
      summary: () => (ended && !failure ? (summary as { size: number; sha256: string } | null) : null),
    };
  }

  async function upload(
    target: UploadTarget,
    source: ChunkSource,
    up: UploadStreamOptions = {},
  ): Promise<unknown> {
    const { signal } = up;
    const attempts = options.uploadAttempts ?? 6;
    const chunkSize = options.uploadChunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES;
    // A box at minor 7 or later takes a backup file without its whole sha256 (CT-1695): each chunk is checked as it
    // arrives and the box hashes the file once it is all there, so the file isn't read twice here.
    // Every box of session major 5 takes a backup file without its sha256 up front (it was minor 7 of major 4).
    // A finance document goes the same way (session minor 30): the box works out its sha256 as it stores it.
    const unhashed = target.type === 'backup-file' || target.type === 'finance-document';
    let whole: string | null = null;
    if (!unhashed) {
      // Pass 1: the whole-file hash, one chunk in memory at a time.
      const hasher = newHash();
      for (let offset = 0; offset < source.size; offset += chunkSize) {
        if (signal?.aborted) throw abortError();
        hasher.update(await source.read(offset, Math.min(chunkSize, source.size - offset)));
      }
      whole = bytesToHex(hasher.digest());
    }
    let lastError: unknown = null;
    for (let i = 0; i < attempts; i++) {
      if (signal?.aborted) throw abortError();
      const release = await bulkSlot(signal);
      try {
        return await uploadOnce(target, source, whole, chunkSize, up);
      } catch (error) {
        release();
        if (!(error instanceof StreamError) || error.code !== 'lost') throw error;
        lastError = error;
        // Resume on the next bulk connection from what the appliance reports it holds.
        await waitOpen(signal);
      } finally {
        release();
      }
    }
    throw lastError;
  }

  async function uploadOnce(
    target: UploadTarget,
    source: ChunkSource,
    whole: string | null,
    chunkSize: number,
    up: UploadStreamOptions,
  ): Promise<unknown> {
    const c = await bulkConnection(up.signal);
    if (up.signal?.aborted) throw abortError();
    const stream = c.nextStream;
    c.nextStream += 2;
    let credit = c.initialCredit;
    let meta: { received: number; chunkSize: number } | null = null;
    let output: { value: unknown } | null = null;
    let failure: Error | null = null;
    let wake: (() => void) | null = null;
    const signalWake = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const wait = () =>
      new Promise<void>((r) => {
        wake = r;
      });
    c.streams.set(stream, {
      onControl(m) {
        const r = refused(m);
        if (r) failure = r;
        else if (m.t === 'opened' && m.meta.kind === 'upload')
          meta = { received: m.meta.received, chunkSize: m.meta.chunkSize };
        // Progress counts what the appliance durably stored.
        else if (m.t === 'chunk_ack') up.onProgress?.({ sent: m.received, total: source.size });
        else if (m.t === 'stream_done') output = { value: m.output };
        signalWake();
      },
      onFrame(frame) {
        if (frame.type === 'credit') credit += frame.credit;
        else if (frame.type === 'reset') {
          const name = resetName(frame.code);
          failure = new StreamError(
            name,
            name === 'integrity' ? 'The upload was corrupted in transit.' : `Upload failed (${name}).`,
          );
          c.streams.delete(stream);
        }
        signalWake();
      },
      onLost(reason) {
        failure = new StreamError('lost', `The connection dropped (${reason}).`);
        signalWake();
      },
    });
    const onAbort = () => {
      if (c.streams.delete(stream))
        sendFrame(c, { type: 'reset', streamId: stream, code: STREAM_RESET.cancelled });
      failure = abortError();
      signalWake();
    };
    up.signal?.addEventListener('abort', onAbort, { once: true });
    const lost = () => failure ?? new StreamError('lost', 'The connection dropped.');
    try {
      if (
        !send(c, {
          t: 'open',
          stream,
          spec: {
            kind: 'upload',
            target:
              target.type === 'backup-file'
                ? { type: 'backup-file', burrow: target.burrow, stagedBackupId: target.stagedBackupId }
                : target.type === 'dictation' || target.type === 'home-import'
                  ? { type: target.type, burrow: target.burrow }
                  : target.type === 'finance-document'
                    ? { type: 'finance-document', burrow: target.burrow, uploadId: target.uploadId }
                    : { type: 'attachment', burrow: target.burrow, attachmentId: target.attachmentId },
            size: source.size,
            ...(whole ? { sha256: whole } : {}),
            chunkSize,
          },
        })
      )
        throw lost();
      while (!meta && !failure) await wait();
      if (failure) throw failure;
      const agreed = (meta as unknown as { chunkSize: number }).chunkSize || chunkSize;
      let offset = (meta as unknown as { received: number }).received;
      up.onProgress?.({ sent: offset, total: source.size });
      let index = Math.floor(offset / agreed);
      while (offset < source.size) {
        if (failure) throw failure;
        const size = Math.min(agreed, source.size - offset);
        const bytes = await source.read(offset, size);
        if (failure) throw failure;
        if (bytes.byteLength !== size)
          throw new StreamError('integrity', 'The file changed while uploading.');
        if (!send(c, { t: 'chunk', stream, index, offset, size, sha256: sha256Hex(bytes) })) throw lost();
        const maxData = Math.min(c.maxDataBytes, STREAM_DATA_CHUNK_BYTES);
        for (let at = 0; at < size; ) {
          while (credit <= 0 && !failure) await wait();
          if (failure) throw failure;
          const part = bytes.subarray(at, at + Math.min(maxData, size - at, credit));
          if (!sendFrame(c, { type: 'data', streamId: stream, payload: part })) throw lost();
          credit -= part.byteLength;
          at += part.byteLength;
          if (c.wire.congested()) await c.wire.drained();
        }
        offset += size;
        index += 1;
      }
      if (failure) throw failure;
      if (!sendFrame(c, { type: 'end', streamId: stream })) throw lost();
      while (!output && !failure) await wait();
      if (failure) throw failure;
      return (output as unknown as { value: unknown }).value;
    } finally {
      up.signal?.removeEventListener('abort', onAbort);
      // A local read or callback can fail without the peer knowing the upload has stopped.
      if (c.streams.delete(stream) && !output)
        sendFrame(c, { type: 'reset', streamId: stream, code: STREAM_RESET.cancelled });
    }
  }

  return { openResource, upload };
}
