import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import { HOME_CALL_NAMES, HOME_CALLS, HOME_MAINTENANCE_MINOR, readCall } from '../src/v2/index.js';

describe('Home maintenance', () => {
  it('only exposes maintenance calls in the owner’s own session when both ends speak 2.10', () => {
    const calls = HOME_CALL_NAMES.filter((name) => HOME_CALLS[name].since === HOME_MAINTENANCE_MINOR);
    expect(calls.sort()).toEqual([
      'backup.list',
      'backup.recovery.check',
      'updates.internet',
      'updates.internet.set',
    ]);
    for (const name of calls) {
      expect(HOME_CALLS[name]).toMatchObject({ agents: false, screens: false, need: 'owner' });
      const { input, output } = CALL_EXAMPLES[name];
      expect(readCall('home_box', name, input, 10, 9).ok).toBe(false);
      expect(readCall('home_box', name, input, 9, 10).ok).toBe(false);
      expect(readCall('home_box', name, input, 10, 10).ok).toBe(true);
      expect(HOME_CALLS[name].output.parse(output)).toEqual(output);
    }
  });

  it('never accepts a caller-supplied update site or returns a code on validation', () => {
    expect(
      readCall('home_box', 'updates.internet.set', { on: true, url: 'https://example.com' }, 10, 10).ok,
    ).toBe(false);
    expect(
      HOME_CALLS['backup.recovery.check'].output.safeParse({ valid: true, recoveryCode: 'bad' }).success,
    ).toBe(false);
  });
});
