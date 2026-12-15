import type { CodeProjectSummary, CodeThreadCard, CodeToday } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  CODE_SIDEBAR_ROWS_MAX,
  codeProjectDot,
  codeProjectsMissing,
  codeProjectsSplit,
  codeSidebarSection,
  codeTileCount,
  codeTilesShown,
  lightWay,
  ownCardsShown,
} from './codeProjects';

const count = (today: number, week = today) => ({ today, week });

const today = (over: Partial<CodeToday> = {}): CodeToday => ({
  day: '2026-12-15',
  timeZone: 'Europe/Amsterdam',
  landed: { ...count(3, 20), byPr: 2 },
  fixes: count(1, 5),
  features: count(1, 4),
  pending: 0,
  issues: count(2, 6),
  beta: null,
  settled: count(4, 30),
  github: true,
  asOf: null,
  ...over,
});

const summary = (id: string, over: Partial<CodeProjectSummary> = {}): CodeProjectSummary => ({
  project: {
    id: id as CodeProjectSummary['project']['id'],
    t3ProjectId: `prj_${id}`,
    name: id,
    repo: null,
    beta: false,
    url: null,
    alsoIn: [],
  },
  busy: false,
  line: null,
  today: today(),
  needsYou: 0,
  atWork: 0,
  work: [],
  lastAt: null,
  ...over,
});

const thread = (id: string, parent: string | null = null): CodeThreadCard => ({
  threadId: id,
  title: id,
  url: null,
  origin: parent ? 'other_agent' : 'person',
  state: 'shown',
  status: 'working',
  stage: null,
  activity: null,
  activityAt: null,
  program: null,
  branch: null,
  since: '2026-12-15T09:00:00Z',
  handedAt: null,
  parentThreadId: parent,
  pullRequest: null,
});

describe('codeProjectsMissing', () => {
  it('is a Whombat without the place, never another error', () => {
    expect(codeProjectsMissing({ code: 'unknown_op' })).toBe(true);
    expect(codeProjectsMissing({ status: 501 })).toBe(true);
    expect(codeProjectsMissing({ status: 500 })).toBe(false);
    expect(codeProjectsMissing(null)).toBe(false);
  });
});

describe('codeProjectDot', () => {
  it('waits before it works, and is calm with nothing on it', () => {
    expect(codeProjectDot({ needsYou: 1, atWork: 2, busy: true })).toBe('wait');
    expect(codeProjectDot({ needsYou: 0, atWork: 2, busy: true })).toBe('work');
    expect(codeProjectDot({ needsYou: 0, atWork: 0, busy: false })).toBe('idle');
  });
});

describe('codeSidebarSection', () => {
  it('names the busy projects, at most five, and folds the rest', () => {
    const busy = Array.from({ length: 7 }, (_, i) => summary(`cdp_b${i}`, { busy: true, atWork: 1 }));
    const calm = [summary('cdp_calm')];
    const section = codeSidebarSection([...busy, ...calm], 'cdp_b1');
    expect(section.rows).toHaveLength(CODE_SIDEBAR_ROWS_MAX);
    expect(section.rows.find((r) => r.selected)?.id).toBe('cdp_b1');
    expect(section.folded).toBe(3);
    expect(section.foldedCalm).toBe(false);
  });

  it('says the folded projects are calm when every busy one has its row', () => {
    const section = codeSidebarSection([summary('cdp_a', { busy: true, atWork: 2 }), summary('cdp_b')], null);
    expect(section.rows.map((r) => [r.id, r.count])).toEqual([['cdp_a', 2]]);
    expect(section).toMatchObject({ folded: 1, foldedCalm: true });
  });

  it('leaves quiet projects out of the folded row', () => {
    const section = codeSidebarSection(
      [summary('cdp_a', { busy: true, atWork: 1 }), summary('cdp_b'), summary('cdp_c', { quiet: true })],
      null,
    );
    expect(section).toMatchObject({ folded: 1, foldedCalm: true });
  });

  it('names the starred calm projects after the busy ones', () => {
    const star = (id: string) => summary(id, { project: { ...summary(id).project, favorite: true } });
    const section = codeSidebarSection(
      [summary('cdp_a', { busy: true, atWork: 1 }), star('cdp_s'), summary('cdp_b')],
      null,
    );
    expect(section.rows.map((r) => r.id)).toEqual(['cdp_a', 'cdp_s']);
    expect(section).toMatchObject({ folded: 1, foldedCalm: true });
  });
});

describe('codeProjectsSplit', () => {
  it('folds the quiet projects under the rest, in the server’s order', () => {
    const split = codeProjectsSplit([
      summary('cdp_a'),
      summary('cdp_b', { quiet: true }),
      summary('cdp_c', { quiet: false }),
      summary('cdp_d', { quiet: true }),
    ]);
    expect(split.shown.map((p) => p.project.id)).toEqual(['cdp_a', 'cdp_c']);
    expect(split.quiet.map((p) => p.project.id)).toEqual(['cdp_b', 'cdp_d']);
  });
});

describe('lightWay', () => {
  it('shows Beta only where Beta counts', () => {
    expect(lightWay('checks', false).map((s) => [s.stage, s.state])).toEqual([
      ['building', 'done'],
      ['checks', 'now'],
      ['landing', 'next'],
    ]);
    expect(lightWay('beta', true).map((s) => s.state)).toEqual(['done', 'done', 'done', 'now']);
  });

  it('has every stop still to come before anything is built', () => {
    expect(lightWay(null, true).every((s) => s.state === 'next')).toBe(true);
  });

  it('shows a thread past landing on a project without Beta with landing done', () => {
    expect(lightWay('beta', false).map((s) => [s.stage, s.state])).toEqual([
      ['building', 'done'],
      ['checks', 'done'],
      ['landing', 'done'],
    ]);
  });
});

describe('codeTilesShown', () => {
  it('shows GitHub’s numbers with GitHub and Reached Beta only where it counts', () => {
    expect(codeTilesShown(today())).toEqual(['landed', 'fixes', 'features', 'issues', 'settled']);
    expect(codeTilesShown(today({ beta: count(1, 2) }))).toContain('beta');
    expect(codeTilesShown(today({ github: false }))).toEqual(['settled']);
  });

  it('reads a tile’s numbers for today and the week', () => {
    expect(codeTileCount(today(), 'landed')).toEqual({ today: 3, week: 20 });
    expect(codeTileCount(today(), 'beta')).toEqual({ today: 0, week: 0 });
  });
});

describe('ownCardsShown', () => {
  it('counts only the person’s own threads towards the cards and folds the rest with the ones not sent', () => {
    const own = [thread('a'), thread('a1', 'a'), thread('b'), thread('c')];
    expect(ownCardsShown(own, 4, 2)).toEqual({ cards: [own[0], own[2]], folded: 5 });
    expect(ownCardsShown(own, 0, 8).folded).toBe(0);
  });

  it('shows another agent’s thread on its own when its parent isn’t there, and under a handed thread when it is', () => {
    const own = [thread('a'), thread('x1', 'x'), thread('h1', 'h')];
    expect(ownCardsShown(own, 0, 8).cards.map((c) => c.threadId)).toEqual(['a', 'x1', 'h1']);
    expect(ownCardsShown(own, 0, 8, [thread('h')]).cards.map((c) => c.threadId)).toEqual(['a', 'x1']);
  });
});
