import { describe, expect, it } from 'vitest';
import {
  advancedRows,
  isMovedAdvancedPart,
  MOVED_ADVANCED_PARTS,
  SETTINGS_GROUPS,
  settingsGroupText,
} from './settingsGroups';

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

  it('keeps every expert page in Advanced, in its fold', () => {
    const rows = advancedRows('Dusty');
    expect(rows.map((r) => r.key)).toEqual([
      'model',
      'ai',
      'spend',
      'running',
      'skills',
      'audit',
      'diagnostics',
    ]);
    expect(rows.find((r) => r.key === 'skills')?.section).toBe('work');
    expect(new Set(rows.map((r) => r.section))).toEqual(new Set(['ai', 'work', 'whombat']));
    // The Spend report is called Usage; what moved out (Connections, GitHub, the keys, schedules…) has no row here.
    expect(rows.find((r) => r.key === 'spend')?.title).toBe('Usage');
    for (const moved of MOVED_ADVANCED_PARTS)
      expect(rows.find((r) => (r.key as string) === moved)).toBeUndefined();
    expect(isMovedAdvancedPart('keys')).toBe(true);
    expect(isMovedAdvancedPart('model')).toBe(false);
    expect(rows.find((r) => r.key === 'model')?.line).toContain('Dusty');
  });
});
