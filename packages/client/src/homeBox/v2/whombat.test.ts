/**
 * Which of the person's Whombats the move from Home Assistant asks (docs/decisions/home.md): their own, over an open
 * session that answers the move's calls without a link to the Home box.
 */
import { HOME_HA_OWN_WHOMBATS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { ApplianceSession } from '../../session/types';
import { answersHaHandOver, haHandOverWhombats } from './whombat';

const session = (status: 'open' | 'connecting', minor = HOME_HA_OWN_WHOMBATS_MINOR) =>
  ({
    state: () => (status === 'open' ? { status, info: { protocol: { major: 5, minor } } } : { status }),
  }) as unknown as ApplianceSession;

describe('the Whombats the move from Home Assistant asks', () => {
  it('asks only the person’s own Whombats over an open session that answers without a link', () => {
    const mine = { device: 'hq', name: 'Burrow HQ', owner: true, session: session('open') };
    expect(answersHaHandOver(mine)).toBe(true);
    expect(answersHaHandOver({ ...mine, owner: false })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: null })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: session('connecting') })).toBe(false);
    expect(answersHaHandOver({ ...mine, session: session('open', HOME_HA_OWN_WHOMBATS_MINOR - 1) })).toBe(
      false,
    );
    expect(
      haHandOverWhombats([mine, { ...mine, device: 'river', owner: false }]).map((w) => w.device),
    ).toEqual(['hq']);
  });
});
