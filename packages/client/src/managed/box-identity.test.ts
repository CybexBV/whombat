import { describe, expect, it } from 'vitest';
import { linkedBoxIdentity } from './box-identity';
import type { LinkAccount, LinkedBox } from './control';

const PEER = '12D3KooWBoxAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER = '12D3KooWOtherBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const HOST = 'linden.whombat.app';

const box = (extra: Partial<LinkedBox>): LinkedBox =>
  ({ device: 'wb-1111-2222-3333', host: HOST, ...extra }) as LinkedBox;
const account = (boxes: LinkedBox[]): LinkAccount => ({ boxes }) as unknown as LinkAccount;

/** The box's own address answering `GET /v1/direct`, counting the asks. */
function address(appliance: string | null) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    if (!appliance) return new Response('', { status: 502 });
    return new Response(JSON.stringify({ v: 1, appliance }), { status: 200 });
  };
  return { asked, fetch };
}

describe('the hosted claim’s PeerId (open-route.md ORT-10)', () => {
  it('takes control’s PeerId for the linked box and never asks its address', async () => {
    const at = address(OTHER);
    const found = await linkedBoxIdentity({
      device: 'wb-1111-2222-3333',
      host: HOST,
      linkAccount: async () => account([box({ peerId: PEER })]),
      fetch: at.fetch,
    });
    expect(found).toMatchObject({ peerId: PEER, from: 'control' });
    expect(at.asked).toEqual([]);
  });

  it('finds the box by its address when the device isn’t known', async () => {
    const found = await linkedBoxIdentity({ host: HOST, account: account([box({ peerId: PEER })]) });
    expect(found).toMatchObject({ peerId: PEER, from: 'control', box: { device: 'wb-1111-2222-3333' } });
  });

  it('asks the box’s own address when an older control leaves the PeerId out, or there is no account', async () => {
    const at = address(PEER);
    const older = await linkedBoxIdentity({
      device: 'wb-1111-2222-3333',
      host: HOST,
      linkAccount: async () => account([box({})]),
      fetch: at.fetch,
    });
    expect(older).toMatchObject({ peerId: PEER, from: 'address' });
    expect(at.asked).toEqual([`https://${HOST}/v1/direct`]);
    const signedOut = await linkedBoxIdentity({
      host: HOST,
      linkAccount: async () => {
        throw new Error('signed out');
      },
      fetch: at.fetch,
    });
    expect(signedOut).toMatchObject({ peerId: PEER, from: 'address' });
  });

  it('knows nothing when neither says, and never asks a host that isn’t an own address', async () => {
    expect(await linkedBoxIdentity({ host: HOST, fetch: address(null).fetch })).toBeNull();
    const elsewhere = address(PEER);
    expect(await linkedBoxIdentity({ host: 'evil.example.com', fetch: elsewhere.fetch })).toBeNull();
    expect(elsewhere.asked).toEqual([]);
  });
});
