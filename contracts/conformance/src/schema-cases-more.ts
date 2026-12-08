/**
 * Every schema conformance case: the hand-written ones of `schema-cases.ts` and those added since it reached its size
 * limit, kept here so that file only shrinks.
 */
import { type Case, cases } from './cases.ts';
import { BASE_SCHEMA_CASES } from './schema-cases.ts';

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

export const SCHEMA_CASES: Case[] = [
  ...BASE_SCHEMA_CASES,
  ...PERSONAL_PASSKEY_CASES,
  ...URGENT_PUSH_CASES,
  ...BOX_WEBPUSH_CASES,
  ...BOX_KIND_CASES,
  ...CASED_TAG_CASES,
];
