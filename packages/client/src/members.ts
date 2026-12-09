/**
 * People on a shared Whombat and its channels, as the web and the phone show them (Whombat members-channels.md): who
 * the viewer is there (the owner or a member, and what a member may do with the assistant), the words for each kind of
 * access, the channels in their order, and what a refused invitation says. Pure; the hooks are in `react/channels.ts`
 * and `react/members.ts`.
 */
import {
  AGENT_FACES,
  type Bootstrap,
  CHANNEL_NAME_MAX,
  type Channel,
  type ChannelPerson,
  DEFAULT_AGENT_LOOK,
  DEFAULT_AGENT_RUNTIME,
  MEMBER_ACCESS,
  type MemberAccess,
  type MeResponse,
  memberAccountEmail,
  type PersonRole,
  type Principal,
  seesChannel,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import type { InboxRow } from './chat/inbox';
import { clientTree } from './i18n/catalog';
import { MEMBERS_WORDS } from './i18n/messages/members';

/**
 * Who the viewer is on a Whombat: its owner, or a member with what they may do with the assistant and whether the owner
 * made them an admin (minor 26: every channel, making channels, inviting members).
 */
export type MyRole =
  | { role: 'owner'; access: null; admin: false }
  | { role: 'member'; access: MemberAccess; admin: boolean };

const OWNER: MyRole = { role: 'owner', access: null, admin: false };

/**
 * The viewer's role on the Whombat with this slug, from `me.get`'s memberships. A Whombat from before members says no
 * role: its one person is its owner. A member without a known access counts as asking, the most a new member gets.
 */
export function myRoleIn(me: Pick<MeResponse, 'memberships'> | null | undefined, burrow: string): MyRole {
  const m = me?.memberships.find((x) => x.burrowSlug === burrow || x.burrowId === burrow);
  const role: PersonRole = m?.role ?? 'owner';
  return role === 'owner' ? OWNER : { role: 'member', access: m?.access ?? 'ask', admin: m?.admin === true };
}

/** The words of members and channels, in a locale (English when none). */
export function membersWords(locale?: string | null) {
  return clientTree(locale, MEMBERS_WORDS);
}

/** A kind of access as the owner picks it: its name and what it means, with the assistant's name in it. */
export interface AccessChoice {
  access: MemberAccess;
  label: string;
  hint: string;
}

/** The three kinds of access in their order (talk, ask, work), for Settings → People's picker. */
export function accessChoices(assistant: string, locale?: string | null): AccessChoice[] {
  const w = membersWords(locale).access;
  return MEMBER_ACCESS.map((access) => ({
    access,
    label: w[access].label,
    hint: interpolate(w[access].hint, { assistant }),
  }));
}

/** A channel's name as rooms list it: `# general`. */
export function channelLabel(name: string, locale?: string | null): string {
  return interpolate(membersWords(locale).channelName, { name });
}

/** The name the owner's first channel is offered with (“general”, “algemeen”), within a channel name's length. */
export function firstChannelName(locale?: string | null): string {
  return membersWords(locale).firstChannel.slice(0, CHANNEL_NAME_MAX);
}

/** Channels as the rooms list shows them: by name, as people read it, the same in every language. */
export function sortChannels(channels: readonly Channel[]): Channel[] {
  return [...channels].sort(
    (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id),
  );
}

/** How many of the channels have something new for the viewer: the Chat tab's badge for the channels. */
export function channelsUnread(channels: readonly Channel[]): number {
  return channels.reduce((n, c) => n + (c.archived ? 0 : c.unread), 0);
}

const ERROR_CODES = [
  'invite_invalid',
  'invite_used',
  'invite_expired',
  'members_full',
  'owner_only',
  'link_unavailable',
  'rate_limited',
  'endpoint_enrolled',
  'members_later',
  'name_taken',
  'channel_not_archived',
  'channel_busy',
] as const;
type MembersErrorCode = (typeof ERROR_CODES)[number];

/**
 * The people a channel shows: everyone `channels.people` names except the members the owner removed. Those stay in the
 * full list only so their old messages keep their name and face; they aren't in the room's faces, its count or `@`.
 */
export function presentPeople<P extends Pick<ChannelPerson, 'removed'>>(people: readonly P[]): P[] {
  return people.filter((p) => !p.removed);
}

/**
 * The people who see a channel (minor 26), as its head's faces and count say: the owner, the admins and, for a channel
 * open to everyone, every member, else the members picked. Removed people and the assistant are left out. Only for
 * drawing: the box decides who sees what.
 */
export function channelAudience<P extends Pick<ChannelPerson, 'id' | 'kind' | 'role' | 'admin' | 'removed'>>(
  channel: Pick<Channel, 'visibility' | 'memberIds'>,
  people: readonly P[],
): P[] {
  return presentPeople(people).filter(
    (p) =>
      p.kind === 'person' &&
      seesChannel(channel, {
        principalId: p.id,
        role: p.role === 'owner' ? 'owner' : p.admin ? 'admin' : 'member',
      }),
  );
}

/**
 * A channel's rows as a member sees them: a thread with a card waits for the owner, who alone answers it, so its row
 * says “Waiting for {owner}” and doesn't count among what waits for the viewer. Whether it may settle stays as the
 * thread really is: a thread with an open card can't be put away by anyone.
 */
export function memberInboxRows<R extends Pick<InboxRow, 'waiting' | 'status'>>(
  rows: readonly R[],
  ownerName: string,
  locale?: string | null,
): R[] {
  const words = interpolate(membersWords(locale).waitingFor, { owner: ownerName });
  return rows.map((r) =>
    r.waiting || r.status?.kind === 'waiting'
      ? {
          ...r,
          waiting: false,
          status: r.status?.kind === 'waiting' ? { ...r.status, words, named: true, line: null } : r.status,
        }
      : r,
  );
}

/**
 * What a refused invitation, People or channel change says, from the error's code; anything else is a plain “didn’t
 * work”. The box sends the precise reason in `details.code` under a generic code (`conflict` + `members_later`), on the
 * session and over HTTP alike, so that is read first.
 */
export function membersErrorText(error: unknown, locale?: string | null): string {
  const w = membersWords(locale).errors;
  const known = (code: unknown): code is MembersErrorCode =>
    typeof code === 'string' && (ERROR_CODES as readonly string[]).includes(code);
  if (!error || typeof error !== 'object') return w.failed;
  const { code, details } = error as { code?: unknown; details?: unknown };
  const precise = details && typeof details === 'object' ? (details as { code?: unknown }).code : null;
  if (known(precise)) return w[precise];
  return known(code) ? w[code] : w.failed;
}

/** A principal's handle from its name, within the handle's shape (`sam-rivera`). */
function handleOf(name: string, id: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return (
    base ||
    id
      .replace(/^prn_/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 32) ||
    'person'
  );
}

/** A member's session never sees keys; the principals it is given carry none (a placeholder of the right shape). */
const NO_KEY = '0'.repeat(64);
const NO_FINGERPRINT = '0000 0000';

/**
 * Everyone a channel's messages come from (`channels.people`) as principals, for the lists and threads that look people
 * up by id: a person with their name, short name, initials, tone and photo; the assistant by its name. They carry no
 * keys and no real email (a placeholder of the right shape), which nothing on a channel's screens shows.
 */
export function channelPrincipals(
  people: readonly ChannelPerson[],
  burrowId: string,
  createdAt = '2026-01-01T00:00:00.000Z',
): Principal[] {
  return people.map((p): Principal => {
    const base = {
      id: p.id,
      burrowId: burrowId as Principal['burrowId'],
      name: p.name,
      handle: handleOf(p.name, p.id),
      publicKey: NO_KEY,
      fingerprint: NO_FINGERPRINT,
      createdAt,
    };
    if (p.kind === 'agent')
      return {
        ...base,
        kind: 'agent',
        face: AGENT_FACES[0],
        look: p.look ?? DEFAULT_AGENT_LOOK,
        status: 'idle',
        doing: '',
        runtime: { ...DEFAULT_AGENT_RUNTIME },
      };
    return {
      ...base,
      kind: 'person',
      shortName: p.shortName,
      initials: p.initials,
      tone: p.tone,
      ...(p.avatarUrl ? { avatarUrl: p.avatarUrl } : {}),
      email: memberAccountEmail(p.id.replace(/^prn_/, 'acc_')),
    };
  });
}

/**
 * The principals of a channel's screens: the bootstrap's (the viewer, the assistant as the box describes it), then
 * everyone else `channels.people` names. The bootstrap's own entry wins for anyone in both.
 */
export function withChannelPeople(
  principals: readonly Principal[],
  people: readonly ChannelPerson[] | undefined,
  burrowId: string,
): Principal[] {
  if (!people?.length) return [...principals];
  const known = new Set(principals.map((p) => p.id));
  return [...principals, ...channelPrincipals(people, burrowId).filter((p) => !known.has(p.id))];
}

/**
 * The bootstrap a member's app works from (session minor 24; Whombat members-channels.md): a member's session
 * can't ask `conversations.bootstrap` (the owner's rooms, roster and settings), so the app makes its own from what it
 * may read — `me.get` (who they are, their burrow and preferences) and `channels.people` (the names and faces of
 * everyone a channel's messages come from). It holds no rooms of its own and no counts; its realtime topic is the
 * member's own `me`. Pure; null when `me.get` doesn't name this burrow or the viewer isn't among the people.
 */
export function memberBootstrap(input: {
  me: Pick<MeResponse, 'account' | 'memberships' | 'preferences'>;
  people: readonly ChannelPerson[];
  burrow: string;
  /** The zone to show times in when the member chose none (the browser's or the phone's). */
  timeZone: string;
  now?: Date;
}): Bootstrap | null {
  const { me, people, burrow } = input;
  const m = me.memberships.find((x) => x.burrowSlug === burrow || x.burrowId === burrow);
  if (!m) return null;
  const principals = channelPrincipals(people, m.burrowId, me.account.createdAt).map((p) =>
    p.id === m.principalId && p.kind === 'person' ? { ...p, email: me.account.email } : p,
  );
  const own = principals.find((p) => p.id === m.principalId);
  if (own?.kind !== 'person') return null;
  return {
    burrow: {
      id: m.burrowId,
      name: m.burrowName,
      slug: m.burrowSlug,
      timeZone: me.preferences.timeZone ?? input.timeZone,
      // The owner's settings aren't a member's to see.
      localModel: null,
      webSearch: null,
      place: null,
      createdAt: me.account.createdAt,
    },
    me: {
      ...own,
      name: me.account.name || own.name,
      ...(me.account.title ? { title: me.account.title } : {}),
    },
    principals,
    sidebar: { branchRooms: [], dms: [], counts: { canvases: 0, needsYou: 0 } },
    preferences: me.preferences,
    serverTime: (input.now ?? new Date()).toISOString(),
    realtime: { path: '/ws', topics: [`me:${m.principalId}`] },
  };
}
