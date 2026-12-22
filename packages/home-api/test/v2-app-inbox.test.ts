import { describe, expect, it } from 'vitest';
import { APP_EXAMPLES, APP_INBOX_EXAMPLES, INBOX_READ } from '../src/v2/examples.js';
import {
  AppFrame,
  AppInbox,
  AppInboxReply,
  AppInboxStart,
  AppInboxSummary,
  AppRefused,
  HOME_API,
  HOME_INBOX_CHALLENGE_TAG,
  HOME_INBOX_MINOR,
  HOME_INBOX_TOUCH_SECONDS,
  HOME_INBOX_WAIT_SECONDS,
  HOME_INBOX_WAITING_MAX,
  HOME_JOINS_WAITING_MAX,
  HOME_PASSKEY_CHALLENGE_TAG,
  homeInboxChallenge,
  homeInboxSpoken,
  homePasskeyChallenge,
  readAppInbox,
  readAppInboxStart,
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

  it('gives the touch two minutes and the Home box a little more, for a few reads at a time', () => {
    expect(HOME_INBOX_TOUCH_SECONDS).toBe(120);
    expect(HOME_INBOX_WAIT_SECONDS).toBeGreaterThan(HOME_INBOX_TOUCH_SECONDS);
    expect(HOME_INBOX_WAIT_SECONDS - HOME_INBOX_TOUCH_SECONDS).toBeLessThanOrEqual(15);
    expect(HOME_INBOX_WAITING_MAX).toBeGreaterThan(0);
    expect(HOME_INBOX_WAITING_MAX).toBeLessThanOrEqual(8);
  });

  it('reads its examples back as they are', () => {
    expect(AppFrame.parse(APP_INBOX_EXAMPLES.ready)).toEqual(APP_INBOX_EXAMPLES.ready);
    expect(AppInboxStart.parse(APP_INBOX_EXAMPLES.start)).toEqual(APP_INBOX_EXAMPLES.start);
    expect(AppInbox.parse(APP_INBOX_EXAMPLES.inbox)).toEqual(APP_INBOX_EXAMPLES.inbox);
    expect(AppInboxReply.parse(APP_INBOX_EXAMPLES.summary)).toEqual(APP_INBOX_EXAMPLES.summary);
    for (const refused of APP_INBOX_EXAMPLES.refused) {
      expect(AppInboxReply.parse(refused)).toEqual(refused);
      // A refusal here is one an ordinary session knows too.
      expect(AppRefused.parse(refused)).toEqual(refused);
    }
  });

  it('keeps its frames out of the ordinary session, and the session’s out of it', () => {
    expect(AppFrame.safeParse(APP_INBOX_EXAMPLES.start).success).toBe(false);
    expect(AppFrame.safeParse(APP_INBOX_EXAMPLES.inbox).success).toBe(false);
    expect(AppFrame.safeParse(APP_INBOX_EXAMPLES.summary).success).toBe(false);
    for (const frame of APP_EXAMPLES) {
      if (frame.t === 'app_refused' && (frame.reason === 'passkey' || frame.reason === 'unsupported_version'))
        continue;
      expect(AppInboxReply.safeParse(frame).success).toBe(false);
      expect(AppInboxStart.safeParse(frame).success).toBe(false);
      expect(AppInbox.safeParse(frame).success).toBe(false);
    }
  });

  it('takes the start strictly: the version, nothing else', () => {
    const { start } = APP_INBOX_EXAMPLES;
    for (const frame of [
      { ...start, lang: 'en' },
      { ...start, app: { kind: 'phone', version: '3.400.0' } },
      { ...start, waitMs: 600_000 },
      { ...start, api: { ...start.api, patch: 1 } },
      { ...start, api: '2.44' },
      { t: 'app_inbox_start' },
    ]) {
      expect(AppInboxStart.safeParse(frame).success).toBe(false);
    }
  });

  it('takes the touch strictly: one assertion, nothing else', () => {
    const { inbox, start } = APP_INBOX_EXAMPLES;
    expect(AppInbox.safeParse({ ...inbox, lang: 'en' }).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, passkeyNonce: 'ab'.repeat(32) }).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, device: 'Mara’s iPhone' }).success).toBe(false);
    expect(AppInbox.safeParse({ ...inbox, api: start.api }).success).toBe(false);
    const { passkey: _, ...noTouch } = inbox;
    expect(AppInbox.safeParse(noTouch).success).toBe(false);
    expect(AppInbox.safeParse(start).success).toBe(false);
    expect(AppInboxStart.safeParse(inbox).success).toBe(false);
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

  it('lets a Home box answer the start by version, and close on one it can’t read', () => {
    const { start } = APP_INBOX_EXAMPLES;
    expect(readAppInboxStart(start, HOME_API)).toEqual({
      ok: true,
      minor: Math.min(start.api.minor, HOME_API.minor),
    });
    expect(readAppInboxStart({ ...start, api: HOME_API }, HOME_API)).toEqual({
      ok: true,
      minor: HOME_API.minor,
    });
    // Both then speak the lower minor.
    expect(readAppInboxStart({ ...start, api: { major: 2, minor: HOME_API.minor + 1 } }, HOME_API)).toEqual({
      ok: true,
      minor: HOME_API.minor,
    });
    expect(readAppInboxStart(start, { major: 2, minor: HOME_API.minor + 1 })).toEqual({
      ok: true,
      minor: start.api.minor,
    });
    const refused = (api: { major: number; minor: number }, own = HOME_API) =>
      readAppInboxStart({ ...start, api }, own);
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
    for (const result of [refused({ major: 2, minor: 43 }), refused({ major: 3, minor: 0 })]) {
      if (result.ok || !result.refused) throw new Error('expected a refusal');
      expect(AppInboxReply.parse(result.refused)).toEqual(result.refused);
    }
    for (const frame of [
      { ...start, extra: true },
      APP_INBOX_EXAMPLES.inbox,
      { t: 'app_hello', api: HOME_API, lang: 'en', app: { kind: 'phone', version: '3.400.0' } },
      { t: 'app_inbox_start', api: { major: 2, minor: 44, patch: 0 } },
      null,
      'app_inbox_start',
    ]) {
      expect(readAppInboxStart(frame, HOME_API)).toEqual({ ok: false, refused: null });
    }
  });

  it('lets a Home box take only the touch after the start', () => {
    const { inbox, start } = APP_INBOX_EXAMPLES;
    expect(readAppInbox(inbox)).toEqual(inbox.passkey);
    for (const frame of [
      start,
      { ...inbox, api: HOME_API },
      { ...inbox, extra: true },
      { t: 'app_hello', api: HOME_API, lang: 'en', app: { kind: 'phone', version: '3.400.0' } },
      { t: 'app_inbox' },
      null,
      'app_inbox',
    ]) {
      expect(readAppInbox(frame)).toBeNull();
    }
  });
});
