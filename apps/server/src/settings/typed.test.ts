import { assistantSetting } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { PersonalPlace } from '../guides/place';
import type { Services } from '../services';
import { outputForAssistant } from './redact';
import {
  answerTypedSetting,
  howItWent,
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
    expect(typedFor('host.wifi.join', wifi, {})).toBe(wifi);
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
    expect(howItWent({ check: { state: 'invalid_key' } })).toBe('wrong');
    expect(howItWent({ change: { phase: 'applying' } })).toBe('started');
    expect(howItWent({ change: { phase: 'failed', failure: 'wrong_password' } })).toBe('wrong');
    expect(howItWent({ change: { phase: 'reverted', failure: 'no_internet' } })).toBe('failed');
    expect(howItWent({ change: { phase: 'committed' } })).toBe('done');
    expect(howItWent({ id: 'hin_1', state: 'connecting' })).toBe('started');
    expect(howItWent(null)).toBe('done');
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
  });
});
