import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import { betaOnlyAllowed, updateChannelOf, useUpdateChannel } from './update-channel';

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
});
