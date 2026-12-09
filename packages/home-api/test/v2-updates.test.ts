import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_UPDATE_CHANNEL_MINOR,
  HomeBoxUpdates,
  readCall,
  UpdatesChannelSetInput,
} from '../src/v2/index.js';

describe('Home API 2.2: the owner chooses the update channel', () => {
  it('has 2.2, and choosing the channel is its one new call', () => {
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_UPDATE_CHANNEL_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_UPDATE_CHANNEL_MINOR)).toEqual([
      'updates.channel.set',
    ]);
    expect(HOME_CALLS['updates.channel.set'].answeredBy).toBe('home_box');
    expect(HOME_CALLS['updates.channel.set'].changes).toBe('home_records');
  });

  it('takes Production (stable) or Beta, and answers with the settings’ updates', () => {
    expect(UpdatesChannelSetInput.safeParse({ channel: 'stable' }).success).toBe(true);
    expect(UpdatesChannelSetInput.safeParse({ channel: 'beta' }).success).toBe(true);
    expect(UpdatesChannelSetInput.safeParse({ channel: 'production' }).success).toBe(false);
    expect(UpdatesChannelSetInput.safeParse({}).success).toBe(false);
    expect(HomeBoxUpdates.safeParse(CALL_EXAMPLES['updates.channel.set'].output).success).toBe(true);
  });

  it('is the owner’s alone, and never a linked Whombat’s', () => {
    expect(askerRefusal('updates.channel.set', { who: 'person', role: 'owner' })).toBeNull();
    for (const role of ['admin', 'member'] as const) {
      expect(askerRefusal('updates.channel.set', { who: 'person', role })).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
    expect(HOME_CALLS['updates.channel.set'].screens).toBe(false);
    expect(HOME_CALLS['updates.channel.set'].agents).toBe(false);
  });

  it('is unknown to an asker or a Home box at 2.1', () => {
    const input = CALL_EXAMPLES['updates.channel.set'].input;
    expect(readCall('home_box', 'updates.channel.set', input, 1, HOME_UPDATE_CHANNEL_MINOR)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: 'updates.channel.set' },
    });
    expect(readCall('home_box', 'updates.channel.set', input, HOME_UPDATE_CHANNEL_MINOR, 1).ok).toBe(false);
    expect(
      readCall('home_box', 'updates.channel.set', input, HOME_UPDATE_CHANNEL_MINOR, HOME_UPDATE_CHANNEL_MINOR)
        .ok,
    ).toBe(true);
  });
});
