import {
  LedgerOriginal,
  type LedgerSummary,
  type Migration,
  MigrationLedgerInput,
  type MigrationLedgerOutput,
  MigrationStatus,
  TAKE_OVER_LIST_MAX,
} from '@whombat/home-api/v2';
import {
  LEDGER_REFS,
  LEDGER_ROWS,
  LEDGER_SUMMARY,
  LEDGER_SUMMARY_UNFROZEN,
  MOVE_IN_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createDemoLedger } from '../homeBox/fakeLedger';
import type { HomeAppApi } from './api';
import {
  migrationDependencies,
  migrationOriginalCheck,
  migrationReadiness,
  migrationReadinessWords,
  migrationTaskCheck,
} from './migrationReadiness';
import { readMigrationDependencies, readMigrationInventory } from './migrationReadinessReact';

const en = migrationReadinessWords('en');
const nl = migrationReadinessWords('nl');
const one = (input: unknown) => MigrationLedgerInput.parse(input);
const withCall = (call: (name: string, request: Record<string, unknown>) => unknown): HomeAppApi => ({
  call: (async (name: string, request: Record<string, unknown>) => call(name, request)) as HomeAppApi['call'],
});

function ledger() {
  const box = createDemoLedger(() => LEDGER_SUMMARY.checked, LEDGER_SUMMARY.homeAssistant.read, 'Mara');
  const read = <K extends 'summary' | 'originals' | 'groups' | 'tasks'>(action: K) =>
    box.answer(
      one(action === 'summary' ? { action } : { action, limit: 1 }),
      'home_network',
      'Mara',
    ) as Extract<MigrationLedgerOutput, { status: K }>;
  const first = { originals: read('originals'), groups: read('groups'), tasks: read('tasks') };
  const calls: string[] = [];
  const api = withCall((name, request) => {
    expect(name).toBe('migration.ledger');
    expect(request.after).toBeTruthy();
    calls.push(String(request.action));
    return box.answer(one({ ...request, limit: 1 }), 'home_network', 'Mara');
  });
  return { api, calls, first, summary: read('summary').summary };
}

describe('what a household still needs from Home Assistant', () => {
  it('uses the frozen target even when the current inventory, earlier score and task list differ', () => {
    const s: LedgerSummary = { ...LEDGER_SUMMARY, originals: LEDGER_SUMMARY_UNFROZEN.originals };
    const plan = migrationReadiness(s, null);
    expect(plan.goal).toBe(en.need(36, { count: '36' }));
    expect(plan.tasks).toContain('2');
    expect(plan.reliance).toBeNull();
    expect(plan.priorities).toEqual([]);
    expect(migrationReadiness(LEDGER_SUMMARY_UNFROZEN, null).goal).toBe(en.noBaseline);
    const essentials = { total: 0, passed: 0, failed: 0, stale: 0, untested: 0 };
    const chosen = migrationReadiness(
      { ...s, essentials, score: { ...LEDGER_SUMMARY.score, essentials } },
      null,
      {
        locale: 'nl-NL',
      },
    );
    expect(chosen.tasks).toBe(nl.choose);
  });

  it('follows short pages in all three lists and prioritises whole originals over steps and matches', async () => {
    const { api, summary, first, calls } = ledger();
    const data = await readMigrationInventory(api, summary, first);
    expect(new Set(calls)).toEqual(new Set(['originals', 'groups', 'tasks']));
    expect(data.originals).toHaveLength(6);
    const plan = migrationReadiness(summary, data);
    expect(plan.priorities[0]?.key).toBe(LEDGER_REFS.frontGroup);
    expect(plan.priorities[0]?.rows.map((r) => r.ref)).toEqual([
      LEDGER_REFS.doorAlert,
      LEDGER_REFS.porchLight,
    ]);
    expect(plan.priorities.flatMap((p) => p.rows.map((r) => r.ref))).not.toContain(LEDGER_REFS.hallLights);
    expect(plan.nextTask).toContain(en.task.stale);
    expect(plan.nextTask).toContain(en.byKind.protection);
    expect(plan.reliance).toContain('4');
    expect(plan.reliance).toContain('1');
    const passed = data.tasks.find((t) => t.result === 'passed');
    if (!passed) throw new Error('expected a passed task');
    expect(migrationTaskCheck(passed)).toBeNull();
  });

  it('uses shared part references, counts an original only once even when split, and labels truncated reasons', () => {
    const shared = { reason: 'script', at: LEDGER_REFS.showerScript, count: 60 };
    const originals = [LEDGER_ROWS.compatibility, LEDGER_ROWS.waitingForTrial, LEDGER_ROWS.messages].map(
      (r, i) =>
        LedgerOriginal.parse({
          ...r,
          group: null,
          rules: 5,
          effects: [],
          reasons: [shared, shared],
          reasonsMore: i,
        }),
    );
    const plan = migrationReadiness(LEDGER_SUMMARY, { originals, tasks: [], groups: [] }, { locale: 'nl' });
    expect(plan.priorities).toHaveLength(1);
    expect(plan.priorities[0]?.key).toBe(LEDGER_REFS.showerScript);
    expect(plan.priorities[0]?.rows).toHaveLength(3);
    expect(plan.priorities[0]?.check).toBe(nl.checks.logic);
    expect(plan.limited).toBe(true);
  });

  it('explains each reason separately when a shared script has different problems', () => {
    const originals = [LEDGER_ROWS.compatibility, LEDGER_ROWS.waitingForTrial].map((r, i) =>
      LedgerOriginal.parse({
        ...r,
        group: null,
        effects: [],
        reasons: [{ reason: i ? 'trial_failed' : 'script', at: LEDGER_REFS.showerScript, count: 1 }],
      }),
    );
    const plan = migrationReadiness(LEDGER_SUMMARY, { originals, tasks: [], groups: [] });
    expect(plan.priorities).toMatchObject([{ title: en.mixed, check: en.trace }]);
    expect(originals.map((r) => migrationOriginalCheck(r))).toEqual([en.checks.logic, en.checks.trial]);
    const waiting = LedgerOriginal.parse({
      ...LEDGER_ROWS.waitingForTrial,
      reasons: [...LEDGER_ROWS.waitingForTrial.reasons].reverse(),
    });
    expect(migrationOriginalCheck(waiting)).toBe(en.checks.trial);
    expect(migrationOriginalCheck(LedgerOriginal.parse(LEDGER_ROWS.independent))).toBeNull();
  });

  it('keeps verified and compatibility work in the queue even when the fixed target was met', () => {
    const row = LedgerOriginal.parse({
      ...LEDGER_ROWS.compatibility,
      stage: 'verified',
      trials: LEDGER_ROWS.independent.trials,
    });
    const essentials = { total: 1, passed: 1, failed: 0, untested: 0, stale: 0 };
    const originals = {
      ...LEDGER_SUMMARY.originals,
      total: 20,
      stages: { identified: 0, drafted: 0, accepted: 0, verified: 1, independent: 19 },
      changed: 0,
      compatibility: 1,
      incomplete: 0,
    };
    const score = { ...LEDGER_SUMMARY.score, originals, essentials, met: true, needed: 19 };
    const plan = migrationReadiness(
      { ...LEDGER_SUMMARY, essentials, score },
      { originals: [row], groups: [], tasks: [] },
    );
    expect(plan.goal).toBeNull();
    expect(plan.tasks).toBeNull();
    expect(plan.priorities.find((p) => p.key === 'compatibility')?.rows).toEqual([row]);
    expect(plan.reliance).toContain('1');
  });

  it('rejects a page set that drops an essential task or disagrees about a group', async () => {
    const { first, summary, api } = ledger();
    const partial = { ...first, tasks: { ...first.tasks, next: null } };
    await expect(readMigrationInventory(api, summary, partial)).rejects.toThrow();
    const groups = first.groups.groups.map((g) => ({ ...g, originals: g.originals + 1 }));
    await expect(
      readMigrationInventory(api, summary, {
        ...first,
        groups: { ...first.groups, groups },
      }),
    ).rejects.toThrow();
  });

  it('refuses missing pages, repeated references, a refusal, a repeated cursor and a revision change', async () => {
    const { first, summary, api } = ledger();
    await expect(
      readMigrationInventory(api, summary, { ...first, originals: { ...first.originals, next: null } }),
    ).rejects.toThrow();
    for (const answer of [
      { ...first.originals, next: null },
      { status: 'refused', why: 'stale', revision: summary.revision + 1 },
      { ...first.originals, rows: [LEDGER_ROWS.compatibility] },
      { ...first.originals, revision: summary.revision + 1, next: null },
    ])
      await expect(
        readMigrationInventory(
          withCall(() => answer),
          summary,
          first,
        ),
      ).rejects.toThrow();
  });
});

function statusPage(n: number): MigrationStatus {
  const status = MigrationStatus.parse(MOVE_IN_EXAMPLES.status.output);
  const last = n === 21;
  const row = status.rows[last ? 2 : 4];
  if (!row) throw new Error('missing status example');
  return {
    ...status,
    totals: {
      ...status.totals,
      things: 21,
      byState: { native: 20, connected: 1, read_only: 0, attention: 0 },
      withoutHomeAssistant: { keepsWorking: 20, partly: 1, stops: 0 },
    },
    rows: [
      {
        ...row,
        key: `mk_aaaaaaaaaaaaaaa${String.fromCharCode(96 + n)}`,
        withoutHomeAssistant: last ? 'partly' : 'keeps_working',
      },
    ],
    next: last ? null : String(n + 1),
  };
}
describe('migration status', () => {
  it('names a partial dependency beyond page twenty and keeps unknown import data out of the advice', async () => {
    const data = await readMigrationDependencies(
      withCall((name, input) => {
        expect(name).toBe('migration.status');
        return statusPage(Number(input.after ?? 1));
      }),
    );
    const move = { takeOver: null };
    const guide = migrationDependencies(move, data);
    expect(guide.items).toHaveLength(1);
    expect(guide.items[0]?.name).toContain('Bedside lamp');
    expect(guide.items[0]?.line).toContain(en.partly);
    expect(guide.items[0]?.connector).toBe(true);
    expect(guide.staysNote).toBe(en.staysUnknown);
    const missing = migrationDependencies(move, {
      ...data,
      readiness: { ready: false, blockers: [{ blocker: 'not_brought_in', count: 1 }] },
    });
    expect(missing.items).toHaveLength(0);
    expect(missing.lines).toEqual([en.missing]);
    const capped = { takeOver: { rooms: { stay: Array(TAKE_OVER_LIST_MAX).fill({}) } } } as Migration;
    expect(migrationDependencies(capped, null).staysNote).toBe(en.capped);
  });
  it('qualifies a clear device check when the import, configuration or retained list is missing', async () => {
    const status = statusPage(1);
    const data = await readMigrationDependencies(
      withCall(() => ({
        ...status,
        totals: {
          things: 1,
          byState: { native: 1, connected: 0, read_only: 0, attention: 0 },
          withoutHomeAssistant: { keepsWorking: 1, partly: 0, stops: 0 },
          routines: { total: 0, home: 0, homeAssistant: 0, stay: 0, toCheck: 0 },
          review: { guesses: 0, suggestions: 0 },
        },
        next: null,
        readiness: { ready: true, blockers: [] },
      })),
    );
    const none = { takeOver: { rooms: { stay: [] } } } as unknown as Migration;
    expect(migrationDependencies(none, data).lines).toContain(en.noBlockers);
    expect(migrationDependencies({ takeOver: null }, data).lines).not.toContain(en.noBlockers);
    const limited = migrationDependencies(none, {
      ...data,
      broughtIn: { at: status.checked, live: false, files: false },
    });
    expect(limited.lines).toContain(en.noLive);
    expect(limited.lines).toContain(en.noFiles);
    expect(limited.lines).not.toContain(en.noBlockers);
  });

  it('does not present a partial, duplicate or changed device list as the complete home', async () => {
    await expect(
      readMigrationDependencies(withCall(() => ({ ...statusPage(1), next: null }))),
    ).rejects.toThrow();
    await expect(readMigrationDependencies(withCall(() => statusPage(1)))).rejects.toThrow();
    await expect(
      readMigrationDependencies(
        withCall((_, input) => (input.after ? { ...statusPage(2), broughtIn: null } : statusPage(1))),
      ),
    ).rejects.toThrow();
  });
});
