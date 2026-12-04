import { describe, expect, it } from 'vitest';
import { FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_OLDER } from './fixtures';
import {
  BEAD_DRIFT_SECONDS,
  beadsOf,
  councilPath,
  dotSpeed,
  flowsOf,
  lanesOf,
  ribbonPath,
  ribbonsOf,
  ribbonWidth,
  seatOrder,
} from './flowsLayout';
import { newsText, nowSentence, shortCount } from './flowsText';
import type { DeskFlowSeat, DeskFlowThread } from './types';
import { screenWords } from './words';

describe('the Software page’s ribbons', () => {
  it('run as a bezier that leaves its card level and joins the next level', () => {
    expect(ribbonPath(200, 100, 316, 60)).toBe('M 200 100 C 263.8 100 252.2 60 316 60');
  });

  it('are wider and their dots faster with more tokens, thin at most, and calm where nothing measures them', () => {
    expect(ribbonWidth(0)).toBe(1.5);
    expect(ribbonWidth(10)).toBeLessThan(ribbonWidth(1000));
    expect(ribbonWidth(1e9)).toBe(5);
    expect(ribbonWidth(undefined)).toBe(1.5);
    expect(dotSpeed(ribbonWidth(10))).toBeLessThan(dotSpeed(ribbonWidth(1000)));
    expect(dotSpeed(1.5)).toBe(40);
  });

  it('flow as dots, closer together and faster with more tokens, the lighter string slipping through the other', () => {
    const trickle = beadsOf(1.5);
    const busy = beadsOf(5);
    expect(trickle.gap).toBe(60);
    expect(busy.gap).toBeLessThan(trickle.gap);
    // Pixels a second: faster with more tokens.
    expect(busy.gap / busy.seconds).toBeGreaterThan(trickle.gap / trickle.seconds);
    for (const b of [trickle, busy]) {
      // A little faster, by about one gap in the drift's time.
      expect(b.shadeSeconds).toBeLessThan(b.seconds);
      const slip = (b.gap / b.shadeSeconds - b.gap / b.seconds) * BEAD_DRIFT_SECONDS;
      expect(slip).toBeGreaterThan(b.gap * 0.7);
      expect(slip).toBeLessThan(b.gap * 1.3);
    }
  });

  it('curve down to the council in their maker’s channel and reach its card from above', () => {
    const d = councilPath(200, 150, 214, 92, 540);
    // Level out of the card, as Bézier curves without a corner.
    expect(d.startsWith('M 200 150 C 207.7 150')).toBe(true);
    expect(d).not.toMatch(/[QA]/);
    // Down its channel until just above the lanes' end, then one sweep arriving straight down into the card.
    expect(d).toContain('L 214 490 C 214');
    expect(d.endsWith('92 510 92 540')).toBe(true);
  });

  it('sit side by side where they leave a maker and where they join a card', () => {
    const r = ribbonsOf(
      [
        { who: 'claude', to: 'row:a', rate: 100 },
        { who: 'claude', to: 'council', rate: 100 },
        { who: 'gemini', to: 'row:a', rate: 100 },
        // Whombat's and Elsewhere's share one chip: one ribbon.
        { who: 'claude', to: 'whombat', rate: 50 },
        { who: 'claude', to: 'elsewhere', rate: 50 },
      ],
      (who) => (who === 'claude' ? 120 : 400),
      (flow) =>
        flow.to === 'council'
          ? { at: 'seat:0', side: 'top', x: 92, y: 540 }
          : flow.to === 'row:a'
            ? { at: 'row:a', side: 'left', x: 270, y: 60 }
            : { at: 'sinks:claude', side: 'left', x: 270, y: 200 },
    );
    const at = (key: string) => {
      const d = r.find((x) => x.key === key)?.d ?? '';
      const n = d.split(' ').map(Number);
      return { from: n[2] ?? 0, to: n[n.length - 1] ?? 0 };
    };
    expect(r.map((x) => x.key).sort()).toEqual([
      'claude|row:a',
      'claude|seat:0',
      'claude|sinks:claude',
      'gemini|row:a',
    ]);
    // Out of Claude's card: to the row above, the chip below, then the council last; into the row: Claude's first.
    expect(at('claude|row:a').from).toBeLessThan(at('claude|sinks:claude').from);
    expect(at('claude|sinks:claude').from).toBeLessThan(at('claude|seat:0').from);
    expect(at('claude|row:a').to).toBeLessThan(at('gemini|row:a').to);
    expect(at('claude|row:a').to + at('gemini|row:a').to).toBeCloseTo(120, 0);
    expect(r.find((x) => x.key === 'claude|sinks:claude')?.width).toBe(ribbonWidth(100));
    // A place the page doesn't draw has no ribbon.
    expect(
      ribbonsOf(
        [{ who: 'openai', to: 'elsewhere', rate: 5 }],
        () => 100,
        () => undefined,
      ),
    ).toEqual([]);
  });

  it('seat the elders by their makers’ lanes, keeping the council’s order within a maker', () => {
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
    ];
    seats.push(seat('Neon', 'gemini'));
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
    // Claude's 1020 coding tokens over three threads and two thinking seats; the seats are one council.
    expect(flows.find((x) => x.who === 'claude' && x.to === 'council')?.rate).toBe(408);
    expect(flows.find((x) => x.to === 'row:th_finance')?.rate).toBe(204);
    expect(flows.find((x) => x.to === 'whombat')).toEqual({ who: 'claude', to: 'whombat', rate: 126 });
  });
});

describe('the Software page’s lanes', () => {
  const thread = (id: string, who: DeskFlowThread['who']): DeskFlowThread => ({
    id,
    title: id,
    who,
    state: 'working',
  });

  it('give each maker a lane, other models one after them, and a maker without threads its card', () => {
    const lanes = lanesOf(
      { makers: FIXTURE_FLOWS_VIEW.makers, threads: [thread('a', 'other'), thread('b', 'claude')] },
      () => false,
    );
    expect(lanes.map((l) => [l.who, l.threads.length])).toEqual([
      ['claude', 1],
      ['openai', 0],
      ['gemini', 0],
      ['other', 1],
    ]);
    // Every lane fits, one under the other, the room left shared alike.
    const last = lanes.at(-1);
    expect(last && last.y + last.h).toBeLessThanOrEqual(70 + 432);
    expect(lanes[1]?.y).toBe((lanes[0]?.y ?? 0) + (lanes[0]?.h ?? 0) + 8);
  });

  it('show a thread fewer in the fullest lane when they don’t all fit, after the quiet lanes got tighter', () => {
    const many = Array.from({ length: 12 }, (_, i) => thread(`c${i}`, 'claude'));
    const lanes = lanesOf(
      { makers: FIXTURE_FLOWS_VIEW.makers, threads: [...many, thread('g', 'gemini')] },
      () => true,
    );
    const claude = lanes.find((l) => l.who === 'claude');
    expect(claude?.threads.length).toBeLessThan(12);
    expect((claude?.threads.length ?? 0) + (claude?.hidden ?? 0)).toBe(12);
    expect(lanes.find((l) => l.who === 'gemini')?.threads.length).toBe(1);
    // The quiet lanes at their tightest (no hour, no week) leave Claude's room for four threads and its chip.
    expect(claude?.threads.length).toBe(4);
    const last = lanes.at(-1);
    expect(last && last.y + last.h).toBeLessThanOrEqual(70 + 432);
  });
});

describe('the Software page’s top line', () => {
  const fw = screenWords('en').flows;

  it('says what goes on now in one sentence', () => {
    const say = nowSentence(FIXTURE_FLOWS_VIEW, fw);
    // Its parts: the threads at work (with the ones not shown), the one waiting, the council's round, the landing.
    for (const part of ['7', '1', 'round 2', 'finance-receipts']) expect(say).toContain(part);
    expect(say).not.toContain('t3/');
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
});

describe('the Software page’s numbers', () => {
  it('say counts short', () => {
    expect(shortCount(847)).toBe('847');
    expect(shortCount(1240)).toBe('1.2k');
    expect(shortCount(41_200)).toBe('41k');
    expect(shortCount(1_250_000)).toBe('1.3 M');
    expect(shortCount(1240, 'nl')).toBe('1,2k');
  });
});
