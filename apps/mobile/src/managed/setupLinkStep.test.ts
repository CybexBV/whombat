/**
 * Set up this device's Continue (`submitPastedSetupLink`, which the screen's button calls with what was typed): “Show
 * QR code”'s device link opens the join as the first screen's “Add this phone with a link” does, the Phone app page's
 * code signs the phone in, “Add a computer”'s link asks to be let in, and anything else says it isn't a link.
 */
import { addDeviceLink, phoneSignInLink } from '@whombat/client/managed';
import { localLinkFor } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { type SetupLinkWays, submitPastedSetupLink } from './setupLinkStep';

const UI = ['https://app.whombat.com'];
const PEER = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

function ways() {
  return { pair: vi.fn(), phone: vi.fn(), join: vi.fn() } satisfies SetupLinkWays;
}

describe('Continue on Set up this device', () => {
  it('“Show QR code”: opens the join with the box’s device link', () => {
    const go = ways();
    const text = localLinkFor({
      kind: 'device',
      appliance: PEER,
      secret: SECRET,
      routes: [],
      own: 'https://quiet-otter-lamp.whombat.app/',
    });
    expect(submitPastedSetupLink(` ${text}\n`, UI, go)).toBe(true);
    expect(go.join).toHaveBeenCalledWith({
      name: 'link',
      link: expect.objectContaining({ kind: 'device', appliance: PEER, secret: SECRET }),
    });
    expect(go.pair).not.toHaveBeenCalled();
    expect(go.phone).not.toHaveBeenCalled();
  });

  it('the Phone app page’s code: signs this phone in', () => {
    const go = ways();
    const text = phoneSignInLink(UI[0] as string, {
      token: 'T'.repeat(32),
      key: 'K'.repeat(43),
      appliance: { device: 'dev_1', peerId: PEER },
    });
    expect(submitPastedSetupLink(text, UI, go)).toBe(true);
    expect(go.phone).toHaveBeenCalledWith(
      expect.objectContaining({ appliance: { device: 'dev_1', peerId: PEER } }),
    );
  });

  it('“Add a computer”: asks to be let in, as before', () => {
    const go = ways();
    expect(submitPastedSetupLink(addDeviceLink(UI[0] as string, 'dev_1', PEER), UI, go)).toBe(true);
    expect(go.pair).toHaveBeenCalledWith({ kind: 'add', device: 'dev_1', peerId: PEER });
  });

  it('anything else: nothing opens, and the screen says it isn’t a link', () => {
    const go = ways();
    expect(submitPastedSetupLink('https://example.com/hello', UI, go)).toBe(false);
    expect([go.pair, go.phone, go.join].every((f) => f.mock.calls.length === 0)).toBe(true);
  });
});
