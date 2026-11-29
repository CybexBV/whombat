/**
 * The sidebar's CHANNELS (docs/app/decisions/members-channels.md; Whombat members-channels.md MC-12, MC-32): pure, so
 * its rules are unit-tested.
 *
 * - The owner: “Private” first (their own Chat, with a lock) once there is a channel, then each `# name` by name with
 *   its unread count, then New channel. Without a channel only the heading and New channel show.
 * - A member: the channels only (no Private, no New channel).
 * - The open room is the selected row (Private on `/chat`); the open channel shows no count.
 * - Null while the Whombat hasn't answered or doesn't know channels (an older box): no section at all.
 */
import { channelLabel, membersWords, sortChannels } from '@whombat/client';
import type { Channel } from '@whombat/core';
import type { ShellLocation } from './location';

export interface ChannelsSidebarRow {
  /** The channel's conversation, or `private` for the owner's Chat. */
  id: string;
  label: string;
  href: string;
  selected: boolean;
  /** Threads with something new; null at none (and on the open one). */
  unread: number | null;
  /** “Private” (the lock) or a channel (the `#`). */
  kind: 'private' | 'channel';
  /** “# general, 2 unread”: the count said once, in the name. */
  ariaLabel: string;
}

export interface ChannelsSidebarSection {
  heading: string;
  rows: ChannelsSidebarRow[];
  /** New channel's words; null for a member. */
  create: string | null;
}

export function channelsSidebar(input: {
  channels: readonly Channel[] | undefined;
  location: ShellLocation;
  owner: boolean;
  /** Chat's own unread count, for Private's (the owner's). */
  privateUnread?: number;
  locale?: string | null;
  /** “{n} unread” for a row's name. */
  unreadWords: (n: number) => string;
  /** “New channel”, the owner's last row. */
  newChannel: string;
}): ChannelsSidebarSection | null {
  const { channels, location, owner, locale } = input;
  if (!channels) return null;
  const w = membersWords(locale);
  const open = location.kind === 'channel' ? location.id : null;
  const rows: ChannelsSidebarRow[] = [];
  const listed = sortChannels(channels).filter((c) => !c.archived);
  const spoken = (label: string, n: number | null) => (n ? `${label}, ${input.unreadWords(n)}` : label);
  if (owner && listed.length > 0) {
    const selected = location.kind === 'room' && location.room === 'chat';
    const unread = !selected && input.privateUnread ? input.privateUnread : null;
    rows.push({
      id: 'private',
      label: w.private,
      href: '/chat',
      selected,
      unread,
      kind: 'private',
      ariaLabel: spoken(w.private, unread),
    });
  }
  for (const c of listed) {
    const selected = c.id === open;
    const unread = !selected && c.unread > 0 ? c.unread : null;
    const label = channelLabel(c.name, locale);
    rows.push({
      id: c.id,
      label: c.name,
      href: `/channels/${c.id}`,
      selected,
      unread,
      kind: 'channel',
      ariaLabel: spoken(label, unread),
    });
  }
  return { heading: w.channels, rows, create: owner ? input.newChannel : null };
}
