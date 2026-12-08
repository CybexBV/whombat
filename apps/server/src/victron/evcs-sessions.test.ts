import { describe, expect, it } from 'vitest';
import { type StoredSession, sessionMonths, sessionStep } from './evcs-sessions';

const T0 = new Date('2026-12-08T17:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const CHARGING = 2;
const CONNECTED = 1;
const GONE = 0;

const open = (over: Partial<StoredSession> = {}): StoredSession => ({
  startedAt: at(0),
  seenAt: at(10),
  endedAt: null,
  energyKwh: 1.5,
  chargingS: 600,
  ...over,
});

describe('a charging station’s sessions', () => {
  it('starts one at the first read that counts energy, about when charging began', () => {
    const step = sessionStep(null, { status: CHARGING, sessionTime: 600, sessionEnergy: 1.5 }, at(10));
    expect(step).toEqual({
      kind: 'insert',
      row: { startedAt: at(0), seenAt: at(10), endedAt: null, energyKwh: 1.5, chargingS: 600 },
    });
  });

  it('goes on while the counters rise, and ends at the first read with the car gone', () => {
    expect(sessionStep(open(), { status: CHARGING, sessionTime: 900, sessionEnergy: 2.2 }, at(15))).toEqual({
      kind: 'update',
      startedAt: at(0),
      set: { seenAt: at(15), energyKwh: 2.2, chargingS: 900 },
    });
    expect(sessionStep(open(), { status: GONE, sessionTime: 600, sessionEnergy: 1.5 }, at(15))).toEqual({
      kind: 'update',
      startedAt: at(0),
      set: { seenAt: at(15), energyKwh: 1.5, chargingS: 600, endedAt: at(15) },
    });
  });

  it('keeps an ended one as it was while the station still shows it', () => {
    const ended = open({ endedAt: at(15) });
    expect(sessionStep(ended, { status: GONE, sessionTime: 600, sessionEnergy: 1.5 }, at(20))).toEqual({
      kind: 'none',
    });
  });

  it('ends the open one when a new car’s counters start from 0', () => {
    expect(sessionStep(open(), { status: CONNECTED, sessionTime: 0, sessionEnergy: 0 }, at(20))).toEqual({
      kind: 'none',
    });
    expect(sessionStep(open(), { status: GONE, sessionTime: 0, sessionEnergy: 0 }, at(20))).toEqual({
      kind: 'update',
      startedAt: at(0),
      set: { endedAt: at(20) },
    });
  });

  it('makes counters that went back a new session, after the one before', () => {
    const step = sessionStep(open(), { status: CHARGING, sessionTime: 120, sessionEnergy: 0.3 }, at(20));
    expect(step).toEqual({
      kind: 'insert',
      row: { startedAt: at(18), seenAt: at(20), endedAt: null, energyKwh: 0.3, chargingS: 120 },
      closeLast: at(10),
    });
    // A start worked out to before the last read of the one before is put just after it.
    const early = sessionStep(open(), { status: CHARGING, sessionTime: 1200, sessionEnergy: 0.3 }, at(20));
    expect(early.kind === 'insert' && early.row.startedAt).toEqual(new Date(at(10).getTime() + 1000));
  });

  it('makes counters that changed after the car left a new session', () => {
    const ended = open({ endedAt: at(15) });
    const step = sessionStep(ended, { status: CHARGING, sessionTime: 300, sessionEnergy: 2.5 }, at(40));
    expect(step.kind).toBe('insert');
    expect(step.kind === 'insert' && step.closeLast).toBeUndefined();
  });

  it('adds up the energy and sessions per month in the burrow’s zone, this month last', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    const months = sessionMonths(
      [
        { startedAt: new Date('2026-12-01T10:00:00Z'), energyKwh: 10.25 },
        { startedAt: new Date('2026-12-03T10:00:00Z'), energyKwh: 4.5 },
        // 30 November 23:30 UTC is 1 December in Amsterdam.
        { startedAt: new Date('2026-11-30T23:30:00Z'), energyKwh: 2 },
        { startedAt: new Date('2026-10-15T10:00:00Z'), energyKwh: 7 },
        { startedAt: new Date('2025-01-15T10:00:00Z'), energyKwh: 99 },
      ],
      now,
      'Europe/Amsterdam',
    );
    expect(months).toHaveLength(12);
    expect(months.at(-1)).toMatchObject({ key: '2026-12', label: 'Dec', kwh: 16.75, sessions: 3 });
    expect(months.at(-3)).toMatchObject({ key: '2026-10', kwh: 7, sessions: 1 });
    expect(months[0]?.key).toBe('2026-01');
    expect(months.reduce((n, m) => n + m.sessions, 0)).toBe(4);
  });
});
