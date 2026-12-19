/**
 * The dashboard's Automation activity and Temporary changes (Home API 2.38): runs newest first from each automation's
 * last run; a held light with Resume and Extend only while Home allows them and the read is current; the workflows'
 * holds with Resume only where this person may end them; and nothing at all from an older Home box. Built from the
 * contract's own examples.
 */

import {
  type LogicalTarget,
  type RuleDetail,
  type RuleRow,
  type RuleRun,
  type TargetRequest,
  TargetsPage,
  type WorkflowsOutput,
  WorkflowsSummary,
} from '@whombat/home-api/v2';
import {
  CALL_EXAMPLES,
  CLIMATE_HOLDS,
  RULE_IDS,
  TARGET_CALL_EXAMPLES,
  WATER_SUMMARY,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { newControlRequest } from '../homeBox/control';
import { DASH_ROUTINES_WORDS, dashRoutinesWords } from '../i18n/messages/dashRoutines';
import {
  DASH_HOLD_EXTEND_SECONDS,
  type DashTargetPages,
  dashActivityView,
  dashHoldsOrder,
  dashReviewAnswer,
  dashReviewText,
  dashRunDetailView,
  dashTargetChoiceFits,
  dashTargetHolds,
  dashWorkflowHolds,
} from './dashRoutines';
import { homeWorkflowDuration, homeWorkflowsAccess } from './workflows';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const rules = CALL_EXAMPLES.rules.output.rules as unknown as RuleRow[];

describe('Automation activity', () => {
  it('lists runs newest first, one per automation, and leaves out those that never ran', () => {
    const view = dashActivityView(rules, { ...o, now: new Date('2026-12-12T18:00:00+01:00') });
    expect(view.rows.map((r) => r.rule)).toEqual([RULE_IDS.energy, RULE_IDS.livingSun]);
    expect(view.rows[0]?.time).toContain('14:30');
    expect(view.rows[0]?.glyph).toBe('program');
    expect(view.rows.every((r) => r.line.length > 0)).toBe(true);
    expect(view.today).toBe(true);
  });

  it('says Today only when every run listed was today, and keeps to the most it shows', () => {
    const view = dashActivityView(rules, { ...o, now: new Date('2026-12-13T09:00:00+01:00') });
    expect(view.today).toBe(false);
    expect(dashActivityView(rules, o, 1).rows).toHaveLength(1);
    expect(dashActivityView([], o).rows).toEqual([]);
  });

  it('opens a run with what it sent, and nothing for a run no longer kept', () => {
    const runs = CALL_EXAMPLES['rules.runs'].output.runs as unknown as RuleRun[];
    const first = runs[0] as RuleRun;
    const row = rules.find((r) => r.rule === RULE_IDS.livingSun) as RuleRow;
    const detail = {
      ...row,
      body: { kind: 'steps', do: [] },
      settings: [],
      runs: [],
    } as unknown as RuleDetail;
    const view = dashRunDetailView(detail, runs, first.run, o);
    expect(view?.says).toBe(row.says);
    expect(view?.sent).toHaveLength(first.sent.length);
    expect(dashRunDetailView(detail, runs, 'hn_notkeptaaaaaaaaa', o)).toBeNull();
  });
});

describe('Temporary changes: lights and blinds Home holds', () => {
  const page = TargetsPage.parse(TARGET_CALL_EXAMPLES.targets.output);
  const at = Date.parse(page.at);
  const read = (p: TargetsPage = page): DashTargetPages => ({ pages: [{ page: p, receivedAt: at }] });

  it('lists a held light with its end, Resume and Extend while the read is current', () => {
    const [row] = dashTargetHolds(13, read(), at + 60_000, o);
    expect(row?.name).toBe('Reading lamp');
    expect(row?.lit).toBe(true);
    expect(row?.until).toContain('15:32');
    expect(row?.resumes).not.toBeNull();
    expect(row?.resume).toMatchObject({ source: 'target', kind: 'resume' });
    expect(row?.extend).toMatchObject({
      source: 'target',
      request: { choice: { kind: 'extend', seconds: DASH_HOLD_EXTEND_SECONDS } },
    });
  });

  it('offers nothing once the read expired, and drops a hold that ended', () => {
    const [stale] = dashTargetHolds(13, read(), Date.parse(page.expires) + 1, o);
    expect(stale?.resume).toBeNull();
    expect(stale?.extend).toBeNull();
    const target = page.targets[0];
    if (!target?.hold) throw new Error('example has a hold');
    const ended = {
      ...page,
      targets: [{ ...target, hold: { ...target.hold, end: { kind: 'timer' as const, at: page.at } } }],
    };
    expect(dashTargetHolds(13, read(ended), at, o)).toEqual([]);
  });

  it('offers only what the hold allows, and nothing from a Home box below 2.13', () => {
    const target = page.targets[0];
    if (!target?.hold) throw new Error('example has a hold');
    const noExtend = { ...page, targets: [{ ...target, hold: { ...target.hold, extend: false } }] };
    const [row] = dashTargetHolds(13, read(noExtend), at, o);
    expect(row?.resume).not.toBeNull();
    expect(row?.extend).toBeNull();
    expect(dashTargetHolds(12, read(), at, o)).toEqual([]);
  });
});

describe('Temporary changes: Home’s clock, a quiet light and what Home reviews', () => {
  const w = dashRoutinesWords('en').holds;
  const page = TargetsPage.parse(TARGET_CALL_EXAMPLES.targets.output);
  const at = Date.parse(page.at);
  const lamp = page.targets[0] as LogicalTarget;
  const hold = lamp.hold as NonNullable<LogicalTarget['hold']>;
  const iso = (ms: number) => new Date(ms).toISOString();
  // This device's clock is nowhere near Home's: only the time since the page arrived counts.
  const RECEIVED = 1_000_000;
  const read = (
    change: Partial<LogicalTarget>,
    clock: 'trusted' | 'untrusted' = 'trusted',
  ): DashTargetPages => ({
    pages: [{ page: { ...page, clock, targets: [{ ...lamp, ...change }] }, receivedAt: RECEIVED }],
  });
  const ending = (ms: number) => ({ hold: { ...hold, end: { kind: 'timer' as const, at: iso(ms) } } });
  const after = (ms: number) => RECEIVED + ms;
  const timeOfDay = /\d{1,2}[:.]\d{2}/;

  it('never says on or off, or lights up, a light whose reading went old', () => {
    const old = {
      ...lamp.state,
      freshness: { state: 'fresh' as const, at: page.at, validUntil: iso(at + 30_000) },
    };
    const [row] = dashTargetHolds(46, read({ state: old }), after(60_000), o);
    expect(row?.line).toContain(w.origin.yours);
    expect(row?.line).not.toContain(w.state.on);
    expect(row?.lit).toBe(false);
    const stale = {
      ...lamp.state,
      freshness: { state: 'stale' as const, at: page.at, validUntil: page.expires },
    };
    const [quiet] = dashTargetHolds(46, read({ state: stale }), after(1000), o);
    expect(quiet?.line).not.toContain(w.state.on);
    expect(quiet?.lit).toBe(false);
  });

  it('while Home’s clock isn’t set, says the time left on Home’s clock, never a time of day, and offers no Extend', () => {
    const [row] = dashTargetHolds(46, read(ending(at + 3_600_000), 'untrusted'), after(60_000), o);
    const left = homeWorkflowDuration(3540, o);
    expect(row?.until).not.toMatch(timeOfDay);
    expect(row?.until).toContain(left);
    expect(row?.resumes).toContain(left);
    expect(row?.resume).toMatchObject({ source: 'target', kind: 'resume' });
    expect(row?.extend).toBeNull();
    // The same hold with the clock set keeps its time of day and its Extend.
    const [set] = dashTargetHolds(46, read(ending(at + 3_600_000)), after(60_000), o);
    expect(set?.until).toContain('15:32');
    expect(set?.extend).not.toBeNull();
  });

  it('keeps a hold Home still reports after its end: not known while the clock isn’t set, Resume only as Home allows', () => {
    const [row] = dashTargetHolds(46, read(ending(at - 60_000), 'untrusted'), after(1000), o);
    expect(row?.key).toBe(`target:${lamp.target}`);
    expect(row?.until).toBe(w.untilUnknown);
    expect(row?.resumes).toBeNull();
    expect(row?.ends).toBeNull();
    expect(row?.resume).toMatchObject({ kind: 'resume' });
    expect(row?.extend).toBeNull();
    const noResume = {
      hold: { ...hold, resume: false, end: { kind: 'timer' as const, at: iso(at - 60_000) } },
    };
    const [kept] = dashTargetHolds(46, read(noResume, 'untrusted'), after(1000), o);
    expect(kept?.resume).toBeNull();
  });

  it('omits a timed hold when Home can vouch for the end having passed', () => {
    expect(dashTargetHolds(46, read(ending(at - 60_000)), after(1000), o)).toEqual([]);
  });

  it('checks a choice against the current read and Home’s clock before anything is asked or sent', () => {
    const extend = {
      target: lamp.target,
      revision: lamp.revision,
      choice: { kind: 'extend' as const, seconds: 3600 },
    };
    const resume = { ...extend, choice: { kind: 'resume' as const } };
    const later = ending(at + 3_600_000);
    expect(dashTargetChoiceFits(46, read(later), after(1000), extend)).toBe(true);
    expect(dashTargetChoiceFits(46, read(later, 'untrusted'), after(1000), extend)).toBe(false);
    expect(dashTargetChoiceFits(46, read(later, 'untrusted'), after(1000), resume)).toBe(true);
    expect(
      dashTargetChoiceFits(46, read(later), after(1000), { ...resume, revision: lamp.revision + 1 }),
    ).toBe(false);
    expect(dashTargetChoiceFits(46, read(later), Date.parse(page.expires) - at + RECEIVED, resume)).toBe(
      false,
    );
  });

  it('takes only Home’s review of exactly what was asked', () => {
    const asked: TargetRequest = {
      target: lamp.target,
      revision: lamp.revision,
      request: newControlRequest(),
      choice: { kind: 'extend', seconds: 3600 },
    };
    const review = (request: unknown) => ({
      status: 'review',
      review: newControlRequest(),
      request,
      expires: page.expires,
      current: hold.end,
      proposed: { kind: 'timer', at: iso(at + 7_200_000) },
      confirm: true,
    });
    expect(dashReviewAnswer(asked, review(asked))?.request).toEqual(asked);
    const others: unknown[] = [
      { ...asked, revision: asked.revision + 1 },
      { ...asked, request: newControlRequest() },
      { ...asked, target: 'ht_hallwaylightaaaa' },
      { ...asked, choice: { kind: 'extend', seconds: 7200 } },
      { ...asked, choice: { kind: 'resume' } },
      { ...asked, proposal: newControlRequest() },
    ];
    for (const other of others) expect(dashReviewAnswer(asked, review(other))).toBeNull();
    expect(dashReviewAnswer(asked, { status: 'refused', problem: 'changed' })).toBeNull();
    expect(dashReviewAnswer(asked, 'nonsense')).toBeNull();
    const resume: TargetRequest = { ...asked, choice: { kind: 'resume' } };
    expect(dashReviewAnswer(resume, review(resume))).not.toBeNull();
    expect(dashReviewAnswer(resume, review(asked))).toBeNull();
  });

  it('words Home’s proposed end on Home’s clock, and never as a time of day while it isn’t set', () => {
    const asked: TargetRequest = {
      target: lamp.target,
      revision: lamp.revision,
      request: newControlRequest(),
      choice: { kind: 'extend', seconds: 3600 },
    };
    const reviewed = dashReviewAnswer(asked, {
      status: 'review',
      review: newControlRequest(),
      request: asked,
      expires: page.expires,
      current: hold.end,
      proposed: { kind: 'timer', at: iso(at + 7_200_000) },
      confirm: true,
    });
    if (!reviewed) throw new Error('the review matches');
    // Home's day, whatever day this device thinks it is.
    const set = dashReviewText(
      'extend',
      'Reading lamp',
      reviewed,
      read(ending(at + 3_600_000)),
      after(1000),
      o,
    );
    expect(set).toContain('16:32');
    expect(set).not.toMatch(/Dec/);
    const unset = dashReviewText('extend', 'Reading lamp', reviewed, read({}, 'untrusted'), after(1000), o);
    expect(unset).not.toMatch(timeOfDay);
  });
});

describe('Temporary changes: the workflows', () => {
  const holds = CLIMATE_HOLDS as unknown as WorkflowsOutput;
  const now = Date.parse(CLIMATE_HOLDS.checked);
  const summary = WorkflowsSummary.parse({ ...WATER_SUMMARY, kind: 'climate', revision: 12 });
  const v33 = { major: 2, minor: 33 } as const;
  const as = (role: 'owner' | 'member') =>
    homeWorkflowsAccess(v33, 'climate', { role, route: 'home_network', connected: true });

  it('lists an override with its end and the owner’s Resume; it only rehearses', () => {
    const [row] = dashWorkflowHolds({
      kind: 'climate',
      pages: [holds],
      summary,
      access: as('owner'),
      now,
      o,
    });
    expect(row?.until).toContain('21:00');
    expect(row?.rehearsal).toBe(true);
    expect(row?.extend).toBeNull();
    expect(row?.resume).toMatchObject({
      source: 'workflow',
      revision: 12,
      offer: { action: 'climate.override', equipment: 'bedroom-valve', end: true },
    });
  });

  it('gives a member no Resume without a grant, and drops a hold that ended', () => {
    const [row] = dashWorkflowHolds({
      kind: 'climate',
      pages: [holds],
      summary,
      access: as('member'),
      now,
      o,
    });
    expect(row?.resume).toBeNull();
    const later = Date.parse('2026-12-17T21:00:01+01:00');
    expect(
      dashWorkflowHolds({ kind: 'climate', pages: [holds], summary, access: as('owner'), now: later, o }),
    ).toEqual([]);
  });

  it('orders every hold by when it ends, unknown ends last', () => {
    const base = { name: '', glyph: 'other', lit: false, line: '', until: '', resumes: null } as const;
    const row = (key: string, ends: number | null) => ({
      ...base,
      key,
      ends,
      resume: null,
      extend: null,
      rehearsal: false,
    });
    expect(dashHoldsOrder([row('a', null), row('b', 20), row('c', 10)]).map((r) => r.key)).toEqual([
      'c',
      'b',
      'a',
    ]);
  });
});

describe('the words', () => {
  it('keeps every placeholder in Dutch', () => {
    for (const [key, en] of Object.entries(DASH_ROUTINES_WORDS.en)) {
      const nl = DASH_ROUTINES_WORDS.nl[key];
      expect(nl, key).toBeDefined();
      const holes = (text: unknown) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(holes(nl), key).toEqual(holes(en));
    }
  });
});
