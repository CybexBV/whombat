import { describe, expect, it } from 'vitest';
import {
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_OLDER,
  FIXTURE_FLOWS_VIEW_PIPELINE,
  FIXTURE_FLOWS_VIEW_QUIET,
} from './fixtures';
import {
  activeCouncilsOf,
  councilLeadId,
  councilStateOf,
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
  WAY_RELEASE_Y,
  WAY_RIVER_BOX,
  WAY_X0,
  WAY_XT,
  WORK_RIGHT,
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

  it('keeps the council inlets apart across its top and inside the gap between makers and threads', () => {
    const { council } = middleLayout([], false, []);
    const streams = streamsOf(
      [
        { who: 'claude', to: 'council', rate: 100 },
        { who: 'openai', to: 'council', rate: 100 },
        { who: 'gemini', to: 'council', rate: 100 },
      ],
      (who) => (who === 'claude' ? 150 : who === 'openai' ? 270 : 390),
      () => ({ at: 'council', kind: 'council', y: council.y, top: true }),
    );
    expect(new Set(streams.map((s) => s.p3.x)).size).toBe(3);
    for (const { p0, p1, p2, p3 } of streams) {
      expect(p0.y).toBe(p1.y);
      expect(p3.y).toBe(council.y);
      expect(p2.x).toBe(p3.x);
      expect(p3.x).toBeGreaterThan(X0);
      expect(p3.x).toBeLessThan(XT);
    }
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

  it('places each linked change beside its own thread and keeps independent changes named', () => {
    const view = FIXTURE_FLOWS_VIEW;
    const layout = middleLayout([...view.threads].reverse(), false, view.ship?.changes);
    expect(layout.changes).toHaveLength(4);
    for (const row of layout.changes) {
      if (!row.change.thread) {
        expect(row.placement).toBe('full');
        expect(row.y).toBeGreaterThan(layout.threads.at(-1)?.y ?? 0);
      } else {
        expect(row.placement).toBe('paired');
        expect(layout.threads.find((t) => t.id === row.change.thread)).toMatchObject({
          y: row.y,
          h: row.h,
          wide: false,
        });
      }
    }
  });

  it('keeps a second job connected only to its lead even with six busy threads', () => {
    const ship = FIXTURE_FLOWS_VIEW.ship;
    if (!ship) throw new Error('Missing fixture builds');
    const threads = Array.from({ length: 6 }, (_, i) => thread(`t${i}`));
    const changes = [
      { id: 'c1', thread: 't5', stop: 'join', state: 'running' },
      { id: 'c2', thread: 't5', stop: 'check', state: 'fixing' },
      { id: 'c3', stop: 'check', state: 'running' },
    ] as const;
    const layout = middleLayout(threads, false, changes);
    const threadRows = new Map(layout.threads.map((r) => [r.id, r]));
    const lines = wayStreamsOf({
      threadRows,
      way: { ...ship, changes: [...changes], release: {}, apps: [] },
      shownChanges: layout.changes,
    });
    expect(layout.changes.map((c) => c.placement)).toEqual(['separate', 'separate', 'paired']);
    expect(layout.threads.every((t) => !t.wide)).toBe(true);
    expect(lines.map((s) => s.nodes)).toEqual([
      ['row:t5', 'change:c2'],
      ['row:t5', 'change:c1'],
    ]);
    expect(lines.find((s) => s.kind === 'fix')?.p3).toEqual(lines.find((s) => s.kind === 'join')?.p0);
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

describe('the Software page’s delivery, fix-loop and release streams', () => {
  it('builds check/join left-to-right, amber fix loops right-to-left and vertical drops without a counsel arc', () => {
    const way = FIXTURE_FLOWS_VIEW.ship;
    const mid = middleLayout(FIXTURE_FLOWS_VIEW.threads, false, way?.changes);
    const threadRows = new Map(mid.threads.map((r) => [r.id, r]));
    const shownChanges = mid.changes;
    const streams = wayStreamsOf({
      threadRows,
      way,
      shownChanges,
    });

    const join = streams.find((s) => s.kind === 'join');
    expect(join).toBeDefined();
    expect(join?.tone).toBe('ok');
    expect(join?.comets).toBe(2);
    expect(join?.p0.x).toBe(WAY_X0);
    expect(join?.p3.x).toBe(WAY_XT);
    const finance = threadRows.get('th_finance');
    const notes = threadRows.get('th_notes');
    if (!finance || !notes) throw new Error('Missing fixture threads');
    expect(join?.p3.y).toBe(wayRowY(finance));

    const fix = streams.find((s) => s.kind === 'fix');
    expect(fix).toBeDefined();
    expect(fix?.tone).toBe('warn');
    expect(fix?.p0.x).toBe(WAY_XT);
    expect(fix?.p3.x).toBe(WAY_X0);
    expect(fix?.p0.y).toBe(wayRowY(notes));

    const rel = streams.find((s) => s.kind === 'release');
    expect(rel).toBeDefined();
    expect(rel?.tone).toBe('ok');
    expect(rel?.short).toBe(true);
    expect(rel?.dashed).toBe(false);
    const cargo = shownChanges.find((slot) => slot.change.stop === 'release');
    if (!cargo) throw new Error('Missing fixture release');
    expect(rel?.p0).toEqual({ x: WORK_RIGHT, y: wayRowY(cargo) });
    expect(rel?.p3.x).toBeGreaterThan(WORK_RIGHT);
    expect(rel?.p3.y).toBe(WAY_RELEASE_Y);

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
      threadRows,
      way: stoppedWay,
      shownChanges: middleLayout(FIXTURE_FLOWS_VIEW.threads, false, stoppedWay.changes).changes,
    });
    expect(streams.map((s) => s.kind)).toEqual(['wait']);
    expect(streams[0]?.dashed).toBe(true);
    expect(streams[0]?.tone).toBe('warn');

    const quiet = wayStreamsOf({
      threadRows: new Map(),
      way: {
        ...stoppedWay,
        changes: [],
        release: { beta: base.release.beta, production: base.release.production },
      },
      shownChanges: [],
    });
    expect(quiet).toEqual([]);
  });

  it('links only the council’s own lead thread and never matches unrelated council threads', () => {
    const twoLeads: DeskFlowThread[] = [
      { id: 'th_a', title: '10x speedup', who: 'gemini', state: 'council' },
      { id: 'th_b', title: 'Reduce transfers', who: 'gemini', state: 'council' },
    ];
    const baseCouncil = FIXTURE_FLOWS_VIEW.council;
    if (!baseCouncil) throw new Error('expected council fixture');

    // Explicit council.thread links only that lead thread (even on a locked screen where titles match).
    expect(
      councilLeadId(
        { ...baseCouncil, topic: 'Unlock to see it', thread: 'th_b' },
        twoLeads.map((t) => ({ ...t, title: 'Unlock to see it' })),
      ),
    ).toBe('th_b');

    // Older runtime without council.thread matches uniquely by topic, and returns undefined when ambiguous (locked).
    expect(councilLeadId({ ...baseCouncil, topic: 'Reduce transfers', thread: undefined }, twoLeads)).toBe(
      'th_b',
    );
    expect(
      councilLeadId(
        { ...baseCouncil, topic: 'Unlock to see it', thread: undefined },
        twoLeads.map((t) => ({ ...t, title: 'Unlock to see it' })),
      ),
    ).toBeUndefined();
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
    for (const view of [FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_QUIET]) {
      const layout = middleLayout(view.threads, false, view.ship?.changes);
      expect(layout.changes.length).toBeGreaterThan(0);
      for (const slot of layout.changes) {
        const row = wayRowBox(slot);
        const rail = wayRailBox(slot);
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
      rails: [{ id: 'c1', row: { y: UPPER_Y, h: 50 }, stop: 'out', state: 'passed', who: 'claude' }],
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

  it('supports multiple active councils and derives wrapping/consensus tone for the lead highlight', () => {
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

    expect(councilStateOf(FIXTURE_FLOWS_VIEW.council as NonNullable<DeskFlowsView['council']>)).toEqual({
      wrapping: false,
      allAgreed: false,
      tone: 'warn',
    });
    expect(councilStateOf(second)).toEqual({
      wrapping: true,
      allAgreed: true,
      tone: 'ok',
    });
  });
});
