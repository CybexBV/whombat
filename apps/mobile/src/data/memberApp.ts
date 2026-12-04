/**
 * The members' app on the phone (Whombat members-channels.md; app members-channels.md): who the viewer is
 * on the Whombat, the tabs a member has (Chat with the channels, and Settings), their Settings pages, and the bootstrap
 * a member's session can't ask for (`conversations.bootstrap` is the owner's): made here from `me.get` and
 * `channels.people`, so the shared screens read names, faces, preferences and the viewer as they do for the owner. The
 * people of the channels join the owner's own principals too, so a member's messages have their name and face. Pure.
 */
import { type MyRole, myRoleIn } from '@whombat/client';
import {
  type Agent,
  type Bootstrap,
  type ChannelPerson,
  DEFAULT_AGENT_FACE,
  DEFAULT_AGENT_RUNTIME,
  HUMAN_TONES,
  initialsOf,
  type Membership,
  type MeResponse,
  memberAccountEmail,
  type Person,
  type Principal,
  topics,
} from '@whombat/core';
import { BASE_TABS, TABS, type Tab } from './shell';

/** The viewer's role on the Whombat a membership names (the first one when none is named): the owner's by default. */
export function roleOfMe(
  me: Pick<MeResponse, 'memberships'> | null | undefined,
  slug?: string | null,
): MyRole {
  const burrow = slug ?? me?.memberships[0]?.burrowSlug ?? '';
  return myRoleIn(me, burrow);
}

/** A member's tabs: Chat (the channels) and Settings (their own pages). */
export const MEMBER_TABS = ['ChatRoom', 'Settings'] as const satisfies readonly Tab[];

/** A member's tabs once the owner shares House with them. */
export const MEMBER_HOUSE_TABS = ['ChatRoom', 'House', 'Settings'] as const satisfies readonly Tab[];

/** The tabs of the viewer: House joins once it exists and, for a member, once the owner shares it with them. */
export function tabsFor(role: MyRole['role'], house = false): readonly Tab[] {
  if (role === 'member') return house ? MEMBER_HOUSE_TABS : MEMBER_TABS;
  return house ? TABS : BASE_TABS;
}

/** A tab kept from before that the viewer doesn't have opens Chat. */
export function tabFor(role: MyRole['role'], tab: Tab, house = false): Tab {
  return tabsFor(role, house).includes(tab) ? tab : 'ChatRoom';
}

/** A member's Settings pages, in their order, each with the screen it opens. */
export const MEMBER_PAGES = [
  { id: 'profile', route: 'SettingsProfile' },
  { id: 'look', route: 'SettingsLook' },
  { id: 'notifications', route: 'SettingsNotifications' },
  { id: 'devices', route: 'Devices' },
] as const;

/** An admin's page besides a member's: People, to invite members and set their channels. */
export const ADMIN_PAGE = { id: 'people', route: 'SettingsPeople' } as const;

export type MemberPageId = (typeof MEMBER_PAGES)[number]['id'] | typeof ADMIN_PAGE.id;

/**
 * The Settings pages of a member, and an admin's People after their profile, once the Whombat knows admins (an older one
 * refuses the ops People needs).
 */
export function memberPages(
  admin: boolean,
): readonly { id: MemberPageId; route: (typeof MEMBER_PAGES)[number]['route'] | typeof ADMIN_PAGE.route }[] {
  if (!admin) return MEMBER_PAGES;
  const [profile, ...rest] = MEMBER_PAGES;
  return [profile, ADMIN_PAGE, ...rest];
}

/** A made-up key: the phone never signs with a principal's, and the shared schema wants 64 hex characters. */
const NO_KEY = '0'.repeat(64);

/** Someone of the channels as a principal of the Whombat: a person (the owner or a member) or the assistant. */
export function principalOf(p: ChannelPerson, burrowId: string, createdAt: string): Principal {
  const base = {
    id: p.id,
    burrowId: burrowId as Principal['burrowId'],
    name: p.name,
    handle: handleOf(p.shortName),
    publicKey: NO_KEY,
    fingerprint: '0000 0000',
    createdAt,
  };
  if (p.kind === 'agent') {
    const agent: Agent = {
      ...base,
      kind: 'agent',
      face: DEFAULT_AGENT_FACE,
      status: 'idle',
      doing: '',
      runtime: DEFAULT_AGENT_RUNTIME,
    };
    return agent;
  }
  const person: Person = {
    ...base,
    kind: 'person',
    shortName: p.shortName,
    initials: p.initials,
    tone: p.tone,
    avatarUrl: p.avatarUrl,
    email: memberAccountEmail(p.id),
  };
  return person;
}

/** A handle from a short name: lower case letters and digits (`@noor`), `person` when it has none. */
function handleOf(shortName: string): string {
  const handle = shortName
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  return handle.slice(0, 32) || 'person';
}

/**
 * The owner's principals with the channels' people who aren't among them (the members, removed ones too): their
 * messages then have their name and face. The same array back when nothing is added.
 */
export function withChannelPeople(
  principals: readonly Principal[],
  people: readonly ChannelPerson[] | undefined,
  burrowId: string,
  createdAt: string,
): readonly Principal[] {
  if (!people?.length) return principals;
  const known = new Set(principals.map((p) => p.id));
  const added = people.filter((p) => !known.has(p.id)).map((p) => principalOf(p, burrowId, createdAt));
  return added.length ? [...principals, ...added] : principals;
}

export interface MemberBootstrapInput {
  me: MeResponse;
  membership: Membership;
  /** `channels.people`: the owner, the members and the assistant. */
  people: readonly ChannelPerson[];
  /** The phone's own zone: a member's session doesn't read the Whombat's. */
  timeZone: string;
  now: string;
}

/**
 * The bootstrap a member's screens read: the Whombat by its membership, the member as a person (their name and face from
 * the channels' people when they are there), everyone of the channels, no rooms of the owner's, the member's own
 * preferences, and their own topic for live updates (their badges, profile and the channels' changes).
 */
export function memberBootstrap(input: MemberBootstrapInput): Bootstrap {
  const { me, membership, people, timeZone, now } = input;
  const burrowId = membership.burrowId;
  const principals = people.map((p) => principalOf(p, burrowId, now));
  const own = principals.find((p) => p.id === membership.principalId);
  const meAsPerson: Person =
    own?.kind === 'person'
      ? { ...own, email: me.account.email, accountId: me.account.id }
      : {
          id: membership.principalId,
          burrowId,
          kind: 'person',
          name: me.account.name || '…',
          handle: handleOf(me.account.name),
          publicKey: NO_KEY,
          fingerprint: '0000 0000',
          createdAt: now,
          initials: initialsOf(me.account.name),
          // A person's tone from the shared set: their own isn't known until the channels' people answer.
          tone: HUMAN_TONES[2],
          avatarUrl: null,
          email: me.account.email,
          accountId: me.account.id,
        };
  return {
    burrow: {
      id: burrowId,
      name: membership.burrowName,
      slug: membership.burrowSlug,
      timeZone,
      place: null,
      createdAt: now,
      localModel: null,
      webSearch: null,
    } as Bootstrap['burrow'],
    me: meAsPerson,
    principals: own ? principals : [meAsPerson, ...principals],
    sidebar: { branchRooms: [], dms: [], counts: { canvases: 0, needsYou: 0 } },
    preferences: me.preferences,
    serverTime: now,
    realtime: { path: '/ws', topics: [topics.me(membership.principalId)] },
  };
}

/** The owner's name for a member's “Waiting for {owner}”: the person of the channels whose role is owner. */
export function ownerNameOf(people: readonly ChannelPerson[] | undefined): string | null {
  return people?.find((p) => p.role === 'owner')?.shortName ?? null;
}
