import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { scanSkillDirectory } from '@whombat/agent-runtime';

/** The packaged runner always uses the bundled scanner. Missing, crashed or timed-out scans refuse the download. */
export async function scanDownload(
  dir: string,
  options: Parameters<typeof scanSkillDirectory>[1],
  signal: AbortSignal,
  app = process.env.WHOMBAT_APP_DIR,
): ReturnType<typeof scanSkillDirectory> {
  signal.throwIfAborted();
  // Source checkouts have no release bundle.
  if (!app) return scanSkillDirectory(dir, options);
  const worker = new Worker(join(app, 'app', 'skill-scan-worker.mjs'), {
    workerData: { dir, options },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
  });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let abort: () => void = () => {};
  try {
    return await new Promise<Awaited<ReturnType<typeof scanSkillDirectory>>>((resolve, reject) => {
      abort = () => reject(deadline.reason);
      deadline.addEventListener('abort', abort, { once: true });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('The skill scan stopped without an answer.')));
    });
  } finally {
    deadline.removeEventListener('abort', abort);
    await worker.terminate();
  }
}
