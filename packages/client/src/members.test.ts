import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  accessChoices,
  channelLabel,
  channelsUnread,
  membersErrorText,
  myRoleIn,
  sortChannels,
} from './members';

const membership = (o: Record<string, unknown>) =>
  ({ burrowId: 'bur_home', burrowSlug: 'home', ...o }) as never;

const channel = (id: string, name: string, o: Partial<Channel> = {}): Channel =>
  ({ id, name, archived: false, unread: 0, ...o }) as Channel;

describe('members on the client', () => {
  it('reads the viewer’s role; no role is the owner, a member without access asks', () => {
    expect(myRoleIn({ memberships: [membership({})] }, 'home')).toEqual({ role: 'owner', access: null });
    expect(myRoleIn({ memberships: [membership({ role: 'member', access: 'talk' })] }, 'bur_home')).toEqual({
      role: 'member',
      access: 'talk',
    });
    expect(myRoleIn({ memberships: [membership({ role: 'member' })] }, 'home')).toEqual({
      role: 'member',
      access: 'ask',
    });
    expect(myRoleIn(undefined, 'home').role).toBe('owner');
  });

  it('offers the three kinds of access in order, with the assistant’s name', () => {
    const choices = accessChoices('Dusty', 'nl');
    expect(choices.map((c) => c.access)).toEqual(['talk', 'ask', 'work']);
    expect(choices.every((c) => c.hint.includes('Dusty') && !c.hint.includes('{'))).toBe(true);
  });

  it('names a channel with a hash', () => {
    expect(channelLabel('general')).toBe('# general');
  });

  it('sorts channels by name and counts the unread of those not archived', () => {
    const list = [
      channel('cnv_b', 'Zoo', { unread: 2 }),
      channel('cnv_a', 'apples', { unread: 1 }),
      channel('cnv_c', 'old', { unread: 5, archived: true }),
    ];
    expect(sortChannels(list).map((c) => c.id)).toEqual(['cnv_a', 'cnv_c', 'cnv_b']);
    expect(channelsUnread(list)).toBe(3);
  });

  it('says what a refused invitation means by its code, and something plain otherwise', () => {
    const used = membersErrorText({ code: 'invite_used' });
    const other = membersErrorText({ code: 'nope' });
    expect(used).not.toBe(other);
    expect(membersErrorText(new Error('x'))).toBe(other);
    expect(membersErrorText({ code: 'invite_used' }, 'nl')).not.toBe(used);
  });
});
