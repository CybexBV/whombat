/**
 * The dashboard's Automation activity and Temporary changes (Home API 2.38): runs newest first from each automation's
 * last run; a held light with Resume and Extend only while Home allows them and the read is current; the workflows'
 * holds with Resume only where this person may end them; and nothing at all from an older Home box. Built from the
 * contract's own examples.
 */

import {
  type RuleDetail,
  type RuleRow,
  type RuleRun,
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
import { DASH_ROUTINES_WORDS } from '../i18n/messages/dashRoutines';
import {
  DASH_HOLD_EXTEND_SECONDS,
  type DashTargetPages,
  dashActivityView,
  dashHoldsOrder,
  dashRunDetailView,
  dashTargetHolds,
  dashWorkflowHolds,
} from './dashRoutines';
import { homeWorkflowsAccess } from './workflows';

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
