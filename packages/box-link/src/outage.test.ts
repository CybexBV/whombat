import { describe, expect, it } from 'vitest';
import { Outage, outageDuration } from './outage';

describe('outageDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(outageDuration(0)).toBe('0 s');
    expect(outageDuration(40_000)).toBe('40 s');
    expect(outageDuration(192_000)).toBe('3 min 12 s');
    expect(outageDuration(180_000)).toBe('3 min');
    expect(outageDuration(7_500_000)).toBe('2 h 5 min');
    expect(outageDuration(7_200_000)).toBe('2 h');
  });
});

describe('Outage', () => {
  it('logs info during grace, one warning after grace, debug in between, and one recovery line', () => {
    let now = 1_000;
    const entries: { level: string; msg: string }[] = [];
    const log = {
      info: (_obj: object, msg: string) => entries.push({ level: 'info', msg }),
      warn: (_obj: object, msg: string) => entries.push({ level: 'warn', msg }),
      debug: (_obj: object, msg: string) => entries.push({ level: 'debug', msg }),
    };
    const outage = new Outage({
      what: 'relay: the control plane',
      log: () => log,
      graceMs: 60_000,
      now: () => now,
    });

    expect(outage.down).toBe(false);
    outage.failed(new Error('502'));
    expect(outage.down).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('info');

    now += 20_000;
    outage.failed(new Error('502'));
    expect(entries[1]?.level).toBe('debug');

    now += 45_000;
    outage.failed(new Error('502'));
    expect(entries[2]?.level).toBe('warn');

    now += 10_000;
    outage.failed(new Error('502'));
    expect(entries[3]?.level).toBe('debug');

    now += 5_000;
    outage.ok();
    expect(outage.down).toBe(false);
    expect(entries[4]?.level).toBe('info');
    expect(entries[4]?.msg).toContain('reachable again');

    // Calling ok() while already healthy logs nothing.
    outage.ok();
    expect(entries).toHaveLength(5);
  });
});
