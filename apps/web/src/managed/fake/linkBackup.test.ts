/**
 * Link Backup in the fake world keeps to control's contract (Whombat link-per-account.md LPA-16): the account's space
 * follows its plan, so the pages and journeys that use the world show what a real account would.
 */
import { LINK_BACKUP_INCLUDED_GB, LINK_BACKUP_TRIAL_GB } from '@whombat/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { requestFakeLink } from './signIn';
import { createFakeWorld } from './world';

const GB = 1_000_000_000;

afterEach(() => localStorage.clear());

describe('Link Backup in the fake world', () => {
  it('has the free month’s space without a card, and the included space once paid', async () => {
    const world = await createFakeWorld();
    await world.control.verifySignIn(await requestFakeLink(world));
    const backup = async () => {
      const read = world.control.linkBackup;
      if (!read) throw new Error('no Link Backup in the fake control');
      return read();
    };
    world.faults.linkPlan({ state: 'trialing' });
    expect((await backup()).quotaBytes).toBe(LINK_BACKUP_TRIAL_GB * GB);
    world.faults.linkPlan({ state: 'active', cardOnFile: true });
    expect((await backup()).quotaBytes).toBe(LINK_BACKUP_INCLUDED_GB * GB);
  });
});
