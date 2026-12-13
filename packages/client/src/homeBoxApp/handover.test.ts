/**
 * The owner's handover rehearsal against the made-up one (docs/design-handoff/home-handover/NOTES.md): what each story
 * shows and offers, that a handback is a request until its separate check confirms it, that an interruption, an
 * outside change or an old review never leads to a retry or a second controller, and that the room's line never reads
 * the owner's report. The words come from the catalog, so these check facts (values, actions, phases), not sentences.
 */
import { describe, expect, it } from 'vitest';
import {
  createFakeHandover,
  FAKE_HANDOVER_ROOM,
  FAKE_HANDOVER_SCENARIOS,
  type FakeHandover,
  fakeHandoverReport,
} from './fakeHandover';
import {
  HANDOVER_REVIEW_MS,
  type HandoverGroupKey,
  type HandoverReport,
  type HandoverStep,
  handoverAccessEnded,
  handoverActions,
  handoverAskView,
  handoverBlocker,
  handoverDefaultGroup,
  handoverProblem,
  handoverReview,
  handoverReviewValid,
  handoverRoomChecked,
  handoverRoomView,
  handoverView,
  parseHandoverReport,
} from './handover';
import { householdSpoken } from './household';

function must<T>(value: T | null | undefined, what = 'value'): T {
  if (value === null || value === undefined) throw new Error(`no ${what}`);
  return value;
}

async function report(fake: FakeHandover): Promise<HandoverReport> {
  const read = await fake.read();
  if (read.kind !== 'report') throw new Error(`no report: ${read.kind}`);
  return must(parseHandoverReport(read.report), 'valid report');
}

/** Asks for a step from the report as it is now, like the page does. */
async function step(fake: FakeHandover, group: HandoverGroupKey, what: HandoverStep) {
  const now = await report(fake);
  return fake.step({ step: what, group, revision: now.revision, inventory: now.inventory });
}

const phase = (r: HandoverReport, key: HandoverGroupKey) => must(r.groups.find((g) => g.key === key)).phase;

describe('the reports', () => {
  it('every story is a whole dry run the apps accept', () => {
    for (const scenario of FAKE_HANDOVER_SCENARIOS) {
      if (scenario === 'invalid') continue;
      const r = fakeHandoverReport(scenario);
      expect(parseHandoverReport(r), scenario).not.toBeNull();
      expect(r.dryRun).toBe(true);
    }
  });

  it('refuses a report that is not a dry run, is missing a group or names something unknown', () => {
    const r = fakeHandoverReport('ready');
    expect(parseHandoverReport({ ...r, dryRun: false })).toBeNull();
    expect(parseHandoverReport({ ...r, groups: r.groups.slice(0, 2) })).toBeNull();
    expect(parseHandoverReport({ ...r, groups: [...r.groups].reverse() })).toBeNull();
    const odd = structuredClone(r);
    Object.assign(must(odd.groups[0]), { phase: 'transferred' });
    expect(parseHandoverReport(odd)).toBeNull();
    const noReason = structuredClone(r);
    Object.assign(must(noReason.groups[0]), { phase: 'interrupted', reason: null });
    expect(parseHandoverReport(noReason)).toBeNull();
    const strayDifference = structuredClone(r);
    Object.assign(must(strayDifference.groups[0]?.differences[0]), { target: 'ht_elsewhere' });
    expect(parseHandoverReport(strayDifference)).toBeNull();
  });

  it('reads each of the rehearsal journal’s reasons plainly', () => {
    expect(handoverProblem('restart', false)).toBe('interrupted');
    expect(handoverProblem('restart', true)).toBe('returning');
    expect(handoverProblem('cancelled', false)).toBe('paused');
    expect(handoverProblem('unknown or competing writer', false)).toBe('outside');
    expect(handoverProblem('writer not confirmed', true)).toBe('outside');
    expect(handoverProblem('inventory changed', false)).toBe('changed');
    expect(handoverProblem('refresh state and choices', false)).toBe('changed');
    expect(handoverProblem('uncertain delivery', true)).toBe('uncertain');
    expect(handoverProblem('unsettled command', false)).toBe('uncertain');
    expect(handoverProblem('cannot keep manual choice', false)).toBe('hold');
    expect(handoverProblem('pause or restore', false)).toBe('restore');
    expect(handoverProblem('check controls and protections', false)).toBe('protection');
    expect(handoverProblem('authority or time uncertain', false)).toBe('permission');
  });
});

describe('what the owner sees', () => {
  it('the proposal: who controls each group, the week and its differences, only Pause offered', () => {
    const r = fakeHandoverReport('ready');
    const lights = handoverView(r, 'lights', { locale: 'en' });
    expect(lights.picker.map((p) => p.current)).toEqual([
      'Home Assistant',
      'Sun controller',
      'Garage timer and Comfort',
    ]);
    expect(lights.actions).toEqual(['pause']);
    expect(lights.status.kind).toBe('ok');
    const week = lights.comparison;
    if (week.kind !== 'week') throw new Error('no week');
    expect(week.week).toContain('6–13 July');
    expect(week.week).toContain('168');
    expect(week.differences.flatMap((d) => [d.previous, d.home, d.expected])).toEqual(['On', 'Off', 'Off']);
    expect(week.differences[0]?.times).toHaveLength(2);
    expect(week.differences[0]?.when).toContain('UTC');
    expect(week.verdict.tone).toBe('sage');
    expect(lights.equipment.rows[0]).toMatchObject({ from: 'Home Assistant · Motion', to: 'Home · Lights' });
    // Inspecting the other groups stays in the review: nothing to do there.
    expect(handoverActions(r, 'blinds')).toEqual([]);
    expect(handoverActions(r, 'energy-climate')).toEqual([]);
    const energy = handoverView(r, 'energy-climate', { locale: 'en' }).comparison;
    if (energy.kind !== 'week') throw new Error('no week');
    expect(energy.differences.flatMap((d) => d.times)).toHaveLength(5);
    expect(energy.differences.flatMap((d) => [d.previous, d.home, d.expected])).toEqual([
      'On',
      'Off',
      'Off',
      '20 °C',
      '23 °C',
      '23 °C',
      '100%',
      '0%',
      '0%',
    ]);
  });

  it('speaks Dutch with the same facts', () => {
    const v = handoverView(fakeHandoverReport('ready'), 'lights', { locale: 'nl' });
    expect(v.picker[2]?.current).toBe('Garage timer en Comfort');
    const week = v.comparison;
    if (week.kind !== 'week') throw new Error('no week');
    expect(week.week).toContain('6–13 juli');
    expect(week.differences[0]?.previous).toBe('Aan');
  });

  it('a paused group says who is on record without calling it control, and offers only Check again', () => {
    const v = handoverView(fakeHandoverReport('interrupted'), 'lights', { locale: 'en' });
    expect(v.status.kind).toBe('paused');
    expect(v.status.onRecord).toContain('Whombat Home');
    expect(v.picker[0]?.current).toBe('Paused');
    expect(v.actions).toEqual(['check']);
    expect(v.status.quiet).not.toBeNull();
  });

  it('a recorded switch is unconfirmed and can still be paused', () => {
    const v = handoverView(fakeHandoverReport('recorded'), 'lights', { locale: 'en' });
    expect(v.status.kind).toBe('waiting');
    expect(v.picker[0]?.current).toBe('Unconfirmed');
    expect(v.actions).toEqual(['pause']);
  });

  it('with Home in control, groups go back in reverse order, the linked three together', () => {
    const r = fakeHandoverReport('active');
    expect(handoverDefaultGroup(r)).toBe('energy-climate');
    const lights = handoverView(r, 'lights', { locale: 'en' });
    expect(lights.actions).toEqual(['pause']);
    expect(lights.status.order).toContain('Energy and climate');
    const energy = handoverView(r, 'energy-climate', { locale: 'en' });
    expect(energy.actions).toEqual(['review', 'pause']);
    expect(energy.equipment.reverse).toBe(true);
    expect(energy.equipment.rows.map((x) => [x.from, x.to])).toEqual([
      ['Home · Energy', 'Garage timer'],
      ['Home · Energy', 'Home Assistant · Comfort'],
      ['Home · Floor heating', 'Home Assistant · Comfort'],
    ]);
    expect(must(handoverAskView(r, 'energy-climate', { locale: 'en' })).rows).toHaveLength(3);
  });

  it('a missing part of the week, an unchecked difference or an unverified return blocks the proposal', () => {
    for (const [scenario, blocker] of [
      ['gap', 'gap'],
      ['unsafe', 'unsafe'],
      ['proof', 'proof'],
    ] as const) {
      const r = fakeHandoverReport(scenario);
      expect(handoverBlocker(must(r.groups[0])), scenario).toBe(blocker);
      for (const g of r.groups) expect(handoverActions(r, g.key), scenario).toEqual([]);
    }
    expect(handoverView(fakeHandoverReport('gap'), 'lights', { locale: 'en' }).comparison.kind).toBe('gap');
    const unsafe = handoverView(fakeHandoverReport('unsafe'), 'lights', { locale: 'en' }).comparison;
    expect(unsafe.kind === 'week' && unsafe.verdict.tone).toBe('amber');
    expect(handoverView(fakeHandoverReport('changed'), 'lights', { locale: 'en' }).comparison.kind).toBe(
      'outdated',
    );
  });

  it('never offers a real transfer: there is no such action or step', () => {
    for (const scenario of FAKE_HANDOVER_SCENARIOS) {
      if (scenario === 'invalid') continue;
      const r = fakeHandoverReport(scenario);
      for (const g of r.groups)
        for (const a of handoverActions(r, g.key))
          expect(['check', 'review', 'result', 'pause']).toContain(a);
    }
  });
});

describe('a handback review', () => {
  it('is single-use: a newer report, other equipment or its expiry makes it unusable', () => {
    const r = fakeHandoverReport('active');
    expect(handoverReview(r, 'lights', 0)).toBeNull();
    const review = must(handoverReview(r, 'energy-climate', 1_000));
    expect(handoverReviewValid(review, r, 2_000)).toBe(true);
    expect(handoverReviewValid(review, { ...r, revision: r.revision + 1 }, 2_000)).toBe(false);
    expect(handoverReviewValid(review, { ...r, inventory: 'inv_other' }, 2_000)).toBe(false);
    expect(handoverReviewValid(review, r, 1_000 + HANDOVER_REVIEW_MS)).toBe(false);
    expect(handoverReviewValid(review, r, 500)).toBe(false);
    expect(handoverReviewValid({ ...review, group: 'lights' }, r, 2_000)).toBe(false);
  });
});

describe('the rehearsal answers', () => {
  it('interrupted: Check again, then a handback is a request until Check result confirms it', async () => {
    const fake = createFakeHandover({ scenario: 'interrupted' });
    expect(await step(fake, 'lights', 'handback')).toMatchObject({ ok: false, problem: 'out of order' });
    const checked = await step(fake, 'lights', 'check');
    expect(checked.ok && checked.report.groups[0]?.ready).toBe(true);
    const asked = await step(fake, 'lights', 'handback');
    if (!asked.ok) throw new Error('handback refused');
    expect(phase(asked.report, 'lights')).toBe('enabled');
    expect(handoverView(asked.report, 'lights', { locale: 'en' }).status.kind).toBe('waiting');
    expect(handoverActions(asked.report, 'lights')).toEqual(['result']);
    const result = await step(fake, 'lights', 'verify');
    if (!result.ok) throw new Error('verify refused');
    expect(result.report.groups[0]).toMatchObject({
      phase: 'original',
      returned: true,
      recorded: 'original',
    });
    expect(result.report.dryRun).toBe(true);
    expect(handoverView(result.report, 'lights', { locale: 'en' }).status.kind).toBe('returned');
    expect(handoverActions(result.report, 'lights')).toEqual([]);
  });

  it('interrupted during handback: the same, and never an automatic retry in either direction', async () => {
    const fake = createFakeHandover({ scenario: 'returning' });
    const first = await report(fake);
    expect(handoverView(first, 'lights', { locale: 'en' }).equipment.reverse).toBe(true);
    await step(fake, 'lights', 'check');
    await step(fake, 'lights', 'handback');
    await step(fake, 'lights', 'verify');
    expect((await report(fake)).groups[0]?.returned).toBe(true);
    // Every step was the owner's own: nothing else was sent.
    expect(fake.steps.map((s) => s.step)).toEqual(['check', 'handback', 'verify']);
  });

  it('an outside change or an unresolved reason stays paused however often it is checked', async () => {
    for (const scenario of [
      'outside',
      'changed',
      'uncertain',
      'permission',
      'hold',
      'restore',
      'protection',
    ] as const) {
      const fake = createFakeHandover({ scenario });
      for (let i = 0; i < 2; i++) {
        const answer = await step(fake, 'lights', 'check');
        expect(answer, scenario).toMatchObject({ ok: true, unresolved: true });
      }
      const now = await report(fake);
      expect(phase(now, 'lights'), scenario).toBe('interrupted');
      expect(handoverActions(now, 'lights'), scenario).toEqual(['check']);
      expect(await step(fake, 'lights', 'handback'), scenario).toMatchObject({
        ok: false,
        problem: 'out of order',
      });
    }
  });

  it('a review made before the equipment changed is refused and nothing is sent', async () => {
    const fake = createFakeHandover({ scenario: 'stale' });
    await step(fake, 'lights', 'check');
    const before = await report(fake);
    const answer = await fake.step({
      step: 'handback',
      group: 'lights',
      revision: before.revision,
      inventory: before.inventory,
    });
    if (answer.ok || answer.problem === 'refused') throw new Error('expected stale');
    expect(answer.problem).toBe('stale');
    expect(answer.report.inventory).not.toBe(before.inventory);
    expect(answer.report.groups[0]).toMatchObject({
      phase: 'interrupted',
      ready: false,
      reason: 'inventory changed',
    });
    expect(await step(fake, 'lights', 'check')).toMatchObject({ ok: true, unresolved: true });
  });

  it('a step from an older report or not offered now is refused and changes nothing', async () => {
    const fake = createFakeHandover({ scenario: 'active' });
    const now = await report(fake);
    expect(
      await fake.step({
        step: 'pause',
        group: 'lights',
        revision: now.revision - 1,
        inventory: now.inventory,
      }),
    ).toMatchObject({
      ok: false,
      problem: 'stale',
    });
    expect(await step(fake, 'lights', 'handback')).toMatchObject({ ok: false, problem: 'out of order' });
    expect(await step(fake, 'lights', 'verify')).toMatchObject({ ok: false, problem: 'out of order' });
    expect((await report(fake)).revision).toBe(now.revision);
  });

  it('Home in control hands back energy and climate, then blinds, then lights', async () => {
    const fake = createFakeHandover({ scenario: 'active' });
    for (const group of ['energy-climate', 'blinds', 'lights'] as const) {
      expect(await step(fake, group, 'handback'), group).toMatchObject({ ok: true });
      expect(await step(fake, group, 'verify'), group).toMatchObject({ ok: true });
    }
    const end = await report(fake);
    expect(end.groups.map((g) => g.phase)).toEqual(['original', 'original', 'original']);
  });

  it('a pause leaves both routines off; a recheck then allows a fresh decision', async () => {
    const fake = createFakeHandover({ scenario: 'ready' });
    const paused = await step(fake, 'lights', 'pause');
    if (!paused.ok) throw new Error('pause refused');
    expect(paused.report.groups[0]).toMatchObject({ phase: 'interrupted', reason: 'cancelled' });
    expect(handoverActions(paused.report, 'lights')).toEqual(['check']);
    await step(fake, 'lights', 'check');
    expect(handoverActions(await report(fake), 'lights')).toEqual(['review']);
  });

  it('access ending at the handback refuses it and every read after', async () => {
    const fake = createFakeHandover({ scenario: 'revoking' });
    await step(fake, 'lights', 'check');
    const now = await report(fake);
    expect(
      await fake.step({
        step: 'handback',
        group: 'lights',
        revision: now.revision,
        inventory: now.inventory,
      }),
    ).toEqual({ ok: false, problem: 'refused' });
    expect(await fake.read()).toEqual({ kind: 'refused' });
  });

  it('a handback whose result has no reply stays paused and unconfirmed', async () => {
    const fake = createFakeHandover({ scenario: 'lost' });
    await step(fake, 'lights', 'check');
    await step(fake, 'lights', 'handback');
    const result = await step(fake, 'lights', 'verify');
    if (!result.ok) throw new Error('verify refused');
    expect(result.report.groups[0]).toMatchObject({
      phase: 'interrupted',
      reason: 'uncertain delivery',
      returned: false,
    });
    expect(await step(fake, 'lights', 'check')).toMatchObject({ ok: true, unresolved: true });
  });

  it('refuses the report to anyone but the owner', async () => {
    const fake = createFakeHandover({ scenario: 'interrupted', owner: false });
    expect(await fake.read()).toEqual({ kind: 'refused' });
    expect(
      await fake.step({ step: 'check', group: 'lights', revision: 1, inventory: 'inv_linden_lane_1' }),
    ).toEqual({
      ok: false,
      problem: 'refused',
    });
  });

  it('a failed read, nothing proposed and something that is not a report', async () => {
    const error = createFakeHandover({ scenario: 'error' });
    await expect(error.read()).rejects.toThrow();
    expect((await error.read()).kind).toBe('report');
    const empty = createFakeHandover({ scenario: 'empty' });
    expect(await empty.read()).toEqual({ kind: 'none' });
    expect((await empty.read()).kind).toBe('report');
    const invalid = createFakeHandover({ scenario: 'invalid' });
    const read = await invalid.read();
    expect(read.kind === 'report' && parseHandoverReport(read.report)).toBe(null);
  });
});

describe('the room’s line', () => {
  it('reads the room on its own, never the owner’s report, and only says paused, unknown or nothing', async () => {
    const cases = [
      ['ready', null],
      ['active', null],
      ['interrupted', 'paused'],
      ['returning', 'paused'],
      ['outside', 'paused'],
      ['restore', 'paused'],
      ['uncertain', 'unknown'],
      ['permission', 'unknown'],
      ['recorded', 'unknown'],
    ] as const;
    for (const [scenario, shown] of cases) {
      const fake = createFakeHandover({ scenario, owner: false });
      const notice = await fake.room(FAKE_HANDOVER_ROOM);
      expect(fake.reads, scenario).toBe(0);
      const view = handoverRoomView(notice, { locale: 'en' });
      expect(view?.state ?? null, scenario).toBe(shown);
      if (view) {
        expect(view.device).toBe('Reading lamp');
        // No controller, routine or time of the owner's report reaches the room.
        expect(JSON.stringify(view)).not.toMatch(/Home Assistant|Motion|Comfort|Garage|UTC|Whombat Home/);
      }
    }
    expect(await createFakeHandover().room('kitchen')).toBeNull();
  });

  it('Check again only says what it found', () => {
    expect(handoverRoomChecked('paused', { locale: 'en' })).not.toBe(
      handoverRoomChecked('failed', { locale: 'en' }),
    );
    expect(handoverRoomChecked('unknown', { locale: 'en' })).toBe(
      handoverRoomChecked('failed', { locale: 'en' }),
    );
  });
});

describe('who gets the page', () => {
  it('ends access on a refusal, a removal or a changed role, not on a lost connection', () => {
    expect(handoverAccessEnded({ phase: 'refused', refusal: {} as never })).toBe(true);
    expect(handoverAccessEnded({ phase: 'closed', why: 'removed', since: '', retryAt: null })).toBe(true);
    expect(handoverAccessEnded({ phase: 'closed', why: 'role_changed', since: '', retryAt: null })).toBe(
      true,
    );
    expect(handoverAccessEnded({ phase: 'closed', why: 'unreachable', since: '', retryAt: null })).toBe(
      false,
    );
    expect(handoverAccessEnded({ phase: 'connecting' })).toBe(false);
  });

  it('an older Home box has no household views to carry it', () => {
    expect(householdSpoken(12)).toBe(false);
    expect(householdSpoken(13)).toBe(true);
  });
});
