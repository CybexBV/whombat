import type { Channel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { toApiError } from './http/client';
import {
  accessChoices,
  channelLabel,
  channelsUnread,
  memberInboxRows,
  membersErrorText,
  myRoleIn,
  presentPeople,
  sortChannels,
} from './members';
import { OperationError } from './session/managed-ops';

const membership = (o: Record<string, unknown>) =>
  ({ burrowId: 'bur_home', burrowSlug: 'home', ...o }) as never;

const channel = (id: string, name: string, o: Partial<Channel> = {}): Channel =>
  ({ id, name, archived: false, unread: 0, ...o }) as Channel;

describe('members on the client', () => {
  it('reads the viewer’s role; no role is the owner, a member without access asks', () => {
    expect(myRoleIn({ memberships: [membership({})] }, 'home')).toEqual({
      role: 'owner',
      access: null,
      admin: false,
    });
    expect(myRoleIn({ memberships: [membership({ role: 'member', access: 'talk' })] }, 'bur_home')).toEqual({
      role: 'member',
      access: 'talk',
      admin: false,
    });
    expect(myRoleIn({ memberships: [membership({ role: 'member' })] }, 'home')).toEqual({
      role: 'member',
      access: 'ask',
      admin: false,
    });
    expect(
      myRoleIn({ memberships: [membership({ role: 'member', access: 'ask', admin: true })] }, 'home').admin,
    ).toBe(true);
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
    // What any link can be refused for, in the members' own words.
    for (const code of [
      'link_unavailable',
      'rate_limited',
      'endpoint_enrolled',
      'members_later',
      'name_taken',
    ])
      expect(membersErrorText({ code })).not.toBe(other);
  });

  it('reads the precise reason the box puts in details.code, over HTTP and on the session', () => {
    const later = membersErrorText({ code: 'members_later' });
    const body = { error: { code: 'conflict', message: 'Later.', details: { code: 'members_later' } } };
    expect(membersErrorText(toApiError('channels.create', 409, body))).toBe(later);
    const session = new OperationError('members.invite', 409, 'conflict', 'Later.', {
      code: 'members_later',
    });
    expect(membersErrorText(session)).toBe(later);
    expect(membersErrorText(new OperationError('members.invite', 409, 'conflict', 'x'))).toBe(
      membersErrorText(new Error('x')),
    );
  });

  it('leaves removed members out of the people a channel shows', () => {
    const people = [{ id: 'a' }, { id: 'b', removed: true }, { id: 'c', removed: false }];
    expect(presentPeople(people).map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('tells a member a waiting thread waits for the owner, and keeps it from settling', () => {
    const waiting = {
      rootId: 'r1',
      waiting: true,
      settleable: false,
      status: { kind: 'waiting' as const, words: 'Waiting for you', named: false, since: null, line: 'x' },
    };
    const quiet = { rootId: 'r2', waiting: false, settleable: true, status: null };
    const [a, b] = memberInboxRows([waiting, quiet], 'Mara');
    expect(a).toMatchObject({ waiting: false, settleable: false, status: { kind: 'waiting', line: null } });
    expect(a?.status?.words).toContain('Mara');
    expect(b).toBe(quiet);
  });
});
