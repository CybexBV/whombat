/**
 * The demo world's channels (Whombat members-channels.md; app members-channels.md): Mara's Whombat shares `# general`
 * with everyone, `# shop` (where the assistant is at work) with Sam, whom she invited (Ask), and `# ops` only with
 * Noor, her admin, and herself; `# old-shop` is archived. The Chat tab shows its rooms with them; making, renaming,
 * archiving, bringing back, deleting an archived one, choosing who sees one and what Mara hears about it works in memory. Their threads start empty: what is said in a channel is the live
 * world's.
 */
import type { Channel, ChannelPerson } from '@whombat/core';
import { AGENT, mara } from '@whombat/fixtures';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const CREATED = '2026-09-20T09:00:00.000Z';

function channel(slug: string, name: string, topic: string, extra: Partial<Channel> = {}): Channel {
  return {
    id: `cnv_ch_${slug}`,
    slug,
    name,
    topic,
    assistantListens: 'mentions',
    archived: false,
    createdAt: CREATED,
    lastMessageAt: null,
    unread: 0,
    mentions: 0,
    visibility: 'everyone',
    memberIds: [],
    working: false,
    notify: 'all',
    ...extra,
  };
}

export const FIXTURE_CHANNEL_PEOPLE: ChannelPerson[] = [
  {
    id: mara.id,
    kind: 'person',
    name: mara.name,
    shortName: mara.shortName ?? 'Mara',
    initials: mara.initials,
    tone: mara.tone,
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
    tone: '#a9c3d9',
    avatarUrl: null,
    role: 'member',
    access: 'ask',
  },
  {
    id: 'prn_noor',
    kind: 'person',
    name: 'Noor Haddad',
    shortName: 'Noor',
    initials: 'NH',
    tone: '#c9b48f',
    avatarUrl: null,
    role: 'member',
    access: 'ask',
    admin: true,
  },
  {
    id: AGENT.id,
    kind: 'agent',
    name: AGENT.name,
    shortName: AGENT.name,
    initials: AGENT.name.slice(0, 1),
    tone: '#c3cad9',
    avatarUrl: null,
    role: null,
    access: null,
  },
];

export interface ChannelFixtures {
  handle(
    id: string | undefined,
    params: Record<string, string>,
    init?: RequestInit,
    url?: string,
  ): Response | null;
}

export function createChannelFixtures(now: () => Date): ChannelFixtures {
  let list: Channel[] = [
    channel('general', 'general', 'Anything for everyone here', { unread: 1 }),
    channel('shop', 'shop', 'Orders, stock and the webshop', {
      visibility: 'picked',
      memberIds: ['prn_sam'],
      working: true,
    }),
    channel('ops', 'ops', 'Servers, backups and the odd fire', { visibility: 'picked' }),
    channel('old-shop', 'old-shop', 'The webshop before the move', { archived: true }),
  ];
  const find = (id: string | undefined) => list.find((c) => c.id === id);
  const missing = () => json({ error: { code: 'not_found', message: 'No such channel' } }, 404);
  return {
    handle(id, params, init, url) {
      if (!id?.startsWith('channels.')) return null;
      const body = () => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      switch (id) {
        case 'channels.list': {
          const archived = new URL(url ?? 'http://x/').searchParams.get('archived') === 'true';
          return json({ channels: list.filter((c) => c.archived === archived) });
        }
        case 'channels.people':
          return json({ people: FIXTURE_CHANNEL_PEOPLE });
        case 'channels.create': {
          const b = body() as Pick<Channel, 'name'> &
            Partial<Pick<Channel, 'topic' | 'visibility' | 'memberIds'>>;
          const slug =
            b.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '') || 'channel';
          const made = channel(`${slug}_${list.length}`, b.name, b.topic ?? '', {
            createdAt: now().toISOString(),
            visibility: b.visibility ?? 'everyone',
            memberIds: b.visibility === 'picked' ? (b.memberIds ?? []) : [],
          });
          list = [...list, made];
          return json({ channel: made }, 201);
        }
        case 'channels.update': {
          const found = find(params.conversationId);
          if (!found) return missing();
          const next = { ...found, ...(body() as Partial<Channel>) };
          list = list.map((c) => (c.id === found.id ? next : c));
          return json({ channel: next });
        }
        case 'channels.delete': {
          const found = find(params.conversationId);
          if (!found) return missing();
          if (!found.archived)
            return json(
              {
                error: {
                  code: 'conflict',
                  message: 'Archive the channel first',
                  details: { code: 'channel_not_archived' },
                },
              },
              409,
            );
          list = list.filter((c) => c.id !== found.id);
          return json({ conversationId: found.id, removed: 0 });
        }
        case 'channels.setNotify': {
          const found = find(params.conversationId);
          if (!found) return missing();
          const { notify } = body() as { notify: Channel['notify'] | null };
          const next = { ...found, notify: notify ?? 'all' };
          list = list.map((c) => (c.id === found.id ? next : c));
          return json({ channel: next });
        }
        case 'channels.threads':
          return find(params.conversationId) ? json({ threads: [], next: null }) : missing();
        case 'channels.unread':
          return json({ conversationId: params.conversationId ?? null, threads: [] });
        case 'channels.readThread':
        case 'channels.markUnread':
          return json({
            conversationId: params.conversationId,
            rootId: params.rootId,
            unread: 0,
            roomUnread: 0,
          });
        case 'channels.renameThread':
        case 'channels.retitleThread':
          // A channel's threads start empty here (`channels.threads`): there is no thread to name.
          return find(params.conversationId)
            ? json({ error: { code: 'not_found', message: 'No such thread in this channel' } }, 404)
            : missing();
        default:
          return missing();
      }
    },
  };
}
