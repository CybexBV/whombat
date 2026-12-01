/**
 * Standalone child-process worker for `crash-recovery.test.ts`.
 * Runs a real `runDiggerLoop` turn against real `SessionStore` and `WriteRecordStore` files on disk,
 * pausing at a chosen crash point after flushing its side effect so the parent test can kill it with SIGKILL.
 */
import { closeSync, fsyncSync, openSync, writeSync } from 'node:fs';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply } from '../../model/index.js';
import { SessionStore } from '../../session/index.js';
import { digestToolInput, WriteRecordStore } from '../../writes/index.js';
import { type LoopTool, type LoopTurnEvent, runDiggerLoop } from '../index.js';

interface WorkerConfig {
  mode: 'crash_mid_write' | 'crash_after_write' | 'retry';
  profileDir: string;
  sideEffectFile: string;
  dispatchId: string;
  attempt: number;
  resumeSessionId?: string;
  /**
   * The tool cut off by the crash: an outside change (default), a file `Edit`, or a `Bash` command that only reads and,
   * like Digger's registry tools, records its own start.
   */
  tool?: 'apply_change' | 'Edit' | 'Bash';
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

  const toolName = config.tool ?? 'apply_change';
  const callInput: Record<string, unknown> =
    toolName === 'Edit'
      ? { file_path: 'notes.txt', old_string: 'draft', new_string: 'final' }
      : toolName === 'Bash'
        ? { command: 'git status' }
        : { value: 'v1' };

  const writeTool: LoopTool = {
    name: toolName,
    description: 'Applies a change to a record file',
    inputSchema: { type: 'object' },
    readOnly: false,
    ...(toolName === 'Bash' ? { managesWriteRecord: true } : {}),
    writeLabel: 'updating your file',
    run: async (input, ctx) => {
      if (toolName === 'Bash') {
        await writeStore.recordStart(ctx.dispatchId, {
          callId: ctx.callId,
          tool: 'Bash',
          input,
          inputDigest: digestToolInput(input),
          attempt: ctx.attempt,
        });
      }
      appendSideEffectDurable(
        config.sideEffectFile,
        `effect:${String(input.value ?? input.file_path ?? input.command)}:attempt=${config.attempt}`,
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
      fakeToolCallReply([{ id: 'call_write_1', name: toolName, input: callInput }]),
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
    transport = new FakeModelTransport([
      fakeTextReply(toolName === 'apply_change' ? 'Already applied, all set.' : 'Checked it and carried on.'),
    ]);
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
