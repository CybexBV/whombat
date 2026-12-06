import { describe, expect, it } from 'vitest';
import { FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_OLDER, FIXTURE_FLOWS_VIEW_PIPELINE } from './fixtures';
import {
  activeCouncilsOf,
  dashPhase,
  evalCubic,
  flowsOf,
  middleLayout,
  ribbonPath,
  ribbonWidth,
  seatOrder,
  spotlightNodes,
  streamsOf,
  UPPER_H,
  UPPER_Y,
  WAY_BETA_BOX,
  WAY_BETA_DOT,
  WAY_RELEASE_BAR,
  WAY_RIVER_BOX,
  WAY_X0,
  WAY_XT,
  wayAppBar,
  wayRailBox,
  wayRowBox,
  wayRowY,
  wayStreamsOf,
  X0,
  XT,
} from './flowsLayout';
import { etaText, jobEtaS, newsText, nowSentence, shortCount } from './flowsText';
import { type WayVisuals, wayVisualsNeedFrames } from './flowsWayDraw';
import type { DeskFlowSeat, DeskFlowsView, DeskFlowThread } from './types';
import { changesInOrder } from './wayText';
import { screenWords } from './words';

describe('the Software page’s flow streams', () => {
  it('run as pure left-to-right cubic beziers that leave level and arrive level', () => {
    expect(ribbonPath(228, 149, 332, 104)).toBe('M 228 149 C 284.2 149 275.8 104 332 104');
    const mid = evalCubic(
      { x: 228, y: 149 },
      { x: 284.2, y: 149 },
      { x: 275.8, y: 104 },
      { x: 332, y: 104 },
      0.5,
    );
    expect(mid.x).toBeCloseTo(280, 1);
    expect(mid.y).toBeCloseTo(126.5, 1);
  });

  it('scale stroke width with tokens a second and stay calm where unmeasured', () => {
    expect(ribbonWidth(0)).toBe(1.5);
    expect(ribbonWidth(10)).toBeLessThan(ribbonWidth(1000));
    expect(ribbonWidth(1e9)).toBe(5);
    expect(ribbonWidth(undefined)).toBe(1.5);
  });

  it('give each stream a deterministic starting phase in [0, 1)', () => {
    const keys = [
      'claude|row:th_a',
      'claude|row:th_b',
      'claude|council',
      'openai|row:th_c',
      'gemini|council',
    ];
    const phases = keys.map(dashPhase);
    expect(new Set(phases).size).toBe(keys.length);
    for (const p of phases) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThan(1);
    }
    expect(keys.map(dashPhase)).toEqual(phases);
  });

  it('stack departing and arriving ports cleanly and merge Whombat + Elsewhere into one Whombat card stream', () => {
    const s = streamsOf(
      [
        { who: 'claude', to: 'row:a', rate: 100 },
        { who: 'claude', to: 'council', rate: 100 },
        { who: 'gemini', to: 'row:a', rate: 100 },
        { who: 'claude', to: 'whombat', rate: 50 },
        { who: 'claude', to: 'elsewhere', rate: 50 },
      ],
      (who) => (who === 'claude' ? 149 : 461),
      (flow) =>
        flow.to === 'council'
          ? { at: 'council', kind: 'council', y: 450 }
          : flow.to === 'row:a'
            ? { at: 'row:a', kind: 'thread', y: 104 }
            : { at: 'whombat', kind: 'whombat', y: 340 },
    );
    expect(s.map((x) => x.key).sort()).toEqual([
      'claude|council',
      'claude|row:a',
      'claude|whombat',
      'gemini|row:a',
    ]);
    const byKey = new Map(s.map((x) => [x.key, x]));
    // Every stream leaves X0 and reaches XT directly left-to-right.
    for (const item of s) {
      expect(item.p0.x).toBe(X0);
      expect(item.p3.x).toBe(XT);
    }
    // Out of Claude: row above, whombat middle, council bottom.
    expect(byKey.get('claude|row:a')?.p0.y).toBeLessThan(byKey.get('claude|whombat')?.p0.y ?? -1);
    expect(byKey.get('claude|whombat')?.p0.y).toBeLessThan(byKey.get('claude|council')?.p0.y ?? -1);
    // Into row:a: Claude arrives above Gemini.
    expect(byKey.get('claude|row:a')?.p3.y).toBeLessThan(byKey.get('gemini|row:a')?.p3.y ?? -1);
    // Whombat + Elsewhere merged to combined rate 100.
    expect(byKey.get('claude|whombat')?.rate).toBe(100);
    expect(byKey.get('claude|whombat')?.width).toBe(ribbonWidth(100));
    // Unplaced targets produce no stream.
    expect(
      streamsOf(
        [{ who: 'openai', to: 'elsewhere', rate: 5 }],
        () => 305,
        () => undefined,
      ),
    ).toEqual([]);
  });

  it('seat the elders in maker order, keeping council order within a maker', () => {
    const seat = (name: string, who: DeskFlowSeat['who']): DeskFlowSeat => ({
      name,
      model: name,
      who,
      elder: 'scholar',
      pose: 'thinking',
    });
    const seats = [
      seat('Opus', 'claude'),
      seat('Other', 'other'),
      seat('Sol', 'openai'),
      seat('Fable', 'claude'),
      seat('Neon', 'gemini'),
    ];
    expect(seatOrder(seats).map((s) => s.name)).toEqual(['Opus', 'Fable', 'Sol', 'Neon', 'Other']);
  });
});

describe('where the tokens flow on the Software page', () => {
  it('takes the runtime’s inflows and sinks, and draws none from a maker without a card or with no tokens', () => {
    const flows = flowsOf(
      {
        ...FIXTURE_FLOWS_VIEW,
        sinks: { whombat: [{ from: 'claude', rate: 0 }], elsewhere: [{ from: 'openai', rate: 3 }] },
        makers: FIXTURE_FLOWS_VIEW.makers.filter((m) => m.id !== 'gemini'),
      },
      [],
    );
    expect(flows.filter((x) => x.who === 'gemini')).toEqual([]);
    expect(flows.find((x) => x.to === 'elsewhere')).toEqual({ who: 'openai', to: 'elsewhere', rate: 3 });
    expect(flows.some((x) => x.to === 'whombat')).toBe(false);
    expect(flows.find((x) => x.to === 'row:th_house6')).toEqual({
      who: 'claude',
      to: 'row:th_house6',
      rate: 255,
    });
  });

  it('shares a maker’s coding tokens over its work for an older runtime, the council’s seats as one card', () => {
    const view = {
      ...FIXTURE_FLOWS_VIEW_OLDER,
      council: FIXTURE_FLOWS_VIEW_OLDER.council && {
        ...FIXTURE_FLOWS_VIEW_OLDER.council,
        seats: [
          ...FIXTURE_FLOWS_VIEW_OLDER.council.seats,
          {
            name: 'Fable',
            model: 'Claude Fable 5.2',
            who: 'claude' as const,
            elder: 'wanderer' as const,
            pose: 'thinking' as const,
          },
        ],
      },
    };
    const flows = flowsOf(view, view.council?.seats ?? []);
    expect(flows.find((x) => x.who === 'claude' && x.to === 'council')?.rate).toBe(408);
    expect(flows.find((x) => x.to === 'row:th_finance')?.rate).toBe(204);
    expect(flows.find((x) => x.to === 'whombat')).toEqual({ who: 'claude', to: 'whombat', rate: 126 });
  });
});

describe('the Software page’s middle column layout', () => {
  const thread = (id: string, who: DeskFlowThread['who'] = 'claude'): DeskFlowThread => ({
    id,
    title: id,
    who,
    state: 'working',
  });

  it('fits 0 through 6 active threads alongside Whombat and the Council Chamber inside UPPER_H', () => {
    for (const count of [0, 1, 2, 3, 4, 5, 6]) {
      const list = Array.from({ length: count }, (_, i) => thread(`t${i}`));
      const lay = middleLayout(list, count <= 2);
      expect(lay.threads).toHaveLength(count);
      const bottom = lay.done ? lay.done.y + lay.done.h : lay.council.y + lay.council.h;
      expect(bottom).toBeLessThanOrEqual(UPPER_Y + UPPER_H);
      expect(lay.whombat.y).toBeGreaterThanOrEqual(UPPER_Y);
      expect(lay.council.y).toBeGreaterThan(lay.whombat.y + lay.whombat.h);
    }
    expect(middleLayout([thread('a'), thread('b')], true).done).toBeDefined();
    expect(middleLayout([thread('a'), thread('b'), thread('c'), thread('d')], true).done).toBeUndefined();
    expect(
      middleLayout(
        Array.from({ length: 6 }, (_, i) => thread(`t${i}`)),
        false,
      ).compact,
    ).toBe(true);
  });
});

describe('the Software page’s top line and ETAs', () => {
  const fw = screenWords('en').flows;
  const nl = screenWords('nl').flows;

  it('says what goes on now in one sentence', () => {
    const say = nowSentence(FIXTURE_FLOWS_VIEW, fw);
    for (const part of ['7', '1', 'round 2', 'Finance books receipts from mail']) expect(say).toContain(part);
    // An older builds feed's branch, as people say it.
    const older = nowSentence(FIXTURE_FLOWS_VIEW_PIPELINE, fw);
    expect(older).toContain('finance-receipts');
    expect(older).not.toContain('t3/');
    expect(
      nowSentence({ ...FIXTURE_FLOWS_VIEW, threads: [], more: 0, council: undefined, ship: undefined }, fw),
    ).toBe(`${fw.say.quiet}.`);
  });

  it('names the newest event, and leaves out what it was about where the screen is locked', () => {
    expect(newsText({ kind: 'passed', at: '', what: 't3/notes-watch', where: 'thetitan' }, fw)).toContain(
      'notes-watch',
    );
    expect(newsText({ kind: 'passed', at: '', what: 't3/notes-watch', where: 'thetitan' }, fw)).toContain(
      'thetitan',
    );
    expect(newsText({ kind: 'done', at: '' }, fw)).toBe(fw.news.doneHidden);
    expect(
      newsText({ kind: 'app', at: '', platform: 'ios', what: '3.242.0', where: 'TestFlight' }, fw),
    ).toContain('TestFlight');
  });

  it('formats remaining time in English and Dutch and computes fallback ETAs from progress', () => {
    expect(etaText(42, fw)).toBe('~42s left');
    expect(etaText(135, fw)).toBe('~2m 15s left');
    expect(etaText(780, fw)).toBe('~13m left');
    expect(etaText(135, nl)).toBe('~2m 15s over');
    const now = Date.parse('2026-12-04T14:32:30Z');
    const at = new Date(now - 200_000).toISOString();
    expect(jobEtaS({ state: 'running', progress: 50, at }, now)).toBe(200);
    expect(jobEtaS({ state: 'running', progress: 50, at }, now, 12)).toBe(188);
    expect(jobEtaS({ state: 'running', etaS: 90 }, now, 10)).toBe(80);
    expect(jobEtaS({ state: 'queued', progress: 50, at }, now)).toBeUndefined();
  });
});

describe('the Software page’s numbers', () => {
  it('say counts short', () => {
    expect(shortCount(847)).toBe('847');
    expect(shortCount(1240)).toBe('1.2k');
    expect(shortCount(41_200)).toBe('41k');
    expect(shortCount(1_250_000)).toBe('1.3\u00a0M');
    expect(shortCount(1240, 'nl')).toBe('1,2k');
  });
});

describe('the Software page’s delivery, fix-loop, counsel and release streams', () => {
  it('builds check/join left-to-right, amber fix loops right-to-left, counsel arcs and vertical drops', () => {
    const way = FIXTURE_FLOWS_VIEW.ship;
    const mid = middleLayout(FIXTURE_FLOWS_VIEW.threads, false);
    const threadRows = new Map(mid.threads.map((r) => [r.id, r]));
    const shownChanges = way?.changes ? changesInOrder(way.changes).slice(0, 3) : [];
    const streams = wayStreamsOf({
      threads: FIXTURE_FLOWS_VIEW.threads,
      threadRows,
      council: FIXTURE_FLOWS_VIEW.council,
      councilBox: mid.council,
      way,
      shownChanges,
    });

    const counsel = streams.find((s) => s.kind === 'counsel');
    expect(counsel).toBeDefined();
    expect(counsel?.tone).toBe('warn');
    expect(counsel?.dashed).toBe(true);
    expect(counsel?.p0.x).toBe(WAY_X0);
    expect(counsel?.p3.x).toBe(WAY_X0);
    expect(counsel?.nodes).toEqual(['row:th_council', 'council']);

    const join = streams.find((s) => s.kind === 'join');
    expect(join).toBeDefined();
    expect(join?.tone).toBe('ok');
    expect(join?.who).toBe('claude');
    expect(join?.comets).toBe(2);
    expect(join?.p0.x).toBe(WAY_X0);
    expect(join?.p3.x).toBe(WAY_XT);
    expect(join?.p3.y).toBe(wayRowY(1));

    const fix = streams.find((s) => s.kind === 'fix');
    expect(fix).toBeDefined();
    expect(fix?.tone).toBe('warn');
    expect(fix?.who).toBe('openai');
    expect(fix?.reverseBadge).toBe(true);
    expect(fix?.p0.x).toBe(WAY_XT);
    expect(fix?.p3.x).toBe(WAY_X0);
    expect(fix?.p0.y).toBe(wayRowY(2));

    const rel = streams.find((s) => s.kind === 'release');
    expect(rel).toBeDefined();
    expect(rel?.tone).toBe('ok');
    expect(rel?.short).toBe(true);
    expect(rel?.dashed).toBe(false);

    const apps = streams.filter((s) => s.kind === 'app');
    expect(apps.map((a) => a.nodes[1]).sort()).toEqual(['app:android', 'app:ios']);
  });

  it('draws waiting dashed filaments, drops nothing into a failed release, and stays quiet when nothing moves', () => {
    const base = FIXTURE_FLOWS_VIEW.ship;
    if (!base) throw new Error('expected ship fixture');
    const mid = middleLayout(FIXTURE_FLOWS_VIEW.threads, false);
    const threadRows = new Map(mid.threads.map((r) => [r.id, r]));
    const stoppedWay = {
      ...base,
      changes: [
        {
          id: 'c_wait',
          title: 'Waiting change',
          thread: 'th_finance',
          stop: 'join' as const,
          state: 'waiting' as const,
        },
      ],
      release: { ...base.release, candidate: { label: 'r', state: 'failed' as const } },
      apps: base.apps.map((a) => ({ ...a, job: { ...a.job, state: 'passed' as const } })),
    };
    const streams = wayStreamsOf({
      threads: FIXTURE_FLOWS_VIEW.threads,
      threadRows,
      council: undefined,
      councilBox: mid.council,
      way: stoppedWay,
      shownChanges: stoppedWay.changes,
    });
    expect(streams.map((s) => s.kind)).toEqual(['wait']);
    expect(streams[0]?.dashed).toBe(true);
    expect(streams[0]?.tone).toBe('warn');

    const quiet = wayStreamsOf({
      threads: [],
      threadRows: new Map(),
      council: undefined,
      councilBox: mid.council,
      way: {
        ...stoppedWay,
        changes: [],
        release: { beta: base.release.beta, production: base.release.production },
      },
      shownChanges: [],
    });
    expect(quiet).toEqual([]);
  });

  it('connects only the council’s own lead thread and never links unrelated council threads', () => {
    const twoLeads: DeskFlowThread[] = [
      { id: 'th_a', title: '10x speedup', who: 'gemini', state: 'council' },
      { id: 'th_b', title: 'Reduce transfers', who: 'gemini', state: 'council' },
    ];
    const mid = middleLayout(twoLeads, false);
    const threadRows = new Map(mid.threads.map((r) => [r.id, r]));
    const baseCouncil = FIXTURE_FLOWS_VIEW.council;
    if (!baseCouncil) throw new Error('expected council fixture');

    // Explicit council.thread links only that lead thread (even on a locked screen where titles match).
    const explicit = wayStreamsOf({
      threads: twoLeads.map((t) => ({ ...t, title: 'Unlock to see it' })),
      threadRows,
      council: { ...baseCouncil, topic: 'Unlock to see it', thread: 'th_b' },
      councilBox: mid.council,
      way: undefined,
      shownChanges: [],
    });
    expect(explicit.map((s) => s.nodes)).toEqual([['row:th_b', 'council']]);

    // Older runtime without council.thread matches uniquely by topic, and draws nothing when ambiguous (locked).
    const byTopic = wayStreamsOf({
      threads: twoLeads,
      threadRows,
      council: { ...baseCouncil, topic: 'Reduce transfers', thread: undefined },
      councilBox: mid.council,
      way: undefined,
      shownChanges: [],
    });
    expect(byTopic.map((s) => s.nodes)).toEqual([['row:th_b', 'council']]);

    const ambiguousLocked = wayStreamsOf({
      threads: twoLeads.map((t) => ({ ...t, title: 'Unlock to see it' })),
      threadRows,
      council: { ...baseCouncil, topic: 'Unlock to see it', thread: undefined },
      councilBox: mid.council,
      way: undefined,
      shownChanges: [],
    });
    expect(ambiguousLocked).toEqual([]);
  });

  it('traces end-to-end upstream and downstream chains without bleeding across sibling branches', () => {
    const edges: [string, string][] = [
      ['maker:claude', 'row:th_a'],
      ['maker:claude', 'row:th_b'],
      ['maker:openai', 'row:th_b'],
      ['row:th_a', 'change:c_a'],
      ['change:c_a', 'release'],
      ['release', 'app:ios'],
      ['release', 'app:android'],
      ['row:th_b', 'change:c_b'],
    ];
    expect([...spotlightNodes('app:ios', edges)].sort()).toEqual([
      'app:ios',
      'change:c_a',
      'maker:claude',
      'release',
      'row:th_a',
    ]);
    expect([...spotlightNodes('change:c_b', edges)].sort()).toEqual([
      'change:c_b',
      'maker:claude',
      'maker:openai',
      'row:th_b',
    ]);
    expect([...spotlightNodes('maker:openai', edges)].sort()).toEqual([
      'change:c_b',
      'maker:openai',
      'row:th_b',
    ]);
  });

  it('keeps right-column rails, bars and Beta coordinates inside WAY_RIVER_BOX and pauses when quiet', () => {
    const inside = (x: number, y: number, w = 0, h = 0) => {
      expect(x).toBeGreaterThanOrEqual(WAY_RIVER_BOX.x);
      expect(y).toBeGreaterThanOrEqual(WAY_RIVER_BOX.y);
      expect(x + w).toBeLessThanOrEqual(WAY_RIVER_BOX.x + WAY_RIVER_BOX.width);
      expect(y + h).toBeLessThanOrEqual(WAY_RIVER_BOX.y + WAY_RIVER_BOX.height);
    };
    for (const quiet of [false, true]) {
      for (const i of [0, 1, 2]) {
        const row = wayRowBox(i, quiet);
        const rail = wayRailBox(i, quiet);
        inside(row.x, row.y, row.w, row.h);
        inside(rail.x, rail.y, rail.w, rail.h);
        expect(rail.y).toBeGreaterThan(row.y);
        expect(rail.y + rail.h).toBeLessThan(row.y + row.h);
      }
    }
    inside(WAY_RELEASE_BAR.x, WAY_RELEASE_BAR.y, WAY_RELEASE_BAR.w, WAY_RELEASE_BAR.h);
    inside(WAY_BETA_BOX.x, WAY_BETA_BOX.y, WAY_BETA_BOX.w, WAY_BETA_BOX.h);
    inside(WAY_BETA_DOT.x, WAY_BETA_DOT.y);
    for (const p of ['android', 'ios'] as const) {
      const bar = wayAppBar(p);
      inside(bar.x, bar.y, bar.w, bar.h);
    }

    const quietVisuals: WayVisuals = {
      quiet: true,
      rails: [{ id: 'c1', index: 0, stop: 'out', state: 'passed', who: 'claude' }],
      release: { tone: 'idle', pct: undefined, running: false, cargo: [] },
      apps: [
        { platform: 'android', tone: 'done', pct: 100, running: false },
        { platform: 'ios', tone: 'done', pct: 100, running: false },
      ],
    };
    expect(wayVisualsNeedFrames(quietVisuals, 0, false)).toBe(false);
    expect(wayVisualsNeedFrames(quietVisuals, 1, false)).toBe(true);
    expect(wayVisualsNeedFrames(quietVisuals, 0, true)).toBe(true);
    expect(
      wayVisualsNeedFrames(
        { ...quietVisuals, release: { ...quietVisuals.release, cargo: ['claude'] } },
        0,
        false,
      ),
    ).toBe(true);
  });

  it('supports multiple active councils and reverses the counsel arc upward while wrapping up', () => {
    const leadThreadId = FIXTURE_FLOWS_VIEW.threads[0]?.id;
    const second: NonNullable<DeskFlowsView['council']> = {
      topic: 'Release prep',
      project: 'Whombat',
      ...(leadThreadId ? { thread: leadThreadId } : {}),
      round: 2,
      wrapping: true,
      seats: [
        { name: 'Opus', model: 'Opus 5.5', who: 'claude', elder: 'weaver', pose: 'agrees', score: 9 },
        { name: 'Sol', model: 'GPT-6.2 Sol', who: 'openai', elder: 'tinker', pose: 'agrees', score: 9 },
      ],
      inflow: [{ from: 'claude', rate: 24 }],
    };
    const multi: DeskFlowsView = {
      ...FIXTURE_FLOWS_VIEW,
      councils: [FIXTURE_FLOWS_VIEW.council as NonNullable<DeskFlowsView['council']>, second],
    };
    expect(activeCouncilsOf(multi)).toHaveLength(2);
    const switchedFlows = flowsOf(multi, second.seats, second);
    expect(switchedFlows.filter((x) => x.to === 'council')).toEqual([
      { who: 'claude', to: 'council', rate: 24 },
    ]);

    const mid = middleLayout(multi.threads, false);
    const rowMap = new Map(mid.threads.map((r) => [r.id, r]));
    const streams = wayStreamsOf({
      threads: multi.threads,
      threadRows: rowMap,
      council: second,
      councilBox: mid.council,
      way: undefined,
      shownChanges: [],
    });
    const arc = streams.find((s) => s.kind === 'counsel');
    expect(arc).toBeDefined();
    expect(arc?.tone).toBe('ok');
    expect(arc?.dashed).toBe(false);
    // Flows upward from the Council Chamber back to the lead thread.
    expect(arc?.p0.y).toBeGreaterThan(arc?.p3.y ?? 0);
  });
});
