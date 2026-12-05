import { describe, expect, it } from 'vitest';
import { isMovedAdvancedPart } from './settingsGroups';

describe('Settings in six groups', () => {
  it('knows the pages that moved out of Advanced', () => {
    expect(isMovedAdvancedPart('keys')).toBe(true);
    expect(isMovedAdvancedPart('model')).toBe(false);
  });
});
