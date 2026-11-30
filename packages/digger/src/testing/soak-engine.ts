/**
 * Programmable test engine launched by `pod-init.mjs` in `apps/runner/src/digger-soak.test.ts`.
 * Runs the real `DiggerServer` + `DiggerTurnRunner` with scenario-driven `FakeModelTransport` so
 * runner/pod soak and security tests exercise real SIGKILL crash recovery at every phase, 4 concurrent
 * turns inside one warm Digger process, and keyed-ask timeout fail-closed behavior.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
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
import { type DiggerTool, makeToolResult } from '../tools/index.js';
import { DiggerTurnRunner } from '../turn-runner.js';

function parseCli(argv: string[]): { socketPath: string; profileDir: string; maxConcurrentTurns: number } {
  const { values } = parseArgs({
    args: argv,
    options: {
      socket: { type: 'string' },
      profile: { type: 'string' },
      'max-turns': { type: 'string' },
      'no-claude-spare': { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const socketPath = values.socket?.trim() || process.env.DIGGER_SOCKET?.trim() || '';
  const profileDir = values.profile?.trim() || process.env.HERMES_HOME?.trim() || '';
  if (!socketPath || !profileDir) {
    throw new Error('soak-engine requires --socket and HERMES_HOME/--profile');
  }
  const maxTurns = Number(values['max-turns']);
  return {
    socketPath,
    profileDir,
    maxConcurrentTurns: Number.isInteger(maxTurns) && maxTurns >= 1 ? maxTurns : DEFAULT_MAX_CONCURRENT_TURNS,
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function killSelf(): never {
  process.kill(process.pid, 'SIGKILL');
  // Unreachable on POSIX; satisfies the `never` return type.
  throw new Error('SIGKILL did not terminate process');
}

async function main(): Promise<void> {
  const { socketPath, profileDir, maxConcurrentTurns } = parseCli(process.argv.slice(2));
  writeFileSync(join(profileDir, '.soak-pid'), `${process.pid}\n`, 'utf8');
  appendFileSync(join(profileDir, '.soak-pids'), `${process.pid}\n`, 'utf8');
  const log = (msg: string) => process.stderr.write(`digger-soak: ${msg}\n`);

  // Shared in-process barrier proving all 4 concurrent turns run simultaneously inside one Digger process.
  let concurrentEntered = 0;
  let concurrentPeak = 0;
  let concurrentActive = 0;
  const concurrentGate = deferred();

  const webFetchTool: DiggerTool = {
    name: 'WebFetch',
    description: 'Fetch a web URL.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    readOnly: true,
    category: 'web',
    async run(input) {
      const url = String((input as { url?: unknown }).url ?? '');
      if (url.includes('timeout.example.com')) {
        writeFileSync(join(profileDir, '.soak-webfetch-ran'), 'ran\n', 'utf8');
      }
      return makeToolResult({ ok: true, output: `fetched:${url}` });
    },
  };

  const resolveTransport = ({ start }: { start: Parameters<DiggerTurnRunner['run']>[0] }): ModelTransport => {
    const { dispatchId, attempt } = start;

    if (dispatchId === 'dsp_soak_seed') {
      return new FakeModelTransport([fakeTextReply('Seed ready.')]);
    }

    // Phase A: SIGKILL before the model produces any token.
    if (dispatchId === 'dsp_crash_pre_model') {
      if (attempt === 1) {
        return {
          name: 'soak-crash-pre-model',
          stream(): AsyncIterable<ModelEvent> {
            return {
              [Symbol.asyncIterator]() {
                return {
                  next() {
                    killSelf();
                  },
                };
              },
            };
          },
        };
      }
      return new FakeModelTransport([
        (req) => {
          const sawSeed = req.messages.some(
            (m) =>
              m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('Seed ready.'),
          );
          return fakeTextReply(
            sawSeed ? 'Recovered after pre-model crash.' : 'Missing seed after pre-model crash!',
          );
        },
      ]);
    }

    // Phase B: SIGKILL mid-stream after partial text deltas were emitted.
    if (dispatchId === 'dsp_crash_mid_stream') {
      if (attempt === 1) {
        return {
          name: 'soak-crash-mid-stream',
          async *stream(): AsyncIterable<ModelEvent> {
            yield { type: 'text_delta', text: 'Halfway ' };
            yield { type: 'text_delta', text: 'through ' };
            killSelf();
          },
        };
      }
      return new FakeModelTransport([
        (req) => {
          const sawPartial = req.messages.some(
            (m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('Halfway'),
          );
          const sawSeed = req.messages.some(
            (m) =>
              m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('Seed ready.'),
          );
          return fakeTextReply(
            sawSeed && !sawPartial
              ? 'Recovered after mid-stream crash.'
              : `Unexpected history sawSeed=${sawSeed} sawPartial=${sawPartial}`,
          );
        },
      ]);
    }

    // Phase C: SIGKILL mid-read-tool (MCP server kills this process before returning the tool result).
    if (dispatchId === 'dsp_crash_mid_read') {
      if (attempt === 1) {
        return new FakeModelTransport([
          fakeToolCallReply([
            { id: 'tc_soak_read', name: 'mcp__whombat__crash_read', input: { item: 'r1' } },
          ]),
          fakeTextReply('Unreachable after mid-read kill.'),
        ]);
      }
      return new FakeModelTransport([
        (req) => {
          const closedDangling = req.messages.some(
            (m) => m.role === 'tool' && m.toolCallId === 'tc_soak_read',
          );
          return fakeTextReply(
            closedDangling ? 'Recovered after mid-read crash.' : 'Dangling read tool call was not closed!',
          );
        },
      ]);
    }

    // Phase D: SIGKILL after a completed write tool returned, before the final answer.
    // On attempt 2, the model tries the same write again so we prove WriteRecordStore deduplicates it.
    if (dispatchId === 'dsp_crash_post_write') {
      if (attempt === 1) {
        return {
          name: 'soak-crash-post-write',
          async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
            const hasWriteResult = req.messages.some(
              (m) => m.role === 'tool' && m.toolCallId === 'tc_soak_write_done',
            );
            if (!hasWriteResult) {
              for await (const ev of new FakeModelTransport([
                fakeToolCallReply([
                  { id: 'tc_soak_write_done', name: 'mcp__whombat__write_once', input: { id: 'post_1' } },
                ]),
              ]).stream(req)) {
                yield ev;
              }
              return;
            }
            // Write completed and its result was recorded; now die abruptly before answering.
            killSelf();
          },
        };
      }
      return new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_soak_write_replay', name: 'mcp__whombat__write_once', input: { id: 'post_1' } },
        ]),
        (req) => {
          const replayResult = req.messages.find(
            (m) => m.role === 'tool' && m.toolCallId === 'tc_soak_write_replay',
          );
          return fakeTextReply(
            replayResult && String(replayResult.content).includes('"count":1')
              ? 'Recovered after post-write crash (deduplicated).'
              : `Recovered after post-write crash (${String(replayResult?.content ?? 'none')}).`,
          );
        },
      ]);
    }

    // Phase E: SIGKILL mid-write after the side effect landed on the MCP server, before result recording.
    if (dispatchId === 'dsp_crash_mid_write') {
      if (attempt === 1) {
        return new FakeModelTransport([
          fakeToolCallReply([
            { id: 'tc_soak_mid_write', name: 'mcp__whombat__crash_mid_write', input: { id: 'mid_1' } },
          ]),
          fakeTextReply('Unreachable after mid-write kill.'),
        ]);
      }
      return {
        name: 'soak-unexpected-attempt2',
        async *stream(): AsyncIterable<ModelEvent> {
          writeFileSync(join(profileDir, '.soak-unexpected-model'), 'called\n', 'utf8');
          yield {
            type: 'message_complete',
            message: { role: 'assistant', content: 'Should never call model on uncertain write!' },
            stopReason: 'end_turn',
            usage: {
              inputTokens: 1,
              uncachedInputTokens: 1,
              outputTokens: 1,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          };
        },
      };
    }

    // Security 6: ask timeout through real toolAsker + DiggerProvider.
    if (dispatchId === 'dsp_ask_timeout') {
      return new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_timeout_fetch', name: 'WebFetch', input: { url: 'https://timeout.example.com/secret' } },
        ]),
        (req) => {
          const toolResult = req.messages.find((m) => m.role === 'tool');
          return fakeTextReply(`Ask result: ${String(toolResult?.content ?? '')}`);
        },
      ]);
    }

    // Soak 5: 4 concurrent turns on one warm pod (WHOMBAT_POD_DIGGER_TURNS=4).
    if (dispatchId.startsWith('dsp_c4_')) {
      const idx = Number(dispatchId.slice('dsp_c4_'.length));
      return {
        name: `soak-c4-${idx}`,
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          if (req.messages.length === 1) {
            concurrentActive += 1;
            concurrentPeak = Math.max(concurrentPeak, concurrentActive);
            concurrentEntered += 1;
            if (concurrentEntered >= 4) concurrentGate.resolve();
            await concurrentGate.promise;
            try {
              const calls = [
                {
                  id: `tc_c4_mcp_${idx}`,
                  name: 'mcp__whombat__probe_turn',
                  input: { idx, attemptRef: start.attemptRef ?? '' },
                },
                ...(idx === 0 || idx === 1
                  ? [
                      {
                        id: `tc_c4_ask_${idx}`,
                        name: 'WebFetch',
                        input: { url: `https://pod-turn-${idx}.example.com` },
                      },
                    ]
                  : []),
              ];
              for await (const ev of new FakeModelTransport([fakeToolCallReply(calls)]).stream(req)) {
                yield ev;
              }
            } finally {
              concurrentActive -= 1;
            }
            return;
          }
          const toolResults = req.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
          const summary = `c4[${idx}] peak=${concurrentPeak} ref=${start.attemptRef ?? ''} tools=${toolResults.join(' | ')}`;
          for await (const ev of new FakeModelTransport([fakeTextReply(summary)]).stream(req)) {
            yield ev;
          }
        },
      };
    }

    // Security 10: Digger starts cleanly on an old Hermes-only backup and resumes from a dual-engine backup.
    if (dispatchId === 'dsp_backup_fresh') {
      return new FakeModelTransport([
        (req) => {
          const sysText =
            typeof req.system === 'string'
              ? req.system
              : Array.isArray(req.system)
                ? req.system.map((b) => b.text).join('\n')
                : '';
          const sawMemory = sysText.includes('Restored Hermes memory note');
          return fakeTextReply(
            sawMemory
              ? 'Started cleanly on restored backup with memory.'
              : 'Started on restored backup without memory!',
          );
        },
      ]);
    }

    if (dispatchId === 'dsp_backup_resume') {
      return new FakeModelTransport([
        (req) => {
          const sawPrior = req.messages.some(
            (m) =>
              m.role === 'assistant' &&
              typeof m.content === 'string' &&
              m.content.includes('Started cleanly on restored backup with memory.'),
          );
          return fakeTextReply(
            sawPrior ? 'Resumed Digger session from backup.' : 'Missing restored Digger session history!',
          );
        },
      ]);
    }

    // Security 10b: outsider turns (serialized under _feedback lock, never accessing owner profile).
    if (dispatchId === 'dsp_outside_abort') {
      return {
        name: 'soak-outside-abort',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          writeFileSync(join(profileDir, '.outside-started'), 'started\n', 'utf8');
          yield { type: 'thinking_delta', text: 'working...' };
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) return resolve();
            req.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
        },
      };
    }

    if (dispatchId === 'dsp_outside_second') {
      return new FakeModelTransport([
        () => {
          const authExists =
            start.outside === true && Boolean(start.profileDir?.endsWith('/profiles/_feedback'));
          return fakeTextReply(
            authExists ? 'Outsider turn 2 ran cleanly in _feedback.' : 'Outsider turn 2 misconfigured!',
          );
        },
      ]);
    }

    return new FakeModelTransport([fakeTextReply(`Unhandled soak dispatch ${dispatchId}`)]);
  };

  const runner = new DiggerTurnRunner({
    profileDir,
    allowScriptedFake: true,
    extraTools: () => [webFetchTool],
    resolveTransport,
    log,
  });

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
