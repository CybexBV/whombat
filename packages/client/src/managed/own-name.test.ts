/** A box's own address in the apps after an earlier rename: the 30 days the old one works, and the phone's copy. */
import { localLinkFor } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  ownAddressMovedView,
  ownAddressMoveTarget,
  ownAddressPasskeyMoved,
  ownAddressToKeep,
  ownNameText,
} from './own-name';

const N = ownNameText('en');

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-23T12:00:00Z');
const until = new Date(NOW + 30 * DAY).toISOString();
const own = {
  host: 'home.whombat.app',
  url: 'https://home.whombat.app/',
  leaving: {
    host: 'maple-otter-river.box.whombat.app',
    url: 'https://maple-otter-river.box.whombat.app/',
    until,
  },
};

describe('the 30 days after a change', () => {
  it('puts the moved banner only on the page at the old address', () => {
    expect(ownAddressMovedView(own, own.leaving.host, NOW, 'UTC')).toEqual({
      host: 'home.whombat.app',
      url: 'https://home.whombat.app/',
      text: N.moved('home.whombat.app', '23 December'),
    });
    expect(ownAddressMovedView(own, 'home.whombat.app', NOW)).toBeNull();
    expect(ownAddressMovedView(own, null, NOW)).toBeNull();
    expect(ownAddressMovedView(own, own.leaving.host, NOW + 31 * DAY)).toBeNull();
  });

  it('goes to the new address with the box’s device link, which opens there', () => {
    const link = localLinkFor({
      kind: 'device',
      appliance: '12D3KooWQ3BpNQUAmF3wTbNsGDk2RJhC9k1H7rpu97Vb2Q6hRfmQ',
      secret: 'A'.repeat(32),
      routes: [],
      own: own.url,
    });
    expect(ownAddressMoveTarget(link, own)).toBe(link);
    expect(new URL(ownAddressMoveTarget(link, own)).host).toBe('home.whombat.app');
    // A link for another address, or none: the new address itself.
    expect(ownAddressMoveTarget(null, own)).toBe(own.url);
    expect(ownAddressMoveTarget(link, { url: 'https://other.whombat.app/' })).toBe(
      'https://other.whombat.app/',
    );
  });

  it('asks for a passkey for the new address while the person’s are all for the old one', () => {
    expect(ownAddressPasskeyMoved(own, [{ rpId: own.leaving.host }])).toBe(true);
    expect(ownAddressPasskeyMoved(own, [{ rpId: own.leaving.host }, { rpId: own.host }])).toBe(false);
    expect(ownAddressPasskeyMoved(own, [])).toBe(false);
    expect(ownAddressPasskeyMoved({ host: own.host }, [{ rpId: own.leaving.host }])).toBe(false);
  });
});

describe('the phone’s copy of the address', () => {
  it('follows the box’s current host, and only when it changed', () => {
    expect(ownAddressToKeep('https://maple-otter-river.box.whombat.app/', own)).toBe(
      'https://home.whombat.app/',
    );
    expect(ownAddressToKeep('https://home.whombat.app/', own)).toBeNull();
    expect(ownAddressToKeep(undefined, own)).toBe('https://home.whombat.app/');
    // No own address in the answer (an older app's view, Link off): the phone keeps what it has.
    expect(ownAddressToKeep('https://home.whombat.app/', null)).toBeNull();
    expect(ownAddressToKeep(null, { host: 'evil.example.com', url: 'https://evil.example.com/' })).toBeNull();
  });
});
