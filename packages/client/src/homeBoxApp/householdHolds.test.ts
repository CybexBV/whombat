/**
 * Up next and the last reply on Home's own clock (Home API 2.46): only a trusted clock can expire a pause,
 * and while Home's calendar clock isn't set an end reads as the time left, or not known once it is past, and nothing
 * that happened gets a time of day. Facts, not sentences.
 */
import { type LogicalTarget, TargetsPage } from '@whombat/home-api/v2';
import { TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeHouseholdWords, householdHomeView, houseSnapshotAt } from './household';
import { homeRoomWords } from './roomPilot';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const w = homeHouseholdWords('en');
const room = homeRoomWords('en');
const page = TargetsPage.parse(TARGET_CALL_EXAMPLES.targets.output);
const at = Date.parse(page.at);
const lamp = page.targets[0] as LogicalTarget;
const hold = lamp.hold as NonNullable<LogicalTarget['hold']>;
const iso = (ms: number) => new Date(ms).toISOString();
// This device's clock is nowhere near Home's: only the time since the page arrived counts.
const RECEIVED = 1_000_000;
const timeOfDay = /\d{1,2}[:.]\d{2}/;

function home(change: Partial<LogicalTarget>, clock: 'trusted' | 'untrusted', since = 60_000) {
  return householdHomeView({
    minor: 46,
    house: { pages: [{ page: { ...page, clock, targets: [{ ...lamp, ...change }] }, receivedAt: RECEIVED }] },
    plans: null,
    rooms: new Map([['living-room', 'Living room']]),
    localNow: RECEIVED + since,
    o: O,
  });
}

const ending = (ms: number) => ({ hold: { ...hold, end: { kind: 'timer' as const, at: iso(ms) } } });
const pause = (view: ReturnType<typeof home>) => view.upNext.find((r) => r.id === `hold:${lamp.target}`);

describe('Up next on Home’s clock', () => {
  it('says when routines resume as the time left while Home’s clock isn’t set, never a time of day', () => {
    const row = pause(home(ending(at + 3_600_000), 'untrusted'));
    expect(row?.detail).not.toMatch(timeOfDay);
    expect(row?.detail).toContain(room.end.left(59, { count: 59 }));
    expect(pause(home(ending(at + 3_600_000), 'trusted'))?.detail).toContain('15:32');
  });

  it('keeps a pause Home still reports after its end: not known while the clock isn’t set', () => {
    const row = pause(home(ending(at - 60_000), 'untrusted', 1000));
    expect(row?.detail).toBe(room.end.unknown);
    expect(row?.detail).not.toMatch(timeOfDay);
  });

  it('omits an ended pause on a trusted clock', () => {
    expect(pause(home(ending(at - 60_000), 'trusted', 1000))).toBeUndefined();
  });

  it('never labels a live or cached view with an untrusted time of day', () => {
    expect(home({}, 'untrusted').stamp).toBe(w.problem.untrusted_clock);
    expect(
      houseSnapshotAt({ pages: [{ page: { ...page, clock: 'untrusted' }, receivedAt: RECEIVED }] }),
    ).toBeNull();
    expect(houseSnapshotAt({ pages: [{ page: { ...page, clock: 'trusted' }, receivedAt: RECEIVED }] })).toBe(
      at,
    );
  });
});

describe('the last reply on Home’s clock', () => {
  // Home chose Off ten minutes ago and the lamp confirmed it five minutes later.
  const decision = {
    request: 'press-lamp-123',
    at: iso(at - 600_000),
    requested: { action: 'power' as const, value: false },
    reason: 'manual' as const,
    result: {
      kind: 'chosen' as const,
      chosen: { action: 'power' as const, value: false },
      channel: 'living-bridge.left-on',
      feedback: {
        status: 'confirmed' as const,
        at: iso(at - 300_000),
        reading: { kind: 'on' as const, on: false },
      },
    },
  };

  it('keeps the reply without a time of day while Home’s clock isn’t set', () => {
    const untimed = home({ decision }, 'untrusted').lastReply;
    expect(untimed?.detail).toContain(w.shared.off);
    expect(untimed?.detail).not.toMatch(timeOfDay);
    expect(home({ decision }, 'trusted').lastReply?.detail).toContain('14:27');
  });
});
