import { beforeEach, describe, expect, it, vi } from 'vitest';

const lan = vi.hoisted(() => ({
  native: null as { browse: (type: string, timeoutMs: number) => Promise<unknown> } | null,
}));

vi.mock('expo', () => ({ requireOptionalNativeModule: () => lan.native }));

import { browseHomeBoxes, HOME_BOX_SERVICE, homeBoxesFromServices, lanErrorReason } from './index';

const service = (over: Record<string, unknown> = {}, txt: Record<string, string> = {}) => ({
  name: 'Whombat Home abcdefgh',
  host: null,
  addresses: ['192.168.1.20'],
  port: 4790,
  txt: { api: '2.3', state: 'waiting', box: 'abcdefgh', claimed: 'no', ...txt },
  ...over,
});

describe('which services are Home boxes', () => {
  it('reads a box from what it announces', () => {
    expect(homeBoxesFromServices([service()])).toEqual([
      {
        box: 'abcdefgh',
        address: '192.168.1.20',
        port: 4790,
        api: '2.3',
        state: 'waiting',
        claimed: false,
        name: 'Whombat Home abcdefgh',
      },
    ]);
  });

  it('keeps only a private IPv4 address, the first one', () => {
    expect(homeBoxesFromServices([service({ addresses: ['203.0.113.5'] })])).toEqual([]);
    expect(
      homeBoxesFromServices([service({ addresses: ['fe80::1', '172.20.0.4', '10.0.0.2'] })])[0]?.address,
    ).toBe('172.20.0.4');
    expect(homeBoxesFromServices([service({ addresses: ['fd00::5'] })])).toEqual([]);
    expect(homeBoxesFromServices([service({ addresses: ['172.32.0.1', '169.254.3.4'] })])[0]?.address).toBe(
      '169.254.3.4',
    );
    expect(homeBoxesFromServices([service({ addresses: ['192.168.1.256'] })])).toEqual([]);
  });

  it('drops a service without a valid handle or port', () => {
    expect(homeBoxesFromServices([service({}, { box: 'ABCDEFGH' })])).toEqual([]);
    expect(homeBoxesFromServices([service({}, { box: 'abcdefg1' })])).toEqual([]);
    expect(homeBoxesFromServices([service({ txt: {} })])).toEqual([]);
    expect(homeBoxesFromServices([service({ port: 0 })])).toEqual([]);
    expect(homeBoxesFromServices([null, 'x', 42])).toEqual([]);
  });

  it('lists a box once, as it was found first', () => {
    const boxes = homeBoxesFromServices([
      service({ addresses: ['192.168.1.20'] }),
      service({ addresses: ['192.168.1.21'] }),
      service({ name: 'Whombat Home bbbbbbbb' }, { box: 'bbbbbbbb' }),
    ]);
    expect(boxes.map((b) => [b.box, b.address])).toEqual([
      ['abcdefgh', '192.168.1.20'],
      ['bbbbbbbb', '192.168.1.20'],
    ]);
  });

  it('reads claimed, state and the API version strictly', () => {
    const [paired] = homeBoxesFromServices([service({}, { claimed: 'yes', state: 'paired', api: '10.12' })]);
    expect(paired).toMatchObject({ claimed: true, state: 'paired', api: '10.12' });
    const [odd] = homeBoxesFromServices([service({}, { claimed: 'true', state: 'busy', api: 'v2' })]);
    expect(odd).toMatchObject({ claimed: false, state: null, api: null });
  });
});

describe('why a browse failed', () => {
  it('takes the native code, else words in the message', () => {
    expect(lanErrorReason({ code: 'denied' })).toBe('denied');
    expect(lanErrorReason({ code: 'unavailable' })).toBe('unavailable');
    expect(lanErrorReason({ code: 'failed' })).toBe('failed');
    expect(lanErrorReason(new Error('NWError -65570: PolicyDenied'))).toBe('denied');
    expect(lanErrorReason(new Error('Service unavailable'))).toBe('unavailable');
    expect(lanErrorReason(new Error('boom'))).toBe('failed');
    expect(lanErrorReason(undefined)).toBe('failed');
  });
});

describe('looking for boxes', () => {
  beforeEach(() => {
    lan.native = null;
  });

  it('says unavailable without the native module', async () => {
    expect(await browseHomeBoxes()).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('browses the Home box type and returns the boxes found', async () => {
    const browse = vi.fn(async () => [service(), service({ addresses: ['8.8.8.8'] }, { box: 'cccccccc' })]);
    lan.native = { browse };
    const found = await browseHomeBoxes({ timeoutMs: 1500 });
    expect(browse).toHaveBeenCalledWith(HOME_BOX_SERVICE, 1500);
    expect(found.ok && found.boxes.map((b) => b.box)).toEqual(['abcdefgh']);
  });

  it('turns a rejection into its reason', async () => {
    lan.native = { browse: async () => Promise.reject(Object.assign(new Error('no'), { code: 'denied' })) };
    expect(await browseHomeBoxes()).toEqual({ ok: false, reason: 'denied' });
  });

  it('gives up when the native side never answers', async () => {
    vi.useFakeTimers();
    try {
      lan.native = { browse: () => new Promise(() => {}) };
      const result = browseHomeBoxes({ timeoutMs: 100 });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await result).toEqual({ ok: false, reason: 'failed' });
    } finally {
      vi.useRealTimers();
    }
  });
});
