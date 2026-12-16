/**
 * Running a project on the phone (docs/decisions/projects.md): the roadmap's lanes and the moves its buttons send, the
 * queue in words, merging an edit of what the assistant keeps in mind with one made elsewhere, the briefing and where
 * to start, why a waiting decision matters, what the assistant noticed and what shipped.
 */
import type {
  CodeProjectAsk,
  CodeProjectIdea,
  CodeProjectMemory,
  CodeProjectSummary,
  ProjectBoard,
  ProjectBriefing,
} from '@whombat/core';
import { at, SEED_NOW } from '@whombat/fixtures';
import { describe, expect, it } from 'vitest';
import {
  askDecision,
  briefingView,
  decisionProjects,
  enqueueBody,
  firstShipments,
  mergeMemory,
  moveToLane,
  queueSettings,
  queueWords,
  roadmap,
  shipmentDays,
  signalView,
  sinceWords,
  stepHour,
  whereToStart,
} from './projectBoard';

const TZ = 'Europe/Amsterdam';

function idea(id: string, extra: Partial<CodeProjectIdea> = {}): CodeProjectIdea {
  return {
    projectId: `prj_${id}`,
    title: id,
    state: 'roadmap',
    drafted: true,
    planId: `pln_${id}`,
    stepId: `stp_${id}`,
    approvalNumber: null,
    conversationId: 'cnv_x',
    rootId: null,
    at: at('09:00'),
    ...extra,
  } as CodeProjectIdea;
}

const memory = (patch: Partial<CodeProjectMemory> = {}): CodeProjectMemory => ({
  purpose: 'p',
  audience: 'a',
  priorities: 'r',
  decisions: 'd',
  ruledOut: '',
  ...patch,
});

function board(items: [string, ProjectBoard['items'][number]['lane'], boolean?][]): ProjectBoard {
  return {
    revision: 7,
    memory: memory(),
    queue: { enabled: true, limit: 1, startHour: 22, endHour: 7, stopOnDecision: true },
    items: items.map(([id, lane, queued]) => ({ projectId: `prj_${id}`, lane, queued: queued ?? false })),
    signals: [],
    history: [],
  } as ProjectBoard;
}

function summary(id: string, name: string, needsYou: number): CodeProjectSummary {
  return { project: { id: `cdp_${id}`, name }, needsYou } as unknown as CodeProjectSummary;
}

describe('the roadmap', () => {
  it('joins the board to the ideas, skips work, and puts an unplaced idea at the end of Later', () => {
    const b = board([
      ['work', 'now'],
      ['a', 'next', true],
      ['gone', 'next'],
      ['b', 'next'],
      ['c', 'later'],
      ['d', 'aside'],
    ]);
    const lanes = roadmap(b, [idea('a'), idea('b'), idea('c'), idea('d'), idea('new')]);
    expect(lanes.now).toEqual([]);
    expect(lanes.next.map((r) => [r.idea.title, r.queued])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(lanes.later.map((r) => r.idea.title)).toEqual(['c', 'new']);
    expect(lanes.aside.map((r) => r.idea.title)).toEqual(['d']);
  });

  it('moves past the visible neighbour, counting the lane after the idea is taken out', () => {
    const b = board([
      ['a', 'next'],
      ['hidden', 'next'],
      ['b', 'next'],
      ['c', 'next'],
    ]);
    const [a, bRow, c] = roadmap(b, [idea('a'), idea('b'), idea('c')]).next;
    expect(a?.up).toBeNull();
    // Down from a lands after b, which sits at 2 in the full lane.
    expect(a?.down).toMatchObject({ action: 'move', lane: 'next', index: 2, revision: 7 });
    // Up from b takes a's place.
    expect(bRow?.up).toMatchObject({ projectId: 'prj_b', index: 0 });
    expect(c?.down).toBeNull();
    expect(c?.up).toMatchObject({ projectId: 'prj_c', index: 2 });
  });

  it('puts a moved idea at the end of its new lane, and approves one version of a drafted plan', () => {
    const b = board([
      ['a', 'next'],
      ['b', 'later'],
      ['c', 'later'],
    ]);
    const row = roadmap(b, [idea('a'), idea('b'), idea('c')]).next[0];
    if (!row) throw new Error('no row');
    expect(moveToLane(b, row, 'later')).toEqual({
      revision: 7,
      action: 'move',
      projectId: 'prj_a',
      lane: 'later',
      index: 2,
    });
    expect(enqueueBody(b, idea('a', { at: at('08:12') }))).toMatchObject({
      action: 'enqueue',
      planId: 'pln_a',
      stepId: 'stp_a',
      expectedAt: at('08:12'),
    });
    expect(enqueueBody(b, idea('a', { drafted: false }))).toBeNull();
  });
});

describe('the queue', () => {
  const words = (q: Partial<ProjectBoard['queue']>) =>
    queueWords({ ...board([]).queue, ...q }, 'Neo', SEED_NOW, TZ, 'en');

  it('says the hours: all day, overnight, or a span', () => {
    expect(words({ startHour: 9, endHour: 9 }).how).toBe('One project at a time, at any hour');
    expect(words({ limit: 2 }).how).toBe('Up to two projects at once, from 22:00 to 07:00, overnight');
    expect(words({ startHour: 9, endHour: 17 }).how).toContain('from 09:00 to 17:00');
    expect(words({ stopOnDecision: false }).stops).toBeNull();
    expect(words({ enabled: false }).how).toBeNull();
    expect(stepHour(23, 1)).toBe(0);
    expect(stepHour(0, -1)).toBe(23);
  });

  it('says when a one-off turns off, and never sends that end back', () => {
    const q = { ...board([]).queue, expiresAt: at('07:00', 1) };
    expect(queueWords(q, 'Neo', SEED_NOW, TZ, 'en').expires).toBe(
      'Just this once: it turns off tomorrow at 07:00.',
    );
    expect(queueWords(board([]).queue, 'Neo', SEED_NOW, TZ, 'en').expires).toBeNull();
    expect(queueSettings(q)).not.toHaveProperty('expiresAt');
  });
});

describe('merging what the assistant keeps in mind', () => {
  it('keeps the person’s words, takes other changes, and names the fields both changed', () => {
    const base = memory();
    const mine = memory({ purpose: 'mine', priorities: 'mine too' });
    const theirs = memory({ audience: 'theirs', priorities: 'theirs' });
    expect(mergeMemory(base, mine, theirs)).toEqual({
      memory: memory({ purpose: 'mine', audience: 'theirs', priorities: 'mine too' }),
      conflicts: ['priorities'],
    });
    // The same change on both sides is no conflict.
    expect(mergeMemory(base, memory({ decisions: 'x' }), memory({ decisions: 'x' })).conflicts).toEqual([]);
  });
});

describe('since the last visit', () => {
  const projects = [summary('w', 'Whombat', 0), summary('f', 'Fusebox', 0)];
  const briefing = (updates: Partial<ProjectBriefing['updates'][number]>[]): ProjectBriefing =>
    ({
      since: at('18:20', -1),
      at: at('11:00'),
      updates: updates.map((u) => ({ landed: 0, beta: 0, finished: 0, failed: 0, title: null, ...u })),
    }) as ProjectBriefing;

  it('says each project’s changes, leaving out quiet and unknown ones', () => {
    const view = briefingView(
      briefing([
        { codeProjectId: 'cdp_w', landed: 3, beta: 1, title: 'Settle threads' },
        { codeProjectId: 'cdp_f', failed: 1 },
        { codeProjectId: 'cdp_gone', landed: 2 },
        { codeProjectId: 'cdp_f' },
      ]) as ProjectBriefing,
      projects,
      SEED_NOW,
      TZ,
      'en',
    );
    expect(view.since).toBe('Since yesterday 18:20');
    expect(view.lines.map((l) => [l.name, l.counts, l.latest, l.failed])).toEqual([
      ['Whombat', '3 landed and 1 reached Beta', 'Latest: “Settle threads”', false],
      ['Fusebox', '1 failed', null, true],
    ]);
    expect(sinceWords(at('08:00'), SEED_NOW, TZ, 'en')).toBe('Since 08:00 today');
    expect(sinceWords(at('08:00', -3), SEED_NOW, TZ, 'nl')).toMatch(/^Sinds \S+ 08:00$/);
  });

  it('starts where decisions wait, else where something failed', () => {
    const failed = briefing([{ codeProjectId: 'cdp_f', failed: 2 }]);
    expect(whereToStart(projects, failed, 'en')).toMatchObject({
      codeProjectId: 'cdp_f',
      text: 'Start with Fusebox: 2 things failed there.',
    });
    const waiting = [summary('w', 'Whombat', 1), summary('f', 'Fusebox', 3)];
    expect(decisionProjects(waiting).map((p) => p.project.name)).toEqual(['Fusebox', 'Whombat']);
    expect(whereToStart(waiting, failed, 'en').text).toBe(
      'Start with Fusebox: 3 decisions wait for you there.',
    );
    expect(whereToStart(projects, null, 'en')).toMatchObject({ codeProjectId: null });
  });
});

describe('why a decision matters', () => {
  const ask = (kind: CodeProjectAsk['kind'], state: CodeProjectAsk['state']) =>
    ({ kind, state, threadTitle: 'Make chat open faster' }) as CodeProjectAsk;

  it('keeps plans, permissions and the person’s own questions in T3 Code', () => {
    expect(askDecision(ask('plan', 'handed'), 'Neo', 'en').advice).toContain('T3 Code');
    expect(askDecision(ask('permission', 'shown'), 'Neo', 'en').advice).toContain('T3 Code');
    expect(askDecision(ask('question', 'shown'), 'Neo', 'en').advice).toContain('T3 Code');
    const handed = askDecision(ask('question', 'handed'), 'Neo', 'en');
    expect(handed.impact).toContain('“Make chat open faster”');
    expect(handed.advice).not.toContain('T3 Code');
    expect(handed.ifLeft).toContain('Neo');
  });
});

describe('what the assistant noticed and what shipped', () => {
  it('says a signal as maybe, with the titles it is about', () => {
    const one = signalView({ kind: 'stalled', titles: ['Projects place'] }, 'Neo', 'en');
    expect(one.text).toBe('“Projects place” seems stuck.');
    expect(one.advice).toContain('Neo');
    const two = signalView({ kind: 'overlap', titles: ['A', 'B'] }, 'Neo', 'en');
    expect(two.text).toBe('“A” and “B” may overlap.');
    expect(two.fill).toBe('About “A” and “B”: ');
  });

  it('puts what shipped under its day, newest first, and keeps the first few', () => {
    const days = shipmentDays(
      [
        { title: 'Old', at: at('10:00', -2), url: null, stage: 'finished', tryUrl: null },
        { title: 'Landed', at: at('10:52'), url: 'u', stage: 'waiting_beta', tryUrl: null },
        { title: 'Beta', at: at('11:05'), url: null, stage: 'beta', tryUrl: 't' },
      ],
      SEED_NOW,
      TZ,
      'en',
    );
    expect(days.map((d) => d.rows.map((r) => r.title))).toEqual([['Beta', 'Landed'], ['Old']]);
    expect(days[0]?.day).toMatch(/^Today/);
    expect(days[0]?.rows[1]?.when).toBe('Landed 10:52, on its way to Beta');
    expect(days[0]?.rows[0]?.report).toBe('Problem with “Beta”: ');
    expect(firstShipments(days, 2).map((d) => d.rows.length)).toEqual([2]);
  });
});
