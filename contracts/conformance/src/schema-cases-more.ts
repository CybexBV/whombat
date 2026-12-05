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

export const SCHEMA_CASES: Case[] = [
  ...BASE_SCHEMA_CASES,
  ...PERSONAL_PASSKEY_CASES,
  ...URGENT_PUSH_CASES,
  ...BOX_WEBPUSH_CASES,
];
