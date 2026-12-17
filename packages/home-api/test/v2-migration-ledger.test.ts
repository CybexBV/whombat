import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  LEDGER_EXAMPLES,
  LEDGER_REFS,
  LEDGER_ROWS,
  LEDGER_SUMMARY,
  LEDGER_SUMMARY_UNFROZEN,
  MIGRATION_LEDGER_REFUSED,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CLEAR_IMPORT_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_MIGRATION_LEDGER_MINOR,
  type HomeCallName,
  homeAnswerOutput,
  homeJsonBytes,
  LEDGER_DETAIL_BINDINGS_MAX,
  LEDGER_DETAIL_PARTS_MAX,
  LEDGER_DETAIL_RULES_MAX,
  LEDGER_DETAIL_TASKS_MAX,
  LEDGER_EFFECTS,
  LEDGER_NEXT,
  LEDGER_NEXT_ACTIONS,
  LEDGER_OWNER_TASKS_MAX,
  LEDGER_REASONS,
  LEDGER_REFUSALS,
  LEDGER_ROW_EFFECTS_MAX,
  LEDGER_ROW_NEXT_MAX,
  LEDGER_ROW_REASONS_MAX,
  LEDGER_TASK_KINDS,
  LEDGER_TASK_ORIGINALS_MAX,
  type LedgerOriginal,
  LedgerOriginal as LedgerOriginalSchema,
  LedgerSummary,
  LedgerTask,
  type LedgerTaskAdd,
  ledgerIndependentNeeded,
  ledgerNextFor,
  ledgerTargetMet,
  ledgerTaskAddCheck,
  MIGRATION_LEDGER_CHOICES_MAX,
  MIGRATION_LEDGER_FRESH_SECONDS,
  MIGRATION_LEDGER_PAGE_MAX,
  MIGRATION_LEDGER_PAGE_MIN,
  MigrationLedgerInput,
  MigrationLedgerOutput,
  migrationLedgerNeed,
  migrationLedgerRouteAllowed,
  migrationLedgerView,
  readCall,
} from '../src/v2/index.js';

const CALL = 'migration.ledger';
const NOW = Date.parse('2026-12-17T09:30:30+01:00');
const before = HOME_MIGRATION_LEDGER_MINOR - 1;
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const owner = { role: 'owner', route: 'home_network' } as const;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** A made-up reference of the Home box's own kind, distinct for each `i` below 1024. */
const ref = (prefix: string, i: number) => `${prefix}_${'a'.repeat(14)}${BASE32[i >> 5]}${BASE32[i & 31]}`;
const reads = ['summary', 'originals', 'original', 'groups', 'tasks'] as const;
const changes = [
  LEDGER_EXAMPLES.essentialSet.input,
  LEDGER_EXAMPLES.changesAccept.input,
  LEDGER_EXAMPLES.taskAdd.input,
];
const readInputs = [
  LEDGER_EXAMPLES.summary.input,
  LEDGER_EXAMPLES.originals.input,
  LEDGER_EXAMPLES.changedOnly.input,
  LEDGER_EXAMPLES.original.input,
  LEDGER_EXAMPLES.groups.input,
  LEDGER_EXAMPLES.tasks.input,
];
const parses = (output: unknown) => MigrationLedgerOutput.safeParse(output).success;
const page = (rows: readonly unknown[]) => ({ status: 'originals', revision: 7, rows, next: null });
const row = (changed: Partial<Record<keyof LedgerOriginal, unknown>>) => ({
  ...LEDGER_ROWS.independent,
  ...changed,
});

describe('Home API 2.24: the migration ledger', () => {
  it('is 2.24, after clearing an import, and its one new call is the ledger', () => {
    expect(HOME_MIGRATION_LEDGER_MINOR).toBe(HOME_CLEAR_IMPORT_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_MIGRATION_LEDGER_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_MIGRATION_LEDGER_MINOR)).toEqual([
      CALL,
    ]);
    expect(CALL_EXAMPLES[CALL]).toBe(LEDGER_EXAMPLES.summary);
  });

  it('is unknown to an older app or an older Home box, which keep migration.status', () => {
    for (const input of [...readInputs, ...changes]) {
      expect(readCall('home_box', CALL, input, before, HOME_MIGRATION_LEDGER_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, HOME_MIGRATION_LEDGER_MINOR, before).ok).toBe(false);
      expect(
        readCall('whombat', CALL, input, HOME_MIGRATION_LEDGER_MINOR, HOME_MIGRATION_LEDGER_MINOR).ok,
      ).toBe(false);
      expect(
        readCall('home_box', CALL, input, HOME_MIGRATION_LEDGER_MINOR, HOME_MIGRATION_LEDGER_MINOR).ok,
      ).toBe(true);
    }
    expect(readCall('home_box', 'migration.status', {}, before, before).ok).toBe(true);
    expect(
      migrationLedgerView(before, LEDGER_EXAMPLES.summary.output, NOW, { ...owner, connected: true }),
    ).toEqual({
      view: 'older',
    });
    // The ledger changes no older call's answer.
    const status = homeAnswerOutput('migration.status', CALL_EXAMPLES['migration.status'].output);
    expect(answerForMinor('migration.status', status, HOME_MIGRATION_LEDGER_MINOR)).toEqual(
      answerForMinor('migration.status', status, before),
    );
  });

  it('lets owners and admins read, keeps every change the owner’s, and never answers a screen or an assistant', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'admin', screens: false, agents: false });
    expect(spec.changes).toBe('home_records');
    for (const input of readInputs) {
      expect(migrationLedgerNeed(input)).toBe('admin');
      expect(askerRefusal(CALL, person('admin'), input)).toBeNull();
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      expect(askerRefusal(CALL, person('member'), input)).toEqual({ code: 'not_allowed', need: 'admin' });
    }
    for (const input of changes) {
      expect(migrationLedgerNeed(input)).toBe('owner');
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(CALL, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
    }
    // An input that doesn't read fails safe to the owner.
    for (const input of [undefined, {}, { action: 'promote' }, { action: 'essential.set' }])
      expect(migrationLedgerNeed(input)).toBe('owner');
    for (const input of [...readInputs, ...changes]) {
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toMatchObject({
        code: 'not_allowed',
      });
    }
  });

  it('takes the owner’s changes only on the home network or the box’s own Link; reads come by any route', () => {
    for (const input of readInputs)
      for (const route of ['home_network', 'own_link', 'whombat'] as const)
        expect(migrationLedgerRouteAllowed(route, input)).toBe(true);
    // A change, or an input that doesn't read, only on the household's own routes.
    for (const input of [...changes, { action: 'promote' }, undefined]) {
      expect(migrationLedgerRouteAllowed('home_network', input)).toBe(true);
      expect(migrationLedgerRouteAllowed('own_link', input)).toBe(true);
      expect(migrationLedgerRouteAllowed('whombat', input)).toBe(false);
    }
    expect(parses({ status: 'refused', why: 'route', revision: 7 })).toBe(true);
  });

  it('reads every example, and every answer fits its schema', () => {
    for (const [name, example] of Object.entries(LEDGER_EXAMPLES)) {
      const read = readCall(
        'home_box',
        CALL,
        example.input,
        HOME_MIGRATION_LEDGER_MINOR,
        HOME_MIGRATION_LEDGER_MINOR,
      );
      expect(read.ok, name).toBe(true);
      expect(() => homeAnswerOutput(CALL, example.output), name).not.toThrow();
    }
    for (const action of reads)
      expect(Object.values(LEDGER_EXAMPLES).some((e) => e.input.action === action)).toBe(true);
    for (const row of Object.values(LEDGER_ROWS))
      expect(LedgerOriginalSchema.safeParse(row).success).toBe(true);
    for (const summary of [LEDGER_SUMMARY, LEDGER_SUMMARY_UNFROZEN])
      expect(LedgerSummary.safeParse(summary).success).toBe(true);
  });

  it('refuses inputs that name Home Assistant’s ids, skip the revision, repeat a choice or set a stage', () => {
    for (const { input, why } of MIGRATION_LEDGER_REFUSED) {
      const read = readCall(
        'home_box',
        CALL,
        input,
        HOME_MIGRATION_LEDGER_MINOR,
        HOME_MIGRATION_LEDGER_MINOR,
      );
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
    const choose = LEDGER_EXAMPLES.essentialSet.input;
    const many = Array.from({ length: MIGRATION_LEDGER_CHOICES_MAX + 1 }, (_, i) => ({
      task: ref('lt', i),
      essential: true,
    }));
    expect(MigrationLedgerInput.safeParse({ ...choose, tasks: many }).success).toBe(false);
    expect(MigrationLedgerInput.safeParse({ ...choose, tasks: many.slice(1) }).success).toBe(true);
    for (const bad of [
      { ...choose, request: undefined },
      { ...choose, revision: 0 },
      { action: 'originals', essential: false },
      { action: 'originals', changed: false },
      { action: 'originals', group: LEDGER_REFS.hallLights },
      { action: 'original', original: LEDGER_REFS.hallSwitches },
      { ...LEDGER_EXAMPLES.changesAccept.input, originals: [] },
      {
        ...LEDGER_EXAMPLES.changesAccept.input,
        originals: [
          { original: LEDGER_REFS.bathroomFan, version: 5 },
          { original: LEDGER_REFS.bathroomFan, version: 6 },
        ],
      },
    ])
      expect(MigrationLedgerInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('refuses a change made against an older revision and says the revision now, changing nothing', () => {
    const { input, output } = LEDGER_EXAMPLES.stale;
    expect(output).toEqual({ status: 'refused', why: 'stale', revision: LEDGER_SUMMARY.revision });
    expect(input.revision).toBeLessThan(output.revision);
    // A refusal carries nothing else, so nothing of a changed ledger or of another home rides along.
    expect(parses({ ...output, summary: LEDGER_SUMMARY })).toBe(false);
    expect(LEDGER_EXAMPLES.otherHome.output).toMatchObject({ status: 'refused', why: 'unknown_ref' });
    for (const example of [
      LEDGER_EXAMPLES.essentialSet,
      LEDGER_EXAMPLES.changesAccept,
      LEDGER_EXAMPLES.taskAdd,
    ]) {
      expect(example.output.request).toBe(example.input.request);
      expect(example.output.summary.revision).toBeGreaterThan(example.input.revision);
    }
  });

  it('keeps the earlier score when the owner changes the baseline, and works the score out rather than taking it', () => {
    for (const example of [
      LEDGER_EXAMPLES.essentialSet,
      LEDGER_EXAMPLES.changesAccept,
      LEDGER_EXAMPLES.taskAdd,
    ]) {
      const { score, earlier } = example.output.summary;
      expect(earlier).toEqual(LEDGER_SUMMARY.score);
      expect(score.baseline.version).toBe(LEDGER_SUMMARY.score.baseline.version + 1);
    }
    const score = LEDGER_SUMMARY.score;
    expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, score: { ...score, met: true } }).success).toBe(
      false,
    );
    expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, score: { ...score, needed: 39 } }).success).toBe(
      false,
    );
    // The earlier score belongs to an earlier baseline.
    expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, earlier: score }).success).toBe(false);
    expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, score: null }).success).toBe(false);
    // Stages count every original once: a shrunk denominator doesn't read.
    const originals = { ...score.originals, total: 30 };
    expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, originals }).success).toBe(false);
  });

  it('meets the target only at 95 % independent with every essential task passed', () => {
    expect([1, 19, 20, 42, 100, 101].map(ledgerIndependentNeeded)).toEqual([1, 19, 19, 40, 95, 96]);
    const counts = (total: number, independent: number) => ({
      total,
      stages: { identified: total - independent, drafted: 0, accepted: 0, verified: 0, independent },
      disabled: 0,
      changed: 0,
      incomplete: 0,
      compatibility: 0,
      essential: 0,
    });
    const passed = { total: 3, passed: 3, failed: 0, untested: 0, stale: 0 };
    expect(ledgerTargetMet(counts(20, 19), passed)).toBe(true);
    for (const key of ['incomplete', 'changed', 'compatibility']) {
      const originals = { ...counts(20, 19), [key]: 2 };
      const score = { ...LEDGER_SUMMARY.score, originals, essentials: passed, needed: 19, met: true };
      expect(LedgerSummary.safeParse({ ...LEDGER_SUMMARY, score }).success).toBe(false);
    }
    expect(ledgerTargetMet(counts(20, 18), passed)).toBe(false);
    expect(ledgerTargetMet(counts(20, 20), { ...passed, passed: 2, failed: 1 })).toBe(false);
    expect(ledgerTargetMet(counts(20, 20), { ...passed, passed: 2, stale: 1 })).toBe(false);
    expect(ledgerTargetMet(counts(20, 20), { total: 0, passed: 0, failed: 0, untested: 0, stale: 0 })).toBe(
      false,
    );
    expect(ledgerTargetMet(counts(0, 0), passed)).toBe(false);
    // A home that isn't frozen has no score at all.
    expect(LEDGER_SUMMARY_UNFROZEN.score).toBeNull();
  });

  it('never shows a compatibility control, a guess or an unproven original as independent', () => {
    const compat = {
      effect: 'power',
      via: 'compatibility',
      writers: 'alone',
      targets: { exact: 1, inferred: 0, unresolved: 0 },
      recipients: null,
    };
    const reason = { reason: 'compatibility', at: null, count: 1 };
    expect(parses(page([LEDGER_ROWS.independent]))).toBe(true);
    for (const bad of [
      row({ effects: [compat], reasons: [reason] }),
      row({ effects: [{ ...compat, via: 'home_assistant' }] }),
      row({ effects: [{ ...compat, via: 'home', targets: { exact: 1, inferred: 1, unresolved: 0 } }] }),
      row({ effects: [{ ...compat, via: 'home', targets: { exact: 1, inferred: 0, unresolved: 1 } }] }),
      row({ controller: 'home_assistant' }),
      row({ rules: 0 }),
      row({ effects: [] }),
      row({ enabled: { ...LEDGER_ROWS.independent.enabled, frozen: null } }),
      row({ enabled: { ...LEDGER_ROWS.independent.enabled, registryDisabled: true } }),
      row({ trials: { pinned: 1, matched: 1, differed: 0, unobserved: 0 } }),
      row({ reasons: [{ reason: 'not_verified', at: null, count: 1 }] }),
      row({ reasonsMore: 1 }),
      row({ trials: { pinned: 0, matched: 0, differed: 0, unobserved: 0 } }),
      row({ trials: { pinned: 3, matched: 2, differed: 0, unobserved: 1 } }),
      row({ source: { ...LEDGER_ROWS.independent.source, version: 4 } }),
      row({ source: { ...LEDGER_ROWS.independent.source, completeness: 'incomplete' } }),
      row({ source: { ...LEDGER_ROWS.independent.source, baseline: null } }),
      row({ stage: 'verified', trials: { pinned: 3, matched: 2, differed: 1, unobserved: 0 } }),
    ])
      expect(parses(page([bad])), JSON.stringify(bad)).toBe(false);
    // Through compatibility it can be drafted or accepted, and says so.
    const drafted = row({
      stage: 'drafted',
      controller: 'home_assistant',
      effects: [compat],
      reasons: [reason],
    });
    expect(parses(page([drafted]))).toBe(true);
    expect(parses(page([{ ...drafted, reasons: [] }]))).toBe(false);
    expect(LEDGER_ROWS.compatibility.stage).not.toBe('independent');
  });

  it('says a changed source, keeps one row per original and never lets a guess write', () => {
    const changed = LEDGER_ROWS.changedSource;
    expect(parses(page([{ ...changed, reasons: changed.reasons.slice(1) }]))).toBe(false);
    expect(parses(page([changed, changed]))).toBe(false);
    expect(parses(page([{ ...changed, essential: true }]))).toBe(false);
    const message = LEDGER_ROWS.messages.effects[0];
    expect(parses(page([{ ...LEDGER_ROWS.messages, effects: [{ ...message, recipients: null }] }]))).toBe(
      false,
    );
    const detail = LEDGER_EXAMPLES.original.output;
    expect(parses(detail)).toBe(true);
    const guess = { ...detail.bindings[0], match: 'inferred' };
    expect(parses({ ...detail, bindings: [guess] })).toBe(false);
    expect(parses({ ...detail, bindings: [{ ...guess, writable: false }] })).toBe(true);
    expect(
      parses({
        ...detail,
        original: LEDGER_ROWS.independent,
        tasks: [],
        bindings: [{ ...guess, writable: false }],
      }),
    ).toBe(false);
    // Every reason's part is named.
    expect(parses({ ...detail, parts: detail.parts.slice(1) })).toBe(false);
  });

  it('carries no Home Assistant id, message, recipient or payload, only names, Home’s ids and codes', () => {
    const all = JSON.stringify(LEDGER_EXAMPLES);
    for (const word of [
      'automation.',
      'script.',
      'scene.',
      'notify.',
      'input_boolean.',
      'service',
      'yaml:',
      'http',
    ])
      expect(all.includes(word), word).toBe(false);
    const leak = [
      { entity: 'automation.hall_lights_at_sunset' },
      { config: 'alias: Hall lights' },
      { message: 'The front door is open' },
      { recipient: 'notify.mobile_app_mara' },
    ];
    for (const extra of leak) {
      expect(parses(page([{ ...LEDGER_ROWS.messages, ...extra }]))).toBe(false);
      const effect = { ...LEDGER_ROWS.messages.effects[0], ...extra };
      expect(parses(page([{ ...LEDGER_ROWS.messages, effects: [effect] }]))).toBe(false);
      const detail = LEDGER_EXAMPLES.original.output;
      expect(parses({ ...detail, parts: [{ ...detail.parts[0], ...extra }, detail.parts[1]] })).toBe(false);
    }
    for (const ref of ['automation.hall', 'lo_HALLLIGHTSUNSETA', 'lo_halllightsunset1', 'lo_short'])
      expect(parses(page([{ ...LEDGER_ROWS.independent, ref }])), ref).toBe(false);
    const summary = LEDGER_EXAMPLES.summary.output;
    expect(
      parses({
        ...summary,
        summary: { ...LEDGER_SUMMARY, homeAssistant: { release: 'core-ssh token', read: NOW } },
      }),
    ).toBe(false);
  });

  it('offers only safe next steps, each to a role that may take it, never a control or a take-over', () => {
    for (const action of LEDGER_NEXT_ACTIONS) {
      const { call, need } = LEDGER_NEXT[action];
      if (call === null) continue;
      expect(HOME_CALL_NAMES).toContain(call);
      const spec = HOME_CALLS[call as HomeCallName];
      expect(spec.answeredBy, action).toBe('home_box');
      expect(spec.changes, action).not.toBe('devices');
      expect(['control', 'migration.control', 'migration.set', 'rules.switch']).not.toContain(call);
      expect(need === 'owner' || spec.need === need, action).toBe(true);
    }
    const all = [...LEDGER_NEXT_ACTIONS];
    expect(ledgerNextFor(all, 'member')).toEqual([]);
    const admin = ledgerNextFor(all, 'admin').map((n) => n.action);
    expect(admin).not.toContain('review_change');
    expect(admin).not.toContain('choose_essential');
    expect(admin).not.toContain('record_trial');
    const owner = ledgerNextFor(all, 'owner').map((n) => n.action);
    expect(owner).toEqual(all.filter((a) => LEDGER_NEXT[a].call !== null));
    expect(LEDGER_REASONS).toContain('compatibility');
  });

  it('shows the ledger read only offline or when old, and the owner’s choices only to the owner on a home route', () => {
    const summary = LEDGER_EXAMPLES.summary.output;
    const at = (
      role: 'owner' | 'admin' | 'member',
      route: 'home_network' | 'own_link' | 'whombat',
      connected = true,
    ) => migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, summary, NOW, { role, route, connected });
    expect(at('owner', 'home_network')).toMatchObject({ view: 'ledger', current: true, choose: true });
    expect(at('owner', 'own_link')).toMatchObject({ view: 'ledger', current: true, choose: true });
    expect(at('owner', 'whombat')).toMatchObject({ view: 'ledger', current: true, choose: false });
    expect(at('admin', 'home_network')).toMatchObject({ view: 'ledger', current: true, choose: false });
    expect(at('owner', 'home_network', false)).toMatchObject({
      view: 'ledger',
      current: false,
      choose: false,
    });
    expect(at('member', 'home_network')).toEqual({ view: 'unavailable' });
    const later = NOW + (MIGRATION_LEDGER_FRESH_SECONDS + 1) * 1000;
    expect(
      migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, summary, later, { ...owner, connected: true }),
    ).toMatchObject({ view: 'ledger', current: false, choose: false });
    const earlier = Date.parse(LEDGER_SUMMARY.checked) - 1000;
    expect(
      migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, summary, earlier, { ...owner, connected: true }),
    ).toEqual({
      view: 'unavailable',
    });
    for (const data of [
      null,
      { status: 'summary' },
      LEDGER_EXAMPLES.originals.output,
      LEDGER_EXAMPLES.stale.output,
    ])
      expect(
        migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, data, NOW, { ...owner, connected: true }),
      ).toEqual({
        view: 'unavailable',
      });
    const saved = LEDGER_EXAMPLES.essentialSet.output;
    const savedAt = Date.parse(saved.summary.checked) + 1000;
    expect(
      migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, saved, savedAt, { ...owner, connected: true }),
    ).toMatchObject({ view: 'ledger', summary: { revision: saved.summary.revision } });
  });

  it('lets the owner add an essential task Bring in couldn’t find, always essential and untested', () => {
    const { input, output } = LEDGER_EXAMPLES.taskAdd;
    const read = MigrationLedgerInput.parse(input);
    expect(read).toMatchObject({ action: 'task.add', name: input.name, kind: 'switch' });
    expect(output.task).toMatchObject({
      from: 'owner',
      essential: true,
      result: 'untested',
      at: null,
      name: input.name,
      originals: input.originals,
    });
    expect(output.task.chosen).not.toBeNull();
    // One more essential task, untested, so the score can only go down; the earlier baseline's score stays beside it.
    const before = LEDGER_SUMMARY.essentials;
    expect(output.summary.essentials).toEqual({
      ...before,
      total: before.total + 1,
      untested: before.untested + 1,
    });
    expect(output.summary.score.met).toBe(false);
    expect(output.summary.originals).toEqual(LEDGER_SUMMARY.originals);
    // Bring in's tasks and the owner's read the same way; an owner's task is always one the owner chose.
    for (const task of LEDGER_EXAMPLES.tasks.output.tasks) expect(task.from).toBe('import');
    expect(LedgerTask.safeParse(output.task).success).toBe(true);
    expect(LedgerTask.safeParse({ ...output.task, chosen: null }).success).toBe(false);
    expect(LedgerTask.safeParse({ ...output.task, from: 'assistant' }).success).toBe(false);
    // The answer never claims more than an essential, untested task of the owner's.
    for (const task of [
      { ...output.task, essential: false },
      { ...output.task, result: 'passed', at: '2026-12-17T09:34:00+01:00' },
      { ...output.task, result: 'failed', at: '2026-12-17T09:34:00+01:00' },
      { ...output.task, result: 'stale' },
      { ...output.task, at: '2026-12-17T09:34:00+01:00' },
      { ...output.task, from: 'import' },
    ])
      expect(parses({ ...output, task }), JSON.stringify(task)).toBe(false);
    // The other changes' answers carry no task.
    expect('task' in LEDGER_EXAMPLES.essentialSet.output).toBe(false);
    expect(parses({ ...LEDGER_EXAMPLES.stale.output, task: output.task })).toBe(false);
  });

  it('takes a task’s name, kind and the originals it depends on, bounded, and nothing else', () => {
    const add = LEDGER_EXAMPLES.taskAdd.input;
    const accepts = (changed: Record<string, unknown>) =>
      MigrationLedgerInput.safeParse({ ...add, ...changed }).success;
    // Without originals it depends on none the owner knows.
    const { originals: _, ...bare } = add;
    expect(MigrationLedgerInput.parse(bare)).toMatchObject({ action: 'task.add', originals: [] });
    for (const kind of LEDGER_TASK_KINDS) expect(accepts({ kind }), kind).toBe(true);
    const originals = Array.from({ length: LEDGER_TASK_ORIGINALS_MAX + 1 }, (_, i) => ref('lo', i));
    expect(accepts({ originals: originals.slice(1) })).toBe(true);
    expect(accepts({ originals })).toBe(false);
    expect(accepts({ name: 'a'.repeat(80) })).toBe(true);
    expect(accepts({ name: 'a'.repeat(81) })).toBe(false);
    expect(accepts({ name: '' })).toBe(false);
    for (const changed of [
      { revision: 0 },
      { request: 'short' },
      { request: 'rq ledger task 1' },
      { originals: [LEDGER_REFS.hallSwitches] },
      { originals: [LEDGER_REFS.hallGroup] },
      { originals: LEDGER_REFS.hallLights },
      { essential: true },
      { from: 'owner' },
      { chosen: { by: 'Mara Okafor', at: '2026-12-17T09:33:00+01:00' } },
      { result: 'untested' },
      { trials: { pinned: 3, matched: 3, differed: 0, unobserved: 0 } },
    ])
      expect(accepts(changed), JSON.stringify(changed)).toBe(false);
  });

  it('answers a repeated request as the first time and refuses a reused one, a stale revision, another home’s original or a full ledger', () => {
    const add: LedgerTaskAdd = MigrationLedgerInput.parse(LEDGER_EXAMPLES.taskAdd.input) as LedgerTaskAdd;
    const ledger = {
      revision: add.revision,
      earlier: null,
      holds: (o: string) => o === LEDGER_REFS.hallLights,
      added: 0,
    };
    expect(ledgerTaskAddCheck(add, ledger)).toEqual({ do: 'add' });
    expect(ledgerTaskAddCheck(add, { ...ledger, added: LEDGER_OWNER_TASKS_MAX - 1 })).toEqual({ do: 'add' });
    // A lost answer asked again: the first change moved the ledger on, and the ledger may be full since.
    const moved = { ...ledger, revision: add.revision + 1, earlier: add, added: LEDGER_OWNER_TASKS_MAX };
    expect(ledgerTaskAddCheck(add, moved)).toEqual({ do: 'again' });
    expect(ledgerTaskAddCheck({ ...add, originals: [...add.originals].reverse() }, moved)).toEqual({
      do: 'again',
    });
    // The same request id for anything else changes nothing.
    for (const other of [
      { ...add, name: 'Garage freezer alarm reaches us' },
      { ...add, kind: 'alert' as const },
      { ...add, originals: [] },
      { ...add, revision: add.revision + 1 },
    ])
      expect(ledgerTaskAddCheck(other, moved), JSON.stringify(other)).toEqual({
        do: 'refuse',
        why: 'request_reused',
      });
    const choice = MigrationLedgerInput.parse({
      ...LEDGER_EXAMPLES.essentialSet.input,
      request: add.request,
    });
    expect(ledgerTaskAddCheck(add, { ...ledger, earlier: choice })).toEqual({
      do: 'refuse',
      why: 'request_reused',
    });
    // A new request: the revision first, then the originals, then room.
    const refuse = (why: string) => ({ do: 'refuse', why });
    expect(ledgerTaskAddCheck(add, { ...ledger, revision: add.revision + 1 })).toEqual(refuse('stale'));
    expect(ledgerTaskAddCheck(add, { ...ledger, revision: add.revision - 1 })).toEqual(refuse('stale'));
    expect(ledgerTaskAddCheck(add, { ...ledger, holds: () => false })).toEqual(refuse('unknown_ref'));
    expect(ledgerTaskAddCheck(add, { ...ledger, added: LEDGER_OWNER_TASKS_MAX })).toEqual(refuse('full'));
    expect(
      ledgerTaskAddCheck(add, { ...ledger, revision: add.revision + 1, added: LEDGER_OWNER_TASKS_MAX }),
    ).toEqual(refuse('stale'));
    expect(ledgerTaskAddCheck(add, { ...ledger, holds: () => false, added: LEDGER_OWNER_TASKS_MAX })).toEqual(
      refuse('unknown_ref'),
    );
    expect(ledgerTaskAddCheck({ ...add, originals: [] }, { ...ledger, holds: () => false })).toEqual({
      do: 'add',
    });
    // The examples answer as the check says, and a refusal carries nothing but why and the revision now.
    expect(LEDGER_EXAMPLES.taskAddAgain.output).toMatchObject({ again: true, request: add.request });
    expect(LEDGER_EXAMPLES.taskAddAgain.output.summary.revision).toBeGreaterThan(add.revision);
    for (const [name, why] of [
      ['taskAddReused', 'request_reused'],
      ['taskAddOtherHome', 'unknown_ref'],
      ['taskAddFull', 'full'],
    ] as const) {
      expect(LEDGER_EXAMPLES[name].output, name).toMatchObject({ status: 'refused', why });
      expect(parses({ ...LEDGER_EXAMPLES[name].output, task: LEDGER_EXAMPLES.taskAdd.output.task })).toBe(
        false,
      );
    }
    for (const why of LEDGER_REFUSALS) expect(parses({ status: 'refused', why, revision: 8 })).toBe(true);
    // An app shows the ledger from the owner's saved answer, like any other.
    const saved = LEDGER_EXAMPLES.taskAdd.output;
    expect(
      migrationLedgerView(HOME_MIGRATION_LEDGER_MINOR, saved, Date.parse(saved.summary.checked) + 1000, {
        ...owner,
        connected: true,
      }),
    ).toMatchObject({ view: 'ledger', summary: { revision: saved.summary.revision }, choose: true });
  });

  it('fits a page of the largest rows, tasks and details in one message', () => {
    const long = '𝔸'.repeat(80);
    const effects = LEDGER_EFFECTS.flatMap((effect) =>
      (['home_assistant', 'none'] as const).map((via) => ({
        effect,
        via,
        writers: 'shared',
        targets: { exact: 1_000_000, inferred: 1_000_000, unresolved: 1_000_000 },
        recipients: effect === 'message' ? { people: 1_000_000, others: 1_000_000 } : null,
      })),
    ).slice(0, LEDGER_ROW_EFFECTS_MAX);
    const largest = (i: number) => ({
      ...LEDGER_ROWS.missingDefinition,
      ref: ref('lo', i),
      name: long,
      group: ref('lg', i),
      source: { ...LEDGER_ROWS.missingDefinition.source, version: 1_000_000_000, baseline: 999_999_999 },
      stage: 'accepted',
      essential: true,
      tasks: 1_000_000,
      reasons: Array.from({ length: LEDGER_ROW_REASONS_MAX }, (_, j) => ({
        reason: j === 0 ? 'source_changed' : LEDGER_REASONS[j],
        at: ref('lp', j),
        count: 1_000_000,
      })),
      reasonsMore: 1_000_000,
      effects,
      next: LEDGER_NEXT_ACTIONS.slice(0, LEDGER_ROW_NEXT_MAX),
      trials: { pinned: 1_000_000, matched: 0, differed: 0, unobserved: 1_000_000 },
      rules: 1_000_000,
    });
    expect(LedgerOriginalSchema.safeParse(largest(0)).success).toBe(true);
    const worst = page(Array.from({ length: MIGRATION_LEDGER_PAGE_MIN }, (_, i) => largest(i)));
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: worst })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    expect(parses({ ...worst, next: 'p2' })).toBe(true);
    const typical = Object.values(LEDGER_ROWS);
    const full = page(
      Array.from({ length: MIGRATION_LEDGER_PAGE_MAX }, (_, i) => ({
        ...typical[i % typical.length],
        ref: ref('lo', i),
      })),
    );
    expect(parses(full)).toBe(true);

    const detail = {
      status: 'original',
      revision: 1_000_000_000,
      original: largest(0),
      parts: Array.from({ length: LEDGER_DETAIL_PARTS_MAX }, (_, j) => ({
        ref: ref('lp', j),
        kind: 'blueprint',
        name: long,
        changed: 'removed',
      })),
      partsMore: 1_000_000,
      bindings: Array.from({ length: LEDGER_DETAIL_BINDINGS_MAX }, (_, j) => ({
        effect: 'unknown',
        value: `${'d'.repeat(60)}${String(j).padStart(2, '0')}xx.${'v'.repeat(40)}`,
        match: 'exact',
        fresh: false,
        writable: false,
      })),
      bindingsMore: 1_000_000,
      rules: Array.from({ length: LEDGER_DETAIL_RULES_MAX }, (_, j) => ref('hr', j)),
      tasks: Array.from({ length: LEDGER_DETAIL_TASKS_MAX }, (_, j) => ref('lt', j)),
    };
    expect(parses(detail)).toBe(true);

    const task = (i: number) => ({
      ...LEDGER_EXAMPLES.tasks.output.tasks[0],
      ref: ref('lt', i),
      name: long,
      originals: Array.from({ length: LEDGER_TASK_ORIGINALS_MAX }, (_, j) => ref('lo', j)),
      originalsMore: 1_000_000,
      chosen: { by: long, at: '2026-12-17T09:30:00+01:00' },
    });
    const tasks = {
      status: 'tasks',
      revision: 7,
      tasks: Array.from({ length: MIGRATION_LEDGER_PAGE_MIN }, (_, i) => task(i)),
      next: 'p2',
    };
    expect(parses(tasks)).toBe(true);
    const added = {
      ...LEDGER_EXAMPLES.taskAdd.output,
      request: 'r'.repeat(64),
      task: { ...task(0), from: 'owner', essential: true, result: 'untested', at: null },
    };
    expect(parses(added)).toBe(true);
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: added })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    // A page that wouldn't fit one message doesn't read: the Home box sends fewer rows.
    const tooMany = page(Array.from({ length: MIGRATION_LEDGER_PAGE_MAX }, (_, i) => largest(i)));
    expect(parses(tooMany)).toBe(false);
  });
});
