import { appleHomeDoorPolicy, type HouseAppleHomeSettings } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { appleHomePickIds, remapAppleHomePicks } from './house-apple-home';

function settings(doors: Partial<HouseAppleHomeSettings['picks']['doors']>, everyday: string[] = []) {
  return {
    enabled: true,
    picks: {
      exposedDeviceIds: everyday,
      doors: { exposedDeviceIds: [], actionPolicy: 'read_only', devicePolicies: {}, ...doors },
    },
  } as HouseAppleHomeSettings;
}

describe('Apple Home picks from a backup file', () => {
  it('names the doors’ own rules among the devices to look up', () => {
    const ids = appleHomePickIds(
      settings({ exposedDeviceIds: ['hdv_door_a'], devicePolicies: { hdv_rule_only: 'safe_only' } }, [
        'hdv_lamp',
      ]).picks,
    );
    expect(ids.sort()).toEqual(['hdv_door_a', 'hdv_lamp', 'hdv_rule_only']);
  });

  it('gives a door that two file doors became the stricter rule, whichever comes first', () => {
    const here = new Map([
      ['hdv_door_a', 'hdv_here'],
      ['hdv_door_b', 'hdv_here'],
    ]);
    for (const order of [
      ['hdv_door_a', 'hdv_door_b'],
      ['hdv_door_b', 'hdv_door_a'],
    ]) {
      // One door on the default (read only), the other allowed to act.
      const out = remapAppleHomePicks(
        settings({ exposedDeviceIds: order, devicePolicies: { hdv_door_b: 'allow_act' } }),
        here,
      );
      expect(out?.picks.doors.exposedDeviceIds).toEqual(['hdv_here']);
      expect(appleHomeDoorPolicy('hdv_here', out?.picks ?? settings({}).picks)).toBe('read_only');
    }
    // Under a safe-only default the stricter of the two is safe only.
    const safe = remapAppleHomePicks(
      settings({
        exposedDeviceIds: ['hdv_door_a', 'hdv_door_b'],
        actionPolicy: 'safe_only',
        devicePolicies: { hdv_door_a: 'allow_act' },
      }),
      here,
    );
    expect(appleHomeDoorPolicy('hdv_here', safe?.picks ?? settings({}).picks)).toBe('safe_only');
  });

  it('keeps a rule for a door that isn’t shown, and drops what didn’t come back', () => {
    const out = remapAppleHomePicks(
      settings(
        {
          exposedDeviceIds: ['hdv_door_a', 'hdv_gone_door'],
          devicePolicies: { hdv_door_a: 'allow_act', hdv_rule_only: 'safe_only', hdv_gone_rule: 'allow_act' },
        },
        ['hdv_lamp', 'hdv_gone_lamp'],
      ),
      new Map([
        ['hdv_door_a', 'hdv_door_here'],
        ['hdv_rule_only', 'hdv_rule_here'],
        ['hdv_lamp', 'hdv_lamp_here'],
      ]),
    );
    expect(out).toEqual(
      settings(
        {
          exposedDeviceIds: ['hdv_door_here'],
          devicePolicies: { hdv_door_here: 'allow_act', hdv_rule_here: 'safe_only' },
        },
        ['hdv_lamp_here'],
      ),
    );
  });
});
