/**
 * Who counts as a Whombat's owner for its Home boxes (docs/decisions/home.md): only its owner's join names it as their
 * link and only its owner's app asks for its links. On a page holding one Whombat that is read from the Whombat; until
 * it answers, and when it can't, the person is no owner.
 */
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import { describe, expect, it, vi } from 'vitest';
import { joinLinkOf } from './hub';
import { singleWhombatHomeBoxHub } from './webHub';

// A Whombat's key, as the example world's Home box has one.
const KEY = FAKE_HOME_BOX.key;

function stubSession(status: ConnectionState['status']) {
  let state = { status, info: { protocol: { major: 1, minor: 120 } } } as unknown as ConnectionState;
  const listeners = new Set<(s: ConnectionState) => void>();
  const session = {
    state: () => state,
    onState(listener: (s: ConnectionState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ApplianceSession;
  return {
    session,
    open() {
      state = { ...state, status: 'open' } as ConnectionState;
      for (const l of [...listeners]) l(state);
    },
  };
}

const hubWith = (status: ConnectionState['status'], readRole: () => Promise<'owner' | 'member' | null>) => {
  const { session, open } = stubSession(status);
  const hub = singleWhombatHomeBoxHub({
    device: 'dev_home',
    name: 'Home Whombat',
    key: KEY,
    session,
    readRole,
  });
  return { hub, open };
};

const ownerOf = (hub: ReturnType<typeof singleWhombatHomeBoxHub>) => hub.whombats()[0]?.owner;

describe('a Whombat’s owner, for its Home boxes', () => {
  it('names only a Whombat the person owns as their link', () => {
    const whombat = { device: 'd', name: 'Home Whombat', online: true, speaksHome: true, key: KEY };
    expect(joinLinkOf({ ...whombat, owner: true })).toEqual({ key: KEY, name: 'Home Whombat' });
    expect(joinLinkOf({ ...whombat, owner: false })).toBeNull();
    expect(joinLinkOf({ ...whombat, owner: true, key: null })).toBeNull();
  });

  it('counts the person as owner only once the Whombat says so', async () => {
    const readRole = vi.fn(async () => 'owner' as const);
    const { hub, open } = hubWith('connecting', readRole);
    expect(ownerOf(hub)).toBe(false);
    expect(readRole).not.toHaveBeenCalled();
    open();
    await vi.waitFor(() => expect(ownerOf(hub)).toBe(true));
    expect(hub.whombatApi('dev_home')).toBeNull(); // not until the Whombat says it speaks Home API 2
  });

  it('counts a member (an admin is one too) and an unknown role as no owner', async () => {
    for (const readRole of [
      async () => 'member' as const,
      async () => null,
      () => Promise.reject(new Error('no answer')),
    ]) {
      const asked = vi.fn(readRole);
      const { hub } = hubWith('open', asked);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      // Let the answer (or its failure) land before looking.
      await new Promise((settled) => setTimeout(settled, 0));
      expect(ownerOf(hub)).toBe(false);
      expect(joinLinkOf(hub.whombats()[0] as never)).toBeNull();
    }
  });
});
