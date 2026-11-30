/**
 * The rooms under Chat in the sidebar (docs/app/decisions/members-channels.md; Whombat members-channels.md): pure, so
 * its rules are unit-tested.
 *
 * - Chat keeps its row; under it, one step in, the rooms: for the owner “Private” first (their own Chat, with a lock),
 *   then each `# name` the viewer sees by name, then New channel for the owner and admins.
 * - Each room shows its signs: the count of threads with something new, `@n` in its place when someone named the
 *   viewer, a dot while the assistant works there, and for the owner and admins a small lock on a channel only the
 *   people picked see. A room with something new is bold; the open room is selected and shows no count.
 * - Chat's own row shows the sum of its rooms' counts (the open one left out).
 * - Without a channel the owner's Chat stays as it was (no rooms); an admin still gets New channel under it.
 * - Null while the Whombat hasn't answered or doesn't know channels (an older box): no rooms at all.
 */
import { channelLabel, membersWords, sortChannels } from '@whombat/client';
import type { Channel } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import type { ShellLocation } from './location';

/** Who looks: the owner, an admin (every channel, New channel) or a member (the channels they were given). */
export type ChannelsViewer = 'owner' | 'admin' | 'member';

export interface ChannelsSidebarRow {
  /** The channel's conversation, or `private` for the owner's Chat. */
  id: string;
  label: string;
  href: string;
  selected: boolean;
  /** Threads with something new; null at none, on the open room and where `mentions` shows instead. */
  unread: number | null;
  /** How often someone named the viewer there (`@n`, in the count's place); null at none and on the open room. */
  mentions: number | null;
  /** The assistant has a turn going there: a small pulsing dot. */
  working: boolean;
  /** Only the people picked see it: a small lock, for the owner and admins (who pick them). */
  picked: boolean;
  /** Something new there: the name in bold. */
  fresh: boolean;
  /** “Private” (the lock) or a channel (the `#`). */
  kind: 'private' | 'channel';
  /** “# ops, mentioned you once, Neo is working”: every sign said once, in the name. */
  ariaLabel: string;
}

export interface ChannelsSidebarSection {
  rows: ChannelsSidebarRow[];
  /** New channel's words; null for a member. */
  create: string | null;
  /** Chat's own count: the rooms' counts added up, the open room left out; null at none. */
  total: number | null;
  /** Whether the rooms hang under Chat: with a channel, or for an admin who may make the first. */
  nested: boolean;
}

export interface ChannelsSidebarInput {
  channels: readonly Channel[] | undefined;
  location: ShellLocation;
  viewer: ChannelsViewer;
  /** Chat's own unread count, for Private's (the owner's). */
  privateUnread?: number;
  /** Whether the assistant works in the owner's Chat now; unknown: no dot. */
  privateWorking?: boolean;
  locale?: string | null;
  /** The assistant's name, for “Neo is working”. */
  assistant: string;
  /** “{n} unread” for a row's name. */
  unreadWords: (n: number) => string;
  /** “New channel”, the owner's and admins' last row. */
  newChannel: string;
}

export function channelsSidebar(input: ChannelsSidebarInput): ChannelsSidebarSection | null {
  const { channels, location, viewer, locale } = input;
  if (!channels) return null;
  const w = membersWords(locale);
  const open = location.kind === 'channel' ? location.id : null;
  // Owners and admins pick who sees a channel, so they are the ones the lock tells something.
  const picks = viewer !== 'member';
  const rows: ChannelsSidebarRow[] = [];
  const listed = sortChannels(channels).filter((c) => !c.archived);
  const spoken = (label: string, unread: number | null, mentions: number | null, working: boolean) =>
    [
      label,
      mentions ? w.mentioned(mentions, { count: mentions }) : unread ? input.unreadWords(unread) : null,
      working ? interpolate(w.working, { assistant: input.assistant }) : null,
    ]
      .filter(Boolean)
      .join(', ');
  if (viewer === 'owner' && listed.length > 0) {
    const selected = location.kind === 'room' && location.room === 'chat';
    const unread = !selected && input.privateUnread ? input.privateUnread : null;
    const working = input.privateWorking === true;
    rows.push({
      id: 'private',
      label: w.private,
      href: '/chat',
      selected,
      unread,
      mentions: null,
      working,
      picked: false,
      fresh: unread !== null,
      kind: 'private',
      ariaLabel: spoken(w.private, unread, null, working),
    });
  }
  for (const c of listed) {
    const selected = c.id === open;
    const mentions = !selected && c.mentions > 0 ? c.mentions : null;
    const unread = !selected && !mentions && c.unread > 0 ? c.unread : null;
    const working = c.working === true;
    const picked = picks && c.visibility === 'picked';
    rows.push({
      id: c.id,
      label: c.name,
      href: `/channels/${c.id}`,
      selected,
      unread,
      mentions,
      working,
      picked,
      fresh: !selected && (c.unread > 0 || c.mentions > 0),
      kind: 'channel',
      ariaLabel: [
        spoken(channelLabel(c.name, locale), unread, mentions, working),
        picked ? w.onlyPicked : null,
      ]
        .filter(Boolean)
        .join(', '),
    });
  }
  const create = viewer === 'member' ? null : input.newChannel;
  // Chat's count adds up what its rooms show; a room with a mention counts its threads too.
  const privateCount = rows.some((r) => r.kind === 'private' && !r.selected) ? (input.privateUnread ?? 0) : 0;
  const total =
    privateCount + listed.reduce((n, c) => n + (c.id === open ? 0 : Math.max(c.unread, 0)), 0) || null;
  const nested = listed.length > 0 || viewer === 'admin';
  return { rows, create, total, nested };
}
