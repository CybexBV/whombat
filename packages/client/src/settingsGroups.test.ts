import { describe, expect, it } from 'vitest';
import { isMovedAdvancedPart, SETTINGS_GROUPS, settingsGroupText } from './settingsGroups';

describe('Settings in six groups', () => {
  it('names the groups, the assistant by its name', () => {
    const names = settingsGroupText().groups('neo');
    expect(SETTINGS_GROUPS.map((g) => names[g])).toEqual([
      'You',
      'Neo',
      'Connections',
      'This Whombat',
      'News and weather',
      'Advanced',
    ]);
    expect(settingsGroupText().agent('neo').may).toBe('What Neo may do');
  });

  it('knows the pages that moved out of Advanced', () => {
    expect(isMovedAdvancedPart('keys')).toBe(true);
    expect(isMovedAdvancedPart('model')).toBe(false);
  });
});
