import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplianceSession } from '@whombat/client/session';
import type { AgentEngine } from '@whombat/core/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import {
  type BoxDriver,
  type BoxRunInput,
  type BoxRunOutput,
  resolveActualDispatchEngine,
} from './dev-box.js';
import { createRunnerEngineAdapter } from './engine-adapter.js';
import { buildRunPlan, loadRecordedRuns, runYardstickSuite } from './harness.js';
import { readMemorySnapshot, resetMemoryFiles, resetWorkspaceFiles, seedTaskFiles } from './reset.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function createMockDriver(
  calls: { engine: AgentEngine; taskId: string; model: string; route: string }[],
): BoxDriver {
  let currentEngine: AgentEngine = 'hermes';
  return {
    engineAdapter: {
      async setEngineForNewChats(engine) {
        currentEngine = engine;
      },
      async getEngineForNewChats() {
        return currentEngine;
      },
    },
    async configureRoute() {},
    async runTask(input: BoxRunInput): Promise<BoxRunOutput> {
      await this.engineAdapter.setEngineForNewChats(input.engine);
      calls.push({
        engine: input.engine,
        taskId: input.task.id,
        model: input.model,
        route: input.route,
      });
      return {
        threadRootId: 'msg_root_1',
        steps: [
          {
            stepIndex: 0,
            kind: 'prompt',
            promptText: input.task.steps[0]?.kind === 'prompt' ? input.task.steps[0].text : '',
            dispatchId: `dsp_${input.engine}`,
            engine: input.engine,
            providerSessionId: input.engine === 'digger' ? 'digger:s1' : 'hermes:s1',
            dispatchState: 'done',
            attempts: 1,
            error: null,
            cancelReason: null,
            answerText: 'PR #311 fixed the cent-off VAT rounding issue from credit note 4471.',
            agentMessages: ['PR #311 fixed the cent-off VAT rounding issue from credit note 4471.'],
            toolEvents: [
              {
                tool: 'search',
                rawTool: 'whombat.search',
                kind: 'whombat',
                status: 'done',
                failure: null,
                object: 'credit note 4471',
                detail: null,
                approvalId: null,
                keyNeeded: null,
                attempt: 1,
                startedAt: '2026-11-30T10:00:00.100Z',
                finishedAt: '2026-11-30T10:00:00.200Z',
              },
            ],
            timing: {
              sentAt: '2026-11-30T10:00:00.000Z',
              claimedAt: '2026-11-30T10:00:00.050Z',
              firstVisibleTextAt: '2026-11-30T10:00:01.000Z',
              finishedAt: '2026-11-30T10:00:01.500Z',
              sendToFirstVisibleMs: input.engine === 'digger' ? 900 : 1500,
              totalMs: 1500,
              cancelLatencyMs: null,
            },
            usage: null,
          },
        ],
        stateSnapshot: {
          memory: { memoryText: '', userText: '' },
          files: [],
          commands: [],
          canvasesCreated: [],
          approvalsCreated: [],
          pullRequests: [],
          writeLog: [],
        },
      };
    },
    async close() {},
  };
}

describe('yardstick harness pacing, resumption and adapters', () => {
  it('supports pacing, multi-day resumption and identical model/effort/route across engines', async () => {
    const outDir = await makeTempDir('yardstick-out-');
    const calls: { engine: AgentEngine; taskId: string; model: string; route: string }[] = [];
    const sleeps: number[] = [];
    const driver = createMockDriver(calls);

    // Day 1: run at most 3 of the 6 planned runs (1 task x 2 engines x 3 reps).
    const day1 = await runYardstickSuite({
      driver,
      outDir,
      filterIds: ['02-data-search-history'],
      repetitions: 3,
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      route: 'gateway',
      delayBetweenRunsMs: 500,
      maxRunsThisSession: 3,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(day1.planned).toBe(6);
    expect(day1.executed).toBe(3);
    expect(day1.skipped).toBe(0);
    expect(day1.remaining).toBe(3);
    expect(sleeps).toEqual([500, 500]);

    // Day 2: resume finishes the remaining 3 runs and skips the first 3.
    const day2 = await runYardstickSuite({
      driver,
      outDir,
      filterIds: ['02-data-search-history'],
      repetitions: 3,
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      route: 'gateway',
      sleep: async () => {},
    });
    expect(day2.skipped).toBe(3);
    expect(day2.executed).toBe(3);
    expect(day2.remaining).toBe(0);
    expect(calls).toHaveLength(6);
    expect(calls.every((c) => c.model === 'claude-sonnet-4-6' && c.route === 'gateway')).toBe(true);

    const saved = await loadRecordedRuns(outDir);
    expect(saved).toHaveLength(6);
    expect(saved.every((r) => r.evaluation.passed)).toBe(true);
  });

  it('interleaves engines by default and groups sequentially when interleave is false', () => {
    const fakeTasks = [
      { id: 't1' } as Parameters<typeof buildRunPlan>[0][number],
      { id: 't2' } as Parameters<typeof buildRunPlan>[0][number],
    ];
    const interleaved = buildRunPlan(fakeTasks, ['hermes', 'digger'], 2, true);
    expect(interleaved.map((e) => `${e.task.id}:${e.engine}:${e.repetition}`)).toEqual([
      't1:hermes:1',
      't1:digger:1',
      't2:hermes:1',
      't2:digger:1',
      't1:hermes:2',
      't1:digger:2',
      't2:hermes:2',
      't2:digger:2',
    ]);

    const grouped = buildRunPlan(fakeTasks, ['hermes', 'digger'], 1, false);
    expect(grouped.map((e) => `${e.task.id}:${e.engine}`)).toEqual([
      't1:hermes',
      't2:hermes',
      't1:digger',
      't2:digger',
    ]);
  });

  it('resets workspace files and memory cleanly between runs', async () => {
    const root = await makeTempDir('yardstick-reset-');
    const agentHome = join(root, 'agent-home');
    const hermesRoot = join(root, 'hermes');

    await resetWorkspaceFiles(agentHome);
    await writeFile(join(agentHome, 'yardstick', 'leftover.txt'), 'stale', 'utf8');
    await resetWorkspaceFiles(agentHome);
    await seedTaskFiles(agentHome, {
      seedWorld: 'burrow-hq',
      grants: [],
      files: [{ path: 'yardstick/fresh.txt', content: 'hello', executable: false }],
      requires: { webSearch: false, fakeGitHub: false },
    });
    expect(await readFile(join(agentHome, 'yardstick', 'fresh.txt'), 'utf8')).toBe('hello');
    await expect(readFile(join(agentHome, 'yardstick', 'leftover.txt'), 'utf8')).rejects.toThrow();

    await resetMemoryFiles(hermesRoot, { memory: ['Fact A'], user: ['Pref B'] });
    expect(await readMemorySnapshot(hermesRoot)).toEqual({ memoryText: 'Fact A', userText: 'Pref B' });
    await resetMemoryFiles(hermesRoot);
    expect(await readMemorySnapshot(hermesRoot)).toEqual({ memoryText: '', userText: '' });
  });

  it('checks the live runner engine via host.agents and rejects mismatched engines', async () => {
    let status: {
      runner: { connected: boolean };
      hermes: { ready: boolean } | null;
      digger?: { ready: boolean } | null;
    } = {
      runner: { connected: true },
      hermes: { ready: true },
      digger: { ready: true },
    };
    const mockSession = {
      async invoke(op: string) {
        if (op === 'host.agents') {
          return { status: 200, requestId: 'req_1', body: status };
        }
        return { status: 404, requestId: 'req_2', body: null };
      },
    } as unknown as ApplianceSession;

    const adapter = createRunnerEngineAdapter({
      session: mockSession,
      burrowSlug: 'burrow-hq',
    });

    expect(await adapter.getEngineForNewChats()).toBe('digger');
    await expect(adapter.setEngineForNewChats('digger')).resolves.toBeUndefined();
    await expect(adapter.setEngineForNewChats('hermes')).rejects.toThrow(/WHOMBAT_DIGGER=0/);

    status = { runner: { connected: true }, hermes: { ready: true }, digger: null };
    expect(await adapter.getEngineForNewChats()).toBe('hermes');
    await expect(adapter.setEngineForNewChats('hermes')).resolves.toBeUndefined();
    await expect(adapter.setEngineForNewChats('digger')).rejects.toThrow(/WHOMBAT_DIGGER=1/);

    status = { runner: { connected: false }, hermes: { ready: true }, digger: { ready: true } };
    await expect(adapter.getEngineForNewChats()).rejects.toThrow(/No runner is connected/);
  });

  it('verifies actual dispatch engine against the requested engine', () => {
    expect(resolveActualDispatchEngine('digger', 'digger', 'dsp_1')).toBe('digger');
    expect(resolveActualDispatchEngine('hermes', 'hermes', 'dsp_2')).toBe('hermes');
    expect(() => resolveActualDispatchEngine('hermes', 'digger', 'dsp_3')).toThrow(
      /ran on "digger", but yardstick requested "hermes"/,
    );
    expect(() => resolveActualDispatchEngine('digger', null, 'dsp_4')).toThrow(
      /cannot verify requested engine/,
    );
  });

  it('runs CLI validate, blind, unblind and report end-to-end on recorded runs', async () => {
    const outDir = await makeTempDir('yardstick-cli-');
    const calls: { engine: AgentEngine; taskId: string; model: string; route: string }[] = [];
    const driver = createMockDriver(calls);
    await runYardstickSuite({
      driver,
      outDir,
      filterIds: ['02-data-search-history'],
      repetitions: 3,
      model: 'claude-sonnet-4-6',
      sleep: async () => {},
    });

    expect(await runCli(['validate'])).toBe(0);

    const readerDir = join(outDir, 'reader');
    const keyFile = join(outDir, 'private', 'blind-key.json');
    expect(await runCli(['blind', '--dir', outDir, '--reader-dir', readerDir, '--key-file', keyFile])).toBe(
      0,
    );

    const key = JSON.parse(await readFile(keyFile, 'utf8')) as {
      packetId: string;
      entries: { pairId: string; engineA: AgentEngine }[];
    };
    const marksPath = join(outDir, 'marks.json');
    await writeFile(
      marksPath,
      JSON.stringify({
        schemaVersion: 1,
        packetId: key.packetId,
        marks: key.entries.map((e) => ({ pairId: e.pairId, choice: e.engineA === 'digger' ? 'A' : 'B' })),
      }),
      'utf8',
    );

    const unblindJson = join(outDir, 'unblind.json');
    expect(await runCli(['unblind', '--key', keyFile, '--marks', marksPath, '--json', unblindJson])).toBe(0);
    const unblinded = JSON.parse(await readFile(unblindJson, 'utf8')) as {
      diggerWins: number;
      meetsPreferenceRule: boolean;
    };
    expect(unblinded.diggerWins).toBe(3);
    expect(unblinded.meetsPreferenceRule).toBe(true);

    const reportJson = join(outDir, 'report.json');
    expect(
      await runCli([
        'report',
        '--dir',
        outDir,
        '--blind-key',
        keyFile,
        '--blind-marks',
        marksPath,
        '--json',
        reportJson,
      ]),
    ).toBe(0);
    const report = JSON.parse(await readFile(reportJson, 'utf8')) as {
      digger: { passedRuns: number; totalRuns: number };
      hermes: { passedRuns: number; totalRuns: number };
    };
    expect(report.digger).toMatchObject({ passedRuns: 3, totalRuns: 3 });
    expect(report.hermes).toMatchObject({ passedRuns: 3, totalRuns: 3 });
  });
});
