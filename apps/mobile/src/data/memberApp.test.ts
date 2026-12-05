/** The members' app on the phone (members-channels.md): the role, the tabs and pages, the bootstrap made for a member. */
import { type Agent, agentLookOf, type ChannelPerson, type MeResponse } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CHANNEL_PEOPLE } from '../fixtures/channels';
import {
  MEMBER_PAGES,
  memberBootstrap,
  memberPages,
  ownerNameOf,
  roleOfMe,
  tabFor,
  tabsFor,
  withChannelPeople,
} from './memberApp';
import { TABS } from './shell';

const membership = {
  burrowId: 'bur_home',
  burrowSlug: 'home',
  burrowName: 'Mara’s Whombat',
  principalId: 'prn_sam',
  role: 'member' as const,
  access: 'talk' as const,
};
const me = {
  account: { id: 'acc_sam', name: 'Sam Rivera', email: 'sam@example.com' },
  memberships: [membership],
  preferences: { locale: 'nl' },
} as unknown as MeResponse;

describe('roleOfMe', () => {
  it('reads the membership, and is the owner’s on a Whombat from before members', () => {
    expect(roleOfMe(me, 'home')).toMatchObject({ role: 'member', access: 'talk', admin: false });
    const old = { memberships: [{ ...membership, role: undefined, access: undefined }] };
    expect(roleOfMe(old as unknown as MeResponse, 'home')).toMatchObject({ role: 'owner', access: null });
    expect(roleOfMe(undefined)).toMatchObject({ role: 'owner', access: null });
  });

  it('knows an admin', () => {
    const admin = { memberships: [{ ...membership, admin: true }] } as unknown as MeResponse;
    expect(roleOfMe(admin, 'home')).toMatchObject({ role: 'member', admin: true });
  });
});

describe('a member’s shell', () => {
  it('has only Chat and Settings, and a kept tab they lack opens Chat', () => {
    expect(tabsFor('member')).toEqual(['ChatRoom', 'Settings']);
    expect(tabsFor('owner')).toEqual(TABS);
    for (const tab of TABS) expect(tabsFor('member')).toContain(tabFor('member', tab));
    expect(tabFor('member', 'Settings')).toBe('Settings');
    expect(tabFor('owner', 'Automations')).toBe('Automations');
  });

  it('lists only their own Settings pages', () => {
    expect(MEMBER_PAGES.map((p) => p.id)).toEqual(['profile', 'look', 'notifications', 'devices']);
    expect(memberPages(false)).toEqual(MEMBER_PAGES);
  });

  it('gives an admin People too', () => {
    const pages = memberPages(true);
    expect(pages.map((p) => p.id)).toContain('people');
    expect(pages.find((p) => p.id === 'people')?.route).toBe('SettingsPeople');
  });
});

const people: ChannelPerson[] = FIXTURE_CHANNEL_PEOPLE;

describe('memberBootstrap', () => {
  const boot = memberBootstrap({
    me,
    membership,
    people,
    timeZone: 'Europe/Amsterdam',
    now: '2026-09-23T11:22:00.000Z',
  });

  it('is the member’s Whombat, with the member as the viewer and no rooms of the owner’s', () => {
    expect(boot.burrow).toMatchObject({ id: 'bur_home', slug: 'home', name: 'Mara’s Whombat' });
    expect(boot.me).toMatchObject({ id: 'prn_sam', name: 'Sam Rivera', email: 'sam@example.com' });
    expect(boot.sidebar.branchRooms).toEqual([]);
    expect(boot.preferences).toBe(me.preferences);
    expect(boot.realtime.topics).toEqual(['me:prn_sam']);
  });

  it('knows everyone of the channels by name', () => {
    expect(boot.principals.map((p) => p.id).sort()).toEqual(people.map((p) => p.id).sort());
    expect(boot.principals.find((p) => p.kind === 'agent')?.name).toBe('Dusty');
  });

  it('draws the assistant as the owner gave it its look, and as Dusty on a Whombat from before looks', () => {
    const agentOf = (list: readonly ChannelPerson[]) =>
      memberBootstrap({
        me,
        membership,
        people: list,
        timeZone: 'UTC',
        now: '2026-09-23T11:22:00.000Z',
      }).principals.find((p) => p.kind === 'agent');
    const penny = people.map((p) => (p.kind === 'agent' ? { ...p, look: 'penny' as const } : p));
    expect(agentOf(penny)).toMatchObject({ kind: 'agent', look: 'penny' });
    expect(agentLookOf(agentOf(penny) as Agent)).toBe('penny');
    const before = agentOf(people) as Agent;
    expect(before.look).toBeUndefined();
    expect(agentLookOf(before)).toBe('dusty');
  });

  it('adds the viewer when the channels don’t list them yet', () => {
    const alone = memberBootstrap({
      me,
      membership,
      people: people.filter((p) => p.id !== 'prn_sam'),
      timeZone: 'UTC',
      now: '2026-09-23T11:22:00.000Z',
    });
    expect(alone.principals[0]?.id).toBe('prn_sam');
  });
});

describe('withChannelPeople and ownerNameOf', () => {
  it('adds only the people the owner’s principals lack', () => {
    const base = memberBootstrap({
      me,
      membership,
      people: people.slice(0, 1),
      timeZone: 'UTC',
      now: '2026-09-23T11:22:00.000Z',
    }).principals;
    const more = withChannelPeople(base, people, 'bur_home', '2026-09-23T11:22:00.000Z');
    expect(more.length).toBe(new Set([...base.map((p) => p.id), ...people.map((p) => p.id)]).size);
    expect(withChannelPeople(more, people, 'bur_home', 'x')).toBe(more);
  });

  it('names the owner', () => {
    expect(ownerNameOf(people)).toBe('Mara');
    expect(ownerNameOf(undefined)).toBeNull();
  });
});
