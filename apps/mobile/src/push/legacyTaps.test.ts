import { pushFromCode } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeProductUrl } from '../managed/homeProductLink';
import type { PushTap } from '../navigation/routes';
import { createTapRouter } from './legacyTaps';

const senders = [{ device: 'dev_home', box: 'hbx_linden' }];
const token = 'this-install';
const home = { kind: 'generic', ref: 'a'.repeat(22), from: pushFromCode(token, 'dev_home') };
const work = { ...home, from: pushFromCode(token, 'dev_work') };
const unmarked = { kind: 'message', ref: 'b'.repeat(22) };

function recorder(address: () => Promise<string | null>, saved = Promise.resolve(senders)) {
  const routed: (string | PushTap)[] = [];
  const route = createTapRouter({
    senders: saved,
    address,
    whombat: (tap) => routed.push(tap),
    home: (box) => routed.push(homeProductUrl({ screen: 'box', box }, 'https://app.example.com')),
  });
  return { route, routed };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('push taps on an upgraded Whombat installation', () => {
  it('passes only the matched box to Home, keeps tap order and handles each native report once', async () => {
    let finish!: (token: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const { route, routed } = recorder(() => pending);
    void route(home);
    void route(unmarked);
    void route({ ...home });
    void route(work);
    const done = route({ ...work });
    expect(routed).toEqual([]);
    finish(token);
    await done;
    await route({ ...home });
    expect(routed).toEqual(['https://app.example.com/homebox/hbx_linden', work]);
  });

  it('does not open either app when two legacy homes match the same code', async () => {
    const { route, routed } = recorder(
      async () => token,
      Promise.resolve([...senders, { box: 'hbx_other', device: 'dev_home' }]),
    );
    await route(home);
    expect(routed).toEqual([]);
  });

  it('never waits for the token without a sender list or on a tap without a code', async () => {
    const address = vi.fn(async () => token);
    const fresh = recorder(address, Promise.resolve([]));
    await fresh.route(work);
    expect(fresh.routed).toEqual([work]);
    const failed = recorder(address, Promise.reject(new Error('unavailable')));
    await failed.route(work);
    expect(failed.routed).toEqual([work]);
    const old = recorder(address);
    await old.route(unmarked);
    expect(old.routed).toEqual([]);
    await fresh.route(unmarked);
    expect(fresh.routed).toEqual([work, unmarked]);
    expect(address).not.toHaveBeenCalled();
  });

  it('drops work waiting for the old phone after a wipe or when notifications are disabled', async () => {
    const received = vi.fn();
    let generation = 1;
    let allowed = true;
    const route = createTapRouter({
      senders: Promise.resolve(senders),
      address: async () => token,
      whombat: received,
      home: received,
      generation: () => generation,
      allowed: async () => allowed,
    });
    const waiting = route(work);
    generation++;
    await waiting;
    allowed = false;
    await route(home);
    expect(received).not.toHaveBeenCalled();
  });

  it('keeps Whombat taps on address failure, a different installation, or a stalled token lookup', async () => {
    vi.useFakeTimers();
    const address = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('other-install')
      .mockImplementationOnce(() => new Promise(() => {}));
    const { route, routed } = recorder(address);
    await route(work);
    await route(home);
    const next = { ...work, ref: 'c'.repeat(22) };
    void route(next);
    const done = route(unmarked);
    await vi.runAllTimersAsync();
    await done;
    expect(routed).toEqual([work, home, next]);
  });
});
