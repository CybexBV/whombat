import { describe, expect, it } from 'vitest';
import {
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_NIGHT,
  FIXTURE_FLOWS_VIEW_OLDER,
  FIXTURE_FLOWS_VIEW_QUIET,
  FIXTURE_FLOWS_VIEW_STILL,
} from './fixtures';
import {
  councilLeadId,
  councilStateOf,
  dashPhase,
  END_X,
  flowsOf,
  LANES,
  LANES_MAX,
  type Lane,
  lanesOf,
  modelsY,
  OUT_X,
  RIVER_BOX,
  STOP_X,
  type Stream,
  seatOrder,
  spotlightNodes,
  tokenStreamsOf,
  WRITE_X,
  workLinesOf,
  X0,
  XT,
} from './flowsLayout';
import { etaText, headline, jobEtaS, needsOf, newsText, shortCount } from './flowsText';
import type { DeskFlowChange, DeskFlowSeat, DeskFlowShip, DeskFlowsView, DeskFlowThread } from './types';
import { screenWords } from './words';

const SHIP = FIXTURE_FLOWS_VIEW.ship as DeskFlowShip;
const COUNCIL = FIXTURE_FLOWS_VIEW.council as NonNullable<DeskFlowsView['council']>;
const lanes = (v: DeskFlowsView) => lanesOf(v, flowsOf(v)).lanes;
const lane = (v: DeskFlowsView, key: string): Lane => {
  const found = lanes(v).find((l) => l.key === key);
  if (!found) throw new Error(`no lane ${key}`);
  return found;
};
const thread = (id: string, over: Partial<DeskFlowThread> = {}): DeskFlowThread => ({
  id,
  title: id,
  who: 'claude',
  state: 'working',
  ...over,
});
const change = (over: Partial<DeskFlowChange>): DeskFlowChange => ({
  id: 'c_1',
  title: 'A change',
  stop: 'check',
  state: 'running',
  ...over,
});
const withWork = (threads: DeskFlowThread[], changes: DeskFlowChange[]): DeskFlowsView => ({
  ...FIXTURE_FLOWS_VIEW,
  threads,
  more: 0,
  council: undefined,
  whombat: undefined,
  sinks: { whombat: [], elsewhere: [] },
  ship: { ...SHIP, changes },
});

describe('the Software page’s lanes', () => {
  it('keep the threads by their model, in the order they came, with Whombat’s own work under them', () => {
    expect(lanes(FIXTURE_FLOWS_VIEW).map((l) => l.key)).toEqual([
      'row:th_finance',
      'row:th_house6',
      'row:th_council',
      'row:th_installer',
      'row:th_notes',
      'whombat',
    ]);
    // Without anything of its own going on, Whombat has no lane.
    expect(
      lanes({ ...FIXTURE_FLOWS_VIEW, whombat: undefined, sinks: { whombat: [], elsewhere: [] } }).some(
        (l) => l.key === 'whombat',
      ),
    ).toBe(false);
  });

  it('put each ring under its stop, further along as its parts pass', () => {
    const at = (c: Partial<DeskFlowChange>) =>
      lane(withWork([thread('t1')], [change({ thread: 't1', ...c })]), 'row:t1');
    const early = at({ done: 1, of: 6 }).ringX ?? 0;
    const late = at({ done: 5, of: 6 }).ringX ?? 0;
    expect(early).toBeGreaterThan(STOP_X.check);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(STOP_X.join);
    const joining = at({ stop: 'join', done: 4, of: 4 }).ringX ?? 0;
    expect(joining).toBeGreaterThan(STOP_X.join);
    expect(joining).toBeLessThan(STOP_X.out);
    // A caught problem is back at Writing, and so is what is out already.
    expect(at({ state: 'fixing' })).toMatchObject({ stop: 'write', ringX: undefined });
    expect(at({ stop: 'out', state: 'passed' }).stop).toBe('write');
    expect(at({ stop: 'release' }).stop).toBe('release');
  });

  it('show the change its thread is busy with first, and give a change without a thread a lane of its own', () => {
    const v = withWork(
      [thread('t1')],
      [
        change({ id: 'c_out', thread: 't1', stop: 'release' }),
        change({ id: 'c_check', thread: 't1' }),
        change({ id: 'c_fix', thread: 't1', state: 'fixing' }),
        change({ id: 'c_gone', thread: 'closed' }),
        change({ id: 'c_done', stop: 'out', state: 'passed' }),
      ],
    );
    expect(lane(v, 'row:t1').change?.id).toBe('c_fix');
    // What joined rides with the release, and what is out has left.
    expect(lanes(v).map((l) => l.key)).toEqual(['row:t1', 'change:c_check', 'change:c_gone']);
  });

  it('never outgrow their room, and count what found none', () => {
    for (const n of [0, 1, 3, 6]) {
      const { lanes: all, more } = lanesOf(
        withWork(
          Array.from({ length: n }, (_, i) => thread(`t${i}`)),
          Array.from({ length: 5 }, (_, i) => change({ id: `c${i}` })),
        ),
        [],
      );
      expect(all.length + more).toBe(n + 5);
      expect(all.length).toBeLessThanOrEqual(LANES_MAX);
      const ys = all.map((l) => l.y);
      expect(Math.min(...ys)).toBeGreaterThan(LANES.y + 20);
      expect(Math.max(...ys)).toBeLessThan(LANES.y + LANES.h - 20);
      for (let i = 1; i < ys.length; i++) expect((ys[i] ?? 0) - (ys[i - 1] ?? 0)).toBeGreaterThanOrEqual(56);
    }
  });

  it('show what was finished today once nothing is at work', () => {
    const done = (v: DeskFlowsView) => lanes(v).filter((l) => l.done).length;
    expect(done(FIXTURE_FLOWS_VIEW_STILL)).toBe(FIXTURE_FLOWS_VIEW_STILL.doneList?.length);
    expect(done({ ...FIXTURE_FLOWS_VIEW, doneList: FIXTURE_FLOWS_VIEW_STILL.doneList })).toBe(0);
  });
});

describe('where the tokens flow on the Software page', () => {
  const streams = (v: DeskFlowsView) => {
    const flows = flowsOf(v);
    const all = lanesOf(v, flows).lanes;
    return tokenStreamsOf(flows, modelsY(all, flows), all);
  };
  const into = (v: DeskFlowsView, who: string) =>
    streams(v)
      .filter((s) => s.colour === who)
      .map((s) => s.to)
      .sort();

  it('runs each maker’s tokens into its work, a council’s into its lead’s lane', () => {
    expect(into(FIXTURE_FLOWS_VIEW, 'claude')).toEqual(
      ['row:th_council', 'row:th_finance', 'row:th_house6', 'whombat'].sort(),
    );
    expect(into(FIXTURE_FLOWS_VIEW, 'openai')).toEqual(['row:th_notes']);
    // A Gemini helper under a Claude thread, and Neon's seat at the council.
    expect(into(FIXTURE_FLOWS_VIEW, 'gemini')).toEqual(['row:th_council', 'row:th_house6']);
    const lead = flowsOf(FIXTURE_FLOWS_VIEW).find((x) => x.who === 'claude' && x.to === 'row:th_council');
    expect(lead?.rate).toBe(510);
  });

  it('gives a council whose lead isn’t on the page a lane of its own, and each of two its own streams', () => {
    const away = {
      ...COUNCIL,
      topic: 'Elsewhere',
      thread: 'gone',
      inflow: [{ from: 'openai' as const, rate: 9 }],
    };
    const v = { ...FIXTURE_FLOWS_VIEW, councils: [COUNCIL, away] };
    expect(lane(v, 'council:gone').council?.topic).toBe('Elsewhere');
    expect(into(v, 'openai')).toEqual(['council:gone', 'row:th_notes']);
    expect(into(v, 'gemini')).toContain('row:th_council');
  });

  it('draws none from a maker without a place or with no tokens, and none for what goes elsewhere', () => {
    const v: DeskFlowsView = {
      ...FIXTURE_FLOWS_VIEW,
      sinks: { whombat: [{ from: 'claude', rate: 0 }], elsewhere: [{ from: 'openai', rate: 3 }] },
      makers: FIXTURE_FLOWS_VIEW.makers.filter((m) => m.id !== 'gemini'),
    };
    expect(into(v, 'gemini')).toEqual([]);
    expect(into(v, 'claude')).not.toContain('whombat');
    expect(into(v, 'openai')).toEqual(['row:th_notes']);
    expect(streams(FIXTURE_FLOWS_VIEW_STILL)).toEqual([]);
  });

  it('shares a maker’s coding tokens over its work for an older runtime', () => {
    const flows = flowsOf(FIXTURE_FLOWS_VIEW_OLDER);
    // Three threads and a thinking seat share Claude's 1,020; the seat's part joins its lead's.
    expect(flows.find((x) => x.to === 'row:th_finance')?.rate).toBe(255);
    expect(flows.find((x) => x.who === 'claude' && x.to === 'row:th_council')?.rate).toBe(510);
    expect(flows.find((x) => x.to === 'whombat')).toEqual({ who: 'claude', to: 'whombat', rate: 126 });
    const unmeasured: DeskFlowsView = {
      ...FIXTURE_FLOWS_VIEW_OLDER,
      makers: FIXTURE_FLOWS_VIEW_OLDER.makers.map(({ rate: _rate, to: _to, ...m }) => m),
    };
    expect(into(unmeasured, 'openai')).toEqual(['row:th_notes']);
  });

  it('leaves and arrives level, from left to right, without crossing out of one model', () => {
    const all = streams(FIXTURE_FLOWS_VIEW);
    for (const s of all) {
      expect(s.p0.x).toBe(X0);
      expect(s.p3.x).toBe(XT);
      expect(s.p1.y).toBe(s.p0.y);
      expect(s.p2.y).toBe(s.p3.y);
    }
    const claude = all.filter((s) => s.colour === 'claude').sort((a, b) => a.p0.y - b.p0.y);
    expect(claude.map((s) => s.p3.y)).toEqual(claude.map((s) => s.p3.y).sort((a, b) => a - b));
    expect(new Set(all.map((s) => dashPhase(s.key))).size).toBe(all.length);
  });

  it('keeps the models in order and apart, each beside its own work', () => {
    for (const v of [FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_QUIET, FIXTURE_FLOWS_VIEW_STILL]) {
      const flows = flowsOf(v);
      const y = modelsY(lanesOf(v, flows).lanes, flows);
      expect(y.openai - y.claude).toBeGreaterThanOrEqual(84);
      expect(y.gemini - y.openai).toBeGreaterThanOrEqual(84);
      expect(y.claude).toBeGreaterThan(LANES.y);
      expect(y.gemini).toBeLessThan(LANES.y + LANES.h);
    }
  });
});

describe('the Software page’s work lines', () => {
  const MACHINES = [{ name: 'the-falcon' }, { name: 'thetitan' }];
  const lines = (v: DeskFlowsView) => workLinesOf(lanes(v), v.ship, MACHINES);
  const of = (all: readonly Stream[], kind: Stream['kind']) => all.filter((s) => s.kind === kind);

  it('run green to a check or a join, and amber back from the gate that caught a problem', () => {
    const { streams } = lines(FIXTURE_FLOWS_VIEW);
    for (const s of of(streams, 'work')) {
      expect(s.colour).toBe('ok');
      expect(s.p3.x).toBeGreaterThan(s.p0.x);
    }
    const [fix] = of(streams, 'fix');
    expect(fix).toMatchObject({ colour: 'warn', to: 'row:th_notes' });
    expect(fix?.p0.x).toBeGreaterThan(fix?.p3.x ?? 0);
    expect(fix?.p3.x).toBeGreaterThan(WRITE_X);
    expect(
      of(streams, 'app')
        .map((s) => s.to)
        .sort(),
    ).toEqual(['app:android', 'app:ios']);
  });

  it('run nothing back from a check that failed halfway through the work', () => {
    const { streams } = lines(withWork([thread('t1')], [change({ thread: 't1', state: 'fixing' })]));
    expect(of(streams, 'fix')).toEqual([]);
    expect(of(streams, 'work')).toEqual([]);
  });

  it('go down to the machine a check runs on, and nowhere from one that waits', () => {
    const v = withWork(
      [thread('t1'), thread('t2')],
      [
        change({ thread: 't1', where: 'thetitan' }),
        change({ id: 'c_2', thread: 't2', state: 'waiting', where: 'thetitan' }),
      ],
    );
    const { streams, guides } = lines(v);
    expect(of(streams, 'root').map((s) => s.to)).toEqual(['machine:1']);
    expect(guides.filter((g) => g.kind === 'root').map((g) => g.node)).toEqual(['row:t1']);
    expect(of(streams, 'wait')).toHaveLength(1);
  });

  it('lead on to the release, or end where a project’s releases are its own', () => {
    const ahead = (ships: boolean | undefined) =>
      lines(withWork([thread('t1')], [change({ thread: 't1', ships })])).guides.find(
        (g) => g.kind === 'ahead',
      )?.d;
    expect(ahead(undefined)).toContain(String(OUT_X - 20));
    expect(ahead(false)).toContain(String(END_X - 7));
    const joined = lines(withWork([thread('t1')], [change({ thread: 't1', stop: 'release' })])).streams;
    expect(of(joined, 'release')[0]?.to).toBe('beta');
  });

  it('stay inside what the canvas covers', () => {
    const { streams } = lines(FIXTURE_FLOWS_VIEW);
    for (const p of streams.flatMap((s) => [s.p0, s.p3])) {
      expect(p.x).toBeGreaterThan(RIVER_BOX.x + 8);
      expect(p.x).toBeLessThan(RIVER_BOX.x + RIVER_BOX.width - 8);
      expect(p.y).toBeGreaterThan(RIVER_BOX.y + 8);
      expect(p.y).toBeLessThanOrEqual(RIVER_BOX.y + RIVER_BOX.height);
    }
  });

  it('trace a tapped thing up and down its own journey only', () => {
    const edges: [string, string][] = [
      ['maker:claude', 'row:a'],
      ['maker:claude', 'row:b'],
      ['row:a', 'change:a'],
      ['row:b', 'change:b'],
    ];
    expect([...spotlightNodes('row:a', edges)].sort()).toEqual(['change:a', 'maker:claude', 'row:a']);
    expect(spotlightNodes('maker:claude', edges).size).toBe(5);
  });
});

describe('a council on the Software page', () => {
  it('seats the elders in maker order, keeping council order within a maker', () => {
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

  it('belongs to its own lead only, and to none where that isn’t clear', () => {
    const leads: DeskFlowThread[] = [
      thread('th_a', { title: '10x speedup', state: 'council' }),
      thread('th_b', { title: 'Reduce transfers', state: 'council' }),
    ];
    const of = (over: Partial<typeof COUNCIL>) => councilLeadId({ ...COUNCIL, ...over }, leads);
    expect(of({ topic: 'Unlock to see it', thread: 'th_b' })).toBe('th_b');
    expect(of({ topic: 'Reduce transfers', thread: undefined })).toBe('th_b');
    expect(of({ topic: 'Unlock to see it', thread: undefined })).toBeUndefined();
  });

  it('wraps up once every elder answered, and agrees when none wants changes', () => {
    expect(councilStateOf(COUNCIL)).toMatchObject({ wrapping: false, allAgreed: false });
    const agreed = { ...COUNCIL, seats: COUNCIL.seats.map((s) => ({ ...s, pose: 'agrees' as const })) };
    expect(councilStateOf(agreed)).toMatchObject({ wrapping: true, allAgreed: true });
  });
});

describe('what the Software page says', () => {
  const fw = screenWords('en').flows;
  const nl = screenWords('nl').flows;
  const say = (v: DeskFlowsView, words = fw) => headline(v, words, 'Dusty');

  it('heads the page with what is at work and the one thing that matters most', () => {
    expect(say(FIXTURE_FLOWS_VIEW)).toBe('Seven at work, one waits for you');
    expect(say(FIXTURE_FLOWS_VIEW, nl)).toBe('Zeven aan het werk, één wacht op jou');
    const one = (c: Partial<DeskFlowChange>) => say(withWork([thread('t1')], [change(c)]));
    expect(one({ stop: 'join', state: 'fixing' })).toBe('One at work, one being fixed');
    // A check that fails while the agent still works on it isn't news.
    expect(one({ state: 'fixing' })).not.toContain('fixed');
    expect(one({ stop: 'join' })).toBe('One at work, one joining');
    expect(one({})).toBe('One at work, one being checked');
    expect(say({ ...FIXTURE_FLOWS_VIEW, more: 20 })).toContain('24 at work');
    const calm = { ...withWork([], []), ship: undefined };
    expect(say(calm)).toBe(fw.say.quiet);
    expect(say({ ...calm, whombat: { active: true } })).toContain('Dusty');
  });

  it('calls for people for a question first, then a stopped release, an app or last night’s check', () => {
    const needs = (v: DeskFlowsView) => needsOf(v, fw, { timeZone: 'Europe/Amsterdam' });
    expect(needs(FIXTURE_FLOWS_VIEW).map((n) => [n.key, n.tone])).toEqual([['row:th_installer', 'warn']]);
    const wrong = needs({
      ...FIXTURE_FLOWS_VIEW,
      ship: {
        ...SHIP,
        release: { ...SHIP.release, candidate: { label: 'whombat-20261027.4', state: 'failed' } },
        apps: [{ platform: 'ios', version: '3.2.0', job: { label: 'Mac', state: 'failed' } }],
        night: { state: 'failed', at: '2026-10-27T02:12:00Z', others: 2 },
      },
    });
    expect(wrong.map((n) => n.key)).toEqual(['row:th_installer', 'release', 'app:ios', 'night']);
    expect(wrong[1]?.about).toContain('27 Oct · no. 4');
    expect(wrong[3]?.about).toContain('03:12');
    // A caught problem is the safety net working: nobody has to come.
    expect(needs(withWork([thread('t1')], [change({ stop: 'join', state: 'fixing' })]))).toEqual([]);
  });

  it('names what failed last night and for how long, asks for it once a night, and turns calm once someone is on it', () => {
    const of = (night: DeskFlowShip['night']) =>
      needsOf({ ...FIXTURE_FLOWS_VIEW_NIGHT, ship: { ...SHIP, night } }, fw, {}).find(
        (n) => n.key === 'night',
      );
    const night = FIXTURE_FLOWS_VIEW_NIGHT.ship?.night;
    if (!night) throw new Error('no night');
    const failed = of(night);
    expect(failed?.tone).toBe('bad');
    expect(failed?.title).toContain('2 nights');
    expect(failed?.about).toContain('People card: answers first');
    expect(failed?.ask?.text).toContain('“Fix last night’s full check”');
    expect(failed?.ask?.text).toContain('shows a saved place only when asked');
    expect(of({ ...night, at: '2026-10-28T02:12:00Z' })?.ask?.once).not.toBe(failed?.ask?.once);
    expect(of({ ...night, fix: 'working' })).toMatchObject({ tone: 'calm', title: fw.need.fixing });
    expect(of({ ...night, fix: 'working' })?.ask).toBeUndefined();
    expect(of({ ...night, fix: 'done' })).toBeUndefined();
    // Failed again, on something else: the nights before don't count against it.
    const fresh = of({ ...night, fresh: true });
    expect(fresh?.title).toBe(fw.need.nightNew);
    expect(fresh?.about).toContain('People card: answers first');
    expect(fresh?.ask?.text).not.toContain('2 nights');
    expect(fresh?.ask?.text).toContain('“Fix last night’s full check”');
    // The thread keeps its title in every language: the Whombat knows it by that.
    const dutch = needsOf(FIXTURE_FLOWS_VIEW_NIGHT, nl, {}).find((n) => n.key === 'night');
    expect(dutch?.ask?.text).toContain('“Fix last night’s full check”');
  });

  it('names the newest event, and leaves out what it was about where the screen is locked', () => {
    const passed = newsText({ kind: 'passed', at: '', what: 't3/notes-watch', where: 'thetitan' }, fw);
    expect(passed).toContain('notes-watch');
    expect(passed).not.toContain('t3/');
    expect(passed).toContain('thetitan');
    expect(newsText({ kind: 'done', at: '' }, fw)).toBe(fw.news.doneHidden);
  });

  it('says the time left in English and Dutch, estimated from the progress where the feed doesn’t', () => {
    expect(etaText(42, fw)).toBe('~42s left');
    expect(etaText(135, fw)).toBe('~2m 15s left');
    expect(etaText(780, fw)).toBe('~13m left');
    expect(etaText(135, nl)).toBe('~2m 15s over');
    const now = Date.parse('2026-12-04T14:32:30Z');
    const at = new Date(now - 200_000).toISOString();
    expect(jobEtaS({ state: 'running', progress: 50, at }, now)).toBe(200);
    expect(jobEtaS({ state: 'running', etaS: 90 }, now, 10)).toBe(80);
    expect(jobEtaS({ state: 'queued', progress: 50, at }, now)).toBeUndefined();
  });

  it('says counts short', () => {
    expect(shortCount(847)).toBe('847');
    expect(shortCount(1240)).toBe('1.2k');
    expect(shortCount(41_200)).toBe('41k');
    expect(shortCount(1_250_000)).toBe('1.3\u00a0M');
    expect(shortCount(1240, 'nl')).toBe('1,2k');
  });
});
