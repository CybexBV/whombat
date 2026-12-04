import type { HouseHaNeedItem } from '@whombat/core';
import { HOUSE_SWITCH_OFF_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  formatHaBlockers,
  formatHaNeedLine,
  formatHaRefKind,
  formatHaSwitchOffError,
  formatHaTally,
  groupHaNeeds,
  haNeedsTotalsRows,
  houseSwitchOffAvailable,
} from './index';

const scene: HouseHaNeedItem = {
  kind: 'reference',
  key: 'scene:hsc_1',
  name: 'Evening',
  reason: 'uses_ha',
  todo: 'change',
  refKind: 'scene',
  usesName: 'Porch light',
};
const porch: HouseHaNeedItem = {
  kind: 'device',
  key: 'dev:ha-porch',
  name: 'Porch light',
  reason: 'on_ha',
  todo: 'move',
  roomName: 'Hall',
  entityCount: 2,
};

describe('House without Home Assistant words', () => {
  it('says why each item still needs Home Assistant and what to do, in English and Dutch', () => {
    expect(formatHaNeedLine(scene).why).toContain('Porch light');
    expect(formatHaNeedLine(porch, 'nl').why).toContain('Hall');
    expect(formatHaNeedLine(porch).todo).not.toBe(formatHaNeedLine(porch, 'nl').todo);
    // A kind a newer box names reads as “In Whombat”.
    expect(formatHaRefKind('garden_robot')).toBe(formatHaRefKind(undefined));
    expect(formatHaRefKind('scene', 'nl')).not.toBe(formatHaRefKind(undefined, 'nl'));
  });

  it('counts, groups and names blockers', () => {
    expect(formatHaTally({ total: 4, moved: 1, dropped: 1, needed: 2 })).toContain('2 of 4');
    expect(groupHaNeeds([scene, porch]).map((g) => g.kind)).toEqual(['device', 'reference']);
    const rows = haNeedsTotalsRows({
      entities: { total: 4, moved: 1, dropped: 0, needed: 3 },
      devices: 3,
      automations: { total: 0, moved: 0, dropped: 0, needed: 0 },
      scripts: { total: 0, moved: 0, dropped: 0, needed: 0 },
      scenes: { total: 0, moved: 0, dropped: 0, needed: 0 },
      helpers: { total: 0, moved: 0, dropped: 0, needed: 0 },
      appleHome: { total: 0, moved: 0, dropped: 0, needed: 0 },
      references: 5,
      moves: 0,
      historyImports: 0,
      needed: 8,
    });
    expect(rows.map((r) => r.key)).toEqual(['entities', 'references']);
    const line = formatHaBlockers([{ kind: 'device', name: 'Porch light' }], 4);
    expect(line).toContain('Porch light');
    expect(line).toContain('3');
    expect(formatHaBlockers([{ kind: 'device', name: 'Porch light' }], 4, 'nl')).toContain('3');
    expect(formatHaBlockers([{ kind: 'device', name: 'Porch light' }], 1)).not.toContain('1');
    expect(formatHaSwitchOffError('ha_still_needed', 'nl')).toBeTruthy();
    expect(formatHaSwitchOffError('stale')).toBeNull();
  });

  it('is there only for the owner on a box that speaks it', () => {
    const at = { major: 5, minor: HOUSE_SWITCH_OFF_MINOR };
    expect(houseSwitchOffAvailable({ protocol: at, owner: true })).toBe(true);
    expect(houseSwitchOffAvailable({ protocol: at, owner: false })).toBe(false);
    expect(
      houseSwitchOffAvailable({ protocol: { major: 5, minor: HOUSE_SWITCH_OFF_MINOR - 1 }, owner: true }),
    ).toBe(false);
  });
});
