import type { ChannelPerson, MeResponse } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { channelAudience, channelPrincipals, memberBootstrap, withChannelPeople } from './members';
import { withMemberBootstrap } from './session/member-bootstrap';
import type { ApplianceSession, OperationResponse } from './session/types';
import {
  MEMBER_SETTINGS_PAGES,
  settingsDetailsHere,
  settingsPagesHere,
  settingsPageWords,
} from './settingsPages';

const people: ChannelPerson[] = [
  {
    id: 'prn_mara',
    kind: 'person',
    name: 'Mara Okafor',
    shortName: 'Mara',
    initials: 'MO',
    tone: 'peach',
    avatarUrl: null,
    role: 'owner',
    access: null,
  },
  {
    id: 'prn_sam',
    kind: 'person',
    name: 'Sam Rivera',
    shortName: 'Sam',
    initials: 'SR',
    tone: 'sage',
    avatarUrl: null,
    role: 'member',
    access: 'ask',
  },
  {
    id: 'prn_neo',
    kind: 'agent',
    name: 'Neo',
    shortName: 'Neo',
    initials: 'NE',
    tone: 'sky',
    avatarUrl: null,
    role: null,
    access: null,
  },
] as never;

const me = (role: 'owner' | 'member') =>
  ({
    account: {
      id: 'acc_sam',
      email: 'acc_sam@member.whombat.invalid',
      name: 'Sam R.',
      title: '',
      createdAt: '2026-11-01T10:00:00.000Z',
    },
    memberships: [
      {
        burrowId: 'bur_home',
        burrowSlug: 'home',
        burrowName: 'Home',
        principalId: 'prn_sam',
        role,
        ...(role === 'member' ? { access: 'ask' } : {}),
      },
    ],
    preferences: { theme: 'system', timeZone: null },
  }) as unknown as MeResponse;

describe('a member’s bootstrap', () => {
  it('names everyone a channel’s messages come from', () => {
    const principals = channelPrincipals(people, 'bur_home');
    expect(principals.map((p) => [p.id, p.kind])).toEqual([
      ['prn_mara', 'person'],
      ['prn_sam', 'person'],
      ['prn_neo', 'agent'],
    ]);
    const sam = principals[1];
    expect(sam?.kind === 'person' && sam.shortName).toBe('Sam');
    expect(sam?.kind === 'person' && sam.email).toContain('member.whombat.invalid');
  });

  it('keeps the bootstrap’s own entry for someone in both', () => {
    const own = channelPrincipals(people, 'bur_home')
      .slice(2)
      .map((p) => ({ ...p, name: 'Neo (box)' }));
    const merged = withChannelPeople(own, people, 'bur_home');
    expect(merged.find((p) => p.id === 'prn_neo')?.name).toBe('Neo (box)');
    expect(merged.map((p) => p.id)).toEqual(['prn_neo', 'prn_mara', 'prn_sam']);
  });

  it('is made from me.get and the people, with the member’s own name and topic', () => {
    const boot = memberBootstrap({ me: me('member'), people, burrow: 'home', timeZone: 'Europe/Amsterdam' });
    expect(boot?.burrow).toMatchObject({ id: 'bur_home', slug: 'home', timeZone: 'Europe/Amsterdam' });
    expect(boot?.me).toMatchObject({
      id: 'prn_sam',
      name: 'Sam R.',
      email: 'acc_sam@member.whombat.invalid',
    });
    expect(boot?.realtime.topics).toEqual(['me:prn_sam']);
    expect(boot?.sidebar.dms).toEqual([]);
    expect(memberBootstrap({ me: me('member'), people, burrow: 'elsewhere', timeZone: 'UTC' })).toBeNull();
    expect(
      memberBootstrap({ me: me('member'), people: people.slice(0, 1), burrow: 'home', timeZone: 'UTC' }),
    ).toBeNull();
  });
});

/** A session that answers the ops in `answers` (by id) and says `unknown_op` to the rest. */
function sessionWith(answers: Record<string, unknown>, asked: string[]): ApplianceSession {
  const call = async (endpoint: { id: string }): Promise<OperationResponse> => {
    asked.push(endpoint.id);
    return endpoint.id in answers
      ? { status: 200, body: answers[endpoint.id], requestId: 'r1' }
      : { status: 404, body: { error: { code: 'unknown_op' } }, requestId: 'r1' };
  };
  return { call, state: () => 'open' } as unknown as ApplianceSession;
}

const input = { params: { burrow: 'home' }, query: {}, body: undefined };

describe('withMemberBootstrap', () => {
  it('answers the bootstrap for a member, from what their session may read', async () => {
    const asked: string[] = [];
    const remembered = new Map<string, boolean>();
    const s = withMemberBootstrap(
      sessionWith({ [api.me.get.id]: me('member'), [api.channels.people.id]: { people } }, asked),
      {
        timeZone: () => 'UTC',
        remembered: { has: (b) => remembered.get(b) === true, set: (b, v) => remembered.set(b, v) },
      },
    );
    const res = await s.call(api.conversations.bootstrap, input as never);
    expect(res.status).toBe(200);
    expect((res.body as { me: { id: string } }).me.id).toBe('prn_sam');
    expect(remembered.get('home')).toBe(true);
    // Known now: the next one doesn't ask the box for the owner's bootstrap first.
    asked.length = 0;
    await s.call(api.conversations.bootstrap, input as never);
    expect(asked).not.toContain(api.conversations.bootstrap.id);
  });

  it('leaves the owner’s bootstrap as the box answers it', async () => {
    const asked: string[] = [];
    const s = withMemberBootstrap(sessionWith({ [api.conversations.bootstrap.id]: { owner: true } }, asked));
    const res = await s.call(api.conversations.bootstrap, input as never);
    expect(res.body).toEqual({ owner: true });
    expect(asked).toEqual([api.conversations.bootstrap.id]);
  });

  it('passes the box’s refusal on for an owner on an older box', async () => {
    const s = withMemberBootstrap(sessionWith({ [api.me.get.id]: me('owner') }, []));
    const res = await s.call(api.conversations.bootstrap, input as never);
    expect(res.status).toBe(404);
  });
});

describe('Settings for people', () => {
  it('shows People to the owner where the Whombat has members, and a member only their own pages', () => {
    expect(settingsPagesHere({ managed: true, news: true, screens: true })).not.toContain('people');
    expect(settingsPagesHere({ managed: true, news: true, screens: true, people: true })).toContain('people');
    expect(
      settingsPagesHere({ managed: true, news: true, screens: true, people: true, member: true }),
    ).toEqual([...MEMBER_SETTINGS_PAGES]);
  });

  it('gives an admin People besides their own pages, and a plain member never', () => {
    const here = { managed: true, news: true, screens: true, people: true, member: true };
    const pages = settingsPagesHere({ ...here, admin: true });
    expect(pages).toContain('people');
    expect(pages.filter((p) => p !== 'people')).toEqual([...MEMBER_SETTINGS_PAGES]);
    expect(settingsPagesHere({ ...here, admin: false })).not.toContain('people');
    expect(settingsPagesHere({ ...here, admin: true, people: false })).not.toContain('people');
  });

  it('gives a member’s Sign-in and security no owner’s details, and their pages their own lines', () => {
    expect(settingsDetailsHere('security', {})).toEqual(['phone', 'audit']);
    expect(settingsDetailsHere('security', { member: true })).toEqual([]);
    for (const locale of ['en', 'nl']) {
      const owner = settingsPageWords('neo', locale);
      const member = settingsPageWords('neo', locale, true);
      for (const id of MEMBER_SETTINGS_PAGES) {
        expect(member[id].title).toBe(owner[id].title);
        expect(member[id].line).not.toBe(owner[id].line);
      }
    }
  });
});

describe('who sees a channel', () => {
  const admin: ChannelPerson = { ...(people[1] as ChannelPerson), id: 'prn_ines', name: 'Inès', admin: true };
  const gone: ChannelPerson = { ...(people[1] as ChannelPerson), id: 'prn_old', removed: true };
  const all = [...people, admin, gone];

  it('is everyone for a channel open to all, without the assistant or removed people', () => {
    const ids = channelAudience({ visibility: 'everyone', memberIds: [] }, all).map((p) => p.id);
    expect(ids).toEqual(['prn_mara', 'prn_sam', 'prn_ines']);
  });

  it('is the owner, the admins and the members picked for a picked channel', () => {
    expect(channelAudience({ visibility: 'picked', memberIds: [] }, all).map((p) => p.id)).toEqual([
      'prn_mara',
      'prn_ines',
    ]);
    expect(
      channelAudience({ visibility: 'picked', memberIds: ['prn_sam', 'prn_old'] }, all).map((p) => p.id),
    ).toEqual(['prn_mara', 'prn_sam', 'prn_ines']);
  });
});
