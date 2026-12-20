/** All Whombats' channels. Only a current channels.list can supply a row, even in Favourites. */
import type { Channel } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { AccountId, ConversationId } from '@whombat/core/ids';
import { clientTree } from '../i18n/catalog';
import { CHANNEL_GROUPS_WORDS } from '../i18n/messages/channelGroups';
import { channelsUnread, membersWords, sortChannels } from '../members';

/** The only data kept locally for this viewer on one Whombat. */
export interface ChannelPrefs {
  readonly collapsed: boolean;
  readonly favouriteIds: readonly string[];
}

/** Wait for the viewer's account on this Whombat before reading or writing preferences. */
export function channelPrefsKey(device: string, accountId: string | null | undefined): string | null {
  if (!device || !AccountId.safeParse(accountId).success) return null;
  return `whombat:channel-groups:${encodeURIComponent(device)}:${accountId}`;
}

function cleanPrefs(value: unknown): ChannelPrefs {
  const data = value && typeof value === 'object' ? value : {};
  const ids = 'favouriteIds' in data && Array.isArray(data.favouriteIds) ? data.favouriteIds : [];
  return {
    collapsed: 'collapsed' in data && data.collapsed === true,
    favouriteIds: [...new Set(ids.filter((id): id is string => ConversationId.safeParse(id).success))],
  };
}

export function parseChannelPrefs(raw?: string | null): ChannelPrefs {
  try {
    return cleanPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return cleanPrefs(null);
  }
}

export function serializeChannelPrefs(prefs: ChannelPrefs): string {
  return JSON.stringify(cleanPrefs(prefs));
}

export function toggleChannelGroup({ collapsed, favouriteIds }: ChannelPrefs): ChannelPrefs {
  return { collapsed: !collapsed, favouriteIds };
}

export function toggleChannelFavourite(prefs: ChannelPrefs, channelId: string): ChannelPrefs {
  const { collapsed, favouriteIds } = prefs;
  return {
    collapsed,
    favouriteIds: favouriteIds.includes(channelId)
      ? favouriteIds.filter((id) => id !== channelId)
      : [...favouriteIds, channelId],
  };
}

export interface BoxChannelRead {
  device: string;
  /** This viewer's channels from this Whombat, absent while unavailable. */
  channels: readonly Channel[] | null | undefined;
  prefs?: ChannelPrefs;
}

export interface GroupedChannel {
  key: string;
  device: string;
  channel: Channel;
  favourite: boolean;
}

export interface ChannelGroup {
  device: string;
  collapsed: boolean;
  /** All the group's channels. Hide these rows while collapsed, keeping the heading and unread count. */
  rows: GroupedChannel[];
  unread: number;
}

export interface ChannelGroups {
  /** Shortcuts to the same rows, including those in collapsed groups. */
  favourites: GroupedChannel[];
  groups: ChannelGroup[];
  /** Unread threads across channels only, each channel counted once. */
  unread: number;
}

/** Keep the person's Whombat order and each Whombat's usual channel order in both lists. */
export function channelGroups(boxes: readonly BoxChannelRead[]): ChannelGroups {
  const groups: ChannelGroup[] = [];
  const favourites: GroupedChannel[] = [];
  const seen = new Set<string>();
  for (const { device, channels, prefs } of boxes) {
    if (!channels || seen.has(device)) continue;
    seen.add(device);
    const live = new Map(channels.map((channel) => [channel.id, channel]));
    const listed = sortChannels([...live.values()].filter((channel) => !channel.archived));
    if (!listed.length) continue;
    const pinned = new Set(prefs?.favouriteIds);
    const rows = listed.map((channel) => ({
      key: `${device}:${channel.id}`,
      device,
      channel,
      favourite: pinned.has(channel.id),
    }));
    favourites.push(...rows.filter((row) => row.favourite));
    groups.push({ device, collapsed: prefs?.collapsed ?? false, rows, unread: channelsUnread(listed) });
  }
  return { favourites, groups, unread: groups.reduce((sum, group) => sum + group.unread, 0) };
}

/** Use the channel's bare name. In All Whombats, actions and replies always name the destination too. */
export function channelGroupWords(locale?: string | null) {
  const w = clientTree(locale, CHANNEL_GROUPS_WORDS);
  return {
    channels: membersWords(locale).channels,
    favourites: w.favourites,
    addFavourite: w.addFavourite,
    removeFavourite: w.removeFavourite,
    groupLabel: (whombat: string, collapsed: boolean) =>
      interpolate(collapsed ? w.expand : w.collapse, { whombat }),
    channelOn: (channel: string, whombat: string) => interpolate(w.channelOn, { channel, whombat }),
    favouriteLabel: (channel: string, whombat: string, favourite: boolean) =>
      interpolate(favourite ? w.removeLabel : w.addLabel, { channel, whombat }),
    messageIn: (channel: string, whombat: string) => interpolate(w.messageIn, { channel, whombat }),
    replyIn: (channel: string, whombat: string) => interpolate(w.replyIn, { channel, whombat }),
  };
}
