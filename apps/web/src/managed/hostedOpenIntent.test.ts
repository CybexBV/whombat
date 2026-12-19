import { localLinkFor } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  applianceLinkRedirect,
  findEnrolledByBoxParam,
  findEnrolledForIntent,
  knownLinkTarget,
  linkIntentOf,
  parseHostedOpenIntent,
  reconcileBoxUrl,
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

  it('selects an enrolled Whombat from ?box= by device id or PeerId on any path', () => {
    const a = { device: 'wb-1', peerId: PEER, enrolled: true } as Parameters<
      typeof findEnrolledByBoxParam
    >[0][0];
    const b = { device: 'wb-2', peerId: '12D3KooWOther', enrolled: false } as Parameters<
      typeof findEnrolledByBoxParam
    >[0][0];
    expect(findEnrolledByBoxParam([a, b], '?box=wb-1')?.device).toBe('wb-1');
    expect(findEnrolledByBoxParam([a, b], `?tab=appliance&box=${PEER}`)?.device).toBe('wb-1');
    expect(findEnrolledByBoxParam([a, b], '?box=wb-2')).toBeNull();
    expect(findEnrolledByBoxParam([a, b], '?tab=appliance')).toBeNull();
  });

  it('rewrites /appliances/<device|peerId>/<rest> to <rest>?box=<device> while skipping journeys', () => {
    const a = { device: 'wb-1', peerId: PEER, enrolled: true } as Parameters<
      typeof applianceLinkRedirect
    >[3][0];
    expect(applianceLinkRedirect(`/appliances/${PEER}/hq/chat`, '?thread=msg_1', '#msg_1', [a])).toEqual({
      target: '/hq/chat?thread=msg_1&box=wb-1#msg_1',
      device: 'wb-1',
    });
    expect(applianceLinkRedirect('/appliances/wb-1/settings', '?tab=network', '', [a])).toEqual({
      target: '/settings?tab=network&box=wb-1',
      device: 'wb-1',
    });
    expect(applianceLinkRedirect('/appliances/wb-1/pair', '', '', [a])).toBeNull();
    expect(applianceLinkRedirect('/appliances/unknown/hq/chat', '', '', [a])).toBeNull();
  });

  it('keeps deep paths when reconciling a local box key to Control’s device id', () => {
    expect(reconcileBoxUrl('/hq/automation-runs/12', `?box=${PEER}`, '#step-2', 'wb-1')).toBe(
      '/hq/automation-runs/12?box=wb-1#step-2',
    );
    expect(reconcileBoxUrl('/settings', '?tab=appliance', '', 'wb-1')).toBe('/settings?tab=appliance');
    expect(reconcileBoxUrl('/', `?box=${PEER}`, '', 'wb-1')).toBe('/?box=wb-1');
    expect(reconcileBoxUrl('/', '?push=n1&ref=r1', '', 'wb-1')).toBe('/?push=n1&ref=r1&box=wb-1');
  });
});
