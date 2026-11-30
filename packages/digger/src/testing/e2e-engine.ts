/**
 * Programmable test engine launched by `pod-init.mjs` in `apps/runner/src/digger-e2e.test.ts`.
 * Runs the real `DiggerServer` + `DiggerTurnRunner` with a scenario-driven `FakeModelTransport` so
 * end-to-end runner tests exercise the real pod socket, MCP client, built-in file tools, sessions,
 * steering, Stop, and SIGKILL crash recovery without hitting an external model API.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  FakeModelTransport,
  fakeTextReply,
  fakeToolCallReply,
  type ModelEvent,
  type ModelRequest,
  type ModelTransport,
} from '../model/index.js';
import { DEFAULT_MAX_CONCURRENT_TURNS, DIGGER_VERSION, DiggerServer } from '../server.js';
import { DiggerTurnRunner } from '../turn-runner.js';

function parseCli(argv: string[]): { socketPath: string; profileDir: string; maxConcurrentTurns: number } {
  const { values } = parseArgs({
    args: argv,
    options: {
      socket: { type: 'string' },
      profile: { type: 'string' },
      // The pod starts every engine with its turn cap, as it does the real one.
      'max-turns': { type: 'string' },
    },
    allowPositionals: true,
  });
  const socketPath = values.socket?.trim() || process.env.DIGGER_SOCKET?.trim() || '';
  const profileDir = values.profile?.trim() || process.env.HERMES_HOME?.trim() || '';
  if (!socketPath || !profileDir) {
    throw new Error('e2e-engine requires --socket and HERMES_HOME/--profile');
  }
  const maxTurns = Number(values['max-turns']);
  return {
    socketPath,
    profileDir,
    maxConcurrentTurns: Number.isInteger(maxTurns) && maxTurns >= 1 ? maxTurns : DEFAULT_MAX_CONCURRENT_TURNS,
  };
}

function userPromptText(req: ModelRequest): string {
  const parts: string[] = [];
  for (const m of req.messages) {
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') parts.push(m.content);
    else {
      for (const b of m.content) {
        if (b.type === 'text') parts.push(b.text);
      }
    }
  }
  return parts.join('\n');
}

function makeScenarioTransport(
  dispatchId: string,
  cwd: string,
  stateFile: string | undefined,
): ModelTransport {
  if (dispatchId === 'dsp_e2e_mcp_edit') {
    const targetFile = join(cwd, 'status.txt');
    return new FakeModelTransport([
      fakeToolCallReply([
        { id: 'tc_e2e_mcp', name: 'mcp__whombat__read_status', input: { service: 'nginx' } },
        {
          id: 'tc_e2e_edit',
          name: 'Edit',
          input: {
            file_path: targetFile,
            old_string: 'state=old',
            new_string: 'state=updated',
          },
        },
      ]),
      (req) => {
        const toolResults = req.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
        return fakeTextReply(`Checked nginx and updated status.txt (${toolResults.length} tools done).`);
      },
    ]);
  }

  if (dispatchId === 'dsp_e2e_resume') {
    return new FakeModelTransport([
      (req) => {
        const sawPrior = req.messages.some(
          (m) =>
            m.role === 'assistant' &&
            typeof m.content === 'string' &&
            m.content.includes('updated status.txt'),
        );
        return fakeTextReply(
          sawPrior ? 'Resumed session with prior history intact.' : 'Missing prior session history!',
        );
      },
    ]);
  }

  if (dispatchId === 'dsp_e2e_steer') {
    // Call 1 runs a slow MCP tool (`wait_for_steer`) so the runner can deliver `turn.steer` mid-turn;
    // Call 2 sees the steered message in history and answers with it.
    return new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_e2e_wait', name: 'mcp__whombat__wait_for_steer', input: {} }]),
      (req) => {
        const allUser = userPromptText(req);
        const steered = allUser.includes('focus on backups instead');
        return fakeTextReply(steered ? 'Switched focus to backups as steered.' : 'Steer was not received.');
      },
    ]);
  }

  if (dispatchId === 'dsp_e2e_stop') {
    // Hangs until cancelled via AbortSignal, notifying the test via a marker file that the model call started.
    return {
      name: 'e2e-stop-transport',
      async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
        if (stateFile) writeFileSync(stateFile, 'model_started\n', 'utf8');
        yield { type: 'thinking_delta', text: 'working...' };
        await new Promise<void>((resolve) => {
          if (req.signal?.aborted) return resolve();
          req.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        yield {
          type: 'error',
          error: { message: 'Cancelled.', code: 'cancelled', retryable: false },
        };
      },
    };
  }

  if (dispatchId === 'dsp_e2e_crash') {
    // Attempt 1 issues a write MCP call (`crash_after_effect`) that triggers a real SIGKILL of this engine process
    // right after its side effect lands on disk and before the tool returns — leaving an uncertain write record!
    // Attempt 2 must refuse with `provider.uncertain_write` before ever calling this transport.
    return new FakeModelTransport([
      fakeToolCallReply([
        { id: 'tc_e2e_crash_write', name: 'mcp__whombat__crash_after_effect', input: { id: 'w1' } },
      ]),
      () => {
        if (stateFile) writeFileSync(stateFile, 'unexpected_model_call\n', 'utf8');
        return fakeTextReply('Should never run after crash.');
      },
    ]);
  }

  return new FakeModelTransport([fakeTextReply(`Default e2e reply for ${dispatchId}.`)]);
}

async function main(): Promise<void> {
  const { socketPath, profileDir, maxConcurrentTurns } = parseCli(process.argv.slice(2));
  const stateFile = join(profileDir, '.e2e-state');
  const pidFile = join(profileDir, '.e2e-pid');
  writeFileSync(pidFile, `${process.pid}\n`, 'utf8');
  const log = (msg: string) => process.stderr.write(`digger-e2e: ${msg}\n`);

  const innerRunner = new DiggerTurnRunner({
    profileDir,
    allowScriptedFake: true,
    resolveTransport: ({ start }) => makeScenarioTransport(start.dispatchId, start.cwd, stateFile),
    log,
  });

  const runner = {
    forgetSession: (id: string) => innerRunner.forgetSession(id),
    run: (start: Parameters<DiggerTurnRunner['run']>[0], ctx: Parameters<DiggerTurnRunner['run']>[1]) => {
      if (start.dispatchId === 'dsp_e2e_steer' && stateFile) {
        const unsub = ctx.onSteer(() => {
          writeFileSync(stateFile, 'steer_received\n', 'utf8');
        });
        return innerRunner.run(start, ctx).finally(() => unsub());
      }
      return innerRunner.run(start, ctx);
    },
  };

  const server = new DiggerServer({ socketPath, runner, maxConcurrentTurns, log });
  let stopping = false;
  const shutdown = (code: number) => {
    if (stopping) return;
    stopping = true;
    void server.close().finally(() => process.exit(code));
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => shutdown(0));
  process.stdout.on('error', () => {});

  await server.listen();
  process.stdout.write(`${JSON.stringify({ ready: true, socket: socketPath, version: DIGGER_VERSION })}\n`);
}

void main();
