/**
 * People and channels in fixture mode (Whombat members-channels.md; app members-channels.md): a Whombat Mara shares with
 * Sam, a member, and Inès, an admin, with four channels: `# general` and `# launch` open to everyone, `# ops` only for
 * Sam (picked; Neo works there and Sam named Mara) and `# money` for nobody picked (Mara and Inès see it as owner and
 * admin), and `# spring-sale` archived (Settings → People's Archived, to bring back or delete). `owner` shows it as Mara sees it (Privé and the channels, Settings → People with an open invitation);
 * `member` as Sam does, whose session resolves only the members' ops (`MEMBER_SESSION_OPS`: anything else is
 * `unknown_op`, as on a box); `admin` as Inès does, whose session also resolves the admin's (`ADMIN_SESSION_OPS`).
 * Default `VITE_FIXTURE_CHANNELS`; off, the world answers neither `channels.*` nor `members.*`, so every other screen
 * stays as the mocks draw it.
 *
 * In `# general`: Sam asks Neo why the checkout was slow (Neo answers, Inès thanks him), Inès asks Neo to restart the
 * shop's search, which waits for Mara's yes (an approval card), and Mara asks who comes to Friday's lunch. `# launch`
 * has Neo answering everything (`assistantListens: 'all'`) with one thread.
 *
 * i18n-ignore-file: the fixture world's own story, like packages/fixtures.
 */
import { localAt } from '@whombat/client';
import {
  type Approval,
  type Channel,
  type ChannelPerson,
  type ChannelThread,
  channelSlug,
  type Member,
  type MemberAccess,
  type MemberInvite,
  type MemberRole,
  type Message,
  type MessageCard,
  memberAccountEmail,
  seesChannel,
  type ThreadTitle,
} from '@whombat/core';
import { burrow, COMMUNITY_APPLIANCE, DIRECT_ADDRESSES, deployApproval, mara } from '@whombat/fixtures';
import { adminSessionOp, localLinkFor, memberSessionOp } from '@whombat/protocol/session';
import { ASSISTANT_NAME, WHOMBAT_ID } from './oneFixtures';

export type ChannelsFixtureKind = 'owner' | 'member' | 'admin';

/** `VITE_FIXTURE_CHANNELS`' world, null when unset or unknown. */
export function channelsFixtureOf(value: unknown): ChannelsFixtureKind | null {
  return value === 'owner' || value === 'member' || value === 'admin' ? value : null;
}

/** The world in force: the option, else `VITE_FIXTURE_CHANNELS`, else the visual suite's `whombat:fixture-channels`. */
export function channelsSeeded(option?: ChannelsFixtureKind | null): ChannelsFixtureKind | null {
  if (option !== undefined) return option;
  const env = channelsFixtureOf(import.meta.env.VITE_FIXTURE_CHANNELS);
  if (env) return env;
  try {
    return channelsFixtureOf(globalThis.localStorage?.getItem('whombat:fixture-channels'));
  } catch {
    return null;
  }
}

const API = '/api/v1';
const B = `${API}/burrows/${burrow.slug}`;
const TZ = 'Europe/Amsterdam';

/** Sam, a member who may ask (the member world's viewer). */
export const SAM = {
  id: 'prn_sam-rivera',
  accountId: 'acc_sam-rivera',
  name: 'Sam Rivera',
  shortName: 'Sam',
  initials: 'SR',
  tone: '#b8d4c9',
  access: 'ask' as MemberAccess,
};
/** Inès, an admin the assistant works for (the admin world's viewer). */
export const INES = {
  id: 'prn_ines-laurent',
  accountId: 'acc_ines-laurent',
  name: 'Inès Laurent',
  shortName: 'Inès',
  initials: 'IL',
  tone: '#e3c2d6',
  access: 'work' as MemberAccess,
};

export const GENERAL_ID = 'cnv_ch-general';
export const LAUNCH_ID = 'cnv_ch-launch';
/** Only for the people picked: Sam. Neo works there, and Sam named Mara. */
export const OPS_ID = 'cnv_ch-ops';
/** Only for the people picked, and nobody is: Mara and Inès see it as owner and admin. */
export const MONEY_ID = 'cnv_ch-money';
/** `# spring-sale`, archived: Settings → People's Archived, to bring back or delete for good. */
export const SALE_ID = 'cnv_ch-sale';
export const OPS_DISK_THREAD = 'msg_ch-ops-disk';
export const OPS_SLOW_THREAD = 'msg_ch-ops-slow';
export const SLOW_THREAD = 'msg_ch-slow';
export const SEARCH_THREAD = 'msg_ch-search';
export const LUNCH_THREAD = 'msg_ch-lunch';
export const LAUNCH_THREAD = 'msg_ch-launch-copy';
/** The restart that waits for Mara's yes in `# general`. */
export const SEARCH_APPROVAL = 905;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function refused(status: number, code: string, message: string, details?: { code: string }): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

function message(over: Partial<Message> & Pick<Message, 'id' | 'authorId' | 'createdAt' | 'conversationId'>) {
  return {
    editedAt: null,
    text: '',
    mentions: [],
    card: null,
    suggestions: [],
    more: null,
    attachments: [],
    reactions: [],
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    threadParticipantIds: [],
    clientId: null,
    ...over,
  } as Message;
}

/** A session-native op's answer as the fake gives it. */
export interface FakeAnswer {
  status: number;
  body: unknown;
}

export interface ChannelsFixtures {
  kind: ChannelsFixtureKind;
  /** The REST side: `channels.*`, the channels' conversations and messages, `GET /me` with the viewer's role. */
  handle(req: Request): Promise<Response | null>;
  /**
   * The session-native side: `members.*` (the owner's), `enroll.invite.*`, and in the member world `unknown_op` for
   * every op a member's session doesn't resolve. Null: not this world's op.
   */
  call(op: string, input: unknown): FakeAnswer | null;
}

export function createChannelsFixtures(
  kind: ChannelsFixtureKind,
  now: () => number = Date.now,
): ChannelsFixtures {
  const made = now();
  const at = (day: number, hhmm: string) => localAt(made, TZ, hhmm, day);
  const viewer = kind === 'member' ? SAM.id : kind === 'admin' ? INES.id : mara.id;
  const viewerRole: 'owner' | MemberRole = kind === 'owner' ? 'owner' : kind;
  const sees = (c: Channel) => seesChannel(c, { principalId: viewer, role: viewerRole });
  const bot = WHOMBAT_ID as Message['authorId'];
  let seq = 0;
  const newId = (prefix: string) => `${prefix}_ch-${++seq}`;

  let people: ChannelPerson[] = [
    {
      id: mara.id,
      kind: 'person',
      name: mara.name,
      shortName: 'Mara',
      initials: mara.initials,
      tone: mara.tone,
      avatarUrl: null,
      role: 'owner',
      access: null,
    } as ChannelPerson,
    ...[SAM, INES].map(
      (p) =>
        ({
          id: p.id,
          kind: 'person',
          name: p.name,
          shortName: p.shortName,
          initials: p.initials,
          tone: p.tone,
          avatarUrl: null,
          role: 'member',
          access: p.access,
          ...(p.id === INES.id ? { admin: true } : {}),
        }) as ChannelPerson,
    ),
    {
      id: WHOMBAT_ID,
      kind: 'agent',
      name: ASSISTANT_NAME,
      shortName: ASSISTANT_NAME,
      initials: ASSISTANT_NAME.slice(0, 2).toUpperCase(),
      tone: '#c9b48f',
      avatarUrl: null,
      role: null,
      access: null,
    } as ChannelPerson,
  ];

  let approval: Approval = {
    ...deployApproval(),
    id: 'apr_shop-search' as Approval['id'],
    number: SEARCH_APPROVAL,
    requesterId: WHOMBAT_ID as Approval['requesterId'],
    keyId: 'connections.write',
    action: {
      type: 'connection_call',
      params: {
        connectionId: 'con_servers',
        handle: 'servers',
        tool: 'server_command',
        toolHash: 'c'.repeat(64),
        scope: 'shared',
        server: { id: 'web-1', name: 'web-1' },
        words: 'restart the shop’s search on web-1',
      },
    },
    title: 'Restart the shop’s search on web-1',
    question: 'Restart the shop’s search on web-1?',
    target: 'servers · server_command',
    whatHappens: ['Search is away for about a minute'],
    explainer: 'Inès asked for it. Changes asked for in a channel wait for Mara.',
    summary: `${ASSISTANT_NAME} restarts the shop’s search on web-1. Search is away for about a minute.`,
    conditions: [
      {
        id: 'person',
        kind: 'person_approves',
        label: 'A person says yes',
        met: false,
        approverIds: [mara.id],
      },
    ],
    createdAt: at(0, '10:41'),
  } as Approval;

  let channels: Channel[] = [
    {
      id: GENERAL_ID,
      slug: 'general',
      name: 'general',
      topic: 'The shop, day to day',
      assistantListens: 'mentions',
      archived: false,
      createdAt: at(-30, '09:00'),
      lastMessageAt: at(0, '11:05'),
      unread: 2,
      mentions: 0,
      visibility: 'everyone',
      memberIds: [],
      working: false,
      notify: 'all',
    },
    {
      id: LAUNCH_ID,
      slug: 'launch',
      name: 'launch',
      topic: 'Spring launch: dates, copy and who does what',
      assistantListens: 'all',
      archived: false,
      createdAt: at(-12, '09:00'),
      lastMessageAt: at(-1, '16:20'),
      unread: 0,
      mentions: 0,
      visibility: 'everyone',
      memberIds: [],
      working: false,
      notify: 'all',
    },
    {
      id: OPS_ID,
      slug: 'ops',
      name: 'ops',
      topic: 'Servers, backups and the odd fire',
      assistantListens: 'mentions',
      archived: false,
      createdAt: at(-8, '09:00'),
      lastMessageAt: at(0, '09:58'),
      unread: 0,
      mentions: 0,
      visibility: 'picked',
      memberIds: [SAM.id],
      working: true,
      notify: 'all',
    },
    {
      id: MONEY_ID,
      slug: 'money',
      name: 'money',
      topic: 'Invoices, prices and the bank',
      assistantListens: 'mentions',
      archived: false,
      createdAt: at(-5, '09:00'),
      lastMessageAt: at(-2, '15:10'),
      unread: 0,
      mentions: 0,
      visibility: 'picked',
      memberIds: [],
      working: false,
      notify: 'all',
    },
    {
      id: SALE_ID,
      slug: 'spring-sale',
      name: 'spring-sale',
      topic: 'Last spring’s sale',
      assistantListens: 'mentions',
      archived: true,
      createdAt: at(-90, '09:00'),
      lastMessageAt: at(-60, '17:30'),
      unread: 0,
      mentions: 0,
      visibility: 'everyone',
      memberIds: [],
      working: false,
      notify: 'all',
    },
  ] as Channel[];

  let messages: Message[] = [
    message({
      id: SLOW_THREAD as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: SAM.id as Message['authorId'],
      createdAt: at(0, '09:12'),
      text: `@${ASSISTANT_NAME} why was the checkout so slow this morning?`,
      mentions: [WHOMBAT_ID] as Message['mentions'],
    }),
    message({
      id: 'msg_ch-slow-1' as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: bot,
      createdAt: at(0, '09:13'),
      threadRootId: SLOW_THREAD as Message['id'],
      text: 'It was the payment provider. Their checks took about 4 seconds between 08:10 and 08:40. It’s quick again now.',
    }),
    message({
      id: 'msg_ch-slow-2' as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: INES.id as Message['authorId'],
      createdAt: at(0, '09:20'),
      threadRootId: SLOW_THREAD as Message['id'],
      text: 'Thanks! I’ll tell the two customers who wrote in.',
    }),
    message({
      id: SEARCH_THREAD as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: INES.id as Message['authorId'],
      createdAt: at(0, '10:40'),
      text: `@${ASSISTANT_NAME} the shop’s search still shows last week’s prices. Can you restart it?`,
      mentions: [WHOMBAT_ID] as Message['mentions'],
    }),
    message({
      id: 'msg_ch-search-1' as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: bot,
      createdAt: at(0, '10:41'),
      threadRootId: SEARCH_THREAD as Message['id'],
      text: 'Yes, a restart picks up the new prices. It needs Mara’s yes first.',
      card: { kind: 'approval', approval } as MessageCard,
    }),
    message({
      id: LUNCH_THREAD as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: mara.id as Message['authorId'],
      createdAt: at(0, '11:00'),
      text: 'Team lunch on Friday at 12:30. Who’s in?',
    }),
    message({
      id: 'msg_ch-lunch-1' as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: SAM.id as Message['authorId'],
      createdAt: at(0, '11:03'),
      threadRootId: LUNCH_THREAD as Message['id'],
      text: 'In!',
    }),
    message({
      id: 'msg_ch-lunch-2' as Message['id'],
      conversationId: GENERAL_ID as Message['conversationId'],
      authorId: INES.id as Message['authorId'],
      createdAt: at(0, '11:05'),
      threadRootId: LUNCH_THREAD as Message['id'],
      text: 'Me too 🙌',
    }),
    message({
      id: OPS_DISK_THREAD as Message['id'],
      conversationId: OPS_ID as Message['conversationId'],
      authorId: SAM.id as Message['authorId'],
      createdAt: at(0, '09:58'),
      text: `@Mara the backup server is at 91% disk. Shall I ask ${ASSISTANT_NAME} to clean up old snapshots?`,
      mentions: [mara.id] as Message['mentions'],
    }),
    message({
      id: OPS_SLOW_THREAD as Message['id'],
      conversationId: OPS_ID as Message['conversationId'],
      authorId: bot,
      createdAt: at(0, '09:31'),
      text: 'Looking at the web server’s slow pages now. I’ll post what I find here.',
    }),
    message({
      id: 'msg_ch-money-1' as Message['id'],
      conversationId: MONEY_ID as Message['conversationId'],
      authorId: INES.id as Message['authorId'],
      createdAt: at(-2, '15:10'),
      text: 'The new supplier prices are in. I’ll update the shop on Monday.',
    }),
    message({
      id: LAUNCH_THREAD as Message['id'],
      conversationId: LAUNCH_ID as Message['conversationId'],
      authorId: INES.id as Message['authorId'],
      createdAt: at(-1, '16:02'),
      text: 'Can someone read the launch email before Thursday?',
    }),
    message({
      id: 'msg_ch-launch-copy-1' as Message['id'],
      conversationId: LAUNCH_ID as Message['conversationId'],
      authorId: bot,
      createdAt: at(-1, '16:03'),
      threadRootId: LAUNCH_THREAD as Message['id'],
      text: 'I read it. Two things: the date in the subject says Tuesday, and the discount code is missing in the last line.',
    }),
    message({
      id: 'msg_ch-launch-copy-2' as Message['id'],
      conversationId: LAUNCH_ID as Message['conversationId'],
      authorId: mara.id as Message['authorId'],
      createdAt: at(-1, '16:20'),
      threadRootId: LAUNCH_THREAD as Message['id'],
      text: 'Good catch. I’ll fix both.',
    }),
  ];
  /** Read markers: each thread's unread count for the viewer. */
  const unread = new Map<string, number>(
    kind === 'member'
      ? [
          [SEARCH_THREAD, 1],
          [LUNCH_THREAD, 2],
          [OPS_SLOW_THREAD, 1],
        ]
      : [
          [SLOW_THREAD, 2],
          [LUNCH_THREAD, 2],
          [OPS_DISK_THREAD, 1],
          [OPS_SLOW_THREAD, 1],
        ],
  );
  /** The threads where the assistant has a turn going: the channel's `working`. */
  const workingThreads = new Set<string>([OPS_SLOW_THREAD]);
  const settled = new Map<string, { at: string; how: 'person' | 'quiet' }>();
  /** Names given to channel threads (`channels.renameThread`); the world's keep their first lines until then. */
  const titles = new Map<string, ThreadTitle>();

  /** Who is a member and who an admin; the picked channels a member sees come from the channels themselves. */
  let members: Omit<Member, 'channelIds'>[] = [SAM, INES].map((p, i) => ({
    principalId: p.id as Member['principalId'],
    name: p.name,
    initials: p.initials,
    tone: p.tone,
    avatarUrl: null,
    access: p.access,
    joinedAt: at(-20 + i * 6, '10:00'),
    devices: i === 0 ? 2 : 1,
    lastSeenAt: i === 0 ? at(0, '11:03') : at(-1, '18:40'),
    role: p.id === INES.id ? 'admin' : 'member',
  }));
  const withChannels = (m: Omit<Member, 'channelIds'>): Member => ({
    ...m,
    channelIds:
      m.role === 'admin'
        ? []
        : channels
            .filter((c) => !c.archived && c.visibility === 'picked' && c.memberIds.includes(m.principalId))
            .map((c) => c.id as Member['channelIds'][number]),
  });
  let invites: (MemberInvite & { secret: string })[] = [
    {
      id: 'inv_pieter' as MemberInvite['id'],
      name: 'Pieter de Wit',
      access: 'talk',
      createdAt: at(-2, '14:00'),
      expiresAt: at(5, '14:00'),
      role: 'member',
      channelIds: [],
      secret: 'Inv7pieterQ7rT2vW9yB8nC6',
    },
  ];

  /* REST: channels, their conversations and messages --------------------------------------------------------- */

  const inChannel = (m: Message) => channels.some((c) => c.id === m.conversationId);
  const withCounts = (m: Message): Message => {
    if (m.threadRootId) return m;
    const replies = messages.filter((r) => r.threadRootId === m.id);
    const card =
      m.card?.kind === 'approval' ? ({ kind: 'approval', approval } as MessageCard) : (m.card ?? null);
    return {
      ...m,
      card,
      replyCount: replies.length,
      lastReplyAt: replies.at(-1)?.createdAt ?? null,
      threadParticipantIds: [...new Set(replies.map((r) => r.authorId))] as Message['threadParticipantIds'],
    };
  };
  const withCard = (m: Message): Message =>
    m.card?.kind === 'approval' ? { ...m, card: { kind: 'approval', approval } as MessageCard } : m;
  const tops = (conversationId: string) =>
    messages.filter((m) => m.conversationId === conversationId && !m.threadRootId).map(withCounts);
  const waits = (rootId: string) =>
    rootId === SEARCH_THREAD && approval.state === 'pending' && !settled.has(rootId);

  function threadOf(m: Message): ChannelThread {
    const replies = messages.filter((r) => r.threadRootId === m.id);
    const last = replies.at(-1);
    return {
      conversationId: m.conversationId,
      rootId: m.id,
      authorId: m.authorId,
      text: m.text.slice(0, 200),
      subject: null,
      createdAt: m.createdAt,
      replyCount: replies.length,
      lastAt: last?.createdAt ?? m.createdAt,
      working: workingThreads.has(m.id),
      settled: settled.get(m.id) ?? null,
      waiting: waits(m.id),
      ...(last
        ? { last: { authorId: last.authorId, text: last.text.slice(0, 200), at: last.createdAt } }
        : {}),
      ...(titles.has(m.id) ? { title: titles.get(m.id) } : {}),
    } as ChannelThread;
  }
  const roomUnread = (conversationId: string) =>
    tops(conversationId).filter((m) => (unread.get(m.id) ?? 0) > 0 && !settled.has(m.id)).length;
  /** Unread threads where a message names the viewer. */
  const roomMentions = (conversationId: string) =>
    tops(conversationId).filter(
      (m) =>
        (unread.get(m.id) ?? 0) > 0 &&
        !settled.has(m.id) &&
        [m, ...messages.filter((r) => r.threadRootId === m.id)].some((x) =>
          (x.mentions as readonly string[]).includes(viewer),
        ),
    ).length;
  const listed = (c: Channel): Channel => ({
    ...c,
    unread: roomUnread(c.id),
    mentions: roomMentions(c.id),
    working: tops(c.id).some((m) => workingThreads.has(m.id)),
    lastMessageAt:
      messages
        .filter((m) => m.conversationId === c.id)
        .map((m) => m.createdAt)
        .sort()
        .at(-1) ?? c.lastMessageAt,
  });

  function detail(c: Channel) {
    return {
      conversation: {
        id: c.id,
        burrowId: burrow.id,
        kind: 'channel',
        slug: c.slug,
        title: c.name,
        topic: c.topic,
        actions: [],
        prNumber: null,
        repoId: null,
        createdAt: c.createdAt,
        lastMessageAt: c.lastMessageAt,
      },
      summary: {
        id: c.id,
        kind: 'channel',
        slug: c.slug,
        title: c.name,
        link: { type: 'chat', id: c.id },
        unread: 0,
        mentions: 0,
        prNumber: null,
        lastMessageAt: c.lastMessageAt,
      },
      pr: null,
      lastReadMessageId: null,
      notify: 'mentions',
    };
  }

  async function body<T>(req: Request): Promise<T> {
    const text = await req.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url, 'http://fixtures.local');
    const path = url.pathname;
    if (path === `${API}/me` && req.method === 'GET') return null;
    if (!path.startsWith(`${B}/`)) return null;
    const rest = path.slice(B.length);
    const route = `${req.method} ${rest}`;

    if (route === 'GET /channels') {
      const archived = url.searchParams.get('archived') === 'true';
      return json({ channels: channels.filter((c) => c.archived === archived && sees(c)).map(listed) });
    }
    if (route === 'POST /channels') {
      if (kind === 'member') return refused(403, 'owner_only', 'Only the owner of this Whombat can do that.');
      const input = await body<{
        name: string;
        topic?: string;
        visibility?: Channel['visibility'];
        memberIds?: string[];
      }>(req);
      const name = input.name.trim();
      const visibility = input.visibility ?? 'everyone';
      const c: Channel = {
        id: newId('cnv') as Channel['id'],
        slug: channelSlug(name),
        name,
        topic: input.topic?.trim() ?? '',
        assistantListens: 'mentions',
        archived: false,
        createdAt: new Date(now()).toISOString(),
        lastMessageAt: null,
        unread: 0,
        mentions: 0,
        visibility,
        memberIds: visibility === 'picked' ? ((input.memberIds ?? []) as Channel['memberIds']) : [],
        working: false,
        notify: 'all',
      };
      channels = [...channels, c];
      return json({ channel: c }, 201);
    }
    if (route === 'GET /channels/people') return json({ people });

    const one = /^\/channels\/(cnv_[A-Za-z0-9_-]+)(\/threads|\/unread|\/notify)?$/.exec(rest);
    if (one) {
      const c = channels.find((x) => x.id === one[1] && sees(x));
      if (!c) return refused(404, 'not_found', 'That channel isn’t here.');
      if (req.method === 'PATCH' && !one[2]) {
        if (kind === 'member')
          return refused(403, 'owner_only', 'Only the owner of this Whombat can do that.');
        const input =
          await body<
            Partial<
              Pick<Channel, 'name' | 'topic' | 'assistantListens' | 'archived' | 'visibility' | 'memberIds'>
            >
          >(req);
        const next = { ...c, ...input, ...(input.name ? { slug: channelSlug(input.name) } : {}) };
        // A channel open to everyone has no list of its own.
        if (next.visibility === 'everyone') next.memberIds = [];
        channels = channels.map((x) => (x.id === c.id ? next : x));
        return json({ channel: listed(next) });
      }
      // Deleting for good: the owner's, only an archived channel, and not while something in it waits.
      if (req.method === 'DELETE' && !one[2]) {
        if (kind !== 'owner')
          return refused(403, 'owner_only', 'Only the owner of this Whombat can do that.');
        if (!c.archived)
          return refused(409, 'conflict', 'Archive this channel first.', { code: 'channel_not_archived' });
        if (tops(c.id).some((m) => waits(m.id)))
          return refused(409, 'conflict', 'Something in this channel waits.', { code: 'channel_busy' });
        const removed = messages.filter((m) => m.conversationId === c.id).length;
        messages = messages.filter((m) => m.conversationId !== c.id);
        channels = channels.filter((x) => x.id !== c.id);
        return json({ conversationId: c.id, removed });
      }
      // What the viewer hears about it: their own choice, null back to every message.
      if (req.method === 'PUT' && one[2] === '/notify') {
        const { notify } = await body<{ notify: Channel['notify'] | null }>(req);
        const next = { ...c, notify: notify ?? 'all' };
        channels = channels.map((x) => (x.id === c.id ? next : x));
        return json({ channel: listed(next) });
      }
      if (req.method === 'GET' && one[2] === '/threads') {
        const state = url.searchParams.get('state');
        const all = tops(c.id)
          .map(threadOf)
          .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
        const threads = all.filter((t) =>
          state === 'open' ? !t.settled : state === 'settled' ? !!t.settled : true,
        );
        return json({ threads, next: null, settledCount: all.filter((t) => t.settled).length });
      }
      if (req.method === 'GET' && one[2] === '/unread')
        return json({
          conversationId: c.id,
          threads: tops(c.id)
            .filter((m) => (unread.get(m.id) ?? 0) > 0 && !settled.has(m.id))
            .map((m) => ({ rootId: m.id, unread: unread.get(m.id) })),
        });
    }
    // A name for a channel's thread (or its first line again), and a new title, which still fits here.
    const titled =
      /^\/channels\/(cnv_[A-Za-z0-9_-]+)\/threads\/(msg_[A-Za-z0-9_-]+)\/title(\/refresh)?$/.exec(rest);
    if (titled && (titled[3] ? req.method === 'POST' : req.method === 'PUT')) {
      const root = messages.find(
        (m) => m.id === titled[2] && m.conversationId === titled[1] && !m.threadRootId,
      );
      if (!root) return refused(404, 'not_found', 'That thread isn’t here.');
      if (titled[3]) return json({ thread: threadOf(root), outcome: 'same' });
      const { title } = await body<{ title: string | null }>(req);
      if (title) titles.set(root.id, { text: title, by: 'person' });
      else titles.delete(root.id);
      return json({ thread: threadOf(root) });
    }
    const mark =
      /^\/channels\/(cnv_[A-Za-z0-9_-]+)\/threads\/(msg_[A-Za-z0-9_-]+)\/(read|unread|settled)$/.exec(rest);
    if (mark) {
      const [, conversationId = '', rootId = '', what] = mark;
      if (what === 'read' && req.method === 'POST') {
        unread.delete(rootId);
        return json({ conversationId, rootId, unread: 0, roomUnread: roomUnread(conversationId) });
      }
      if (what === 'unread' && req.method === 'POST') {
        unread.set(rootId, 1);
        return json({ conversationId, rootId, unread: 1, roomUnread: roomUnread(conversationId) });
      }
      if (what === 'settled' && req.method === 'PUT') {
        const { settled: on } = await body<{ settled: boolean }>(req);
        if (on && waits(rootId)) return refused(409, 'conflict', 'Something in this thread waits for Mara.');
        if (on) settled.set(rootId, { at: new Date(now()).toISOString(), how: 'person' });
        else settled.delete(rootId);
        const root = messages.find((m) => m.id === rootId);
        if (!root) return refused(404, 'not_found', 'That thread isn’t here.');
        return json({ thread: threadOf(root) });
      }
    }

    const conv = /^\/conversations\/(cnv_[A-Za-z0-9_-]+)(\/messages|\/read|\/notify)?$/.exec(rest);
    const c = conv ? channels.find((x) => x.id === conv[1] && sees(x)) : undefined;
    if (conv && c) {
      if (req.method === 'GET' && !conv[2]) return json(detail(c));
      if (req.method === 'GET' && conv[2] === '/messages')
        return json({ messages: tops(c.id), before: null, hasMore: false });
      if (req.method === 'POST' && conv[2] === '/messages') {
        const input = await body<{ text: string; clientId?: string; threadRootId?: string | null }>(req);
        const m = message({
          id: newId('msg') as Message['id'],
          conversationId: c.id as Message['conversationId'],
          authorId: viewer as Message['authorId'],
          createdAt: new Date(now()).toISOString(),
          text: input.text,
          clientId: input.clientId ?? null,
          threadRootId: (input.threadRootId ?? null) as Message['threadRootId'],
        });
        messages = [...messages, m];
        if (input.threadRootId) settled.delete(input.threadRootId);
        return json({ message: withCounts(m), dispatches: [] }, 201);
      }
      if (req.method === 'POST' && conv[2] === '/read') return json({ unread: 0, mentions: 0 });
      if (req.method === 'PUT' && conv[2] === '/notify') return json({ notify: 'mentions' });
    }

    const thread = /^\/messages\/(msg_[A-Za-z0-9_-]+)\/thread$/.exec(rest);
    if (thread && req.method === 'GET') {
      const root = messages.find((m) => m.id === thread[1] && !m.threadRootId && inChannel(m));
      if (!root) return null;
      const ch = channels.find((x) => x.id === root.conversationId);
      return json({
        root: withCounts(root),
        replies: messages.filter((m) => m.threadRootId === root.id).map(withCard),
        conversationId: root.conversationId,
        where: `# ${ch?.name ?? ''}`,
        topic: ch?.topic || null,
        more: null,
      });
    }
    const single = /^\/messages\/(msg_[A-Za-z0-9_-]+)$/.exec(rest);
    if (single && req.method === 'GET') {
      const m = messages.find((x) => x.id === single[1] && inChannel(x));
      return m ? json({ message: withCard(withCounts(m)) }) : null;
    }
    const decide = new RegExp(`^/approvals/${SEARCH_APPROVAL}(/decide)?$`).exec(rest);
    if (decide) {
      if (req.method === 'GET' && !decide[1]) return json({ approval, eventId: null });
      if (req.method === 'POST' && decide[1] && kind === 'owner') {
        const { decision } = await body<{ decision: 'approve' | 'decline' }>(req);
        approval = {
          ...approval,
          state: decision === 'approve' ? 'approved' : 'declined',
          decidedById: mara.id,
          decidedAt: new Date(now()).toISOString(),
        } as Approval;
        return json({ approval, eventId: null });
      }
    }
    return null;
  }

  /* Session-native: Settings → People and joining ---------------------------------------------------------------- */

  const ok = (body: unknown): FakeAnswer => ({ status: 200, body });
  const no = (status: number, code: string, message: string): FakeAnswer => ({
    status,
    body: { error: { code, message } },
  });
  const list = () => ({
    members: members.map(withChannels),
    invites: invites.filter((i) => Date.parse(i.expiresAt) > now()).map(({ secret: _, ...i }) => i),
    max: 20,
  });

  function call(op: string, raw: unknown): FakeAnswer | null {
    const input = (raw ?? {}) as Record<string, unknown>;
    // A member's session resolves only the members' ops, an admin's the admin's too; the enrollment channel's stay open
    // as on any session.
    const resolves = kind === 'admin' ? adminSessionOp(op) : kind === 'member' ? memberSessionOp(op) : true;
    if (!resolves && !op.startsWith('enroll.')) return no(404, 'unknown_op', `No operation ${op}.`);
    const ownerOnly = () => no(403, 'owner_only', 'Only the owner of this Whombat can do that.');
    switch (op) {
      case 'members.list':
        return ok(list());
      case 'members.invite': {
        if (members.length + invites.length >= 20)
          return no(409, 'members_full', 'This Whombat has 20 people already.');
        const role = (input.role as MemberRole | undefined) ?? 'member';
        const access = (input.access as MemberAccess) ?? 'ask';
        // An admin invites members only, who may talk or ask.
        if (kind === 'admin' && (role !== 'member' || access === 'work')) return ownerOnly();
        const secret = `Inv${Math.random().toString(36).slice(2, 12)}Q7rT2vW9yB8n`;
        const invite: MemberInvite = {
          id: newId('inv') as MemberInvite['id'],
          name: String(input.name).trim(),
          access,
          createdAt: new Date(now()).toISOString(),
          expiresAt: new Date(now() + 7 * 86_400_000).toISOString(),
          role,
          channelIds: role === 'admin' ? [] : ((input.channelIds ?? []) as MemberInvite['channelIds']),
        };
        invites = [...invites, { ...invite, secret }];
        const link = localLinkFor({
          kind: 'invite',
          appliance: COMMUNITY_APPLIANCE,
          secret,
          routes: DIRECT_ADDRESSES.routes,
        });
        return ok({ invite, link, secret });
      }
      case 'members.withdrawInvite':
        invites = invites.filter((i) => i.id !== input.inviteId);
        return ok({ ok: true });
      case 'members.setAccess': {
        const member = members.find((m) => m.principalId === input.principalId);
        if (!member) return no(404, 'not_found', 'That person isn’t on this Whombat.');
        const next = { ...member, access: input.access as MemberAccess };
        members = members.map((m) => (m.principalId === member.principalId ? next : m));
        return ok({ member: withChannels(next) });
      }
      case 'members.setRole': {
        if (kind !== 'owner') return ownerOnly();
        const member = members.find((m) => m.principalId === input.principalId);
        if (!member) return no(404, 'not_found', 'That person isn’t on this Whombat.');
        const next = { ...member, role: input.role as MemberRole };
        members = members.map((m) => (m.principalId === member.principalId ? next : m));
        people = people.map((p) =>
          p.id === member.principalId ? { ...p, admin: next.role === 'admin' ? true : undefined } : p,
        );
        return ok({ member: withChannels(next) });
      }
      case 'members.setChannels': {
        const member = members.find((m) => m.principalId === input.principalId);
        if (!member) return no(404, 'not_found', 'That person isn’t on this Whombat.');
        const picked = new Set((input.channelIds as string[] | undefined) ?? []);
        const id = member.principalId;
        // The channels hold who was picked, so a member's list and a channel's switches always agree.
        channels = channels.map((c) => {
          if (c.visibility !== 'picked') return c;
          const has = c.memberIds.includes(id);
          if (picked.has(c.id) === has) return c;
          return {
            ...c,
            memberIds: (picked.has(c.id)
              ? [...c.memberIds, id]
              : c.memberIds.filter((x) => x !== id)) as Channel['memberIds'],
          };
        });
        return ok({ member: withChannels(member) });
      }
      case 'members.remove': {
        if (kind !== 'owner') return ownerOnly();
        const member = members.find((m) => m.principalId === input.principalId);
        if (!member) return no(404, 'not_found', 'That person isn’t on this Whombat.');
        members = members.filter((m) => m.principalId !== member.principalId);
        return ok({ removed: true, devices: member.devices });
      }
      case 'enroll.invite.check': {
        const found = invites.find((i) => i.secret === input.secret);
        if (!found) return no(403, 'invite_used', 'This invitation was used already or withdrawn.');
        if (Date.parse(found.expiresAt) <= now())
          return no(410, 'invite_expired', 'This invitation is more than a week old.');
        return ok({
          whombatName: burrow.name,
          ownerName: mara.name,
          name: found.name,
          expiresAt: found.expiresAt,
        });
      }
      default:
        return null;
    }
  }

  return { kind, handle, call };
}

/** The member world's account and membership (Sam's, or Inès's as an admin), for `GET /me` (`me.get`). */
export function memberMe(preferences: unknown, kind: Exclude<ChannelsFixtureKind, 'owner'> = 'member') {
  const who = kind === 'admin' ? INES : SAM;
  return {
    account: {
      id: who.accountId,
      email: memberAccountEmail(who.accountId),
      name: who.name,
      title: '',
      createdAt: '2026-09-03T10:00:00.000Z',
    },
    memberships: [
      {
        burrowId: burrow.id,
        burrowSlug: burrow.slug,
        burrowName: burrow.name,
        principalId: who.id,
        role: 'member',
        access: who.access,
        ...(kind === 'admin' ? { admin: true } : {}),
      },
    ],
    preferences,
  };
}
