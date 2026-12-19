/**
 * Reading a PDF's text (`mail_attachment_open`, accountant's PDFs): one long-lived `worker_threads` worker
 * (`pdf-worker.ts`) with its own heap limit and per-file time limit reads one PDF at a time, so a costly or hostile
 * file can neither block the server's event loop nor grow its heap. A file that takes too long or kills the worker
 * fails as unreadable and the worker is replaced for the next file; idle or high-count workers are retired so memory
 * stays bounded.
 */
import { type ResourceLimits, Worker } from 'node:worker_threads';
import {
  PDF_WORKER_ROLE,
  type PdfJob,
  type PdfPoolRequest,
  type PdfPoolResponse,
  type PdfPoolWorkerData,
  type PdfReply,
} from './pdf-worker-protocol';

/** How long one PDF may take, from when its worker starts on it. */
export const PDF_READ_TIMEOUT_MS = 20_000;
/** At most this many pages are read. */
export const PDF_MAX_PAGES = 50;

const PDF_WORKER_LIMITS: ResourceLimits = {
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 32,
  stackSizeMb: 4,
};

/** Retire the pooled worker after this many PDFs so PDF.js caches cannot grow unboundedly on huge ZIPs. */
const MAX_JOBS_PER_WORKER = 500;
/** Retire the pooled worker after sitting idle so an idle box holds no extra V8 isolate memory. */
const IDLE_RETIRE_MS = 15_000;

export type PdfRead = PdfReply | { ok: false; why: 'too_slow' };

/** The worker's module for code at `from`: the source file, or the release's own bundle next to `app/server.mjs`. */
export function pdfWorkerUrl(from: string = import.meta.url): URL {
  return /\.m?js$/.test(new URL(from).pathname)
    ? new URL('./pdf-worker.mjs', from)
    : new URL('./pdf-worker.ts', from);
}

/** PDFs are read one after another. */
let queue: Promise<unknown> = Promise.resolve();

let pooledWorker: Worker | null = null;
let jobsOnWorker = 0;
let idleTimer: NodeJS.Timeout | null = null;
let nextJobId = 1;

let retiring: Promise<void> = Promise.resolve();

function retirePooledWorker(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const w = pooledWorker;
  pooledWorker = null;
  jobsOnWorker = 0;
  if (!w) return Promise.resolve();
  const done = w.terminate().then(
    () => {},
    () => {},
  );
  retiring = retiring.then(() => done);
  return done;
}

function armIdleRetire(worker: Worker): void {
  if (idleTimer) clearTimeout(idleTimer);
  worker.unref();
  idleTimer = setTimeout(() => {
    if (pooledWorker === worker) retirePooledWorker();
  }, IDLE_RETIRE_MS);
  idleTimer.unref();
}

/** The text of a PDF, read in a bounded worker thread. */
export function readPdf(
  bytes: Uint8Array,
  maxChars: number,
  options: { url?: URL; timeoutMs?: number } = {},
): Promise<PdfRead> {
  const run = queue.then(() =>
    options.url
      ? readInOneShotWorker(bytes, maxChars, options)
      : readInPooledWorker(bytes, maxChars, options),
  );
  queue = run.catch(() => {});
  return run;
}

async function readInPooledWorker(
  bytes: Uint8Array,
  maxChars: number,
  options: { timeoutMs?: number },
): Promise<PdfRead> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (pooledWorker && jobsOnWorker >= MAX_JOBS_PER_WORKER) {
    await retirePooledWorker();
  }
  if (!pooledWorker) {
    // Wait for any previous worker's isolate to exit before creating the next so two workers never overlap in RSS.
    await retiring;
  }
  return new Promise<PdfRead>((resolve) => {
    let worker = pooledWorker;
    if (!worker) {
      try {
        const data: PdfPoolWorkerData = { role: PDF_WORKER_ROLE, pool: true };
        const w = new Worker(pdfWorkerUrl(), {
          workerData: data,
          resourceLimits: PDF_WORKER_LIMITS,
        });
        // Prevent an unhandled 'error' event if an idle worker dies between jobs.
        w.on('error', () => {
          if (pooledWorker === w) retirePooledWorker();
        });
        w.on('exit', () => {
          if (pooledWorker === w) retirePooledWorker();
        });
        worker = w;
        pooledWorker = w;
        jobsOnWorker = 0;
      } catch {
        resolve({ ok: false, why: 'broken' });
        return;
      }
    }

    worker.ref();
    const id = nextJobId++;
    let done = false;

    const cleanup = () => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };

    const finishOk = (reply: PdfRead) => {
      if (done) return;
      done = true;
      cleanup();
      jobsOnWorker++;
      if (pooledWorker === worker) {
        // Retire after a malformed/broken PDF (defense in depth) or when the job cap is reached.
        if ((!reply.ok && reply.why === 'broken') || jobsOnWorker >= MAX_JOBS_PER_WORKER) {
          void retirePooledWorker();
        } else {
          armIdleRetire(worker);
        }
      }
      resolve(reply);
    };

    const finishKilled = (reply: PdfRead) => {
      if (done) return;
      done = true;
      cleanup();
      if (pooledWorker === worker) retirePooledWorker();
      else void worker.terminate().catch(() => {});
      resolve(reply);
    };

    const onMessage = (msg: PdfPoolResponse) => {
      if ('id' in msg && msg.id === id) finishOk(msg.reply);
    };
    const onError = () => finishKilled({ ok: false, why: 'broken' });
    const onExit = () => finishKilled({ ok: false, why: 'broken' });

    const timer = setTimeout(
      () => finishKilled({ ok: false, why: 'too_slow' }),
      options.timeoutMs ?? PDF_READ_TIMEOUT_MS,
    );

    worker.on('message', onMessage);
    worker.once('error', onError);
    worker.once('exit', onExit);

    // A compact copy of its own, transferred rather than cloned.
    const copy = new Uint8Array(bytes);
    const req: PdfPoolRequest = { id, bytes: copy, maxPages: PDF_MAX_PAGES, maxChars };
    try {
      worker.postMessage(req, [copy.buffer as ArrayBuffer]);
    } catch {
      finishKilled({ ok: false, why: 'broken' });
    }
  });
}

function readInOneShotWorker(
  bytes: Uint8Array,
  maxChars: number,
  options: { url?: URL; timeoutMs?: number },
): Promise<PdfRead> {
  return new Promise<PdfRead>((resolve) => {
    // A copy of its own, moved to the worker rather than cloned.
    const copy = new Uint8Array(bytes);
    const job: PdfJob = { role: PDF_WORKER_ROLE, bytes: copy, maxPages: PDF_MAX_PAGES, maxChars };
    let worker: Worker;
    try {
      worker = new Worker(options.url ?? pdfWorkerUrl(), {
        workerData: job,
        transferList: [copy.buffer as ArrayBuffer],
        resourceLimits: PDF_WORKER_LIMITS,
      });
    } catch {
      resolve({ ok: false, why: 'broken' });
      return;
    }
    let done = false;
    const finish = (reply: PdfRead) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(reply);
      void worker.terminate().catch(() => {});
    };
    const timer = setTimeout(
      () => finish({ ok: false, why: 'too_slow' }),
      options.timeoutMs ?? PDF_READ_TIMEOUT_MS,
    );
    worker.once('message', (reply: PdfReply) => finish(reply));
    // Out of memory, a crash, or an exit without an answer: the file's doing.
    worker.once('error', () => finish({ ok: false, why: 'broken' }));
    worker.once('exit', () => finish({ ok: false, why: 'broken' }));
  });
}
