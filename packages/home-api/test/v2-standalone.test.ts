import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import { HOME_API, HOME_CALL_NAMES, HOME_CALLS, HOME_STANDALONE_MINOR, OwnLink } from '../src/v2/index.js';

describe('Home API 2.3: a Home box without a Whombat', () => {
  it('came with 2.3 and added no call', () => {
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_STANDALONE_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_STANDALONE_MINOR)).toEqual([]);
  });

  it('carries the code that adds the own Link to the owner’s account, and older answers still read', () => {
    const waiting = CALL_EXAMPLES['ownLink.set'].output;
    expect(OwnLink.parse(waiting).pending?.code).toBe('KXQM-TRWA');
    expect(OwnLink.safeParse({ on: false, state: 'off', since: null }).success).toBe(true);
    expect(OwnLink.safeParse({ on: true, state: 'connected', since: null, pending: null }).success).toBe(
      true,
    );
    const bad = (pending: unknown) =>
      OwnLink.safeParse({ on: true, state: 'connecting', since: null, pending }).success;
    expect(bad({ code: 'kxqm-trwa', url: 'https://app.whombat.com/link', expiresAt: waiting.since })).toBe(
      false,
    );
    expect(bad({ code: 'KXQM-TRWA', url: 'not a url', expiresAt: waiting.since })).toBe(false);
  });
});
