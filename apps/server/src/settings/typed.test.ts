import { assistantSetting } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { PersonalPlace } from '../guides/place';
import type { Services } from '../services';
import { outputForAssistant } from './redact';
import {
  answerTypedSetting,
  howItWent,
  refusedKinds,
  TYPED_DECLINE,
  TYPED_FORM,
  typedCard,
  typedFor,
  typedInput,
  typedPartsGiven,
  withValueAt,
} from './typed';

const wifi = assistantSetting('host.wifi.join').typed ?? {};

describe('a typed setting’s input', () => {
  it('takes a typed value at its path, making the objects on the way, without touching the original', () => {
    const input = { ssid: 'Garden' };
    expect(withValueAt(input, 'passphrase', 'x')).toEqual({ ssid: 'Garden', passphrase: 'x' });
    expect(withValueAt({}, 'body.draft.apiKey', 'k')).toEqual({ body: { draft: { apiKey: 'k' } } });
    expect(input).toEqual({ ssid: 'Garden' });
  });

  it('names the typed parts the assistant filled in itself', () => {
    expect(typedPartsGiven(wifi, { ssid: 'Garden' })).toEqual([]);
    expect(typedPartsGiven(wifi, { ssid: 'Garden', passphrase: 'hunter22' })).toEqual(['passphrase']);
  });
});

describe('what the person typed', () => {
  it('goes in at its path; a key loses the spaces around it, a password keeps them', () => {
    const ask = {
      op: 'host.wifi.join',
      input: { ssid: 'Garden' },
      fields: [{ id: 'f1', path: 'passphrase', optional: true }],
    };
    expect(typedInput(ask, wifi, { f1: ' two words ' })).toEqual({
      input: { ssid: 'Garden', passphrase: ' two words ' },
      typed: [' two words '],
    });
    const web = assistantSetting('burrows.setWebSearch').typed ?? {};
    const key = {
      op: 'burrows.setWebSearch',
      input: {},
      fields: [{ id: 'f1', path: 'body.apiKey', optional: false }],
    };
    expect(typedInput(key, web, { f1: ' BSA-1 ' }).input).toEqual({ body: { apiKey: 'BSA-1' } });
  });
});

describe('a typed setting’s card', () => {
  it('asks a backup place only for what its kind of place signs in with', () => {
    const backup = assistantSetting('backup.configureDestination').typed ?? {};
    const parts = (repository: string) =>
      Object.keys(typedFor('backup.configureDestination', backup, { repository }));
    expect(parts('s3:https://s3.example.com/b').sort()).toEqual([
      'adoptPassword',
      's3AccessKeyId',
      's3SecretAccessKey',
    ]);
    expect(parts('sftp:nas.example.com:/backups').sort()).toEqual(['adoptPassword', 'sftpHostKey']);
    expect(parts('disk:')).toEqual(['adoptPassword']);
    expect(typedFor('host.wifi.join', wifi, {})).toEqual(wifi);
    // A password sign-in needs its password; testing the saved model has nothing to type.
    const install = assistantSetting('hosts.startInstall').typed ?? {};
    expect(typedFor('hosts.startInstall', install, { body: { auth: { kind: 'password' } } })).toEqual({
      'body.auth.password': { field: 'password' },
    });
    const test = assistantSetting('burrows.testLocalModel').typed ?? {};
    expect(typedFor('burrows.testLocalModel', test, { body: {} })).toEqual({});
    expect(Object.keys(typedFor('burrows.testLocalModel', test, { body: { draft: {} } }))).toEqual([
      'body.draft.apiKey',
    ]);
    // A service's app with only a new secret needs that secret.
    const app = assistantSetting('connectors.setApp').typed ?? {};
    expect(typedFor('connectors.setApp', app, { params: { catalogId: 'dropbox' } })).toEqual({
      'body.clientSecret': { field: 'clientSecret' },
    });
    // A part of the op's own body is offered when the assistant gave no body: a password's one-time code.
    const secret = assistantSetting('connections.setSecret').typed ?? {};
    expect(
      Object.keys(typedFor('connections.setSecret', secret, { params: { connectionId: 'con_1' } })),
    ).toEqual(['body.secret', 'body.code']);
  });

  it('has a form with one hidden field per typed part, Not now, and the op to run', () => {
    const card = typedCard({
      op: 'host.wifi.join',
      input: { ssid: 'Garden' },
      typed: wifi,
      agent: 'Dusty',
      locale: 'en',
    });
    expect(card).toMatchObject({ guide: 'settings', state: 'open', settingAsk: { op: 'host.wifi.join' } });
    expect(card.settingAsk?.fields).toEqual([{ id: 'f1', path: 'passphrase', optional: true }]);
    const form = card.blocks.find((b) => b.type === 'form');
    expect(form).toMatchObject({ id: TYPED_FORM, fields: [{ id: 'f1', kind: 'secret', optional: true }] });
    expect(JSON.stringify(card.blocks)).toContain(`"id":"${TYPED_DECLINE}"`);
    expect(card.body).toContain('Garden');
  });
});

describe('the person’s press', () => {
  const place = { accountId: 'acc_1', agent: { id: 'agt_1' } } as unknown as PersonalPlace;
  const ask = {
    op: 'desk.setPin',
    input: {},
    fields: [{ id: 'f1', path: 'pin', optional: false }],
  };

  it('ends the card on Not now, running nothing', async () => {
    const out = await answerTypedSetting({} as Services, place, ask, TYPED_DECLINE, {}, 'en');
    expect(out.outcome).toBe('declined');
  });

  it('keeps the card open with the field marked when a needed part is empty', async () => {
    await expect(
      answerTypedSetting({} as Services, place, ask, TYPED_FORM, { f1: '  ' }, 'en'),
    ).rejects.toMatchObject({ extra: { fields: { 'values.f1': expect.any(Array) } } });
  });
});

describe('how a typed setting went', () => {
  it('reads a check that didn’t pass, a wrong key or password, and a network change still going', () => {
    expect(howItWent({ webSearch: { check: { state: 'ok' } } })).toBe('done');
    expect(howItWent({ localModel: { check: { state: 'unreachable' } } })).toBe('failed');
    expect(howItWent({ localModel: { check: { state: 'refused' } } })).toBe('wrong');
    expect(howItWent({ check: { state: 'invalid_key' } })).toBe('wrong');
    expect(howItWent({ change: { phase: 'applying' } })).toBe('started');
    expect(howItWent({ change: { phase: 'failed', failure: 'wrong_password' } })).toBe('wrong');
    expect(howItWent({ change: { phase: 'reverted', failure: 'no_internet' } })).toBe('failed');
    expect(howItWent({ change: { phase: 'committed' } })).toBe('done');
    expect(howItWent({ id: 'hin_1', state: 'connecting' })).toBe('started');
    expect(howItWent(null)).toBe('done');
  });
});

describe('a refusal that says what was typed wrong', () => {
  it('names the part by its code: a screen’s code, an easy PIN, a token or code turned away', () => {
    expect(refusedKinds({ code: 'wrong_code', triesLeft: 2 })).toEqual(['screenCode']);
    expect(refusedKinds({ code: 'easy_pin' })).toEqual(['pin']);
    expect(refusedKinds({ code: 'check_failed', status: 401 })).toEqual(['token']);
    expect(refusedKinds({ code: 'check_failed', status: 502 })).toEqual([]);
    expect(refusedKinds({ code: 'sign_in_refused', reason: 'code' })).toEqual(['oneTimeCode']);
    expect(refusedKinds(undefined)).toEqual([]);
  });
});

describe('what the assistant reads of an answer', () => {
  it('never holds an address that opens something by itself', () => {
    const links = { links: [{ id: 'shr_1', title: 'Plan', url: 'https://example.com/s/1#k=secret' }] };
    expect(outputForAssistant('shares.list', links)).toEqual({ links: [{ id: 'shr_1', title: 'Plan' }] });
    expect(outputForAssistant('connections.list', links)).toEqual(links);
    // Nor Tailscale's sign-in link, which adds the box to whichever tailnet opens it.
    const tailscale = { state: 'needs_sign_in', loginUrl: 'https://login.tailscale.com/a/x1' };
    expect(outputForAssistant('host.tailscale.signIn', tailscale)).toEqual({ state: 'needs_sign_in' });
    expect(outputForAssistant('host.tailscale', tailscale)).toEqual({ state: 'needs_sign_in' });
    expect(outputForAssistant('reach.get', { tailscale })).toEqual({ tailscale: { state: 'needs_sign_in' } });
    // Nor Whombat Link's code while it starts, which links the box to whoever types it.
    const starting = {
      link: { state: 'starting', pending: { code: 'ABCD-EFGH', url: 'https://example.com/link' } },
    };
    expect(outputForAssistant('reach.get', starting)).toEqual({ link: { state: 'starting' } });
    expect(outputForAssistant('link.on', starting.link)).toEqual({ state: 'starting' });
    // Nor a sign-in's device code, which signs the box in to whoever types it.
    const device = {
      verificationUri: 'https://example.com/device',
      userCode: 'ABCD-1234',
      expiresAt: 'soon',
    };
    expect(outputForAssistant('signins.list', { logins: [{ state: 'awaiting_user', device }] })).toEqual({
      logins: [{ state: 'awaiting_user', device: { expiresAt: 'soon' } }],
    });
  });
});
