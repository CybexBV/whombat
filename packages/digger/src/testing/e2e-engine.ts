/**
 * Programmable test engine launched by `pod-init.mjs` in `apps/runner/src/digger-e2e.test.ts`.
 * Runs the real `DiggerServer` + `DiggerTurnRunner` with a scenario-driven `FakeModelTransport` so
 * end-to-end runner tests exercise the real pod socket, MCP client, built-in file tools, sessions,
 * steering, Stop, and SIGKILL crash recovery without hitting an external model API.
 */
import { existsSync, watch, writeFileSync } from 'node:fs';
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
import { SessionStore } from '../session/index.js';
import { TODO_INJECTION_HEADER } from '../tools/todo.js';
import { DiggerTurnRunner } from '../turn-runner.js';
import { WriteRecordStore } from '../writes/index.js';

function parseCli(argv: string[]): { socketPath: string; profileDir: string; maxConcurrentTurns: number } {
  const { values } = parseArgs({
    args: argv,
    options: {
      socket: { type: 'string' },
      profile: { type: 'string' },
      // The pod starts every engine with its turn cap, as it does the real one.
      'max-turns': { type: 'string' },
      'no-claude-spare': { type: 'boolean' },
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

function emitReply(
  req: ModelRequest,
  reply: ReturnType<typeof fakeTextReply> | ReturnType<typeof fakeToolCallReply>,
): AsyncIterable<ModelEvent> {
  return new FakeModelTransport([reply]).stream(req);
}

function waitForFile(dir: string, fileName: string, signal?: AbortSignal): Promise<boolean> {
  const full = join(dir, fileName);
  if (existsSync(full)) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      watcher.close();
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const watcher = watch(dir, () => {
      if (existsSync(full)) finish(true);
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (existsSync(full)) finish(true);
  });
}

function makeScenarioTransport(
  dispatchId: string,
  cwd: string,
  profileDir: string,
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
    // The next call answers the question, then the work continues with the changed request.
    return new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_e2e_wait', name: 'mcp__whombat__wait_for_steer', input: {} }]),
      (req) =>
        fakeTextReply(
          userPromptText(req).includes('Did the file change?') ? 'Yes, the file changed.' : 'NO_REPLY',
        ),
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

  if (dispatchId === 'dsp_e2e_parity_tools') {
    let mainCalls = 0;
    return {
      name: 'e2e-parity-tools',
      async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
        const sysText =
          typeof req.system === 'string' ? req.system : (req.system ?? []).map((b) => b.text).join('\n');
        // Delegated child call (isolated system prompt without parent SOUL).
        if (!sysText.includes('Dusty') && !sysText.includes('Whombat')) {
          yield* emitReply(
            req,
            fakeTextReply('Subagent checked backups.', {
              usage: { inputTokens: 250, uncachedInputTokens: 250, outputTokens: 30, costUsd: 0.001 },
            }),
          );
          return;
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          const toolNames = new Set((req.tools ?? []).map((t) => t.name));
          const hasParity =
            toolNames.has('todo_list') &&
            toolNames.has('skill_manage') &&
            toolNames.has('delegate_task') &&
            toolNames.has('session_search');
          const noBrowserOrWeb = !toolNames.has('browser_navigate') && !toolNames.has('web_search');
          if (!hasParity || !noBrowserOrWeb) {
            yield* emitReply(
              req,
              fakeTextReply(
                `Unexpected toolset: hasParity=${String(hasParity)} noBrowserOrWeb=${String(noBrowserOrWeb)}`,
              ),
            );
            return;
          }
          yield* emitReply(
            req,
            fakeToolCallReply(
              [
                {
                  id: 'tc_e2e_todo',
                  name: 'todo_list',
                  input: { todos: [{ id: '1', content: 'Verify pod backups', status: 'in_progress' }] },
                },
                {
                  id: 'tc_e2e_skill',
                  name: 'skill_manage',
                  input: {
                    operations: [
                      {
                        action: 'create',
                        name: 'pod-backup-check',
                        content:
                          '---\nname: pod-backup-check\ndescription: Use when checking pod backups. Summarizes state.\n---\n\nCheck nightly backups.\n',
                      },
                    ],
                  },
                },
                {
                  id: 'tc_e2e_delegate',
                  name: 'delegate_task',
                  input: { tasks: [{ goal: 'Check backup status' }] },
                },
              ],
              { usage: { inputTokens: 600, uncachedInputTokens: 600, outputTokens: 60, costUsd: 0.002 } },
            ),
          );
          return;
        }
        const toolText = req.messages
          .filter((m) => m.role === 'tool')
          .map((m) => String(m.content))
          .join(' ');
        const ok =
          toolText.includes('Verify pod backups') &&
          toolText.includes('"success":true') &&
          toolText.includes('Subagent checked backups.');
        yield* emitReply(
          req,
          fakeTextReply(ok ? 'Parity tools ran cleanly in pod.' : `Parity check failed: ${toolText}`, {
            usage: { inputTokens: 700, uncachedInputTokens: 700, outputTokens: 40, costUsd: 0.002 },
          }),
        );
      },
    };
  }

  if (dispatchId === 'dsp_e2e_compaction') {
    let mainCalls = 0;
    let compacted = false;
    return {
      name: 'e2e-compaction',
      async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
        if (req.cache?.oneShot) {
          compacted = true;
          yield* emitReply(
            req,
            fakeTextReply('## Goal\nCompact pod history.\n## Progress\nDone.', {
              usage: { inputTokens: 200, uncachedInputTokens: 200, outputTokens: 40 },
            }),
          );
          return;
        }
        mainCalls += 1;
        if (mainCalls === 1) {
          yield* emitReply(
            req,
            fakeToolCallReply(
              [
                { id: 'tc_c1', name: 'mcp__whombat__read_status', input: { service: 'db-primary' } },
                { id: 'tc_c2', name: 'mcp__whombat__read_status', input: { service: 'db-replica' } },
              ],
              { usage: { inputTokens: 2400, uncachedInputTokens: 2400, outputTokens: 40 } },
            ),
          );
          return;
        }
        const userText = userPromptText(req);
        const keptTodo = userText.includes(TODO_INJECTION_HEADER) && userText.includes('Verify pod backups');
        const seenCalls = new Set<string>();
        let pairsIntact = true;
        for (const m of req.messages) {
          if (m.role === 'assistant' && m.toolCalls) {
            for (const tc of m.toolCalls) seenCalls.add(tc.id);
          }
          if (m.role === 'tool' && !seenCalls.has(m.toolCallId)) pairsIntact = false;
        }
        yield* emitReply(
          req,
          fakeTextReply(
            compacted && keptTodo && pairsIntact
              ? 'Pod compaction kept tool pairs and todos.'
              : `Compaction mismatch: compacted=${String(compacted)} keptTodo=${String(keptTodo)} pairs=${String(pairsIntact)}`,
            { usage: { inputTokens: 500, uncachedInputTokens: 500, outputTokens: 30 } },
          ),
        );
      },
    };
  }

  if (dispatchId === 'dsp_e2e_review') {
    let reviewStep = 0;
    return {
      name: 'e2e-review',
      async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
        const isReview = JSON.stringify(req.messages).includes(
          'Review the conversation above and consider saving to memory',
        );
        if (!isReview) {
          yield* emitReply(req, fakeTextReply('Answered before review ran.'));
          return;
        }
        reviewStep += 1;
        if (reviewStep === 1) {
          if (stateFile) writeFileSync(stateFile, 'review_started\n', 'utf8');
          const released = await waitForFile(profileDir, '.e2e-release-review', req.signal);
          if (!released || req.signal?.aborted) {
            yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
            return;
          }
          yield* emitReply(
            req,
            fakeToolCallReply([
              {
                id: 'tc_e2e_rev_mem',
                name: 'memory',
                input: { action: 'add', target: 'memory', content: 'Pod review memory saved.' },
              },
            ]),
          );
          return;
        }
        yield* emitReply(req, fakeTextReply('Review done.'));
      },
    };
  }

  return new FakeModelTransport([fakeTextReply(`Default e2e reply for ${dispatchId}.`)]);
}

async function main(): Promise<void> {
  const { socketPath, profileDir, maxConcurrentTurns } = parseCli(process.argv.slice(2));
  const stateFile = join(profileDir, '.e2e-state');
  const pidFile = join(profileDir, '.e2e-pid');
  writeFileSync(pidFile, `${process.pid}\n`, 'utf8');
  const log = (msg: string) => process.stderr.write(`digger-e2e: ${msg}\n`);

  const sessionStore = new SessionStore(profileDir);
  const writeStore = new WriteRecordStore(profileDir);

  const innerRunner = new DiggerTurnRunner({
    profileDir,
    sessionStore,
    writeStore,
    allowScriptedFake: true,
    resolveTransport: ({ start }) =>
      makeScenarioTransport(start.dispatchId, start.cwd, profileDir, stateFile),
    compression: { enabled: false, backgroundEnabled: false },
    review: { enabled: false },
    log,
  });

  const strictRouteRunner = new DiggerTurnRunner({
    profileDir,
    sessionStore,
    writeStore,
    allowScriptedFake: false,
    compression: { enabled: false, backgroundEnabled: false },
    review: { enabled: false },
    log,
  });

  const compactionRunner = new DiggerTurnRunner({
    profileDir,
    sessionStore,
    writeStore,
    resolveTransport: ({ start }) =>
      makeScenarioTransport(start.dispatchId, start.cwd, profileDir, stateFile),
    compression: {
      enabled: true,
      contextWindow: 2600,
      reserveTokens: 400,
      keepRecentTokens: 400,
      backgroundEnabled: false,
    },
    review: { enabled: false },
    log,
  });

  const reviewRunner = new DiggerTurnRunner({
    profileDir,
    sessionStore,
    writeStore,
    resolveTransport: ({ start }) =>
      makeScenarioTransport(start.dispatchId, start.cwd, profileDir, stateFile),
    compression: { enabled: false, backgroundEnabled: false },
    review: { enabled: true, memoryNudgeInterval: 1, skillNudgeInterval: 0, cancelGraceMs: 500 },
    log,
  });

  const allRunners = [innerRunner, strictRouteRunner, compactionRunner, reviewRunner];

  const runner = {
    forgetSession: async (id: string) => {
      const results = await Promise.all(allRunners.map((r) => r.forgetSession(id)));
      return results.some(Boolean);
    },
    close: async () => {
      await Promise.allSettled(allRunners.map((r) => r.close()));
    },
    run: (start: Parameters<DiggerTurnRunner['run']>[0], ctx: Parameters<DiggerTurnRunner['run']>[1]) => {
      if (start.dispatchId === 'dsp_e2e_bad_route') {
        return strictRouteRunner.run(start, ctx);
      }
      if (start.dispatchId === 'dsp_e2e_compaction') {
        return compactionRunner.run(start, ctx);
      }
      if (start.dispatchId === 'dsp_e2e_review') {
        return reviewRunner.run(start, ctx);
      }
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
