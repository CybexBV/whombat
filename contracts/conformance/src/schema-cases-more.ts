/**
 * Every schema conformance case: the hand-written ones of `schema-cases.ts` and those added since it reached its size
 * limit, kept here so that file only shrinks.
 */
import { type Case, cases } from './cases.ts';
import { BASE_SCHEMA_CASES, hostMetrics, hostPower } from './schema-cases.ts';

/** Your passkey's list through the box (4.20; Whombat one-passkey.md): the manager paths' bodies and answers. */
const PERSONAL_PASSKEY_CASES: Case[] = [
  ...cases('RuntimePasskeyRecordPutRequest', { list: 'eyJyZWNvcmQiOnt9fQ', byPerson: true }, [
    ['a list not in base64url', { list: 'not base64url!', byPerson: true }, false],
    ['without byPerson', { list: 'eyJyZWNvcmQiOnt9fQ' }, false],
  ]),
  ...cases('RuntimePasskeyRecordPutResponse', { revision: 2 }, [['revision 0', { revision: 0 }, false]]),
  ...cases('RuntimePasskeyRecordGetRequest', { touch: 'eyJjcmVkZW50aWFsSWQiOiJhIn0' }, [
    ['an empty touch', { touch: '' }, false],
  ]),
  ...cases('RuntimePasskeyRecordGetResponse', { list: null }, [
    ['a list', { list: 'eyJyZWNvcmQiOnt9fQ' }, true],
    ['no list member', {}, false],
  ]),
];

/** A push may say it is urgent (control sends it time-sensitive); only `true`, or nothing. */
const pushRequest = {
  kind: 'approval',
  ref: 'q3Vx9LpA0dZkT7mW2bNcYe',
  handles: ['hNd1e_0123456789abcdefgh'],
  ttlS: 600,
};
const URGENT_PUSH_CASES: Case[] = [
  {
    schema: 'PushSendRequest',
    name: 'urgent',
    valid: true,
    value: { ...pushRequest, urgent: true },
  },
  {
    schema: 'PushSendRequest',
    name: 'urgent as a word',
    valid: false,
    value: { ...pushRequest, urgent: 'yes' },
  },
  // Only `true` or nothing: a `false` would read as urgent to a check that only looks whether the key is there.
  { schema: 'PushSendRequest', name: 'urgent false', valid: false, value: { ...pushRequest, urgent: false } },
];

/** Box-proxied Web Push registration through Whombat Link (4.22). */
const BOX_WEBPUSH_CASES: Case[] = [
  {
    schema: 'PushRegisterRequest',
    name: 'Web Push through the box',
    valid: true,
    value: {
      token: {
        platform: 'webpush',
        token: 'https://push.example/sub/abcdef0123456789',
        appId: 'webpush',
        webPush: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22), expirationTime: null },
      },
    },
  },
];

/** A box says its kind beside its registration (4.23; Whombat home.md HOM-92), never inside it. */
const linkRegistration = {
  env: 'dev',
  hardwareSerial: 'SELF-0001',
  model: 'self-installed',
  managementPublicKey: 'a'.repeat(64),
  contentPeerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  contentPublicKey: 'b'.repeat(64),
  provisionedAt: 1_790_000_000,
  proof: 'c'.repeat(128),
  contentProof: 'd'.repeat(128),
};
const BOX_KIND_CASES: Case[] = [
  ...[
    ['a Whombat says its kind', 'whombat', true],
    ['a Home box says its kind', 'homebox', true],
    ['an unknown kind', 'house', false],
    ['a null kind', null, false],
  ].map(([name, kind, valid]) => ({
    schema: 'LinkBeginRequest',
    name: String(name),
    valid: Boolean(valid),
    value: { registration: linkRegistration, kind, ownNames: true },
  })),
  {
    schema: 'LinkBeginRequest',
    name: 'the kind inside the registration',
    valid: false,
    value: { registration: { ...linkRegistration, kind: 'homebox' } },
  },
];

/**
 * A union's tag is its key exactly: a differently cased `T` beside `t` is only an unknown member, before or after
 * it (Go's JSON matches struct tags ignoring case, so its parsers read the tag by exact key).
 */
const incoming = { t: 'incoming', session: 'ses_12345678', class: 'bulk' };
const CASED_TAG_CASES: Case[] = (
  [
    ['ready with a cased T after t', { t: 'ready', T: 'incoming' }, true, { t: 'ready' }],
    ['ready with a cased T before t', { T: 'renewed', t: 'ready' }, true, { t: 'ready' }],
    ['incoming with a cased T', { ...incoming, T: 'ready' }, true, incoming],
    ['only a cased T', { T: 'ready' }, false, undefined],
  ] as const
).map(([name, value, valid, output]) => ({
  schema: 'RelayDownstreamMessage',
  name,
  valid,
  value,
  ...(output ? { output } : {}),
}));

/** Link per account and Link Backup (4.25; Whombat link-per-account.md): the offer, the space, the manager's paths. */
const linkNow = 1_790_000_000;
const offer = {
  currency: 'EUR',
  monthCents: 400,
  yearCents: 4_000,
  boxesIncluded: 3,
  extraBoxMonthCents: 150,
  extraBoxYearCents: 1_500,
  backupIncludedGb: 50,
  backupExtraBoxGb: 10,
  backupAvailable: true,
};
const linkOn = { state: 'on', since: linkNow, label: 'maple-otter-river' };
const backupOn = { on: true, quotaBytes: 50_000_000_000, usedBytes: 12_300_000_000 };
const space = 'lbr_0123456789abcdefghijklmnop';
const access = {
  repo: { id: space, url: `https://api.example.com/v1/link-backup/r/${space}/` },
  user: space,
  token: 'A'.repeat(43),
  expiresAt: linkNow + 86_400,
  readOnly: false,
  quotaBytes: 50_000_000_000,
  usedBytes: 12_300_000_000,
  trashBytes: 0,
  others: [
    {
      id: 'lbb_abcdefghijklmnop0123456789',
      url: 'https://api.example.com/v1/link-backup/b/lbb_abcdefghijklmnop0123456789/',
      kind: 'blobs',
      deviceName: 'Home box in the hall',
      boxKind: 'homebox',
      bytes: 2_000_000,
      lastWriteAt: linkNow,
    },
  ],
};
/** As `cases`, with the base named (the schema has a `base` case already). */
const more = (
  schema: string,
  name: string,
  ...args: Parameters<typeof cases> extends [string, ...infer R] ? R : never
) => cases(schema, ...args).map((c) => (c.name === 'base' ? { ...c, name } : c));
const LINK_BACKUP_CASES: Case[] = [
  ...more(
    'LinkStatusResponse',
    'the offer and Link Backup',
    { link: { ...linkOn, offer, backup: backupOn } },
    [
      [
        'without Link Backup available',
        { link: { ...linkOn, offer: { ...offer, backupAvailable: false } } },
        true,
      ],
      [
        'an offer in cents with a fraction',
        { link: { ...linkOn, offer: { ...offer, monthCents: 399.5 } } },
        false,
      ],
      [
        'an offer without its currency',
        { link: { ...linkOn, offer: { ...offer, currency: undefined } } },
        false,
      ],
      ['a lower-case currency', { link: { ...linkOn, offer: { ...offer, currency: 'eur' } } }, false],
      ['no boxes included', { link: { ...linkOn, offer: { ...offer, boxesIncluded: 0 } } }, false],
      [
        'Link Backup ended, kept until a day',
        { link: { ...linkOn, backup: { ...backupOn, on: false, deleteAt: linkNow + 30 * 86_400 } } },
        true,
      ],
      ['negative use', { link: { ...linkOn, backup: { ...backupOn, usedBytes: -1 } } }, false],
    ],
  ),
  ...cases('BackupAccessRequest', { kind: 'repo' }, [
    ['a Home box’s files', { kind: 'blobs' }, true],
    ['an unknown kind', { kind: 'bucket' }, false],
    ['no kind', {}, false],
    ['an unknown member', { kind: 'repo', terms: { version: '2026-12-09' } }, false],
  ]),
  ...cases('BackupAccessResponse', access, [
    ['read-only until a day', { ...access, readOnly: true, deleteAt: linkNow + 30 * 86_400 }, true],
    ['a short token', { ...access, token: 'A'.repeat(42) }, false],
    ['a token with padding', { ...access, token: `${'A'.repeat(42)}=` }, false],
    ['a space id without its prefix', { ...access, user: '0123456789abcdefghij' }, false],
    [
      'an address without its end slash',
      { ...access, repo: { id: space, url: 'https://api.example.com/r' } },
      false,
    ],
    [
      'another space without a name',
      { ...access, others: [{ ...access.others[0], deviceName: null, lastWriteAt: null }] },
      true,
    ],
    [
      'another space of an unknown box kind',
      { ...access, others: [{ ...access.others[0], boxKind: 'nas' }] },
      false,
    ],
  ]),
  ...cases('LinkBackupSetRequest', { on: true, terms: { version: '2026-12-09' } }, [
    ['off', { on: false }, true],
    ['terms in another form', { on: true, terms: { version: '9 December 2026' } }, false],
    ['no on', { terms: { version: '2026-12-09' } }, false],
  ]),
  ...cases('LinkBackupSetResponse', { backup: backupOn }, [['no backup', {}, false]]),
  ...cases('RuntimeLinkBackupAccessRequest', { kind: 'blobs' }, []),
  ...cases('RuntimeLinkBackupAccessResponse', access, []),
  ...cases('RuntimeLinkBackupSetRequest', { on: false }, []),
  ...cases('RuntimeLinkBackupSetResponse', { backup: { ...backupOn, on: false } }, []),
  ...more(
    'LinkStateResponse',
    'the offer and Link Backup',
    {
      v: 1,
      enabled: true,
      link: {
        state: 'on',
        since: '2026-12-09T12:00:00Z',
        offer,
        backup: { ...backupOn, on: false, deleteAt: '2027-01-08T12:00:00Z' },
      },
    },
    [
      [
        'a delete time in seconds',
        {
          v: 1,
          enabled: true,
          link: { state: 'on', since: '2026-12-09T12:00:00Z', backup: { ...backupOn, deleteAt: linkNow } },
        },
        false,
      ],
    ],
  ),
];

/** The battery's charge limit (5.130; Whombat battery-care.md): `HostPower.chargeControl` and the manager's route. */
const withCharge = (chargeControl: Record<string, unknown>) => ({
  v: 1,
  metrics: { ...hostMetrics, now: { ...hostMetrics.now, power: { ...hostPower, chargeControl } } },
});
const BATTERY_CARE_CASES: Case[] = [
  {
    schema: 'HostMetricsResponse',
    name: 'the owner’s charge limit',
    valid: true,
    value: withCharge({ takes: 'level', choice: 80 }),
  },
  {
    schema: 'HostMetricsResponse',
    name: 'only the machine’s own battery care',
    valid: true,
    value: withCharge({ takes: 'own', choice: 100 }),
  },
  {
    schema: 'HostMetricsResponse',
    name: 'a charge limit below 50',
    valid: false,
    value: withCharge({ takes: 'level', choice: 40 }),
  },
  ...cases('HostBatteryRequest', { v: 1, chargeLimit: 80 }, [
    ['no limit', { v: 1, chargeLimit: 100 }, true],
    ['the lowest', { v: 1, chargeLimit: 50 }, true],
    ['too low', { v: 1, chargeLimit: 49 }, false],
    ['a fraction', { v: 1, chargeLimit: 80.5 }, false],
    ['without a level', { v: 1 }, false],
    ['with a member', { v: 1, chargeLimit: 80, now: true }, false],
  ]),
  ...cases('HostBatteryResponse', { v: 1, chargeLimit: 60 }, [
    ['above 100', { v: 1, chargeLimit: 101 }, false],
  ]),
];

/** Pre-warmed standby data sockets parked by an appliance at a relay worker. */
const relayTicket = 'eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
const relayHelloBase = { t: 'hello', v: 1, ticket: relayTicket, class: 'interactive' };
const relayWelcomeBase = {
  t: 'welcome',
  v: 1,
  conn: 'conn_abcdefgh',
  heartbeatMs: 20_000,
  maxMessage: 262_144,
};
const RELAY_STANDBY_CASES: Case[] = [
  {
    schema: 'RelayHello',
    name: 'standby data connection',
    valid: true,
    value: { ...relayHelloBase, standby: true },
  },
  {
    schema: 'RelayHello',
    name: 'standby non-boolean',
    valid: false,
    value: { ...relayHelloBase, standby: 'yes' },
  },
  {
    schema: 'RelayWelcome',
    name: 'control connection advertising standby pool',
    valid: true,
    value: { ...relayWelcomeBase, standby: { max: 2 } },
  },
  {
    schema: 'RelayWelcome',
    name: 'standby max 0',
    valid: false,
    value: { ...relayWelcomeBase, standby: { max: 0 } },
  },
  {
    schema: 'RelayWelcome',
    name: 'standby max above 8',
    valid: false,
    value: { ...relayWelcomeBase, standby: { max: 9 } },
  },
  ...cases('RelayStandby', { max: 2 }, [
    ['max 1', { max: 1 }, true],
    ['max 8', { max: 8 }, true],
    ['max 0', { max: 0 }, false],
    ['max 9', { max: 9 }, false],
    ['fractional max', { max: 1.5 }, false],
  ]),
  ...cases('RelayReady', { t: 'ready' }, [
    ['standby interactive assignment', { t: 'ready', session: 'ses_12345678', class: 'interactive' }, true],
    [
      'standby door assignment',
      { t: 'ready', session: 'ses_12345678', class: 'web', src: '203.0.113.10' },
      true,
    ],
    ['standby bad src', { t: 'ready', session: 'ses_12345678', class: 'web', src: 'not-an-ip' }, false],
    ['standby unknown class', { t: 'ready', session: 'ses_12345678', class: 'video' }, false],
  ]),
];

/** The open route (4.29; Whombat open-route.md): the shapes. The rules across members are `relay.json`'s. */
const openBox = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const openHello = { t: 'hello', v: 1, to: openBox, class: 'interactive' };
const openIncoming = {
  t: 'incoming',
  session: 'ses_12345678',
  class: 'interactive',
  src: '203.0.113.7',
  open: true,
  origin: 'https://app.whombat.com',
};
const openClaims = {
  iss: 'https://api.whombat.com',
  aud: 'whombat-relay:prod',
  rol: 'appliance',
  apl: 'apl_7Hq2mX',
  sub: 'dev_1',
  org: 'org_42',
  wrk: 'prod-w1',
  chn: 'app',
  iat: 1_790_000_000,
  nbf: 1_790_000_000,
  exp: 1_790_000_120,
  jti: 'vYt9-2mQx_7LkP0aZbW3cA',
  lbl: 'maple-otter-river',
  pid: openBox,
};
const { origin: _origin, ...openIncomingNative } = openIncoming;
const { lbl: _lbl, ...openClaimsWithoutLabel } = openClaims;
const OPEN_ROUTE_CASES: Case[] = [
  ...cases('RelayHello', openHello, [
    ['bulk', { ...openHello, class: 'bulk' }, true],
    ['to that is no PeerId', { ...openHello, to: 'box-1' }, false],
    ['to of 51 characters', { ...openHello, to: openBox.slice(0, -1) }, false],
    ['to with a 0 (not base58)', { ...openHello, to: `${openBox.slice(0, -1)}0` }, false],
    ['to null', { ...openHello, to: null }, false],
    [
      'to and a ticket (the shape takes it; the route check closes 4400)',
      { ...openHello, ticket: relayTicket },
      true,
    ],
    ['a control hello taking open streams', { ...relayHelloBase, accepts: ['open'] }, true],
    ['a control hello taking all three', { ...relayHelloBase, accepts: ['web', 'acme', 'open'] }, true],
    ['an unknown thing to take', { ...relayHelloBase, accepts: ['open', 'ssh'] }, false],
  ]),
  ...cases('RelayIncoming', openIncoming, [
    ['from a native app (no origin)', openIncomingNative, true],
    ['open false', { ...openIncoming, open: false }, false],
    ['open as a string', { ...openIncoming, open: 'yes' }, false],
    ['an origin with a port', { ...openIncoming, origin: 'https://app.whombat.com:8443' }, true],
    ['an origin of one label', { ...openIncoming, origin: 'https://localhost' }, true],
    ['an origin on http', { ...openIncoming, origin: 'http://app.whombat.com' }, false],
    ['an origin in upper case', { ...openIncoming, origin: 'https://App.whombat.com' }, false],
    ['an origin with a trailing slash', { ...openIncoming, origin: 'https://app.whombat.com/' }, false],
    ['an origin with a path', { ...openIncoming, origin: 'https://app.whombat.com/add' }, false],
    ['an origin with a user', { ...openIncoming, origin: 'https://u@app.whombat.com' }, false],
    ['an origin with a query', { ...openIncoming, origin: 'https://app.whombat.com?x=1' }, false],
    ['an origin of an IPv6 address', { ...openIncoming, origin: 'https://[2001:db8::7]' }, false],
    ['an origin ending in a hyphen', { ...openIncoming, origin: 'https://app-.whombat.com' }, false],
    ['the null origin', { ...openIncoming, origin: 'null' }, false],
    ['an origin of 256 bytes', { ...openIncoming, origin: `https://${'a'.repeat(244)}.com` }, true],
    ['an origin of 257 bytes', { ...openIncoming, origin: `https://${'a'.repeat(245)}.com` }, false],
  ]),
  ...cases('RelayReady', { ...openIncoming, t: 'ready' }, [
    [
      'a standby open assignment from a native app',
      { t: 'ready', session: 'ses_12345678', class: 'bulk', src: '2001:db8::7', open: true },
      true,
    ],
    ['a bad origin', { ...openIncoming, t: 'ready', origin: 'https://APP.whombat.com' }, false],
  ]),
  ...cases('AdmissionClaims', openClaims, [
    ['a leaving label beside the PeerId', { ...openClaims, plbl: 'old-name' }, true],
    ['the PeerId alone, without a label', openClaimsWithoutLabel, true],
    ['a PeerId in lower case', { ...openClaims, pid: openBox.toLowerCase() }, false],
    [
      'a PeerId of an RSA key',
      { ...openClaims, pid: 'QmYyQSo1c1Ym7orWxLYvCrM2EmxFTANf8wXmmE7DWjhx5N' },
      false,
    ],
    ['a PeerId null', { ...openClaims, pid: null }, false],
  ]),
];

export const SCHEMA_CASES: Case[] = [
  ...BASE_SCHEMA_CASES,
  ...PERSONAL_PASSKEY_CASES,
  ...URGENT_PUSH_CASES,
  ...BOX_WEBPUSH_CASES,
  ...BOX_KIND_CASES,
  ...CASED_TAG_CASES,
  ...LINK_BACKUP_CASES,
  ...BATTERY_CARE_CASES,
  ...RELAY_STANDBY_CASES,
  ...OPEN_ROUTE_CASES,
];
