import { describe, expect, it } from 'vitest';
import { queueHours } from '../projects/queued';

describe('queue hours in the box’s time zone', () => {
  const queue = { enabled: true, limit: 1, stopOnDecision: true };
  const open = (startHour: number, endHour: number, at: string) =>
    queueHours({ ...queue, startHour, endHour }, new Date(at), 'Europe/Amsterdam');

  it('includes the start, excludes the end and follows the summer clock', () => {
    expect(open(9, 17, '2026-07-01T07:00Z')).toBe(true);
    expect(open(9, 17, '2026-07-01T15:00Z')).toBe(false);
    expect(open(9, 17, '2026-01-01T07:00Z')).toBe(false);
  });

  it('ends a one-time schedule at the exact instant even inside the daily window', () => {
    const tonight = { ...queue, startHour: 22, endHour: 6, expiresAt: '2026-01-02T03:30:00.000Z' };
    const openAt = (at: string) => queueHours(tonight, new Date(at), 'Europe/Amsterdam');
    expect(openAt('2026-01-02T03:29:59.999Z')).toBe(true);
    expect(openAt(tonight.expiresAt)).toBe(false);
    expect(openAt('2026-01-02T22:00Z')).toBe(false);
  });

  it('allows both sides of midnight and treats equal hours as all day', () => {
    expect(open(22, 4, '2026-01-01T21:00Z')).toBe(true);
    expect(open(22, 4, '2026-01-01T23:00Z')).toBe(true);
    expect(open(22, 4, '2026-01-02T03:00Z')).toBe(false);
    expect(open(4, 4, '2026-01-02T03:00Z')).toBe(true);
    expect(open(4, 4, '2026-01-02T12:00Z')).toBe(true);
  });
});
