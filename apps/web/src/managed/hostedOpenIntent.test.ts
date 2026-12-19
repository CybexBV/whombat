import { localLinkFor } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  findEnrolledForIntent,
  knownLinkTarget,
  linkIntentOf,
  parseHostedOpenIntent,
} from './hostedOpenIntent';

const PEER = '12D3KooWBoxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SECRET = 'AbCdEfGhIjKlMnOpQrStUv';
const LAN = {
  way: 'lan' as const,
  socket: 'ws://192.168.1.20:4480/v1/direct',
  web: 'http://192.168.1.20:4480/',
};

/** What the browser's address bar holds for `link`, split as `parseHostedOpenIntent` reads it. */
function opened(link: string) {
  const u = new URL(link);
  return parseHostedOpenIntent(u.pathname, u.search, u.hash);
}

describe('links the box makes, opened on app.whombat.com (open-route.md ORT-11)', () => {
  it('opens a hosted device link by its PeerId, with the box’s own address and ways beside it', () => {
    const link = localLinkFor({
      kind: 'device',
      appliance: PEER,
      secret: SECRET,
      routes: [LAN],
      own: 'https://linden.whombat.app/',
      hosted: true,
    });
    expect(link.startsWith('https://app.whombat.com/add-device#')).toBe(true);
    expect(opened(link)).toMatchObject({
      kind: 'device',
      host: 'linden.whombat.app',
      peerId: PEER,
      secret: SECRET,
      direct: { routes: [LAN] },
    });
  });

  it('opens a hosted invitation that names no own address, by its PeerId alone', () => {
    const link = localLinkFor({
      kind: 'invite',
      appliance: PEER,
      secret: SECRET,
      routes: [LAN],
      hosted: true,
    });
    expect(new URL(link).pathname).toBe('/join');
    const intent = opened(link);
    expect(intent).toMatchObject({ kind: 'invite', host: null, peerId: PEER, secret: SECRET });
    // Matched by its PeerId, never by an address it doesn't have.
    const known = { device: 'wb-1', peerId: PEER, enrolled: true } as Parameters<
      typeof findEnrolledForIntent
    >[0][0];
    expect(intent && findEnrolledForIntent([known], intent)?.device).toBe('wb-1');
  });

  it('takes an older link pasted from the box’s own page the same way', () => {
    const link = localLinkFor({
      kind: 'device',
      appliance: PEER,
      secret: SECRET,
      routes: [LAN],
      own: 'https://linden.whombat.app/',
    });
    expect(link.startsWith('https://linden.whombat.app/add-device#')).toBe(true);
    expect(linkIntentOf(link)).toMatchObject({ kind: 'device', host: 'linden.whombat.app', peerId: PEER });
    expect(linkIntentOf('https://linden.whombat.app/add-device#s=nope')).toBeNull();
  });

  it('opens a Whombat this browser has already in place of its link, which is no page of its own', () => {
    const link = localLinkFor({
      kind: 'device',
      appliance: PEER,
      secret: SECRET,
      routes: [LAN],
      own: 'https://linden.whombat.app/',
      hosted: true,
    });
    const u = new URL(link);
    const intent = parseHostedOpenIntent(u.pathname, u.search, u.hash);
    const known = { device: 'wb-1', peerId: PEER, enrolled: true } as Parameters<
      typeof findEnrolledForIntent
    >[0][0];
    const matched = intent && findEnrolledForIntent([known], intent);
    expect(knownLinkTarget(u.pathname, matched)).toBe('/?box=wb-1');
    // A Whombat it doesn't have yet joins through the link; a handoff at the start page opens where it is.
    expect(knownLinkTarget(u.pathname, null)).toBeNull();
    expect(knownLinkTarget('/', known)).toBeNull();
  });
});
