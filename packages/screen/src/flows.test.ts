import { describe, expect, it } from 'vitest';
import {
  flowsOf,
  gridStep,
  pulseSpeed,
  ribbonPath,
  ribbonsOf,
  ribbonWidth,
  seatOrder,
  shortCount,
} from './FlowsView';
import { FIXTURE_FLOWS_VIEW, FIXTURE_FLOWS_VIEW_OLDER } from './fixtures';
import type { DeskFlowSeat } from './types';

describe('the Software page’s ribbons', () => {
  it('run as a bezier that leaves its card level and joins the next level', () => {
    expect(ribbonPath(200, 100, 316, 60)).toBe('M 200 100 C 263.8 100 252.2 60 316 60');
  });

  it('are wider and their pulses faster with more tokens, and calm where nothing measures them', () => {
    expect(ribbonWidth(0)).toBe(2);
    expect(ribbonWidth(10)).toBeLessThan(ribbonWidth(1000));
    expect(ribbonWidth(1e9)).toBe(9);
    expect(ribbonWidth(undefined)).toBe(2.5);
    expect(pulseSpeed(10)).toBeLessThan(pulseSpeed(1000));
    expect(pulseSpeed(undefined)).toBe(45);
  });

  it('sit side by side where they leave a maker and where they join a card', () => {
    const r = ribbonsOf(
      [
        { who: 'claude', to: 'row:a', rate: 100 },
        { who: 'claude', to: 'council', rate: 100 },
        { who: 'gemini', to: 'row:a', rate: 100 },
      ],
      (to) => (to === 'council' ? 480 : to === 'row:a' ? 60 : undefined),
    );
    const at = (key: string) => {
      const d = r.find((x) => x.key === key)?.d ?? '';
      const n = d.split(' ').map(Number);
      return { from: n[2] ?? 0, to: n[n.length - 1] ?? 0 };
    };
    // Out of Claude's card: to the row above, then the council below it; into the row: Claude's above Gemini's.
    expect(at('claude|row:a').from).toBeLessThan(at('claude|council').from);
    expect(at('claude|row:a').to).toBeLessThan(at('gemini|row:a').to);
    expect(at('claude|row:a').to + at('gemini|row:a').to).toBeCloseTo(120, 0);
    // A place the page doesn't draw has no ribbon.
    expect(ribbonsOf([{ who: 'openai', to: 'elsewhere', rate: 5 }], () => undefined)).toEqual([]);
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
    expect(seatOrder(seats).map((s) => s.name)).toEqual(['Neon', 'Sol', 'Opus', 'Fable', 'Other']);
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

describe('the Software page’s numbers', () => {
  it('step the chart’s grid by 1, 2 or 5 times a power of ten', () => {
    expect(gridStep(250_000)).toBe(100_000);
    expect(gridStep(560_000)).toBe(200_000);
    expect(gridStep(1_100_000)).toBe(500_000);
    expect(gridStep(1)).toBe(1);
  });

  it('say counts short', () => {
    expect(shortCount(847)).toBe('847');
    expect(shortCount(1240)).toBe('1.2k');
    expect(shortCount(41_200)).toBe('41k');
    expect(shortCount(1_250_000)).toBe('1.3 M');
    expect(shortCount(1240, 'nl')).toBe('1,2k');
  });
});
