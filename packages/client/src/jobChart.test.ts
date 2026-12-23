import { describe, expect, it } from 'vitest';
import { JOB_ROWS_MAX, jobMeasures, jobTrend } from './jobChart';

describe('before and after', () => {
  it('puts both values on one scale, whatever their units, and the goal on it', () => {
    const m = jobMeasures(
      'Goal: 80% less\n- **Find a flight:** 1.3 s -> 20 ms\n- First plane on the map: 2,148 ms → 1,837 ms\n\nIn a test browser.',
    );
    expect(m?.goal).toEqual({ percent: 80, less: true });
    expect(m?.note).toBe('In a test browser.');
    expect(m?.rows[0]).toMatchObject({
      label: 'Find a flight',
      before: '1.3 s',
      after: '20 ms',
      beforeShare: 1,
      change: 'better',
    });
    expect(m?.rows[0]?.afterShare).toBeCloseTo(0.0154, 3);
    expect(m?.rows[0]?.goalShare).toBeCloseTo(0.2);
    expect(m?.rows[1]?.afterShare).toBeCloseTo(0.855, 2);
    expect(m?.partial).toBe(false);
  });

  it('shows what got worse, what stayed the same and where more is better', () => {
    const rows = jobMeasures(
      '- Build: 2.4 min -> 2.6 min\n- Memory: 300 MB -> 301 MB\n- Battery: 5 h -> 8 h (higher is better)\n- Bugs: 4 -> 0',
    )?.rows;
    expect(rows?.map((r) => r.change)).toEqual(['worse', 'same', 'better', 'better']);
    // The larger value fills the row, so a bar never runs out of it.
    expect(rows?.[0]).toMatchObject({ afterShare: 1 });
    expect(rows?.[0]?.beforeShare).toBeLessThan(1);
    expect(rows?.[3]?.afterShare).toBe(0);
  });

  it('gives a value without a unit the other’s, and reads a Dutch decimal and money', () => {
    const rows = jobMeasures('- Wait: 1,3 -> 0,2 s\n- Cost: €12.50 -> €9')?.rows;
    expect(rows?.[0]).toMatchObject({ before: '1,3 s', after: '0,2 s' });
    expect(rows?.[0]?.afterShare).toBeCloseTo(0.154, 2);
    expect(rows?.[1]).toMatchObject({ before: '€12.50', after: '€9', change: 'better' });
  });

  it('leaves out what doesn’t compare and what is over the limit, and says so', () => {
    const mixed = jobMeasures('- Search: 1 s -> 200 MB\n- Wait: 2 s -> 1 s\n- It feels faster');
    expect(mixed?.rows.map((r) => r.label)).toEqual(['Wait']);
    expect(mixed?.partial).toBe(true);
    const many = jobMeasures(Array.from({ length: 9 }, (_, i) => `- Row ${i}: 2 s -> 1 s`).join('\n'));
    expect(many?.rows).toHaveLength(JOB_ROWS_MAX);
    expect(many?.partial).toBe(true);
    expect(jobMeasures('Everything is faster.')).toBeNull();
  });
});

describe('over time', () => {
  it('draws a line from three points of one kind', () => {
    const t = jobTrend('- 1 Dec: 4 s\n- 2 Dec: 2 s\n- 3 Dec: 1000 ms');
    expect(t?.points.map((p) => p.share)).toEqual([1, 0.5, 0.25]);
    expect(t?.points[2]).toMatchObject({ label: '3 Dec', value: '1000 ms' });
    expect(jobTrend('- 1 Dec: 4 s\n- 2 Dec: 2 s')).toBeNull();
    expect(jobTrend('- 1 Dec: 4 s\n- 2 Dec: 2 MB\n- 3 Dec: 1 s')).toBeNull();
  });
});
