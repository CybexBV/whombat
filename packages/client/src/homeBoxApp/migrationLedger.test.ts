/**
 * The move's ledger in words (Home API 2.24): who sees it and who chooses, the score of the fixed list and the one
 * before it, one automation with its reasons and next steps, the owner's changes as the contract takes them. A row done
 * through Home Assistant never shows as on Home alone, whatever reaches the app.
 */
import {
  type LedgerGroup,
  type LedgerOriginal,
  type LedgerTask,
  MigrationLedgerInput,
  type MigrationLedgerOutput,
} from '@whombat/home-api/v2';
import { LEDGER_EXAMPLES, LEDGER_REFS, LEDGER_ROWS, LEDGER_SUMMARY } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  type HomeLedgerChange,
  homeLedgerAcceptChange,
  homeLedgerAccess,
  homeLedgerChangeInput,
  homeLedgerChangeKey,
  homeLedgerCounts,
  homeLedgerDetailView,
  homeLedgerEntryLine,
  homeLedgerEssentialChange,
  homeLedgerGroupView,
  homeLedgerMayRead,
  homeLedgerNextView,
  homeLedgerOriginalsInput,
  homeLedgerReadOnlyText,
  homeLedgerReasonOptions,
  homeLedgerRowView,
  homeLedgerSpoken,
  homeLedgerStage,
  homeLedgerSummaryView,
  homeLedgerTaskAdd,
  homeLedgerTaskView,
  homeLedgerWords,
} from './migrationLedger';

const V24 = { major: 2, minor: 24 } as const;
/** The contract's examples, written `as const`, as the plain shapes the views take. */
const plain = <T>(x: unknown) => x as T;
type Detail = Extract<MigrationLedgerOutput, { status: 'original' }>;
type EssentialSet = Extract<HomeLedgerChange, { action: 'essential.set' }>;
const CHECKED = Date.parse(LEDGER_SUMMARY.checked);
const summary = { status: 'summary', summary: LEDGER_SUMMARY } as const;
const owner = { role: 'owner', route: 'home_network', connected: true } as const;
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(CHECKED) };

describe('who sees the ledger and who chooses', () => {
  it('speaks it from 2.24 on Home API 2 only, to owners and admins', () => {
    expect(homeLedgerSpoken({ major: 2, minor: 23 })).toBe(false);
    expect(homeLedgerSpoken(V24)).toBe(true);
    expect(homeLedgerSpoken({ major: 2, minor: 30 })).toBe(true);
    expect(homeLedgerSpoken({ major: 3, minor: 24 })).toBe(false);
    expect(homeLedgerSpoken(null)).toBe(false);
    expect(homeLedgerMayRead('owner')).toBe(true);
    expect(homeLedgerMayRead('admin')).toBe(true);
    expect(homeLedgerMayRead('member')).toBe(false);
    expect(homeLedgerMayRead(null)).toBe(false);
  });

  it('keeps an older box on migration.status, whatever the answer says', () => {
    expect(homeLedgerAccess({ major: 2, minor: 23 }, summary, CHECKED, owner)).toEqual({ view: 'older' });
    expect(homeLedgerAccess(null, summary, CHECKED, owner)).toEqual({ view: 'older' });
  });

  it('lets only the owner choose, current, connected and on the household’s own routes', () => {
    const at = CHECKED + 10_000;
    const mine = homeLedgerAccess(V24, summary, at, owner);
    expect(mine).toMatchObject({ view: 'ledger', current: true, choose: true, readOnly: null });
    expect(homeLedgerAccess(V24, summary, at, { ...owner, route: 'own_link' })).toMatchObject({
      choose: true,
    });
    const relay = homeLedgerAccess(V24, summary, at, { ...owner, route: 'whombat' });
    expect(relay).toMatchObject({ view: 'ledger', choose: false, readOnly: 'relay' });
    const admin = homeLedgerAccess(V24, summary, at, { ...owner, role: 'admin' });
    expect(admin).toMatchObject({ view: 'ledger', choose: false, readOnly: 'admin' });
    const offline = homeLedgerAccess(V24, summary, at, { ...owner, connected: false });
    expect(offline).toMatchObject({ view: 'ledger', current: false, choose: false, readOnly: 'offline' });
    // No route while the session isn't open counts as a Whombat's, never as the home network.
    expect(homeLedgerAccess(V24, summary, at, { ...owner, route: null })).toMatchObject({
      readOnly: 'relay',
    });
  });

  it('stops offering choices two minutes after the Home box checked, and says when it was read', () => {
    const fresh = homeLedgerAccess(V24, summary, CHECKED + 120_000, owner);
    expect(fresh).toMatchObject({ current: true, choose: true });
    const stale = homeLedgerAccess(V24, summary, CHECKED + 121_000, owner);
    expect(stale).toMatchObject({ view: 'ledger', current: false, choose: false, readOnly: 'stale' });
    if (stale.view !== 'ledger') throw new Error('ledger');
    expect(homeLedgerReadOnlyText(stale, o)).toContain('09:30');
  });

  it('shows nothing to a member, for an answer that doesn’t read, or one from this device’s future', () => {
    expect(homeLedgerAccess(V24, summary, CHECKED, { ...owner, role: 'member' })).toEqual({
      view: 'unavailable',
      why: 'member',
    });
    // A role the app doesn't know yet counts as a member.
    expect(homeLedgerAccess(V24, summary, CHECKED, { ...owner, role: null })).toMatchObject({
      why: 'member',
    });
    expect(homeLedgerAccess(V24, { status: 'summary' }, CHECKED, owner)).toMatchObject({ why: 'answer' });
    expect(homeLedgerAccess(V24, null, CHECKED, owner)).toMatchObject({ why: 'answer' });
    expect(homeLedgerAccess(V24, summary, CHECKED - 60_000, owner)).toMatchObject({ why: 'future' });
  });

  it('reads the summary a saved change answered with', () => {
    const saved = LEDGER_EXAMPLES.taskAdd.output;
    const seen = homeLedgerAccess(V24, saved, Date.parse(saved.summary.checked), owner);
    expect(seen).toMatchObject({ view: 'ledger', choose: true });
    if (seen.view === 'ledger') expect(seen.summary.revision).toBe(saved.summary.revision);
  });
});

describe('the summary', () => {
  it('counts the fixed list, keeps the list before beside it and says what never counts', () => {
    const v = homeLedgerSummaryView(LEDGER_SUMMARY, o);
    expect(v.revision).toBe(7);
    expect(v.checked).toContain('7');
    expect(v.homeAssistant).toContain('2026.12.1');
    expect(v.score).toMatchObject({ independent: 4, total: 42, met: false });
    expect(v.score?.headline).toMatch(/4\b.*\b42/);
    expect(v.score?.needed).toContain('40');
    expect(v.score?.neededShare).toBeCloseTo((40 / 42) * 100);
    expect(v.earlier).not.toBeNull();
    expect(v.stages.map((s) => s.stage)).toEqual([
      'identified',
      'drafted',
      'accepted',
      'verified',
      'independent',
    ]);
    expect(v.stages.reduce((n, s) => n + s.count, 0)).toBe(42);
    expect(v.compatibility).not.toBeNull();
    expect(v.counts.length).toBeGreaterThan(0);
    expect(v.none).toBeNull();
  });

  it('shows no score before the list is fixed', () => {
    const v = homeLedgerSummaryView(LEDGER_EXAMPLES.unfrozen.output.summary, o);
    expect(v.score).toBeNull();
    expect(v.none).toBeTruthy();
    expect(v.earlier).toBeNull();
    expect(homeLedgerEntryLine(LEDGER_EXAMPLES.unfrozen.output.summary, o)).toContain(
      String(LEDGER_EXAMPLES.unfrozen.output.summary.originals.total),
    );
  });

  it('puts the score on the move’s own page', () => {
    expect(homeLedgerEntryLine(LEDGER_SUMMARY, o)).toMatch(/4\b.*\b42/);
  });

  it('has every word in Dutch too', () => {
    const en = homeLedgerWords('en');
    const nl = homeLedgerWords('nl');
    expect(nl.stages.independent).not.toBe(en.stages.independent);
    expect(Object.keys(nl.reasons)).toEqual(Object.keys(en.reasons));
    expect(homeLedgerReasonOptions({ locale: 'nl' })).toHaveLength(36);
  });
});

describe('one automation', () => {
  it('never shows something done through Home Assistant as on Home alone', () => {
    const row = homeLedgerRowView(LEDGER_ROWS.compatibility, 'owner', o);
    expect(row.stage).toBe('drafted');
    expect(row.counts).toBe(false);
    expect(row.effects).toMatchObject([{ via: 'compatibility', compatibility: true }]);
    // A row claiming more than it proves shows only what it proves, and never counts.
    const forged = {
      ...LEDGER_ROWS.compatibility,
      stage: 'independent',
      controller: 'home',
    } as LedgerOriginal;
    expect(homeLedgerStage(forged)).not.toBe('independent');
    expect(homeLedgerStage(forged)).not.toBe('verified');
    expect(homeLedgerCounts(forged)).toBe(false);
    expect(homeLedgerRowView(forged, 'owner', o)).toMatchObject({ counts: false, tone: 'plain' });
  });

  it('shows a proven row on Home alone as counting', () => {
    const row = homeLedgerRowView(LEDGER_ROWS.independent, 'admin', o);
    expect(row).toMatchObject({ stage: 'independent', counts: true, tone: 'ok' });
    expect(row.essential).toBeTruthy();
    expect(row.effects.map((e) => e.effect)).toEqual(['power', 'level']);
    expect(row.effects[0]?.writers).toBeNull();
    expect(row.effects[1]?.writers).toBeTruthy();
    expect(row.next).toEqual([]);
  });

  it('names where a reason sits once the parts are read, and says a changed source', () => {
    const detail = plain<Detail>(LEDGER_EXAMPLES.original.output);
    const row = homeLedgerRowView(LEDGER_ROWS.changedSource, 'owner', { ...o, parts: detail.parts });
    expect(row.changedSince).toBe(true);
    expect(row.changed).toBeTruthy();
    expect(row.source).toMatch(/5\b.*\b4\b/);
    expect(row.reasons.map((r) => r.reason)).toEqual(['source_changed', 'flow']);
    expect(row.reasons[0]?.at).toContain('Shower fan run-on');
    expect(row.reasons[1]?.places).toContain('2');
    // Before the details are read, a reason's part isn't named.
    expect(homeLedgerRowView(LEDGER_ROWS.changedSource, 'owner', o).reasons[0]?.at).toBeNull();
  });

  it('blocks a row whose definition is missing', () => {
    const row = homeLedgerRowView(LEDGER_ROWS.missingDefinition, 'owner', o);
    expect(row.tone).toBe('warn');
    expect(row.next.map((n) => [n.action, n.kind])).toEqual([
      ['bring_in_again', 'open'],
      ['keep_in_home_assistant', 'text'],
    ]);
  });

  it('offers each person only the next steps their role may take', () => {
    const next = ['review_change', 'build_routine', 'record_trial'] as const;
    expect(homeLedgerNextView(next, 'owner', o).map((n) => [n.action, n.kind])).toEqual([
      ['review_change', 'open'],
      ['build_routine', 'open'],
      ['record_trial', 'text'],
    ]);
    expect(homeLedgerNextView(next, 'admin', o).map((n) => [n.action, n.kind])).toEqual([
      ['review_change', 'owner'],
      ['build_routine', 'open'],
      ['record_trial', 'text'],
    ]);
    expect(homeLedgerNextView(next, 'member', o)).toEqual([]);
    expect(homeLedgerNextView(next, null, o)).toEqual([]);
  });

  it('reads its details: what it reaches, the proposed values, and that a guess never switches', () => {
    const base = plain<Detail>(LEDGER_EXAMPLES.original.output);
    const guessed: Detail = {
      ...base,
      bindings: [
        ...base.bindings,
        { effect: 'power', value: 'hall.dimmer', match: 'inferred', fresh: false, writable: false },
      ],
    };
    const d = homeLedgerDetailView(guessed, o);
    expect(d.parts.map((p) => p.name)).toEqual(['Shower fan run-on', 'Bathroom humidity rising']);
    expect(d.parts[0]?.changed).toBeTruthy();
    expect(d.bindings.map((b) => b.value)).toEqual([
      'bathroom-fan.on',
      'bathroom-climate.humidity',
      'hall.dimmer',
    ]);
    const w = homeLedgerWords('en').detail;
    expect(d.bindings[0]?.state).toContain(w.writable);
    expect(d.bindings[1]?.state).toContain(w.readOnly);
    expect(d.bindings[2]?.state).toContain(w.readOnly);
    expect(d.bindings[2]?.matchText).toBe(w.inferred);
    expect(d.rules).toHaveLength(1);
    expect(d.noBindings).toBeNull();
  });
});

describe('tasks and groups', () => {
  it('names the automations a task needs from the rows read, and counts the rest', () => {
    const [hall, door, frost] = plain<[LedgerTask, LedgerTask, LedgerTask]>(
      LEDGER_EXAMPLES.tasks.output.tasks,
    );
    const names = new Map([[LEDGER_REFS.hallLights, 'Hall lights at sunset']]);
    expect(homeLedgerTaskView(hall, { ...o, names })).toMatchObject({
      result: 'passed',
      tone: 'ok',
      essential: true,
    });
    expect(homeLedgerTaskView(hall, { ...o, names }).needs).toContain('Hall lights at sunset');
    expect(homeLedgerTaskView(door, { ...o, names }).needs).toContain('1');
    expect(homeLedgerTaskView(frost, o)).toMatchObject({ result: 'stale', tone: 'warn' });
    expect(homeLedgerTaskView(hall, o).chosen).toContain('Mara Okafor');
  });

  it('shows a task the owner added as essential and not tested', () => {
    const task = plain<LedgerTask>(LEDGER_EXAMPLES.taskAdd.output.task);
    expect(homeLedgerTaskView(task, o)).toMatchObject({ added: true, essential: true, result: 'untested' });
  });

  it('says a group’s size, how far it got and who runs it', () => {
    const [hall] = plain<[LedgerGroup]>(LEDGER_EXAMPLES.groups.output.groups);
    const g = homeLedgerGroupView(hall, o);
    expect(g.name).toBe('Hall lighting');
    expect(g.line).toMatch(/3\b.*\b1\b/);
    expect(g.extra).toContain('2');
  });
});

describe('filters', () => {
  it('reads the automations with only the filters chosen, after a cursor', () => {
    expect(homeLedgerOriginalsInput({})).toEqual({ action: 'originals', limit: 40 });
    expect(
      homeLedgerOriginalsInput(
        { stage: 'drafted', group: LEDGER_REFS.hallGroup, essential: true, changed: true, reason: 'flow' },
        'p2',
      ),
    ).toEqual({
      action: 'originals',
      stage: 'drafted',
      group: LEDGER_REFS.hallGroup,
      essential: true,
      changed: true,
      reason: 'flow',
      limit: 40,
      after: 'p2',
    });
    expect(() => homeLedgerOriginalsInput({}, 'not a cursor!')).toThrow();
  });
});

describe('the owner’s changes', () => {
  it('knows the same change whatever order it was chosen in, and a new revision as a new change', () => {
    const a: EssentialSet = {
      action: 'essential.set',
      revision: 7,
      tasks: [
        { task: LEDGER_REFS.kitchenDashboard, essential: true },
        { task: LEDGER_REFS.frostProtection, essential: false },
      ],
    };
    const b = { ...a, tasks: [...a.tasks].reverse() };
    expect(homeLedgerChangeKey(a)).toBe(homeLedgerChangeKey(b));
    expect(homeLedgerChangeKey({ ...a, revision: 8 })).not.toBe(homeLedgerChangeKey(a));
  });

  it('sends only the choices that differ, at most 32 at a time', () => {
    const tasks = LEDGER_EXAMPLES.tasks.output.tasks;
    const draft = new Map([
      [LEDGER_REFS.kitchenDashboard, true],
      [LEDGER_REFS.hallSwitches, true],
    ]);
    const { change, chosen } = homeLedgerEssentialChange(7, tasks, draft);
    expect(chosen).toBe(1);
    expect(change).toEqual({
      action: 'essential.set',
      revision: 7,
      tasks: [{ task: LEDGER_REFS.kitchenDashboard, essential: true }],
    });
    const many = Array.from({ length: 33 }, (_, i) => ({
      ref: `lt_${String.fromCharCode(97 + (i % 26))}${'a'.repeat(14)}${i < 26 ? 'b' : 'c'}`,
      essential: false,
    }));
    const all = homeLedgerEssentialChange(7, many, new Map(many.map((t) => [t.ref, true])));
    expect(all).toMatchObject({ change: null, chosen: 33, tooMany: true });
    expect(homeLedgerEssentialChange(7, tasks, new Map()).change).toBeNull();
  });

  it('accepts only changed automations, at the version the owner saw', () => {
    const rows = [LEDGER_ROWS.changedSource, LEDGER_ROWS.independent];
    const change = homeLedgerAcceptChange(
      7,
      rows,
      new Set([LEDGER_REFS.bathroomFan, LEDGER_REFS.hallLights]),
    );
    expect(change).toEqual({
      action: 'changes.accept',
      revision: 7,
      originals: [{ original: LEDGER_REFS.bathroomFan, version: 5 }],
    });
    expect(homeLedgerAcceptChange(7, rows, new Set([LEDGER_REFS.hallLights]))).toBeNull();
  });

  it('adds an essential task with a name, a kind and up to 16 automations, never with a result', () => {
    const added = homeLedgerTaskAdd(7, {
      name: '  Landing wall switch turns on the hall lights ',
      kind: 'switch',
      originals: [LEDGER_REFS.hallLights, LEDGER_REFS.hallLights],
    });
    expect(added).toEqual({
      ok: true,
      change: {
        action: 'task.add',
        revision: 7,
        name: 'Landing wall switch turns on the hall lights',
        kind: 'switch',
        originals: [LEDGER_REFS.hallLights],
      },
    });
    if (!added.ok) throw new Error('added');
    const input = homeLedgerChangeInput(added.change, 'rq_ledger_task_1');
    expect(Object.keys(input).sort()).toEqual(['action', 'kind', 'name', 'originals', 'request', 'revision']);
    expect(MigrationLedgerInput.parse(input)).toEqual(LEDGER_EXAMPLES.taskAdd.input);
    expect(homeLedgerTaskAdd(7, { name: '   ', kind: 'switch', originals: [] })).toEqual({
      ok: false,
      problem: 'name',
    });
    const seventeen = Array.from(
      { length: 17 },
      (_, i) => `lo_${'a'.repeat(15)}${String.fromCharCode(97 + i)}`,
    );
    expect(homeLedgerTaskAdd(7, { name: 'Alarm', kind: 'alert', originals: seventeen })).toEqual({
      ok: false,
      problem: 'originals',
    });
  });

  it('refuses to send a change with a request id the contract wouldn’t take', () => {
    const change: HomeLedgerChange = {
      action: 'changes.accept',
      revision: 7,
      originals: [{ original: LEDGER_REFS.bathroomFan, version: 5 }],
    };
    expect(() => homeLedgerChangeInput(change, 'short')).toThrow();
  });
});
