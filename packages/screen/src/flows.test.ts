import { describe, expect, it } from 'vitest';
import {
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_OLDER,
  FIXTURE_FLOWS_VIEW_PIPELINE,
  FIXTURE_FLOWS_VIEW_QUIET,
} from './fixtures';
import {
  activeCouncilsOf,
  BAND_Y,
  councilLeadId,
  councilStateOf,
  dashPhase,
  evalCubic,
  FLOWS_STAGE,
  flowsOf,
  journeyLayout,
  MAIN_H,
  MAKERS,
  makerY,
  pageLayout,
  RAIL_X,
  RECENT_ROW,
  ribbonPath,
  ribbonWidth,
  seatOrder,
  spotlightNodes,
  streamsOf,
  UPPER_Y,
  WAY_RIVER_BOX,
  WAY_X0,
  WAY_XT,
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

  it('brings the models into the council from the left, in the threads’ column', () => {
    const { council } = pageLayout([], false, []);
    expect(council.x).toBe(XT);
    const mid = council.y + 64;
    const streams = streamsOf(
      [
        { who: 'claude', to: 'council', rate: 100 },
        { who: 'openai', to: 'council', rate: 100 },
        { who: 'gemini', to: 'council', rate: 100 },
      ],
      (who) => makerY(MAKERS.indexOf(who)).cy,
      () => ({ at: 'council', kind: 'council', y: mid }),
    );
    const ends = MAKERS.map((who) => streams.find((s) => s.who === who)?.p3);
    for (const end of ends) expect(end?.x).toBe(XT);
    // In the makers' order down the edge, around where they arrive.
    expect(ends.map((p) => p?.y)).toEqual([...ends.map((p) => p?.y ?? 0)].sort((a, b) => a - b));
    expect(Math.abs((ends[1]?.y ?? 0) - mid)).toBeLessThan(1);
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

  it('puts the threads in the order of their changes on the track, so no line crosses another', () => {
    const view = FIXTURE_FLOWS_VIEW;
    const layout = pageLayout([...view.threads].reverse(), false, view.ship?.changes);
    const rows = new Map(layout.threads.map((r) => [r.id, r]));
    const linked = (layout.journey?.pills ?? []).flatMap((p) => {
      const row = p.change.thread ? rows.get(p.change.thread) : undefined;
      return row ? [{ pill: p, row }] : [];
    });
    expect(linked.length).toBeGreaterThan(1);
    const rowYs = linked.map((x) => x.row.y);
    expect(rowYs).toEqual([...rowYs].sort((a, b) => a - b));
    // Those threads come first; the rest follow in T3 Code's order.
    const ids = [...new Set(linked.map((x) => x.row.id))];
    expect(layout.threads.slice(0, ids.length).map((r) => r.id)).toEqual(ids);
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
    const layout = pageLayout(threads, false, changes);
    const threadRows = new Map(layout.threads.map((r) => [r.id, r]));
    const lines = wayStreamsOf({
      threadRows,
      way: { ...ship, changes: [...changes], release: {}, apps: [] },
      journey: layout.journey,
    });
    expect(layout.threads[0]?.id).toBe('t5');
    expect(lines.map((s) => s.nodes)).toEqual([
      ['row:t5', 'change:c2'],
      ['row:t5', 'change:c1'],
    ]);
    expect(lines.find((s) => s.kind === 'fix')?.p3).toEqual(lines.find((s) => s.kind === 'join')?.p0);
  });

  it('fits 0 through 6 active threads and Whombat in the main band, with the council in the band below', () => {
    for (const count of [0, 1, 2, 3, 4, 5, 6]) {
      const list = Array.from({ length: count }, (_, i) => thread(`t${i}`));
      const lay = pageLayout(list, count <= 2);
      expect(lay.threads).toHaveLength(count);
      const last = lay.threads.at(-1);
      if (last) expect(last.y + last.h).toBeLessThanOrEqual(lay.whombat.y);
      if (lay.done) expect(lay.done.y + lay.done.h).toBeLessThanOrEqual(lay.whombat.y);
      expect(lay.whombat.y + lay.whombat.h).toBe(UPPER_Y + MAIN_H);
      expect(lay.council.y).toBe(BAND_Y);
      expect(lay.council.y + lay.council.h).toBeLessThanOrEqual(FLOWS_STAGE.height);
    }
    expect(pageLayout([thread('a'), thread('b')], true).done).toBeDefined();
    expect(pageLayout([thread('a'), thread('b'), thread('c'), thread('d')], true).done).toBeUndefined();
    expect(
      pageLayout(
        Array.from({ length: 6 }, (_, i) => thread(`t${i}`)),
        false,
      ).compact,
    ).toBe(true);
  });

  it('gives each change at Check or Join a pill, the one being fixed first, and keeps the release in place', () => {
    const change = (id: string, stop: 'check' | 'join', state: 'running' | 'fixing' = 'running') =>
      ({ id, stop, state }) as const;
    const few = journeyLayout([change('a', 'join'), change('b', 'check')]);
    expect(few.pills.map((p) => p.change.id)).toEqual(['b', 'a']);
    expect(few.heads.check).toBeLessThan(few.pills[0]?.y ?? 0);
    expect(few.heads.join).toBeGreaterThan((few.pills[0]?.y ?? 0) + (few.pills[0]?.h ?? 0));

    const many = journeyLayout([
      ...Array.from({ length: 7 }, (_, i) => change(`c${i}`, 'check')),
      change('fix', 'join', 'fixing'),
    ]);
    expect(many.pills.some((p) => p.change.id === 'fix')).toBe(true);
    expect(many.more).toBe(8 - many.pills.length);
    const lowest = many.pills.at(-1);
    expect((lowest?.y ?? 0) + (lowest?.h ?? 0)).toBeLessThan(many.heads.release);
    // The release and where it went out never move, so the canvas's bar stays put.
    expect(many.release).toEqual(few.release);
    expect(journeyLayout([]).quiet).toBeDefined();
  });

  it('lists what went out today in the room the pills leave, and spreads a quiet track’s stops evenly', () => {
    const change = (id: string) => ({ id, stop: 'check', state: 'running' }) as const;
    const one = journeyLayout([change('a')]);
    const pillEnd = (one.pills[0]?.y ?? 0) + (one.pills[0]?.h ?? 0);
    const above = one.heads.join - pillEnd;
    const below = one.heads.release - (one.heads.join + 20);
    expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
    expect(one.recent).toBeUndefined();

    const quiet = journeyLayout([change('a')], () => false, 7);
    expect(quiet.recent?.rows).toBe(5);
    const top = quiet.recent?.y ?? 0;
    expect(top).toBeGreaterThan(quiet.heads.join + 20);
    expect(top + 20 + 5 * RECENT_ROW).toBeLessThan(quiet.heads.release);
    expect(quiet.release).toEqual(one.release);

    // A busy track keeps its room for the changes on their way.
    const busy = journeyLayout(
      Array.from({ length: 8 }, (_, i) => change(`c${i}`)),
      () => false,
      7,
    );
    expect(busy.pills).toHaveLength(8);
    expect(busy.recent).toBeUndefined();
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
  it('builds check/join left-to-right, amber fix loops right-to-left and comets down the track', () => {
    const way = FIXTURE_FLOWS_VIEW.ship;
    const mid = pageLayout(FIXTURE_FLOWS_VIEW.threads, false, way?.changes);
    const threadRows = new Map(mid.threads.map((r) => [r.id, r]));
    const journey = mid.journey;
    if (!journey) throw new Error('Missing journey');
    const streams = wayStreamsOf({ threadRows, way, journey });
    const pillY = (id: string | undefined) => {
      const pill = journey.pills.find((p) => p.change.thread === id);
      return pill ? pill.y + pill.h / 2 : Number.NaN;
    };
    const rowY = (id: string) => {
      const row = threadRows.get(id);
      return row ? row.y + row.h / 2 : Number.NaN;
    };

    const join = streams.find((s) => s.kind === 'join');
    expect(join).toBeDefined();
    expect(join?.tone).toBe('ok');
    expect(join?.comets).toBe(2);
    expect(join?.p0).toEqual({ x: WAY_X0, y: rowY('th_finance') });
    expect(join?.p3).toEqual({ x: WAY_XT, y: pillY('th_finance') });

    const fix = streams.find((s) => s.kind === 'fix');
    expect(fix).toBeDefined();
    expect(fix?.tone).toBe('warn');
    expect(fix?.p0).toEqual({ x: WAY_XT, y: pillY('th_notes') });
    expect(fix?.p3).toEqual({ x: WAY_X0, y: rowY('th_notes') });

    const rel = streams.find((s) => s.kind === 'release');
    expect(rel).toBeDefined();
    expect(rel?.tone).toBe('ok');
    expect(rel?.short).toBe(true);
    expect(rel?.dashed).toBe(false);
    expect(rel?.p0).toEqual({ x: RAIL_X, y: journey.stops.join + 9 });
    expect(rel?.p3).toEqual({ x: RAIL_X, y: journey.stops.release - 9 });

    const out = streams.find((s) => s.kind === 'app');
    expect(out?.nodes[0]).toBe('release');
    expect(out?.p3.y).toBe(journey.stops.out - 9);
  });

  it('draws waiting dashed filaments, drops nothing into a failed release, and stays quiet when nothing moves', () => {
    const base = FIXTURE_FLOWS_VIEW.ship;
    if (!base) throw new Error('expected ship fixture');
    const mid = pageLayout(FIXTURE_FLOWS_VIEW.threads, false);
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
      journey: journeyLayout(stoppedWay.changes),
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
      journey: journeyLayout([]),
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

  it('keeps the track, the pills, the bars and Beta inside WAY_RIVER_BOX and pauses when quiet', () => {
    const inside = (x: number, y: number, w = 0, h = 0) => {
      expect(x).toBeGreaterThanOrEqual(WAY_RIVER_BOX.x);
      expect(y).toBeGreaterThanOrEqual(WAY_RIVER_BOX.y);
      expect(x + w).toBeLessThanOrEqual(WAY_RIVER_BOX.x + WAY_RIVER_BOX.width);
      expect(y + h).toBeLessThanOrEqual(WAY_RIVER_BOX.y + WAY_RIVER_BOX.height);
    };
    for (const view of [FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_QUIET]) {
      const journey = journeyLayout(view.ship?.changes ?? []);
      for (const pill of journey.pills) inside(WAY_XT, pill.y, 1, pill.h);
      for (const y of Object.values(journey.stops)) inside(RAIL_X, y);
      inside(journey.releaseBar.x, journey.releaseBar.y, journey.releaseBar.w, journey.releaseBar.h);
      inside(journey.out.x, journey.out.y, journey.out.w, journey.out.h);
      inside(journey.betaDot.x, journey.betaDot.y);
      for (const p of ['android', 'ios'] as const) {
        const { bar } = journey.apps[p];
        inside(bar.x, bar.y, bar.w, bar.h);
      }
    }

    const journey = journeyLayout([]);
    const quietVisuals: WayVisuals = {
      pills: [],
      track: {
        x: RAIL_X,
        stops: [journey.stops.check, journey.stops.join, journey.stops.release, journey.stops.out],
        lit: [false, false, false],
      },
      release: {
        tone: 'idle',
        pct: undefined,
        running: false,
        cargo: [],
        bar: journey.releaseBar,
        box: journey.release,
      },
      apps: (['android', 'ios'] as const).map((platform) => ({
        platform,
        tone: 'done' as const,
        pct: 100,
        running: false,
        ...journey.apps[platform],
      })),
      beta: { dot: journey.betaDot, box: journey.out },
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
