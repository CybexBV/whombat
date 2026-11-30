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

export const SCHEMA_CASES: Case[] = [...BASE_SCHEMA_CASES, ...PERSONAL_PASSKEY_CASES];
