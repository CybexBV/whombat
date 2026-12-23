/** What Mara's own Whombat brings along to Linden Lane (Home API 2.62). Invented devices, keys and addresses. */
import { REMOTE_HELP_CALL_EXAMPLES } from './remote-help-examples.js';

/**
 * One lock and one login sealed to it, with the private keys that made them, so the Whombat's side and the box's are tested
 * against the same bytes. `boxSeed` is the Ed25519 seed of `lock.box`, `lockPrivateKey` the X25519 key of `lock.key`. Nobody's
 * keys: they come from the hash of a sentence.
 */
export const BRING_VECTOR = {
  boxSeed: 'cMxNXph9Z4Ll6pWwzmWnf9PNI6fqUkiDkgFGnXPU-0U',
  lockPrivateKey: 'QLAQ4P9_V86SYdvUMFyG2rCutubw0geQw5ukhDh3pjo',
  lock: {
    lock: 'lk_k3m5q7t2w4y6a2c4',
    box: '12D3KooWGwPp8iwadWUKPn9XMcjVik7cNhyJe5XT1krQhNS6qs1w',
    family: 'unifi_protect',
    address: '192.168.20.10',
    certificate:
      '89:39:7E:F2:8E:53:5B:28:19:B0:38:3C:DF:03:3A:B5:C7:EE:4F:9C:33:59:79:77:E3:EC:E8:8F:E0:9F:70:E7',
    key: 'aiwvo0UuJ5J4L52_dR9XN7gMyQ9H3DzXTmbMiKBeHk4',
    until: '2026-12-22T15:35:00+01:00',
    signature: '2gFQY2zhQ4HBoWVArjD4G0yTLtkBL3Cl51R_iJF0KetbbF2lyPRKqZBZMAJfasdJLuL5Qb9HHTgAxjDNrx-wBg',
  },
  sealed: {
    kind: 'sealed',
    lock: 'lk_k3m5q7t2w4y6a2c4',
    enc: 'Soq9jQjJHRqyyz3hgqUC7Sz4Vl01a_uuuicjcLN4C0w',
    sealed: 'p7PzyMJzzUwfDZbc936_jtJGCbHajw_Ql4RCD7BO8cQg4qvvjbIi5caAt6gLFvaW-xILpwPUg-hAFTlz-oiKeEM56g',
  },
  login: {
    kind: 'api_key',
    key: 'made-up-key-for-examples',
  },
} as const;

const CAMERAS = 'con_unifi-protect';
const NODES = 'con_esphome';
const TICKET = 'bt_Qm4vT1xk9sWb2LrEQm4vT1xk9sWb2LrEQm4vT1xk9sW';
const PLUG = 'bd_k3m5q7t2w4y6a2c4';
const { lock, sealed } = BRING_VECTOR;

export const BRING_EXAMPLES = {
  candidates: {
    input: {},
    output: {
      candidates: [
        {
          connection: CAMERAS,
          family: 'unifi_protect',
          name: 'UniFi Protect',
          about: 'UNVR Pro',
          address: lock.address,
          certificate: lock.certificate,
          login: 'shared',
          state: 'ready',
          devices: [],
        },
        {
          connection: NODES,
          family: 'esphome',
          name: 'ESPHome',
          about: null,
          address: null,
          certificate: null,
          login: 'own',
          state: 'ready',
          devices: [
            { device: PLUG, name: 'Desk plug', address: '192.168.20.31' },
            { device: 'bd_m5q7t2w4y6a2c4k3', name: 'Attic sensor', address: null },
          ],
        },
        {
          connection: 'con_victron',
          family: 'victron',
          name: 'Victron Energy',
          about: 'Cerbo GX',
          address: '192.168.20.50',
          certificate: null,
          login: 'none',
          state: 'ready',
          devices: [],
        },
        {
          connection: 'con_frigate',
          family: 'frigate',
          name: 'Frigate',
          about: null,
          address: '192.168.20.20',
          certificate: null,
          login: 'made',
          state: 'no_login',
          devices: [],
        },
      ],
    },
  },
  /** One touch for both connections that have a login. */
  begin: {
    input: { box: lock.box, home: 'Linden Lane', connections: [CAMERAS, NODES], rpId: 'app.whombat.com' },
    output: {
      ticket: TICKET,
      until: lock.until,
      passkey: REMOTE_HELP_CALL_EXAMPLES['remoteHelp.confirmBegin'].output.options,
    },
  },
  handOver: {
    input: {
      ticket: TICKET,
      touch: REMOTE_HELP_CALL_EXAMPLES['remoteHelp.start'].input.passkey,
      items: [{ connection: CAMERAS, lock }],
    },
    output: { items: [{ status: 'sealed', login: sealed }] },
  },
  /** The Whombat won't seal its key to another address than the one it uses. */
  moved: {
    input: { ticket: TICKET, items: [{ connection: CAMERAS, lock: { ...lock, address: '192.168.20.66' } }] },
    output: { items: [{ status: 'problem', problem: 'moved' }] },
  },
} as const;

export const BRING_CALL_EXAMPLES = {
  'bring.candidates': BRING_EXAMPLES.candidates,
  'bring.begin': BRING_EXAMPLES.begin,
  'bring.handOver': BRING_EXAMPLES.handOver,
} as const;

/** The Home box's side of it: a draft's lock, and the login that came back. */
export const CONNECTION_LOCK_EXAMPLES = {
  lock: {
    input: { action: 'lock', draft: 'cd_k3m5q7t2w4y6a2c4' },
    output: { status: 'lock', lock },
  },
  signIn: {
    action: 'signIn',
    draft: 'cd_k3m5q7t2w4y6a2c4',
    identity: {
      kind: 'certificate',
      fingerprint: lock.certificate,
      name: 'unifi.local',
      until: '2028-01-01T00:00:00+01:00',
    },
    login: sealed,
  },
} as const;

export const BRING_REFUSED = [
  {
    call: 'bring.begin',
    input: { ...BRING_EXAMPLES.begin.input, connections: [] },
    why: 'something to bring',
  },
  {
    call: 'bring.begin',
    input: { ...BRING_EXAMPLES.begin.input, connections: [CAMERAS, CAMERAS] },
    why: 'each connection once',
  },
  { call: 'bring.handOver', input: { ticket: TICKET, items: [] }, why: 'at least one lock' },
  {
    call: 'bring.handOver',
    input: { ticket: TICKET, items: [{ connection: CAMERAS, lock: { ...lock, signature: 'short' } }] },
    why: 'a lock the box signed',
  },
] as const;
