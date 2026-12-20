/**
 * Finding a scanned PDF's page pictures for Finance's AI reading (`scan-worker.ts`): each PDF in a `worker_threads`
 * worker of its own with a heap limit and a time limit, one at a time, so a costly or hostile file can neither block the
 * server's event loop nor grow its heap. A file that takes too long or kills its worker is told as one that can't be
 * read, and the PDF itself goes instead.
 */
import { type ResourceLimits, Worker } from 'node:worker_threads';
import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime/attachments';
import { SCAN_WORKER_ROLE, type ScanBudgets, type ScanJob, type ScanResult } from './scan-worker-protocol';

/** How long one PDF may take, from when its worker starts. */
export const SCAN_READ_TIMEOUT_MS = 20_000;

/**
 * What one read sends at most: the first pages of a long scan, each a page-sized picture, within what a turn gives a
 * model (`ATTACHMENT_LIMITS`), with room left for the PDF itself.
 */
export const SCAN_BUDGETS: ScanBudgets = {
  maxPages: ATTACHMENT_LIMITS.images,
  maxImages: ATTACHMENT_LIMITS.images,
  maxPixels: 25_000_000,
  maxSide: ATTACHMENT_LIMITS.imageSide,
  maxImageBytes: ATTACHMENT_LIMITS.imageBytes,
  maxTotalBytes: ATTACHMENT_LIMITS.totalBytes - ATTACHMENT_LIMITS.documentBytes,
  minEdge: 300,
};

const SCAN_WORKER_LIMITS: ResourceLimits = {
  maxOldGenerationSizeMb: 384,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
};

/** The worker's module for code at `from`: the source file, or the release's own bundle next to `app/server.mjs`. */
export function scanWorkerUrl(from: string = import.meta.url): URL {
  return /\.m?js$/.test(new URL(from).pathname)
    ? new URL('./scan-worker.mjs', from)
    : new URL('./scan-worker.ts', from);
}

let queue: Promise<unknown> = Promise.resolve();

/** A scanned PDF's page pictures, found in a worker of its own. */
export function readScan(
  bytes: Uint8Array,
  options: { budgets?: ScanBudgets; url?: URL; timeoutMs?: number } = {},
): Promise<ScanResult> {
  const run = queue.then(() => scanInWorker(bytes, options));
  queue = run.catch(() => {});
  return run;
}

function scanInWorker(
  bytes: Uint8Array,
  options: { budgets?: ScanBudgets; url?: URL; timeoutMs?: number },
): Promise<ScanResult> {
  return new Promise<ScanResult>((resolve) => {
    const copy = new Uint8Array(bytes);
    const job: ScanJob = { role: SCAN_WORKER_ROLE, bytes: copy, budgets: options.budgets ?? SCAN_BUDGETS };
    let worker: Worker;
    try {
      worker = new Worker(options.url ?? scanWorkerUrl(), {
        workerData: job,
        transferList: [copy.buffer as ArrayBuffer],
        resourceLimits: SCAN_WORKER_LIMITS,
      });
    } catch {
      resolve({ ok: false, why: 'broken' });
      return;
    }
    let done = false;
    const finish = (reply: ScanResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(reply);
      void worker.terminate().catch(() => {});
    };
    const timer = setTimeout(
      () => finish({ ok: false, why: 'too_slow' }),
      options.timeoutMs ?? SCAN_READ_TIMEOUT_MS,
    );
    worker.once('message', (reply: ScanResult) => finish(reply));
    worker.once('error', () => finish({ ok: false, why: 'broken' }));
    worker.once('exit', () => finish({ ok: false, why: 'broken' }));
  });
}
