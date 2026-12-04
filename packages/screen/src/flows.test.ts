import { describe, expect, it } from 'vitest';
import { dashPace, gridStep, seatOrder, shortCount, turn } from './FlowsView';
import type { DeskFlowSeat } from './types';

describe('the Software page’s lines', () => {
  it('turn along a lane with rounded corners, or run straight when there is nothing to turn', () => {
    expect(turn(216, 100, 258, 58, 280)).toBe(
      'M 216 100 L 252 100 Q 258 100 258 94 L 258 64 Q 258 58 264 58 L 280 58',
    );
    expect(turn(216, 100, 258, 100, 280)).toBe('M 216 100 L 280 100');
    // A small step turns with a smaller corner.
    expect(turn(0, 0, 10, 4, 20)).toContain('Q 10 0 10 2');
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

  it('move the dashes faster with more output, and step them three to six times a second with reduced motion', () => {
    const calm = dashPace(undefined);
    const slow = dashPace(10);
    const fast = dashPace(2000);
    expect(fast.seconds).toBeLessThan(slow.seconds);
    expect(calm.calmSeconds).toBeGreaterThan(fast.calmSeconds);
    for (const p of [calm, slow, fast, dashPace(1e9), dashPace(0)]) {
      // Four steps a period: between three and six steps a second.
      expect(4 / p.calmSeconds).toBeGreaterThanOrEqual(3 - 1e-6);
      expect(4 / p.calmSeconds).toBeLessThanOrEqual(6 + 1e-6);
    }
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
