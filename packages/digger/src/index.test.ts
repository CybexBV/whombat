import { describe, expect, it } from 'vitest';
import { DIGGER_VERSION } from './index';

describe('@whombat/digger', () => {
  it('names its version', () => {
    expect(DIGGER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
