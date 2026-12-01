/**
 * What a link pasted on Set up this device starts (`setupLinkStep`), read as the screen reads it
 * (`parsePastedSetupLink`): “Show QR code”'s device link joins as the first screen's “Add this phone with a link” does,
 * the Phone app page's code signs the phone in, “Add a computer”'s link asks to be let in.
 */
import { addDeviceLink, parsePastedSetupLink, phoneSignInLink } from '@whombat/client/managed';
import { localLinkFor } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { setupLinkStep } from './setupLinkStep';

const UI = ['https://app.whombat.com'];
const PEER = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

const pasted = (text: string) => {
  const link = parsePastedSetupLink(text, UI);
  if (!link) throw new Error('not taken');
  return setupLinkStep(link);
};

describe('a link pasted on Set up this device', () => {
  it('“Show QR code”: joins the Whombat with the box’s device link', () => {
    const text = localLinkFor({
      kind: 'device',
      appliance: PEER,
      secret: SECRET,
      routes: [],
      own: 'https://quiet-otter-lamp.whombat.app/',
    });
    expect(pasted(text)).toEqual({
      to: 'community',
      start: {
        name: 'link',
        link: expect.objectContaining({ kind: 'device', appliance: PEER, secret: SECRET }),
      },
    });
  });

  it('the Phone app page’s code: signs this phone in', () => {
    const text = phoneSignInLink(UI[0] as string, {
      token: 'T'.repeat(32),
      key: 'K'.repeat(43),
      appliance: { device: 'dev_1', peerId: PEER },
    });
    expect(pasted(text)).toMatchObject({
      to: 'phone',
      link: { appliance: { device: 'dev_1', peerId: PEER } },
    });
  });

  it('“Add a computer”: asks to be let in, as before', () => {
    expect(pasted(addDeviceLink(UI[0] as string, 'dev_1', PEER))).toEqual({
      to: 'link',
      link: { kind: 'add', device: 'dev_1', peerId: PEER },
    });
  });
});
