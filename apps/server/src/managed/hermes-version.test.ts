import { describe, expect, it } from 'vitest';
import { applianceHermes, legacyVersion } from './hermes-version';

const check = (ready: boolean, version: string | null) => ({ ready, version, problem: null, detail: null });

describe('the Hermes version This Whombat shows', () => {
  it('is the ready runner’s version, cut to fit the contract, and unknown otherwise', () => {
    expect(applianceHermes(check(true, '0.22.5'))).toEqual({ version: '0.22.5' });
    expect(applianceHermes(check(true, 'x'.repeat(120)))?.version).toHaveLength(64);
    expect(legacyVersion(null)).not.toHaveProperty('hermes');
    expect(legacyVersion(check(true, '1.0.2'))).toEqual({ hermes: { version: '1.0.2' } });
    expect(applianceHermes(null)).toBeNull();
    expect(applianceHermes(check(false, '0.22.5'))).toBeNull();
    expect(applianceHermes(check(true, null))).toBeNull();
    expect(applianceHermes(check(true, '  '))).toBeNull();
  });
});
