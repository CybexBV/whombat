import { describe, expect, it } from 'vitest';
import { channelsOffer } from './peopleChannels';

describe('channelsOffer', () => {
  it('lets the owner and admins manage channels, and nobody else', () => {
    expect(channelsOffer('owner', true).manages).toBe(true);
    expect(channelsOffer('admin', true).manages).toBe(true);
    expect(channelsOffer('member', true)).toEqual({ manages: false, deletes: false });
  });

  it('offers Delete only to the owner on a Whombat that deletes channels', () => {
    expect(channelsOffer('owner', true).deletes).toBe(true);
    expect(channelsOffer('owner', false).deletes).toBe(false);
    expect(channelsOffer('admin', true).deletes).toBe(false);
  });
});
