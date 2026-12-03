import { describe, expect, it } from 'vitest';
import { memorialDay } from './asks';

describe('memorialDay', () => {
  it('dates an answer’s payment on the document’s day', () => {
    expect(memorialDay('2026-03-05', { startDate: '2026-01-01', closedMonths: new Set() })).toBe(
      '2026-03-05',
    );
  });

  it('dates it on the books’ first day for a document from before them', () => {
    expect(memorialDay('2025-12-20', { startDate: '2026-01-01', closedMonths: new Set() })).toBe(
      '2026-01-01',
    );
  });

  it('moves it to the first open month', () => {
    const bounds = { startDate: '2026-01-01', closedMonths: new Set(['2026-01', '2026-02']) };
    expect(memorialDay('2025-12-20', bounds)).toBe('2026-03-01');
    expect(memorialDay('2026-02-10', bounds)).toBe('2026-03-01');
  });
});
