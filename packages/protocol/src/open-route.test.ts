/**
 * Contracts 4.29: the open route (Whombat open-route.md) — a client names a box by its PeerId without a ticket, the
 * relay hands the stream to the box as an open stream, control signs the box's PeerId into its ticket, the box says
 * where it takes open streams, and the links it makes may open on the hosted app.
 */
import { describe, expect, it } from 'vitest';
import { AdmissionClaims } from './admission.js';
import {
  DEFAULT_OPEN_RELAY_URL,
  OpenRelayUrl,
  parseRelayUpstream,
  RELAY_CLOSE,
  RelayAcceptClass,
  RelayDoorClass,
  RelayHello,
  RelayIncoming,
  RelayOrigin,
  RelayReady,
  RelayStreamClass,
  relayHelloRoute,
  relayIncomingValid,
  relayReadyValid,
} from './relay.js';
import { LOCAL_LINK_HOSTED_BASE, localLinkFor, parseLocalLink } from './session/local-links.js';
import { Welcome } from './session/messages.js';
import { HOSTED_APP_ORIGIN } from './session/personal-passkey.js';
import { OPEN_RELAY_MINOR, SESSION_PROTOCOL } from './session/version.js';

const BOX = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const ticket = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';
const open = { t: 'hello', v: 1, to: BOX, class: 'interactive' } as const;

const route = (hello: Record<string, unknown>) => {
  const r = relayHelloRoute(RelayHello.parse(hello));
  return r.ok ? r.value : r.close;
};

describe('the open hello', () => {
  it('asks for a box by its PeerId, without a ticket', () => {
    expect(route(open)).toBe('open');
    expect(route({ ...open, class: 'bulk' })).toBe('open');
    expect(route({ t: 'hello', v: 1, ticket, class: 'interactive' })).toBe('ticket');
    const parsed = parseRelayUpstream(JSON.stringify(open));
    expect(parsed.ok && parsed.value).toEqual(open);
  });

  it('is refused with both a ticket and a PeerId (4400), and with neither (4401)', () => {
    expect(route({ ...open, ticket })).toBe(RELAY_CLOSE.badHello);
    expect(route({ t: 'hello', v: 1, class: 'interactive' })).toBe(RELAY_CLOSE.badTicket);
  });

  it('names only a client class and carries nothing of a box (4400)', () => {
    for (const cls of ['web', 'acme']) expect(route({ ...open, class: cls }), cls).toBe(RELAY_CLOSE.badHello);
    for (const extra of [
      { session: 'ses_12345678' },
      { standby: true },
      { standby: false },
      { accepts: ['open'] },
      { accepts: [] },
    ])
      expect(route({ ...open, ...extra }), JSON.stringify(extra)).toBe(RELAY_CLOSE.badHello);
  });

  it('takes only a PeerId in `to`', () => {
    for (const to of ['box-1', BOX.toLowerCase(), BOX.slice(0, -1), `${BOX}A`, null])
      expect(RelayHello.safeParse({ ...open, to }).success, String(to)).toBe(false);
  });

  it('lets a box declare open streams beside its door classes, and keeps the stream classes as they were', () => {
    expect(RelayAcceptClass.options).toEqual(['web', 'acme', 'open']);
    expect(RelayDoorClass.options).toEqual(['web', 'acme']);
    expect(RelayStreamClass.options).toEqual(['interactive', 'bulk', 'web', 'acme']);
    const control = { t: 'hello', v: 1, ticket, class: 'interactive' };
    expect(RelayHello.safeParse({ ...control, accepts: ['web', 'acme', 'open'] }).success).toBe(true);
    expect(RelayHello.safeParse({ ...control, accepts: ['web', 'acme', 'open', 'web'] }).success).toBe(false);
  });
});

describe('an open stream at the box', () => {
  const incoming = {
    t: 'incoming',
    session: 'ses_12345678',
    class: 'interactive',
    src: '203.0.113.7',
  } as const;

  it('carries the browser’s origin as the relay checked it: https, lower case, no path, 256 bytes at most', () => {
    for (const origin of ['https://app.whombat.com', 'https://app.whombat.com:8443', 'https://localhost'])
      expect(RelayOrigin.safeParse(origin).success, origin).toBe(true);
    for (const origin of [
      'http://app.whombat.com',
      'https://App.whombat.com',
      'https://app.whombat.com/',
      'https://app.whombat.com/add',
      'https://u@app.whombat.com',
      'https://[2001:db8::7]',
      'null',
      `https://${'a'.repeat(245)}.com`,
    ])
      expect(RelayOrigin.safeParse(origin).success, origin).toBe(false);
    expect(RelayOrigin.safeParse(`https://${'a'.repeat(244)}.com`).success).toBe(true);
  });

  it('is open, of a client class, with the visitor’s address; an origin only on an open stream', () => {
    const valid = (m: Record<string, unknown>) => relayIncomingValid(RelayIncoming.parse(m));
    expect(valid({ ...incoming, open: true })).toBe(true);
    expect(valid({ ...incoming, open: true, origin: HOSTED_APP_ORIGIN })).toBe(true);
    expect(valid({ ...incoming, class: 'bulk', open: true })).toBe(true);
    expect(valid({ ...incoming, src: undefined, open: true })).toBe(false);
    expect(valid({ ...incoming, class: 'web', open: true })).toBe(false);
    expect(valid({ ...incoming, class: 'web', origin: HOSTED_APP_ORIGIN })).toBe(false);
    expect(valid({ ...incoming, class: 'web' })).toBe(true);
    expect(RelayIncoming.safeParse({ ...incoming, open: false }).success).toBe(false);
  });

  it('keeps the same rules when a standby socket is assigned it', () => {
    const valid = (m: Record<string, unknown>) => relayReadyValid(RelayReady.parse(m));
    expect(valid({ t: 'ready' })).toBe(true);
    expect(valid({ ...incoming, t: 'ready', open: true, origin: HOSTED_APP_ORIGIN })).toBe(true);
    expect(valid({ t: 'ready', class: 'interactive', src: '203.0.113.7', open: true })).toBe(false);
    expect(valid({ t: 'ready', origin: HOSTED_APP_ORIGIN })).toBe(false);
  });
});

describe('the box’s PeerId in its ticket', () => {
  const claims = {
    iss: 'https://api.whombat.com',
    aud: 'whombat-relay:prod',
    rol: 'appliance',
    apl: 'apl_7Hq2mX',
    sub: 'dev_1',
    wrk: 'prod-w1',
    chn: 'app',
    iat: 1_790_000_000,
    nbf: 1_790_000_000,
    exp: 1_790_000_120,
    jti: 'vYt9-2mQx_7LkP0aZbW3cA',
  };

  it('is a PeerId, beside the label or alone', () => {
    expect(AdmissionClaims.safeParse({ ...claims, pid: BOX }).success).toBe(true);
    expect(AdmissionClaims.safeParse({ ...claims, lbl: 'maple-otter-river', pid: BOX }).success).toBe(true);
    for (const pid of [BOX.toLowerCase(), 'QmYyQSo1c1Ym7orWxLYvCrM2EmxFTANf8wXmmE7DWjhx5N', null, ''])
      expect(AdmissionClaims.safeParse({ ...claims, pid }).success, String(pid)).toBe(false);
  });
});

describe('where the box takes open streams', () => {
  it('is a relay worker on wss://, and the apps start at the default one', () => {
    expect(OpenRelayUrl.safeParse(DEFAULT_OPEN_RELAY_URL).success).toBe(true);
    expect(OpenRelayUrl.safeParse('wss://w1.relay.whombat.com/v1/connect').success).toBe(true);
    expect(OpenRelayUrl.safeParse('wss://w1.relay.whombat.com:8443/v1/connect').success).toBe(true);
    for (const url of [
      'ws://10.213.71.2:4610/v1/connect',
      'wss://relay.whombat.com/v1/direct',
      'wss://relay.whombat.com/v1/connect?x=1',
      'wss://Relay.whombat.com/v1/connect',
      'https://relay.whombat.com/v1/connect',
    ])
      expect(OpenRelayUrl.safeParse(url).success, url).toBe(false);
  });

  it('comes in the welcome from session minor 143, and an older app leaves it out', () => {
    expect(OPEN_RELAY_MINOR).toBe(143);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(OPEN_RELAY_MINOR);
    expect(Welcome.shape.openRelay.safeParse(DEFAULT_OPEN_RELAY_URL).success).toBe(true);
    expect(Welcome.shape.openRelay.safeParse(undefined).success).toBe(true);
    expect(Welcome.shape.openRelay.safeParse('ws://relay.example.com/v1/connect').success).toBe(false);
  });
});

describe('a hosted link', () => {
  const routes = [
    {
      way: 'lan' as const,
      socket: 'ws://192.168.1.20:4480/v1/direct',
      web: 'http://192.168.1.20:4480/',
    },
  ];
  const own = 'https://maple-otter-river.whombat.app/';
  const secret = 'Zm9vYmFyYmF6cXV4cXV1eDEyMzQ';

  it('opens on the hosted app with the box’s fragment unchanged', () => {
    expect(LOCAL_LINK_HOSTED_BASE).toBe(`${HOSTED_APP_ORIGIN}/`);
    for (const kind of ['device', 'invite'] as const) {
      const onBox = localLinkFor({ kind, appliance: BOX, secret, routes, own });
      const hosted = localLinkFor({ kind, appliance: BOX, secret, routes, own, hosted: true });
      expect(hosted).toBe(onBox.replace(own, LOCAL_LINK_HOSTED_BASE));
      expect(
        hosted.startsWith(`https://app.whombat.com/${kind === 'device' ? 'add-device' : 'join'}#s=`),
      ).toBe(true);
      expect(parseLocalLink(hosted)).toEqual({ ...parseLocalLink(onBox), hosted: true });
      expect(parseLocalLink(onBox)).not.toHaveProperty('hosted');
    }
  });

  it('carries a way or the own address all the same, so every app since 4.3 can use it', () => {
    const hosted = localLinkFor({ kind: 'device', appliance: BOX, secret, routes: [], own, hosted: true });
    expect(parseLocalLink(hosted)).toMatchObject({ own, routes: [], hosted: true });
    expect(() =>
      localLinkFor({ kind: 'device', appliance: BOX, secret, routes: [], hosted: true }),
    ).toThrow();
    expect(() =>
      localLinkFor({ kind: 'device', appliance: BOX, secret, routes, hosted: false }),
    ).not.toThrow();
  });

  it('is only the hosted app’s own origin', () => {
    const hosted = localLinkFor({ kind: 'device', appliance: BOX, secret, routes, hosted: true });
    for (const elsewhere of ['https://app.whombat.com.example.com/', 'http://app.whombat.com/'])
      expect(parseLocalLink(hosted.replace(LOCAL_LINK_HOSTED_BASE, elsewhere))).not.toHaveProperty('hosted');
  });
});
