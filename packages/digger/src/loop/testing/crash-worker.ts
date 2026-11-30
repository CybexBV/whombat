/**
 * Standalone child-process worker for `crash-recovery.test.ts`.
 * Runs a real `runDiggerLoop` turn against real `SessionStore` and `WriteRecordStore` files on disk,
 * pausing at a chosen crash point after flushing its side effect so the parent test can kill it with SIGKILL.
 */
import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply } from '../../model/index.js';
import { SessionStore } from '../../session/index.js';
import { WriteRecordStore } from '../../writes/index.js';
import { type LoopTool, type LoopTurnEvent, runDiggerLoop } from '../index.js';

interface WorkerConfig {
  mode: 'crash_mid_write' | 'crash_after_write' | 'retry';
  profileDir: string;
  sideEffectFile: string;
  dispatchId: string;
  attempt: number;
  resumeSessionId?: string;
}

function appendSideEffectDurable(filePath: string, line: string): void {
  const fd = openSync(filePath, 'a', 0o600);
  try {
    writeSync(fd, `${line}\n`, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function signalParent(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function main(): Promise<void> {
  const raw = process.argv[2];
  if (!raw) throw new Error('Missing worker config JSON argument');
  const config = JSON.parse(raw) as WorkerConfig;

  const sessionStore = new SessionStore(config.profileDir);
  const writeStore = new WriteRecordStore(config.profileDir);
  const events: LoopTurnEvent[] = [];
  let activeSessionId: string | null = config.resumeSessionId ?? null;

  const writeTool: LoopTool = {
    name: 'apply_change',
    description: 'Applies an external change to a record file',
    inputSchema: { type: 'object', required: ['value'] },
    readOnly: false,
    writeLabel: 'updating your file',
    run: async (input) => {
      appendSideEffectDurable(
        config.sideEffectFile,
        `effect:${String(input.value)}:attempt=${config.attempt}`,
      );
      if (config.mode === 'crash_mid_write') {
        signalParent({ kind: 'ready_for_kill', sessionId: activeSessionId });
        // Hang after the side effect landed, before returning so `writeStore.recordResult` never runs.
        await new Promise<never>(() => {});
      }
      return { content: `Applied ${String(input.value)}` };
    },
  };

  let transport: FakeModelTransport;
  if (config.mode === 'crash_mid_write') {
    transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'call_write_1', name: 'apply_change', input: { value: 'v1' } }]),
      fakeTextReply('Should never reach call 2'),
    ]);
  } else if (config.mode === 'crash_after_write') {
    transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'call_write_1', name: 'apply_change', input: { value: 'v1' } }]),
      async () => {
        signalParent({ kind: 'ready_for_kill', sessionId: activeSessionId });
        return fakeTextReply('Should be killed before completing', { waitFor: new Promise<void>(() => {}) });
      },
    ]);
  } else {
    transport = new FakeModelTransport([fakeTextReply('Already applied, all set.')]);
  }

  const result = await runDiggerLoop({
    transport,
    sessionStore,
    writeStore,
    dispatchId: config.dispatchId,
    attempt: config.attempt,
    ...(config.resumeSessionId ? { resumeSessionId: config.resumeSessionId } : {}),
    model: 'claude-sonnet-5-5',
    tools: [writeTool],
    prompt: 'Apply change v1.',
    emit: (ev) => {
      if (ev.type === 'session') activeSessionId = ev.sessionId;
      events.push(ev);
    },
  });

  signalParent({
    kind: 'completed',
    result,
    events,
    modelRequests: transport.requests.map((r) => r.request),
  });
}

await main();
