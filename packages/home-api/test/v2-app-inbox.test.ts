import { describe, expect, it } from 'vitest';
import { APP_EXAMPLES, APP_INBOX_EXAMPLES, INBOX_READ } from '../src/v2/examples.js';
import {
  AppFrame,
  AppInbox,
  AppInboxReply,
  AppInboxSummary,
  AppRefused,
  HOME_API,
  HOME_INBOX_CHALLENGE_TAG,
  HOME_INBOX_MINOR,
  HOME_JOINS_WAITING_MAX,
  HOME_PASSKEY_CHALLENGE_TAG,
  homeInboxChallenge,
  homeInboxSpoken,
  homePasskeyChallenge,
  readAppInbox,
} from '../src/v2/index.js';

const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);

describe('Home API 2.44: the Inbox read', () => {
  it('is spoken from 2.44 of major 2 only', () => {
    expect(HOME_INBOX_MINOR).toBe(44);
    expect(homeInboxSpoken(HOME_API)).toBe(true);
    expect(homeInboxSpoken({ major: 2, minor: 44 })).toBe(true);
    expect(homeInboxSpoken({ major: 2, minor: 43 })).toBe(false);
    expect(homeInboxSpoken({ major: 3, minor: 50 })).toBe(false);
    expect(homeInboxSpoken(null)).toBe(false);
  });

  it('signs its own challenge: the sign-in’s layout with another tag, so neither touch counts for the other', () => {
    const inbox = homeInboxChallenge(INBOX_READ);
    const signIn = homePasskeyChallenge(INBOX_READ);
    expect(HOME_INBOX_CHALLENGE_TAG).toBe('whombat-home-inbox/2');
    expect(HOME_INBOX_CHALLENGE_TAG).not.toBe(HOME_PASSKEY_CHALLENGE_TAG);
    // lv(tag) lv(box) lv(app) lv(nonce), each length one byte.
    const parts = [
      HOME_INBOX_CHALLENGE_TAG,
      INBOX_READ.homeBoxPeerId,
      INBOX_READ.appPeerId,
      INBOX_READ.nonce,
    ];
    expect(ascii(inbox)).toBe(parts.map((p) => String.fromCharCode(p.length) + p).join(''));
    expect(inbox).not.toEqual(signIn);
    // Only the tag differs: the rest binds the same box, key and nonce.
    const tail = (bytes: Uint8Array, tag: string) => ascii(bytes.subarray(1 + tag.length));
    expect(tail(inbox, HOME_INBOX_CHALLENGE_TAG)).toBe(tail(signIn, HOME_PASSKEY_CHALLENGE_TAG));
    // Another key or nonce is another challenge.
    expect(homeInboxChallenge({ ...INBOX_READ, nonce: 'AAAAAAAAAAAAAAAAAAAAAA' })).not.toEqual(inbox);
    expect(homeInboxChallenge({ ...INBOX_READ, appPeerId: INBOX_READ.homeBoxPeerId })).not.toEqual(inbox);
  });

  it('refuses to build a challenge from a key or nonce that isn’t one', () => {
    expect(() => homeInboxChallenge({ ...INBOX_READ, appPeerId: 'not-a-peer-id' })).toThrow();
    expect(() => homeInboxChallenge({ ...INBOX_READ, homeBoxPeerId: '' })).toThrow();
    expect(() => homeInboxChallenge({ ...INBOX_READ, nonce: 'short' })).toThrow();
  });

  it('reads its examples back as they are', () => {
    expect(AppFrame.parse(APP_INBOX_EXAMPLES.ready)).toEqual(APP_INBOX_EXAMPLES.ready);
    expect(AppInbox.parse(APP_INBOX_EXAMPLES.inbox)).toEqual(APP_INBOX_EXAMPLES.inbox);
    expect(AppInboxReply.parse(APP_INBOX_EXAMPLES.summary)).toEqual(APP_INBOX_EXAMPLES.summary);
    for (const refused of APP_INBOX_EXAMPLES.refused) {
      expect(AppInboxReply.parse(refused)).toEqual(refused);
      // A refusal here is one an ordinary session knows too.
      expect(AppRefused.parse(refused)).toEqual(refused);
    }
  });

  it('keeps its frames out of the ordinary session, and the session’s out of it', () => {
    expect(AppFrame.safeParse(APP_INBOX_EXAMPLES.inbox).success).toBe(false);
    expect(AppFrame.safeParse(APP_INBOX_EXAMPLES.summary).success).toBe(false);
    for (const frame of APP_EXAMPLES) {
      if (frame.t === 'app_refused' && (frame.reason === 'passkey' || frame.reason === 'unsupported_version'))
        continue;
      expect(AppInboxReply.safeParse(frame).success).toBe(false);
      expect(AppInbox.safeParse(frame).success).toBe(false);
    }
  });

  it('takes the request strictly: its version and one touch, nothing else', () => {
    const { inbox } = APP_INBOX_EXAMPLES;
    expect(AppInbox.safeParse({ ...inbox, lang: 'en' }).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, passkeyNonce: 'ab'.repeat(32) }).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, device: 'Mara’s iPhone' }).success).toBe(false);
    const { passkey: _, ...noTouch } = inbox;
    expect(AppInbox.safeParse(noTouch).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, api: '2.44' }).success).toBe(false);
  });

  it('takes the answer strictly: the home, the counts and the two flags, nothing else', () => {
    const { summary } = APP_INBOX_EXAMPLES;
    const bad = [
      { ...summary, cameras: 2 },
      { ...summary, joins: HOME_JOINS_WAITING_MAX + 1 },
      { ...summary, joins: -1 },
      { ...summary, joins: 1.5 },
      { ...summary, devices: -1 },
      { ...summary, backupLate: 'yes' },
      { ...summary, paused: undefined },
      { ...summary, home: '' },
      { ...summary, home: 'x'.repeat(81) },
    ];
    for (const frame of bad) expect(AppInboxReply.safeParse(frame).success).toBe(false);
    expect(AppInboxSummary.parse({ ...summary, joins: HOME_JOINS_WAITING_MAX, devices: 12 })).toMatchObject({
      joins: HOME_JOINS_WAITING_MAX,
      devices: 12,
    });
  });

  it('refuses only for the version or the touch, and strictly', () => {
    for (const reason of ['unknown_key', 'waiting_approval', 'removed', 'full']) {
      expect(AppInboxReply.safeParse({ t: 'app_refused', reason }).success).toBe(false);
    }
    expect(AppInboxReply.safeParse({ t: 'app_refused', reason: 'passkey', why: 'member' }).success).toBe(
      false,
    );
  });

  it('lets a Home box answer the request by version, and close on one it can’t read', () => {
    const { inbox } = APP_INBOX_EXAMPLES;
    expect(readAppInbox(inbox, HOME_API)).toEqual({ ok: true, passkey: inbox.passkey });
    expect(readAppInbox({ ...inbox, api: { major: 2, minor: 60 } }, HOME_API)).toEqual({
      ok: true,
      passkey: inbox.passkey,
    });
    const refused = (api: { major: number; minor: number }, own = HOME_API) =>
      readAppInbox({ ...inbox, api }, own);
    expect(refused({ major: 2, minor: 43 })).toEqual({
      ok: false,
      refused: { t: 'app_refused', reason: 'unsupported_version', api: HOME_API, whoMustUpdate: 'whombat' },
    });
    expect(refused({ major: 1, minor: 2 })).toMatchObject({
      ok: false,
      refused: { whoMustUpdate: 'whombat' },
    });
    expect(refused({ major: 3, minor: 0 })).toMatchObject({
      ok: false,
      refused: { whoMustUpdate: 'home_box' },
    });
    // A Home box below 2.44 never reads one; if asked, it says it must update.
    expect(refused({ major: 2, minor: 44 }, { major: 2, minor: 43 })).toMatchObject({
      ok: false,
      refused: { whoMustUpdate: 'home_box' },
    });
    for (const frame of [
      { ...inbox, extra: true },
      { t: 'app_hello', api: HOME_API, lang: 'en', app: { kind: 'phone', version: '3.400.0' } },
      { t: 'app_inbox', api: HOME_API },
      null,
      'app_inbox',
    ]) {
      expect(readAppInbox(frame, HOME_API)).toEqual({ ok: false, refused: null });
    }
  });
});
