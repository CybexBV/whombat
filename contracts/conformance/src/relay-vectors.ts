/**
 * The open route's rules across a relay message's members (4.29; Whombat open-route.md), `vectors/relay.json`.
 *
 * - `hellos`: what the relay does with a hello before it verifies any ticket. `route` is `ticket` or `open`
 *   (`relayHelloRoute`, Go `CheckRelayHello`); otherwise `close` is the code the relay closes with. A hello the schema
 *   already refuses closes 4400 too, so a case may be one.
 * - `incoming` and `ready`: whether a schema-valid message keeps an open stream's rules (`relayIncomingValid`,
 *   `relayReadyValid`, Go `RelayIncomingValid`, `RelayReadyValid`).
 */
import {
  RELAY_CLOSE,
  RelayHello,
  RelayIncoming,
  RelayReady,
  relayHelloRoute,
  relayIncomingValid,
  relayReadyValid,
} from '@whombat/protocol';

const ticket = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
const box = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const open = { t: 'hello', v: 1, to: box, class: 'interactive' };
const ticketed = { t: 'hello', v: 1, ticket, class: 'interactive' };

type HelloCase = { name: string; hello: unknown; route?: 'ticket' | 'open'; close?: number };

function hellos(): HelloCase[] {
  const cases: [string, unknown][] = [
    ['a client with a ticket', ticketed],
    ['a bulk client with a ticket', { ...ticketed, class: 'bulk' }],
    ['a control connection taking door and open streams', { ...ticketed, accepts: ['web', 'acme', 'open'] }],
    ['a data connection', { ...ticketed, class: 'web', session: 'ses_12345678' }],
    ['a standby data connection', { ...ticketed, standby: true }],
    ['an open client', open],
    ['an open bulk client', { ...open, class: 'bulk' }],
    ['an unknown member of a newer minor beside to', { ...open, resume: 1 }],
    ['both a ticket and to', { ...ticketed, to: box }],
    ['neither a ticket nor to', { t: 'hello', v: 1, class: 'interactive' }],
    ['an open hello of the web class', { ...open, class: 'web' }],
    ['an open hello of the acme class', { ...open, class: 'acme' }],
    ['an open hello with a session', { ...open, session: 'ses_12345678' }],
    ['an open hello as a standby', { ...open, standby: true }],
    ['an open hello with standby false', { ...open, standby: false }],
    ['an open hello declaring what it takes', { ...open, accepts: ['open'] }],
    ['an open hello with an empty accepts', { ...open, accepts: [] }],
    ['to that is no PeerId', { ...open, to: 'box-1' }],
    ['to in lower case', { ...open, to: box.toLowerCase() }],
    ['to null', { ...open, to: null }],
    ['accepts an unknown class', { ...ticketed, accepts: ['ssh'] }],
    ['accepts four classes', { ...ticketed, accepts: ['web', 'acme', 'open', 'web'] }],
  ];
  return cases.map(([name, hello]) => {
    const parsed = RelayHello.safeParse(hello);
    if (!parsed.success) return { name, hello, close: RELAY_CLOSE.badHello };
    const r = relayHelloRoute(parsed.data);
    return r.ok ? { name, hello, route: r.value } : { name, hello, close: r.close };
  });
}

type StreamCase = { name: string; message: Record<string, unknown>; valid: boolean };

const session = 'ses_12345678';
const src = '203.0.113.7';
const origin = 'https://app.whombat.com';

function incoming(): StreamCase[] {
  const base = { t: 'incoming', session };
  const cases: [string, Record<string, unknown>][] = [
    ['an app session', { ...base, class: 'interactive' }],
    ['a door session', { ...base, class: 'web', src }],
    ['an open stream from a native app', { ...base, class: 'interactive', src, open: true }],
    ['an open bulk stream from a browser', { ...base, class: 'bulk', src, open: true, origin }],
    ['an open stream without src', { ...base, class: 'interactive', open: true }],
    ['an open stream of the web class', { ...base, class: 'web', src, open: true }],
    ['an open stream of the acme class', { ...base, class: 'acme', src, open: true }],
    ['an origin on a door session', { ...base, class: 'web', src, origin }],
    ['an origin on an app session', { ...base, class: 'interactive', origin }],
  ];
  return cases.map(([name, message]) => {
    const parsed = RelayIncoming.parse(message);
    return { name, message, valid: relayIncomingValid(parsed) };
  });
}

function ready(): StreamCase[] {
  const cases: [string, Record<string, unknown>][] = [
    ['a plain ready', { t: 'ready' }],
    ['a standby assignment', { t: 'ready', session, class: 'interactive' }],
    ['a standby door assignment', { t: 'ready', session, class: 'web', src }],
    ['a standby open assignment', { t: 'ready', session, class: 'interactive', src, open: true }],
    [
      'a standby open assignment from a browser',
      { t: 'ready', session, class: 'bulk', src, open: true, origin },
    ],
    ['open without a session', { t: 'ready', class: 'interactive', src, open: true }],
    ['open without a class', { t: 'ready', session, src, open: true }],
    ['open without src', { t: 'ready', session, class: 'interactive', open: true }],
    ['open of a door class', { t: 'ready', session, class: 'web', src, open: true }],
    ['an origin without open', { t: 'ready', session, class: 'web', src, origin }],
    ['an origin on a plain ready', { t: 'ready', origin }],
  ];
  return cases.map(([name, message]) => {
    const parsed = RelayReady.parse(message);
    return { name, message, valid: relayReadyValid(parsed) };
  });
}

export function relayVectors() {
  return {
    description:
      'The open route (4.29): `hellos` — what the relay does with a hello before any ticket (`route` ticket or open, else the `close` code; a hello the schema refuses closes 4400); `incoming` and `ready` — whether a schema-valid message keeps an open stream’s rules.',
    hellos: hellos(),
    incoming: incoming(),
    ready: ready(),
  };
}
