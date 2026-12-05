/**
 * Crash-recovery tests: kill a real child Digger process with SIGKILL after a write tool's side effect
 * has landed on disk (both before and after its result is recorded), restart in a fresh child process,
 * and verify that retries refuse uncertain outside changes with `provider.uncertain_write`, carry on after a cut-off
 * file edit or read-only command, and never run the write twice.
 */
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { isDiggerSessionId } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { ModelRequest } from '../model/index.js';
import { UNCERTAIN_WRITE_ERROR_CODE, WriteRecordStore } from '../writes/index.js';
import type { DiggerLoopResult, LoopTurnEvent } from './index.js';

const WORKER_SCRIPT = fileURLToPath(new URL('./testing/crash-worker.ts', import.meta.url));
const WORKER_CWD = fileURLToPath(new URL('../..', import.meta.url));

interface WorkerCompletedMessage {
  kind: 'completed';
  result: DiggerLoopResult;
  events: LoopTurnEvent[];
  modelRequests: Omit<ModelRequest, 'signal'>[];
}

interface WorkerReadyMessage {
  kind: 'ready_for_kill';
  sessionId: string;
}

type WorkerMessage = WorkerCompletedMessage | WorkerReadyMessage;

function spawnCrashWorker(config: Record<string, unknown>): {
  child: ChildProcessByStdio<null, Readable, Readable>;
  stderr: () => string;
  nextMessage: () => Promise<WorkerMessage>;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
} {
  // Run Node directly with `--import tsx` so SIGKILL terminates the worker itself (no wrapper process).
  const child = spawn(process.execPath, ['--import', 'tsx', WORKER_SCRIPT, JSON.stringify(config)], {
    cwd: WORKER_CWD,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let errBuf = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errBuf += chunk.toString('utf8');
  });

  const queue: WorkerMessage[] = [];
  const waiters: ((msg: WorkerMessage) => void)[] = [];
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return;
    const parsed = JSON.parse(trimmed) as WorkerMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queue.push(parsed);
  });

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      rl.close();
      resolve({ code, signal });
    });
  });

  const nextMessage = (): Promise<WorkerMessage> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise<WorkerMessage>((resolve, reject) => {
      waiters.push(resolve);
      exited.then(({ code, signal }) => {
        const idx = waiters.indexOf(resolve);
        if (idx !== -1) {
          waiters.splice(idx, 1);
          reject(
            new Error(
              `Worker exited before message (code=${String(code)}, signal=${String(signal)}): ${errBuf}`,
            ),
          );
        }
      }, reject);
    });
  };

  return { child, stderr: () => errBuf, nextMessage, exited };
}

async function readSideEffects(filePath: string): Promise<string[]> {
  const raw = await readFile(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

// 30 s instead of the default 5 s: each test starts two Node processes through tsx, which transpiles the worker's
// import graph first. tsx keeps that in the temporary folder, new for every test run, so the first start is cold:
// 1.2 s against 0.5 s on an idle machine. With the cores busy, as on a CI runner whose few cores also run the other
// test workers, each test took 4 to 5 s and the first one up to 7 s.
describe('Digger crash recovery (child process SIGKILL)', { timeout: 30_000 }, () => {
  it('refuses with provider.uncertain_write on retry after a kill between write side effect and result save, executing the write exactly once', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'digger-crash-uncertain-'));
    const sideEffectFile = join(profileDir, 'side-effects.log');
    const dispatchId = 'dsp_crash_mid_write';

    // 1. Start engine child #1 (attempt 1): write tool applies side effect, then pauses before recording result.
    const proc1 = spawnCrashWorker({
      mode: 'crash_mid_write',
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 1,
    });
    const ready = await proc1.nextMessage();
    expect(ready.kind).toBe('ready_for_kill');
    const sessionId = (ready as WorkerReadyMessage).sessionId;
    expect(isDiggerSessionId(sessionId)).toBe(true);

    // 2. Kill the engine child abruptly with SIGKILL after the write's side effect landed.
    proc1.child.kill('SIGKILL');
    const exit1 = await proc1.exited;
    expect(exit1.signal).toBe('SIGKILL');

    // Confirm the write happened once and left an uncertain start record on disk.
    expect(await readSideEffects(sideEffectFile)).toEqual(['effect:v1:attempt=1']);
    const storeCheck = new WriteRecordStore(profileDir);
    const inspected = await storeCheck.inspect(dispatchId);
    expect(inspected.completed).toHaveLength(0);
    expect(inspected.uncertain).toHaveLength(1);
    expect(inspected.uncertain[0]?.tool).toBe('apply_change');

    // 3. Start engine child #2 (attempt 2): retry the same dispatch on the kept session.
    const proc2 = spawnCrashWorker({
      mode: 'retry',
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 2,
      resumeSessionId: sessionId,
    });
    const completed = (await proc2.nextMessage()) as WorkerCompletedMessage;
    const exit2 = await proc2.exited;
    expect(exit2.code, proc2.stderr()).toBe(0);

    // Must refuse immediately without calling the model, keeping the session, and never running the write again.
    expect(completed.kind).toBe('completed');
    expect(completed.result.status).toBe('uncertain_write');
    expect(completed.result.sessionId).toBe(sessionId);
    expect(completed.result.modelCalls).toBe(0);
    expect(completed.modelRequests).toHaveLength(0);
    expect(completed.result.error).toMatchObject({
      code: UNCERTAIN_WRITE_ERROR_CODE,
      retryable: false,
    });
    expect(completed.result.error?.message).toMatch(/may or may not/i);
    expect(completed.result.error?.message).toMatch(/check/i);

    const errEv = completed.events.find((e) => e.type === 'error');
    expect(errEv).toMatchObject({
      type: 'error',
      code: 'provider.uncertain_write',
      retryable: false,
    });
    expect(completed.events.some((e) => e.type === 'final' || e.type === 'answered')).toBe(false);

    // Critical invariant: the write side effect happened EXACTLY ONCE across the crash and retry.
    expect(await readSideEffects(sideEffectFile)).toEqual(['effect:v1:attempt=1']);
  });

  it('replays a completed write into history on retry after a kill during the follow-up model call, executing the write exactly once', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'digger-crash-completed-'));
    const sideEffectFile = join(profileDir, 'side-effects.log');
    const dispatchId = 'dsp_crash_after_write';

    // 1. Engine child #1 completes the write tool and records its result, then dies during model call 2.
    const proc1 = spawnCrashWorker({
      mode: 'crash_after_write',
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 1,
    });
    const ready = await proc1.nextMessage();
    expect(ready.kind).toBe('ready_for_kill');
    const sessionId = (ready as WorkerReadyMessage).sessionId;

    proc1.child.kill('SIGKILL');
    const exit1 = await proc1.exited;
    expect(exit1.signal).toBe('SIGKILL');
    expect(await readSideEffects(sideEffectFile)).toEqual(['effect:v1:attempt=1']);

    // 2. Engine child #2 retries attempt 2 on the same session: completed write is in history as done.
    const proc2 = spawnCrashWorker({
      mode: 'retry',
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 2,
      resumeSessionId: sessionId,
    });
    const completed = (await proc2.nextMessage()) as WorkerCompletedMessage;
    const exit2 = await proc2.exited;
    expect(exit2.code, proc2.stderr()).toBe(0);

    expect(completed.result.status).toBe('done');
    expect(completed.result.sessionId).toBe(sessionId);
    expect(completed.result.finalText).toBe('Already applied, all set.');
    expect(completed.modelRequests).toHaveLength(1);
    expect(
      completed.modelRequests[0]?.messages.some(
        (m) => m.role === 'tool' && m.toolCallId === 'call_write_1' && m.content === 'Applied v1',
      ),
    ).toBe(true);
    expect(completed.events.some((e) => e.type === 'answered')).toBe(true);
    expect(await readSideEffects(sideEffectFile)).toEqual(['effect:v1:attempt=1']);
  });

  /** Kills a worker mid-way through `tool`, then retries the dispatch on the kept session in a fresh worker. */
  async function crashThenRetry(tool: 'Edit' | 'Bash', dispatchId: string) {
    const profileDir = await mkdtemp(join(tmpdir(), `digger-crash-${tool.toLowerCase()}-`));
    const sideEffectFile = join(profileDir, 'side-effects.log');
    const proc1 = spawnCrashWorker({
      mode: 'crash_mid_write',
      tool,
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 1,
    });
    const ready = (await proc1.nextMessage()) as WorkerReadyMessage;
    expect(ready.kind).toBe('ready_for_kill');
    proc1.child.kill('SIGKILL');
    expect((await proc1.exited).signal).toBe('SIGKILL');
    expect((await new WriteRecordStore(profileDir).inspect(dispatchId)).uncertain).toHaveLength(1);

    const proc2 = spawnCrashWorker({
      mode: 'retry',
      tool,
      profileDir,
      sideEffectFile,
      dispatchId,
      attempt: 2,
      resumeSessionId: ready.sessionId,
    });
    const completed = (await proc2.nextMessage()) as WorkerCompletedMessage;
    expect((await proc2.exited).code, proc2.stderr()).toBe(0);
    return { completed, sessionId: ready.sessionId, sideEffects: await readSideEffects(sideEffectFile) };
  }

  it('carries on after a kill during a file edit, telling the model to check the file first', async () => {
    const { completed, sessionId, sideEffects } = await crashThenRetry('Edit', 'dsp_crash_mid_edit');

    expect(completed.result.status).toBe('done');
    expect(completed.result.sessionId).toBe(sessionId);
    expect(completed.result.finalText).toBe('Checked it and carried on.');
    expect(completed.events.some((e) => e.type === 'error')).toBe(false);
    const closed = completed.modelRequests[0]?.messages.find(
      (m) => m.role === 'tool' && m.toolCallId === 'call_write_1',
    );
    expect(String(closed?.content)).toContain('notes.txt');
    expect(String(closed?.content)).toMatch(/may or may not/i);
    expect(sideEffects).toEqual(['effect:notes.txt:attempt=1']);
  });

  it('carries on after a kill during a command that only reads, as if nothing was written', async () => {
    const { completed, sideEffects } = await crashThenRetry('Bash', 'dsp_crash_mid_read');

    expect(completed.result.status).toBe('done');
    expect(completed.result.finalText).toBe('Checked it and carried on.');
    expect(completed.modelRequests).toHaveLength(1);
    expect(sideEffects).toEqual(['effect:ls -la:attempt=1']);
  });
});
