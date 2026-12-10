/** Remote help on a Whombat Home (Home API 2.7): the adapter over the Home box's calls, with the made-up Home box's. */

import { HOME_API, homeAnswerOutput, readCall } from '@whombat/home-api/v2';
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { base64urlEncode } from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { PasskeyPlatform } from '../managed/passkeys';
import {
  RemoteHelpError,
  remoteHelpCard,
  remoteHelpErrorText,
  turnOnRemoteHelp,
} from '../managed/remote-help';
import { OperationError } from '../session/managed-ops';
import type { HomeAppApi } from './api';
import { createFakeHomeApp } from './fake';
import { createFakeHomeRemoteHelp, type FakeHomeRemoteHelpCaller } from './fakeRemoteHelp';
import { homeRemoteHelpApi, homeRemoteHelpSpoken } from './remoteHelp';

const BOX = HOME_BOX.key;
const OTHER = '12D3KooWQYhTNQdmr3ArTeUHRYzFg94BKyTkoWBDWez9kSCVe2Xo';
const DAY = { level: 'fix', duration: 'day' } as const;
const MARA: FakeHomeRemoteHelpCaller = { person: 'hp_maraokaforaaaaaa', name: 'Mara', passkeys: [] };

/** An authenticator that signs whatever challenge it's given, as client data the fake reads. */
function platform(id = 'cred-1'): PasskeyPlatform & { asked: string[] } {
  const asked: string[] = [];
  const text = (v: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(v)));
  return {
    asked,
    isAvailable: async () => true,
    supportsConditional: async () => false,
    create: async () => {
      throw new Error('not here');
    },
    get: async (options) => {
      asked.push(options.rpId ?? '');
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: text({ type: 'webauthn.get', challenge: options.challenge, origin: 'https://x' }),
          authenticatorData: 'AAAA',
          signature: 'AAAA',
        },
        clientExtensionResults: {},
      };
    },
  };
}

/**
 * The made-up Home box's remote help in a session as the app sees it: each call read as a 2.7 Home box reads it, each
 * answer checked against the call's output shape, a refusal thrown as the session throws it.
 */
function homeBox(caller: FakeHomeRemoteHelpCaller = MARA, link = true) {
  const state = { link };
  const fake = createFakeHomeRemoteHelp({ box: BOX, link: () => state.link });
  const asked: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    async call(call, input) {
      asked.push({ call, input });
      const read = readCall('home_box', call, input, HOME_API.minor, HOME_API.minor);
      if (!read.ok) throw new HomeBoxV2Error(read.error);
      const answer = fake.answer(read.call, (read.input ?? {}) as Record<string, unknown>, caller);
      if (!answer) throw new HomeBoxV2Error({ code: 'unknown_call', call });
      if (!answer.ok) throw new HomeBoxV2Error(answer.error);
      return homeAnswerOutput(read.call, answer.output) as never;
    },
  };
  return { state, fake, asked, app };
}

describe('whether a Home box has remote help', () => {
  it('is Home API 2.7 and up', () => {
    expect(homeRemoteHelpSpoken(null)).toBe(false);
    expect(homeRemoteHelpSpoken({ major: 2, minor: 6 })).toBe(false);
    expect(homeRemoteHelpSpoken({ major: 2, minor: 7 })).toBe(true);
    expect(homeRemoteHelpSpoken({ major: 1, minor: 9 })).toBe(false);
  });
});

describe('remote help over a Home box', () => {
  it('turns on after the dialog when the person has no passkey here, and says who granted it', async () => {
    const { app } = homeBox();
    const api = homeRemoteHelpApi(app, { boxPeerId: BOX });
    const off = await api.get();
    expect(off).toMatchObject({ grant: null, link: true, helpCodeRequired: true, foreverAllowed: false });
    const asked: string[] = [];
    const confirm = async () => {
      asked.push('dialog');
      return false;
    };
    expect(await turnOnRemoteHelp({ api, platform: null, endpoint: api.endpoint, confirm }, DAY)).toEqual({
      kind: 'cancelled',
    });
    expect((await api.get()).grant).toBeNull();
    const on = await turnOnRemoteHelp(
      { api, platform: null, endpoint: api.endpoint, confirm: async () => true },
      DAY,
    );
    expect(asked).toEqual(['dialog']);
    if (on.kind !== 'on') throw new Error('not on');
    expect(on.state.grant).toMatchObject({
      level: 'fix',
      grantedBy: { accountId: MARA.person, name: 'Mara' },
    });
    expect(on.state.grant?.until).not.toBeNull();
    expect(on.state.grant?.helpCode).toMatch(/^[A-Z0-9]{6}$/);
    expect((await api.stop()).grant).toBeNull();
  });

  it('signs a challenge that names the Home box, under this device’s RP ID, and nothing else', async () => {
    const holder = { ...MARA, passkeys: [{ credential: 'cred-1', rpId: 'whombat.app' }] };
    const { app, asked } = homeBox(holder);
    const api = homeRemoteHelpApi(app, { boxPeerId: BOX, rpId: 'whombat.app' });
    const key = platform();
    const deps = { api, platform: key, confirm: async () => true };
    // A challenge for another endpoint than the Home box isn't signed.
    await expect(turnOnRemoteHelp({ ...deps, endpoint: OTHER }, DAY)).rejects.toBeInstanceOf(RemoteHelpError);
    expect(key.asked).toEqual([]);
    const on = await turnOnRemoteHelp({ ...deps, endpoint: api.endpoint }, DAY);
    expect(on.kind).toBe('on');
    expect(key.asked).toEqual(['whombat.app']);
    expect(asked.filter((a) => a.call === 'remoteHelp.confirmBegin').map((a) => a.input)).toContainEqual({
      ...DAY,
      rpId: 'whombat.app',
    });
    // The same person on a device under the hosted app's RP ID has no passkey there: the dialog.
    const phone = homeRemoteHelpApi(app, { boxPeerId: BOX });
    expect(await phone.confirmBegin(DAY)).toEqual({ nonce: null, options: null });
  });

  it('says in a Home box’s own words that its own Link is off, and starts nothing', async () => {
    const { app, state } = homeBox(MARA, false);
    const api = homeRemoteHelpApi(app, { boxPeerId: BOX });
    expect((await api.get()).link).toBe(false);
    const error = await turnOnRemoteHelp(
      { api, platform: null, endpoint: api.endpoint, confirm: async () => true },
      DAY,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperationError);
    expect(remoteHelpErrorText(error, 'en')).toBe(
      'Turn on its own Link first: support reaches your Whombat Home through it.',
    );
    expect(remoteHelpErrorText(error, 'nl')).toBe(
      'Zet eerst zijn eigen Link aan: daarlangs bereikt de ondersteuning je Whombat Home.',
    );
    expect((await api.get()).grant).toBeNull();
    state.link = true;
    expect((await api.get()).link).toBe(true);
    const unavailable = new OperationError('remoteHelp.start', 409, 'remote_help_unavailable', 'x', {
      code: 'remote_help_unavailable',
      box: 'home',
    });
    expect(remoteHelpErrorText(unavailable, 'en')).toBe(
      'Remote help isn’t available on this Whombat Home yet.',
    );
  });

  it('lists at most ten visits at a time, and reads a long command line in slices', async () => {
    const { app, fake, asked } = homeBox();
    const api = homeRemoteHelpApi(app, { boxPeerId: BOX });
    await api.start(DAY);
    // Past 16 KiB, with a two-byte character across the first slice's end.
    const long = `x${'é'.repeat(9_000)}\r\n${'a'.repeat(10_000)}`;
    const visit = fake.support.visit({ who: 'Whombat support', transcript: long });
    if (!visit) throw new Error('no visit');
    fake.support.leave(visit);
    const visits = await api.visits({ limit: 20 });
    expect(visits.map((v) => v.id)).toEqual([visit]);
    expect(asked.find((a) => a.call === 'remoteHelp.visits')?.input).toEqual({ limit: 10 });
    const transcript = await api.transcript(visit);
    expect(asked.filter((a) => a.call === 'remoteHelp.transcript').length).toBe(2);
    expect(new TextDecoder().decode(transcript.bytes)).toBe(long);
    expect(transcript.text).toBe(long.replace('\r\n', '\n'));
    expect(transcript.name).toBe(`whombat-remote-help-${visit}.txt`);
    await expect(api.transcript('nothing_here')).rejects.toMatchObject({ status: 404 });
  });

  it('tells the card a Home box’s words, and to turn on its own Link first', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const state = {
      available: true,
      foreverAllowed: false,
      helpCodeRequired: true,
      grant: null,
      connected: [],
    };
    const whombat = remoteHelpCard({ locale: 'en', state, hasPasskey: false, now, timeZone: 'UTC' });
    const home = remoteHelpCard({
      locale: 'en',
      state: { ...state, link: true },
      hasPasskey: false,
      now,
      box: 'home',
    });
    const linkOff = remoteHelpCard({
      locale: 'en',
      state: { ...state, link: false },
      hasPasskey: false,
      now,
      box: 'home',
    });
    if (whombat.kind !== 'off' || home.kind !== 'off' || linkOff.kind !== 'off') throw new Error('not off');
    expect(home.intro).toContain('this Whombat Home');
    expect(whombat.intro).not.toContain('Whombat Home');
    // A Home box has no chats, files or Vault to keep from support.
    expect(home.levels.map((l) => l.text).join(' ')).not.toContain('Vault');
    expect(home.levels.find((l) => l.value === 'fix')?.text).toContain('this Whombat Home');
    expect(whombat.linkOff).toBeNull();
    expect(home.linkOff).toBeNull();
    expect(linkOff.linkOff).toBe('Turn on its own Link first: support reaches your Whombat Home through it.');
    const nl = remoteHelpCard({
      locale: 'nl',
      state: { ...state, link: true },
      hasPasskey: false,
      now,
      box: 'home',
    });
    if (nl.kind !== 'off') throw new Error('not off');
    expect(nl.intro).toContain('deze Whombat Home');
    expect(nl.levels.find((l) => l.value === 'fix')?.text).toContain('deze Whombat Home');
  });
});

describe('the made-up Home box of the fixture world', () => {
  it('answers its owner’s remote help, and tells them when it changes', async () => {
    const made = createFakeHomeApp({ as: 'owner' });
    const heard: unknown[] = [];
    made.session.onLive((event) => {
      if (event.type === 'message') heard.push(event.message);
    });
    const api = homeRemoteHelpApi(made.session, { boxPeerId: made.box });
    expect(await api.hasPasskey()).toBe(false);
    expect((await api.get()).link).toBe(false);
    await made.session.call('ownLink.set', { on: true });
    expect((await api.get()).link).toBe(true);
    await turnOnRemoteHelp({ api, platform: null, endpoint: made.box, confirm: async () => true }, DAY);
    expect(heard).toContainEqual({ kind: 'changed', what: ['remote_help'] });
    expect(made.remoteHelp.visit()).not.toBeNull();
    expect((await api.get()).connected).toHaveLength(1);
    // Each answer is its own, as over the wire: one read before support left doesn't change after.
    const [during] = await api.visits();
    made.remoteHelp.leave();
    const [after] = await api.visits();
    expect(during?.endedAt).toBeNull();
    expect(after?.endedAt).not.toBeNull();
  });

  it('is the owner’s alone', async () => {
    const made = createFakeHomeApp({ as: 'admin' });
    const api = homeRemoteHelpApi(made.session, { boxPeerId: made.box });
    await expect(api.get()).rejects.toMatchObject({ error: { code: 'not_allowed', need: 'owner' } });
  });
});
