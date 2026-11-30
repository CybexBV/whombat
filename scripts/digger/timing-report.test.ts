import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatTimingTable,
  parseCliArgs,
  parseTimingLine,
  parseTimingLog,
  percentile,
  summarizeTimings,
  type TimingLogEntry,
} from './timing-report.ts';

const SCRIPT_PATH = resolve(fileURLToPath(import.meta.url), '../timing-report.ts');
const MiB = 1024 * 1024;

function entry(overrides: Partial<TimingLogEntry> = {}): TimingLogEntry {
  return {
    v: 1,
    dispatchId: 'd-1',
    trigger: 'human_message',
    outcome: 'done',
    engine: 'hermes',
    provider: 'claude',
    route: 'subscription',
    model: 'claude-sonnet-4-6',
    pod: 'warm',
    waited: false,
    attempt: 1,
    resumed: true,
    sendAtMs: 1_700_000_000_000,
    claimAtMs: 1_700_000_000_100,
    fromSend: {
      claim: 100,
      ready: 200,
      firstModelRequest: 700,
      firstVisibleText: 2000,
      final: 2600,
    },
    fromClaim: {
      claim: 0,
      ready: 100,
      firstModelRequest: 600,
      firstVisibleText: 1900,
      final: 2500,
    },
    modelCalls: [
      {
        startFromSendMs: 700,
        startFromClaimMs: 600,
        endFromSendMs: 1500,
        endFromClaimMs: 1400,
        overheadMs: null,
      },
      {
        startFromSendMs: 1850,
        startFromClaimMs: 1750,
        endFromSendMs: 2400,
        endFromClaimMs: 2300,
        overheadMs: 150,
      },
    ],
    tools: [],
    memory: {
      cgroupPath: '/sys/fs/cgroup/pod',
      samples: 4,
      startCurrentBytes: 250 * MiB,
      endCurrentBytes: 290 * MiB,
      maxCurrentBytes: 300 * MiB,
      cgroupPeakBytes: 310 * MiB,
      peakBytes: 300 * MiB,
    },
    usage: {
      inputTokens: 10_000,
      outputTokens: 200,
      cacheReadTokens: 8_000,
      cacheWriteTokens: 500,
      cacheReadRatio: 0.8,
    },
    ...overrides,
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('timing-report parsing', () => {
  it('parses runner stdout, journalctl text, journalctl JSON, and bare JSONL while ignoring noise', () => {
    const r1 = entry({ dispatchId: 'd-console', engine: 'hermes', pod: 'warm' });
    const r2 = entry({ dispatchId: 'd-journal', engine: 'hermes', pod: 'opened' });
    const r3 = entry({ dispatchId: 'd-json-msg', engine: 'digger', pod: 'warm' });
    const r4 = entry({ dispatchId: 'd-json-bytes', engine: 'digger', pod: 'opened' });
    const r5 = entry({ dispatchId: 'd-bare', engine: 'digger', pod: 'warm' });

    const byteMessage = [...Buffer.from(`[runner] turn.timing ${JSON.stringify(r4)}`, 'utf8')];
    const log = [
      '',
      'Nov 30 14:22:09 box whombat-runner[1234]: [runner] claimed dispatch d-console',
      `[runner] turn.timing ${JSON.stringify(r1)}`,
      `2026-11-30T14:22:10+0000 box whombat-runner[1234]: [runner] turn.timing ${JSON.stringify(r2)}`,
      JSON.stringify({
        SYSLOG_IDENTIFIER: 'whombat-runner',
        MESSAGE: `[runner] turn.timing ${JSON.stringify(r3)}`,
      }),
      JSON.stringify({
        SYSLOG_IDENTIFIER: 'whombat-runner',
        MESSAGE: byteMessage,
      }),
      JSON.stringify(r5),
      '[runner] reply.shape {"via":"text","chars":42}',
      '[runner] turn.timing {not valid json',
      JSON.stringify({ v: 2, dispatchId: 'future' }),
    ].join('\n');

    const parsed = parseTimingLog(log);
    expect(parsed.map((r) => r.dispatchId)).toEqual([
      'd-console',
      'd-journal',
      'd-json-msg',
      'd-json-bytes',
      'd-bare',
    ]);
  });

  it('returns null for lines mentioning turn.timing without a valid record', () => {
    expect(parseTimingLine('note about turn.timing without json')).toBeNull();
    expect(parseTimingLine('{"MESSAGE":"plain log line"}')).toBeNull();
    expect(parseTimingLine('')).toBeNull();
  });
});

describe('timing-report aggregation', () => {
  it('computes linear-interpolated percentiles', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([42], 0.9)).toBe(42);
    expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30);
    expect(percentile([10, 20, 30, 40, 50], 0.9)).toBe(46);
    expect(percentile([50, 10, 40, 20, 30], 0.9)).toBe(46);
  });

  it('groups by engine and warm vs opened pod, excluding waited, non-done, and non-pod turns', () => {
    const records: TimingLogEntry[] = [
      // Hermes warm (3 turns)
      entry({
        dispatchId: 'h-w-1',
        engine: 'hermes',
        pod: 'warm',
        fromSend: { claim: 50, ready: 150, firstModelRequest: 550, firstVisibleText: 2000, final: 2500 },
        fromClaim: { claim: 0, ready: 100, firstModelRequest: 500, firstVisibleText: 1950, final: 2450 },
        modelCalls: [
          {
            startFromSendMs: 550,
            startFromClaimMs: 500,
            endFromSendMs: 1000,
            endFromClaimMs: 950,
            overheadMs: null,
          },
          {
            startFromSendMs: 1300,
            startFromClaimMs: 1250,
            endFromSendMs: 1800,
            endFromClaimMs: 1750,
            overheadMs: 100,
          },
        ],
        memory: { peakBytes: 200 * MiB },
        usage: {
          inputTokens: 10_000,
          outputTokens: 100,
          cacheReadTokens: 7_000,
          cacheWriteTokens: 0,
          cacheReadRatio: 0.7,
        },
      }),
      entry({
        dispatchId: 'h-w-2',
        engine: 'hermes',
        pod: 'warm',
        fromSend: { claim: 50, ready: 150, firstModelRequest: 750, firstVisibleText: 3000, final: 3600 },
        fromClaim: { claim: 0, ready: 100, firstModelRequest: 700, firstVisibleText: 2950, final: 3550 },
        modelCalls: [
          {
            startFromSendMs: 750,
            startFromClaimMs: 700,
            endFromSendMs: 1500,
            endFromClaimMs: 1450,
            overheadMs: null,
          },
          {
            startFromSendMs: 1900,
            startFromClaimMs: 1850,
            endFromSendMs: 2400,
            endFromClaimMs: 2350,
            overheadMs: 200,
          },
          {
            startFromSendMs: 2700,
            startFromClaimMs: 2650,
            endFromSendMs: 3200,
            endFromClaimMs: 3150,
            overheadMs: 300,
          },
        ],
        memory: { peakBytes: 300 * MiB },
        usage: {
          inputTokens: 10_000,
          outputTokens: 100,
          cacheReadTokens: 8_000,
          cacheWriteTokens: 0,
          cacheReadRatio: 0.8,
        },
      }),
      entry({
        dispatchId: 'h-w-3',
        engine: 'hermes',
        pod: 'warm',
        fromSend: { claim: 50, ready: 150, firstModelRequest: 950, firstVisibleText: 4000, final: 4500 },
        fromClaim: { claim: 0, ready: 100, firstModelRequest: 900, firstVisibleText: 3950, final: 4450 },
        modelCalls: [
          {
            startFromSendMs: 950,
            startFromClaimMs: 900,
            endFromSendMs: 2000,
            endFromClaimMs: 1950,
            overheadMs: null,
          },
        ],
        memory: { peakBytes: 400 * MiB },
        usage: {
          inputTokens: 10_000,
          outputTokens: 100,
          cacheReadTokens: 9_000,
          cacheWriteTokens: 0,
          cacheReadRatio: 0.9,
        },
      }),
      // Hermes opened (1 turn)
      entry({
        dispatchId: 'h-o-1',
        engine: 'hermes',
        pod: 'opened',
        fromSend: { claim: 50, ready: 2200, firstModelRequest: 3100, firstVisibleText: 6000, final: 6500 },
        fromClaim: { claim: 0, ready: 2150, firstModelRequest: 3050, firstVisibleText: 5950, final: 6450 },
        modelCalls: [
          {
            startFromSendMs: 3100,
            startFromClaimMs: 3050,
            endFromSendMs: 5500,
            endFromClaimMs: 5450,
            overheadMs: null,
          },
        ],
        memory: { peakBytes: 350 * MiB },
        usage: {
          inputTokens: 10_000,
          outputTokens: 100,
          cacheReadTokens: 8_000,
          cacheWriteTokens: 0,
          cacheReadRatio: null, // fallback to cacheReadTokens / inputTokens
        },
      }),
      // Digger warm (1 turn)
      entry({
        dispatchId: 'd-w-1',
        engine: 'digger',
        pod: 'warm',
        fromSend: { claim: 40, ready: 50, firstModelRequest: 140, firstVisibleText: 1200, final: 1500 },
        fromClaim: { claim: 0, ready: 10, firstModelRequest: 100, firstVisibleText: 1160, final: 1460 },
        modelCalls: [
          {
            startFromSendMs: 140,
            startFromClaimMs: 100,
            endFromSendMs: 800,
            endFromClaimMs: 760,
            overheadMs: null,
          },
          {
            startFromSendMs: 920,
            startFromClaimMs: 880,
            endFromSendMs: 1300,
            endFromClaimMs: 1260,
            overheadMs: 15,
          },
        ],
        memory: { peakBytes: 120 * MiB },
        usage: {
          inputTokens: 10_000,
          outputTokens: 100,
          cacheReadTokens: 8_500,
          cacheWriteTokens: 0,
          cacheReadRatio: 0.85,
        },
      }),
      // Excluded: waited behind another turn
      entry({
        dispatchId: 'd-waited',
        engine: 'digger',
        pod: 'warm',
        waited: true,
        fromSend: { claim: 40, ready: 8000, firstModelRequest: 8100, firstVisibleText: 9500, final: 9800 },
        fromClaim: { claim: 0, ready: 7960, firstModelRequest: 8060, firstVisibleText: 9460, final: 9760 },
      }),
      // Excluded: non-done turn
      entry({
        dispatchId: 'h-failed',
        engine: 'hermes',
        pod: 'warm',
        outcome: 'failed',
      }),
      // Excluded: non-pod turn (outsider sandbox)
      entry({
        dispatchId: 'h-nopod',
        engine: 'hermes',
        pod: 'none',
      }),
    ];

    const report = summarizeTimings(records);
    expect(report.totalRecords).toBe(8);
    expect(report.includedTurns).toBe(5);
    expect(report.excluded).toEqual({ waited: 1, nonDone: 1, noPod: 1, filtered: 0 });
    expect(report.groups.map((g) => `${g.engine}:${g.pod}`)).toEqual([
      'hermes:warm',
      'hermes:opened',
      'digger:warm',
    ]);

    const [hermesWarm, hermesOpened, diggerWarm] = report.groups;
    expect(hermesWarm?.turns).toBe(3);
    expect(hermesWarm?.sendToFirstVisibleTextMs).toEqual({ count: 3, p50: 3000, p90: 3800 });
    expect(hermesWarm?.overheadBeforeFirstRequestMs).toEqual({ count: 3, p50: 700, p90: 860 });
    expect(hermesWarm?.overheadPerFurtherModelCallMs).toEqual({ count: 3, p50: 200, p90: 280 });
    expect(hermesWarm?.peakPodMemoryBytes).toEqual({
      count: 3,
      p50: 300 * MiB,
      p90: 380 * MiB,
    });
    expect(hermesWarm?.cacheReadShare).toEqual({ count: 3, p50: 0.8, p90: 0.88 });

    expect(hermesOpened?.overheadPerFurtherModelCallMs).toEqual({ count: 0, p50: null, p90: null });
    expect(hermesOpened?.cacheReadShare).toEqual({ count: 1, p50: 0.8, p90: 0.8 });

    expect(diggerWarm?.turns).toBe(1);
    expect(diggerWarm?.sendToFirstVisibleTextMs).toEqual({ count: 1, p50: 1200, p90: 1200 });
    expect(diggerWarm?.overheadBeforeFirstRequestMs).toEqual({ count: 1, p50: 100, p90: 100 });
    expect(diggerWarm?.overheadPerFurtherModelCallMs).toEqual({ count: 1, p50: 15, p90: 15 });
    expect(diggerWarm?.peakPodMemoryBytes).toEqual({ count: 1, p50: 120 * MiB, p90: 120 * MiB });

    const table = formatTimingTable(report);
    expect(table).toContain('5 turns included; excluded: 1 waited, 1 non-done, 1 no-pod');
    expect(table).toContain('hermes');
    expect(table).toContain('digger');
    expect(table).toContain('3.00 s / 3.80 s');
    expect(table).toContain('300 MiB / 380 MiB');
    expect(table).toContain('80% / 88%');
  });

  it('applies provider, route, and engine filters cleanly', () => {
    const records = [
      entry({ dispatchId: 'd-1', engine: 'hermes', route: 'subscription' }),
      entry({ dispatchId: 'd-2', engine: 'hermes', route: 'gateway' }),
      entry({ dispatchId: 'd-3', engine: 'digger', route: 'gateway' }),
    ];
    const report = summarizeTimings(records, { route: 'gateway', engine: 'digger' });
    expect(report.includedTurns).toBe(1);
    expect(report.excluded.filtered).toBe(2);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]?.engine).toBe('digger');
  });

  it('separates spare vs fresh Claude calls in Digger timing logs while keeping Hermes logs valid', () => {
    const records = [
      entry({
        dispatchId: 'h-1',
        engine: 'hermes',
        pod: 'warm',
        fromSend: { claim: 50, ready: 150, firstModelRequest: 550, firstVisibleText: 2000, final: 2400 },
      }),
      entry({
        dispatchId: 'd-fresh',
        engine: 'digger',
        pod: 'warm',
        fromSend: { claim: 40, ready: 60, firstModelRequest: 440, firstVisibleText: 1230, final: 1500 },
        modelCalls: [
          {
            startFromSendMs: 440,
            startFromClaimMs: 400,
            endFromSendMs: 1230,
            endFromClaimMs: 1190,
            overheadMs: null,
            usedSpare: false,
          },
          {
            startFromSendMs: 1260,
            startFromClaimMs: 1220,
            endFromSendMs: 1480,
            endFromClaimMs: 1440,
            overheadMs: 30,
            usedSpare: true,
          },
        ],
      }),
      entry({
        dispatchId: 'd-spare',
        engine: 'digger',
        pod: 'warm',
        fromSend: { claim: 40, ready: 60, firstModelRequest: 100, firstVisibleText: 900, final: 1100 },
        modelCalls: [
          {
            startFromSendMs: 100,
            startFromClaimMs: 60,
            endFromSendMs: 900,
            endFromClaimMs: 860,
            overheadMs: null,
            usedSpare: true,
          },
        ],
      }),
    ];

    const report = summarizeTimings(records);
    const hermes = report.groups.find((g) => g.engine === 'hermes');
    const digger = report.groups.find((g) => g.engine === 'digger');
    expect(hermes?.spareCalls).toBeUndefined();
    expect(digger?.spareCalls).toEqual({
      used: 2,
      fresh: 1,
      sendToFirstVisibleTextSpareMs: { count: 1, p50: 900, p90: 900 },
      sendToFirstVisibleTextFreshMs: { count: 1, p50: 1230, p90: 1230 },
    });
    const table = formatTimingTable(report);
    expect(table).toContain('Spare calls');
    expect(table).toContain('2/3 (67%)');
  });
});

describe('timing-report CLI', () => {
  it('parses CLI flags and rejects invalid values', () => {
    expect(parseCliArgs(['--json', '--engine', 'digger', 'a.log'])).toEqual({
      files: ['a.log'],
      format: 'json',
      options: { engine: 'digger' },
      help: false,
    });
    expect(() => parseCliArgs(['--format', 'csv'])).toThrow(/table, json, or both/);
    expect(() => parseCliArgs(['--bogus'])).toThrow(/unknown option/);
  });

  it('reads from stdin (--json) and from a log file (readable table)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'timing-report-'));
    tempDirs.push(dir);
    const logPath = join(dir, 'runner.log');
    const lines = [
      `Nov 30 14:22:10 box whombat-runner[42]: [runner] turn.timing ${JSON.stringify(
        entry({ dispatchId: 'd-warm', engine: 'hermes', pod: 'warm' }),
      )}`,
      `Nov 30 14:23:10 box whombat-runner[42]: [runner] turn.timing ${JSON.stringify(
        entry({ dispatchId: 'd-waited', engine: 'hermes', pod: 'warm', waited: true }),
      )}`,
    ].join('\n');
    writeFileSync(logPath, `${lines}\n`);

    const jsonOut = execFileSync(process.execPath, [SCRIPT_PATH, '--json'], {
      input: `${lines}\n`,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(jsonOut);
    expect(parsed.includedTurns).toBe(1);
    expect(parsed.excluded.waited).toBe(1);
    expect(parsed.groups[0]).toMatchObject({
      engine: 'hermes',
      pod: 'warm',
      turns: 1,
      sendToFirstVisibleTextMs: { count: 1, p50: 2000, p90: 2000 },
      overheadBeforeFirstRequestMs: { count: 1, p50: 600, p90: 600 },
      overheadPerFurtherModelCallMs: { count: 1, p50: 150, p90: 150 },
      peakPodMemoryBytes: { count: 1, p50: 300 * MiB, p90: 300 * MiB },
    });

    const tableOut = execFileSync(process.execPath, [SCRIPT_PATH, logPath], {
      encoding: 'utf8',
    });
    expect(tableOut).toContain('1 turn included; excluded: 1 waited');
    expect(tableOut).toContain('hermes');
    expect(tableOut).toContain('2.00 s / 2.00 s');
    expect(tableOut).toContain('300 MiB / 300 MiB');
  });
});
