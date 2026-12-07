import { assistantSetting } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { PersonalPlace } from '../guides/place';
import type { Services } from '../services';
import {
  answerTypedSetting,
  TYPED_DECLINE,
  TYPED_FORM,
  typedCard,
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

describe('a typed setting’s card', () => {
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
