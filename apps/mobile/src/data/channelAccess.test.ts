/** Who sees which channel on the phone (members-channels.md): the rows, the switches, the invitation, a channel taken away. */
import { accessChoices } from '@whombat/client';
import type { Channel, ChannelPerson } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CHANNEL_PEOPLE as PEOPLE } from '../fixtures/channels';
import {
  archivedChannelChoices,
  channelCheckRows,
  channelPeopleCount,
  channelPeopleRows,
  channelTakenAway,
  inviteAccessOptions,
  inviteInput,
  pickedFromEveryone,
  withMemberPicked,
} from './channelAccess';

const channel = (name: string, extra: Partial<Channel> = {}): Channel => ({
  id: `cnv_${name}`,
  slug: name,
  name,
  topic: '',
  assistantListens: 'mentions',
  archived: false,
  createdAt: '2026-09-20T09:00:00.000Z',
  lastMessageAt: null,
  unread: 0,
  mentions: 0,
  visibility: 'everyone',
  memberIds: [],
  working: false,
  notify: 'all',
  ...extra,
});

const removed: ChannelPerson = {
  ...(PEOPLE[1] as ChannelPerson),
  id: 'prn_gone',
  name: 'Gone',
  removed: true,
};

describe('channelPeopleRows', () => {
  it('lists the owner first and admins always, members as open to everyone or by a switch', () => {
    const open = channelPeopleRows({ visibility: 'everyone', memberIds: [] }, [...PEOPLE, removed]);
    expect(open.map((r) => [r.person.id, r.kind])).toEqual([
      ['prn_mara', 'always'],
      ['prn_noor', 'always'],
      ['prn_sam', 'everyone'],
    ]);
    const picked = channelPeopleRows({ visibility: 'picked', memberIds: ['prn_sam'] }, PEOPLE);
    expect(picked.find((r) => r.person.id === 'prn_sam')).toMatchObject({ kind: 'switch', on: true });
    const none = channelPeopleRows({ visibility: 'picked', memberIds: [] }, PEOPLE);
    expect(none.find((r) => r.person.id === 'prn_sam')).toMatchObject({ kind: 'switch', on: false });
  });

  it('counts who sees it', () => {
    expect(channelPeopleCount({ visibility: 'everyone', memberIds: [] }, PEOPLE)).toBe(3);
    expect(channelPeopleCount({ visibility: 'picked', memberIds: [] }, PEOPLE)).toBe(2);
    expect(channelPeopleCount({ visibility: 'picked', memberIds: ['prn_sam'] }, PEOPLE)).toBe(3);
    expect(channelPeopleCount({ visibility: 'everyone', memberIds: [] }, undefined)).toBe(0);
  });
});

describe('the switches', () => {
  it('sends the whole list, someone on or off', () => {
    expect(withMemberPicked(['prn_a'], 'prn_b', true)).toEqual(['prn_a', 'prn_b']);
    expect(withMemberPicked(['prn_a', 'prn_b'], 'prn_a', false)).toEqual(['prn_b']);
    expect(withMemberPicked(['prn_a'], 'prn_a', true)).toEqual(['prn_a']);
  });

  it('keeps every member who sees it when it changes to People you pick', () => {
    expect(pickedFromEveryone([...PEOPLE, removed])).toEqual(['prn_sam']);
  });
});

describe('channelCheckRows', () => {
  const channels = [
    channel('shop', { visibility: 'picked' }),
    channel('general'),
    channel('ops', { visibility: 'picked' }),
    channel('old', { visibility: 'picked', archived: true }),
  ];

  it('fixes the channels open to everyone, lets the picked ones be switched, and fixes every one for an admin', () => {
    const rows = channelCheckRows(channels, 'member', ['cnv_shop']);
    expect(rows.map((r) => [r.channel.name, r.fixed, r.on])).toEqual([
      ['general', true, true],
      ['ops', false, false],
      ['shop', false, true],
    ]);
    // An admin sees every one.
    expect(channelCheckRows(channels, 'admin', []).every((r) => r.fixed && r.on)).toBe(true);
  });
});

describe('inviting', () => {
  it('offers an admin only Talk only and Ask', () => {
    const choices = accessChoices('Dusty');
    expect(inviteAccessOptions(choices, true).map((c) => c.access)).toEqual(['talk', 'ask']);
    expect(inviteAccessOptions(choices, false)).toHaveLength(3);
  });

  it('sends the role and channels only to a box that knows them, and no list for an admin', () => {
    const base = { name: 'Maya', access: 'ask' as const, channelIds: ['cnv_ops'] };
    expect(inviteInput({ ...base, role: 'admin', channelAccess: false })).toEqual({
      name: 'Maya',
      access: 'ask',
    });
    expect(inviteInput({ ...base, role: 'member', channelAccess: true })).toEqual({
      ...base,
      role: 'member',
    });
    expect(inviteInput({ ...base, role: 'admin', channelAccess: true })).toMatchObject({
      role: 'admin',
      channelIds: [],
    });
  });
});

describe('channelTakenAway', () => {
  const channels = [channel('general')];

  it('is true for a member whose channel left their list, never for the owner or an admin', () => {
    expect(channelTakenAway({ manages: false, channels, conversationId: 'cnv_ops' })).toBe(true);
    expect(channelTakenAway({ manages: false, channels, conversationId: 'cnv_general' })).toBe(false);
    // Waits for the list, and never is for the owner or an admin.
    expect(channelTakenAway({ manages: false, channels: undefined, conversationId: 'cnv_ops' })).toBe(false);
    expect(channelTakenAway({ manages: true, channels, conversationId: 'cnv_ops' })).toBe(false);
  });
});

describe('archivedChannelChoices', () => {
  it('lets only the owner delete, and only on a box that deletes channels; admins bring back, members nothing', () => {
    expect(archivedChannelChoices({ owner: true, manages: true, canDelete: true })).toEqual([
      'restore',
      'delete',
    ]);
    expect(archivedChannelChoices({ owner: true, manages: true, canDelete: false })).toEqual(['restore']);
    expect(archivedChannelChoices({ owner: false, manages: true, canDelete: true })).toEqual(['restore']);
    expect(archivedChannelChoices({ owner: false, manages: false, canDelete: true })).toEqual([]);
  });
});
