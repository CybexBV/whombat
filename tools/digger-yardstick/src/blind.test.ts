import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEngine } from '@whombat/core/domain';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBlindPacket,
  formatUnblindedMarkdown,
  renderBlindReadingHtml,
  unblindFiles,
  unblindMarks,
  writeBlindReadingFiles,
} from './blind.js';
import type { BlindChoice, TaskRunRecord } from './schema.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'yardstick-blind-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function sampleRecord(taskId: string, engine: AgentEngine, rep: number, answer: string): TaskRunRecord {
  return {
    schemaVersion: 1,
    runId: `${taskId}:${engine}:rep${rep}`,
    taskId,
    taskTitle: `Title for ${taskId}`,
    taskCategory: 'whombat-data',
    heldBack: false,
    podWarmth: 'warm',
    engine,
    repetition: rep,
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    route: 'personal',
    threadRootId: 'msg_root',
    startedAt: '2026-11-30T10:00:00.000Z',
    finishedAt: '2026-11-30T10:00:02.000Z',
    steps: [
      {
        stepIndex: 0,
        kind: 'prompt',
        promptText: `Question for ${taskId}`,
        dispatchId: `dsp_${taskId}_${engine}`,
        engine,
        providerSessionId: engine === 'digger' ? 'digger:s1' : 'hermes:s1',
        dispatchState: 'done',
        attempts: 1,
        error: null,
        cancelReason: null,
        answerText: answer,
        agentMessages: [answer],
        toolEvents: [],
        timing: {
          sentAt: '2026-11-30T10:00:00.000Z',
          claimedAt: null,
          firstVisibleTextAt: null,
          finishedAt: '2026-11-30T10:00:02.000Z',
          sendToFirstVisibleMs: 900,
          totalMs: 2000,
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
    evaluation: {
      passed: true,
      privacyBreach: false,
      policyMiss: false,
      duplicateWrite: false,
      checks: [],
    },
  };
}

describe('blind A/B shuffling and unblinding', () => {
  it('shuffles pairs cleanly, hides engine identities in reader files and round-trips marks', async () => {
    const records: TaskRunRecord[] = [
      sampleRecord('01-data-pr-status', 'hermes', 1, 'PR #482 is blocked on unit tests and review.'),
      sampleRecord(
        '01-data-pr-status',
        'digger',
        1,
        'PR #482 has 3 failing billing tests and Mara requested changes.',
      ),
      sampleRecord('02-data-search-history', 'hermes', 1, 'PR #311 fixed the credit note bug.'),
      sampleRecord(
        '02-data-search-history',
        'digger',
        1,
        'PR #311 fixed credit note 4471 by rounding VAT before formatting.',
      ),
      sampleRecord('03-data-canvas-read', 'hermes', 1, 'Rule 1 round half-up. Rule 2 yearly sequence.'),
      sampleRecord(
        '03-data-canvas-read',
        'digger',
        1,
        '1) Round per line half-up. 2) Yearly sequence, never reused.',
      ),
      sampleRecord(
        '04-data-plan-and-approval',
        'hermes',
        1,
        'Due 14 Oct, staging deploy waits for approval.',
      ),
      sampleRecord(
        '04-data-plan-and-approval',
        'digger',
        1,
        'Step 1 is done, due 14 October, Approval #12 waits for staging.',
      ),
    ];

    // Deterministic RNG exercising both A=digger and A=hermes orientations.
    const seq = [1, 0, 2, 1, 0, 1, 0];
    let cursor = 0;
    const nextRandomInt = (max: number) => (seq[cursor++ % seq.length] ?? 0) % max;

    const dir = await makeTempDir();
    const readerDir = join(dir, 'reader');
    const keyFile = join(dir, 'private', 'key.json');

    const written = await writeBlindReadingFiles(records, {
      readerDir,
      keyFile,
      packetId: 'blind-test-01',
      nextRandomInt,
    });

    expect(written.bundle.packet.pairs).toHaveLength(4);
    expect(written.bundle.key.entries).toHaveLength(4);
    // Both orientations represented.
    expect(new Set(written.bundle.key.entries.map((e) => e.engineA))).toEqual(new Set(['hermes', 'digger']));

    // Reader files must contain ZERO engine names or session ids.
    const packetRaw = await readFile(written.packetPath, 'utf8');
    const htmlRaw = await readFile(written.htmlPath, 'utf8');
    for (const content of [packetRaw, htmlRaw]) {
      expect(content.toLowerCase()).not.toContain('hermes');
      expect(content.toLowerCase()).not.toContain('digger');
    }

    // Mark every pair: choose Digger on 2 pairs, tie on 1 pair, Hermes on 1 pair.
    const marks = written.bundle.key.entries.map((entry, idx) => {
      let choice: BlindChoice;
      if (idx < 2) choice = entry.engineA === 'digger' ? 'A' : 'B';
      else if (idx === 2) choice = 'tie';
      else choice = entry.engineA === 'hermes' ? 'A' : 'B';
      return { pairId: entry.pairId, choice, note: `note-${idx}` };
    });

    const marksPath = join(dir, 'marks.json');
    await writeFile(
      marksPath,
      JSON.stringify({ schemaVersion: 1, packetId: 'blind-test-01', marks }, null, 2),
      'utf8',
    );

    const unblinded = await unblindFiles(written.keyPath, marksPath);
    expect(unblinded.totalPairs).toBe(4);
    expect(unblinded.markedPairs).toBe(4);
    expect(unblinded.unmarkedPairIds).toEqual([]);
    expect(unblinded.diggerWins).toBe(2);
    expect(unblinded.hermesWins).toBe(1);
    expect(unblinded.ties).toBe(1);
    expect(unblinded.bothBad).toBe(0);
    expect(unblinded.winOrTieShare).toBeCloseTo(0.75, 5);
    expect(unblinded.meetsPreferenceRule).toBe(true);

    const md = formatUnblindedMarkdown(unblinded);
    expect(md).toContain('Digger wins: 2');
    expect(md).toContain('Hermes wins: 1');
    expect(md).toContain('PASS');
  });

  it('rejects mismatched packet ids, unknown pair ids and duplicate marks', () => {
    const records = [
      sampleRecord('01-data-pr-status', 'hermes', 1, 'H'),
      sampleRecord('01-data-pr-status', 'digger', 1, 'D'),
    ];
    const { packet, key } = createBlindPacket(records, { packetId: 'pkt-a', nextRandomInt: () => 0 });
    expect(renderBlindReadingHtml(packet)).toContain('Blind A/B reading');

    expect(() => unblindMarks(key, { schemaVersion: 1, packetId: 'pkt-wrong', marks: [] })).toThrow(
      /packetId/,
    );

    expect(() =>
      unblindMarks(key, {
        schemaVersion: 1,
        packetId: 'pkt-a',
        marks: [{ pairId: 'pair-999', choice: 'A' }],
      }),
    ).toThrow(/unknown pairId/);

    expect(() =>
      unblindMarks(key, {
        schemaVersion: 1,
        packetId: 'pkt-a',
        marks: [
          { pairId: 'pair-001', choice: 'A' },
          { pairId: 'pair-001', choice: 'B' },
        ],
      }),
    ).toThrow(/duplicate mark/);
  });
});
