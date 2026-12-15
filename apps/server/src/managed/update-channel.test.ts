import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../services';
import {
  betaOnlyAllowed,
  rememberUpdateChannel,
  UPDATE_CHANNEL_FRESH_MS,
  updateChannelOf,
  useUpdateChannel,
} from './update-channel';

describe('betaOnlyAllowed', () => {
  it('allows Beta and refuses Production, whatever the server runs as', () => {
    for (const env of ['development', 'test', 'production'] as const) {
      expect(betaOnlyAllowed('development', env)).toBe(true);
      expect(betaOnlyAllowed('production', env)).toBe(false);
    }
  });

  it('without an answer, refuses on a real box and allows on a development or test server', () => {
    expect(betaOnlyAllowed(null, 'production')).toBe(false);
    expect(betaOnlyAllowed(null, 'development')).toBe(true);
    expect(betaOnlyAllowed(null, 'test')).toBe(true);
  });
});

describe('updateChannelOf', () => {
  const services = () => ({}) as Services;

  it('is null without a manager, or one without the route', async () => {
    const s = services();
    expect(await updateChannelOf(s)).toBeNull();
    useUpdateChannel(s, {});
    expect(await updateChannelOf(s)).toBeNull();
  });

  it('reads what the manager says, and null when it fails', async () => {
    const beta = services();
    useUpdateChannel(beta, { updateChannel: async () => ({ v: 1, channel: 'development' }) });
    expect(await updateChannelOf(beta)).toBe('development');
    const broken = services();
    useUpdateChannel(broken, {
      updateChannel: async () => {
        throw new Error('no socket');
      },
    });
    expect(await updateChannelOf(broken)).toBeNull();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('caches the channel, shares concurrent reads, and refreshes stale reads in the background', async () => {
    vi.useFakeTimers();
    const s = services();
    let calls = 0;
    let resolveFirst!: (v: { v: 1; channel: 'development' | 'production' }) => void;
    let resolveSecond!: (v: { v: 1; channel: 'development' | 'production' }) => void;
    useUpdateChannel(s, {
      updateChannel: () => {
        calls++;
        return new Promise((resolve) => {
          if (calls === 1) resolveFirst = resolve;
          else resolveSecond = resolve;
        });
      },
    });
    const a = updateChannelOf(s);
    const b = updateChannelOf(s);
    expect(calls).toBe(1);
    resolveFirst({ v: 1, channel: 'development' });
    expect(await Promise.all([a, b])).toEqual(['development', 'development']);

    // Still fresh: no manager call.
    expect(await updateChannelOf(s)).toBe('development');
    expect(calls).toBe(1);

    // Past TTL: returns the last channel immediately and refreshes in the background once.
    vi.advanceTimersByTime(UPDATE_CHANNEL_FRESH_MS + 1);
    expect(await updateChannelOf(s)).toBe('development');
    expect(await updateChannelOf(s)).toBe('development');
    expect(calls).toBe(2);
    resolveSecond({ v: 1, channel: 'production' });
    await vi.waitFor(async () => expect(await updateChannelOf(s)).toBe('production'));
  });

  it('clears the cache when the manager changes and ignores stale in-flight replies after rememberUpdateChannel', async () => {
    const s = services();
    let resolveSlow!: (v: { v: 1; channel: 'development' }) => void;
    useUpdateChannel(s, {
      updateChannel: () =>
        new Promise((resolve) => {
          resolveSlow = resolve;
        }),
    });
    const pending = updateChannelOf(s);
    rememberUpdateChannel(s, 'production');
    resolveSlow({ v: 1, channel: 'development' });
    await pending;
    expect(await updateChannelOf(s)).toBe('production');

    useUpdateChannel(s, { updateChannel: async () => ({ v: 1, channel: 'development' }) });
    expect(await updateChannelOf(s)).toBe('development');
  });
});
