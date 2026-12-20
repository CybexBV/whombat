/** All Whombats' channels. Only live reads supply rows, even in Favourites. */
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
  readonly privateFavourite?: boolean;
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
    ...('privateFavourite' in data && data.privateFavourite === true && { privateFavourite: true }),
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

export function toggleChannelGroup(prefs: ChannelPrefs): ChannelPrefs {
  return { ...prefs, collapsed: !prefs.collapsed };
}

export function togglePrivateFavourite({ privateFavourite, ...prefs }: ChannelPrefs): ChannelPrefs {
  return privateFavourite ? prefs : { ...prefs, privateFavourite: true };
}

export function toggleChannelFavourite(prefs: ChannelPrefs, channelId: string): ChannelPrefs {
  const { favouriteIds } = prefs;
  return {
    ...prefs,
    favouriteIds: favouriteIds.includes(channelId)
      ? favouriteIds.filter((id) => id !== channelId)
      : [...favouriteIds, channelId],
  };
}

export interface BoxChannelRead {
  device: string;
  /** This viewer's channels from this Whombat, absent while unavailable. */
  channels: readonly Channel[] | null | undefined;
  /** Supply only for a live owner. Zero shows Private with no unread threads. */
  privateUnread?: number;
  /** Keep this Whombat's heading even when neither read supplies a row. */
  keepEmpty?: boolean;
  prefs?: ChannelPrefs;
}

export interface GroupedChannel {
  key: string;
  device: string;
  channel: Channel;
  favourite: boolean;
}

export interface GroupedPrivate {
  key: string;
  device: string;
  unread: number;
  favourite: boolean;
}

export interface ChannelGroup {
  device: string;
  collapsed: boolean;
  /** The owner's Private comes before the shared channels. */
  privateRow?: GroupedPrivate;
  rows: GroupedChannel[];
  /** Private and shared threads together for the folded heading. */
  unread: number;
}

export interface ChannelGroups {
  /** Shared channel shortcuts, including those in collapsed groups. */
  favourites: GroupedChannel[];
  groups: ChannelGroup[];
  /** Shared channels only. The Chat badge counts private threads separately. */
  unread: number;
}

/** Shortcuts in Whombat order, Private first within each group, even when folded. */
export function channelFavourites(groups: readonly ChannelGroup[]): (GroupedPrivate | GroupedChannel)[] {
  const shortcuts: (GroupedPrivate | GroupedChannel)[] = [];
  for (const { privateRow, rows } of groups) {
    if (privateRow?.favourite) shortcuts.push(privateRow);
    for (const row of rows) if (row.favourite) shortcuts.push(row);
  }
  return shortcuts;
}

/** Keep the person's Whombat order and each Whombat's usual channel order in both lists. */
export function channelGroups(boxes: readonly BoxChannelRead[]): ChannelGroups {
  const groups: ChannelGroup[] = [];
  const favourites: GroupedChannel[] = [];
  const seen = new Set<string>();
  let unread = 0;
  for (const { device, channels, prefs, privateUnread, keepEmpty } of boxes) {
    if (seen.has(device) || (!channels && privateUnread === undefined && !keepEmpty)) continue;
    // An empty live list is authoritative too. A duplicate must not bring back a removed channel.
    seen.add(device);
    const live = new Map(channels?.map((channel) => [channel.id, channel]));
    const listed = sortChannels([...live.values()].filter((channel) => !channel.archived));
    const privateRow =
      typeof privateUnread === 'number'
        ? {
            key: `${device}:private`,
            device,
            unread: privateUnread,
            favourite: prefs?.privateFavourite === true,
          }
        : undefined;
    if (!listed.length && !privateRow && !keepEmpty) continue;
    const pinned = new Set(prefs?.favouriteIds);
    const rows = listed.map((channel) => ({
      key: `${device}:${channel.id}`,
      device,
      channel,
      favourite: pinned.has(channel.id),
    }));
    favourites.push(...rows.filter((row) => row.favourite));
    const sharedUnread = channelsUnread(listed);
    unread += sharedUnread;
    groups.push({
      device,
      collapsed: prefs?.collapsed ?? false,
      privateRow,
      rows,
      unread: sharedUnread + (privateRow?.unread ?? 0),
    });
  }
  return { favourites, groups, unread };
}

/** Use the channel's bare name. In All Whombats, actions and replies always name the destination too. */
export function channelGroupWords(locale?: string | null) {
  const w = clientTree(locale, CHANNEL_GROUPS_WORDS);
  const members = membersWords(locale);
  return {
    channels: members.channels,
    private: members.private,
    allPrivateChats: w.allPrivateChats,
    favourites: w.favourites,
    addFavourite: w.addFavourite,
    removeFavourite: w.removeFavourite,
    groupLabel: (whombat: string, collapsed: boolean) =>
      interpolate(collapsed ? w.expand : w.collapse, { whombat }),
    channelOn: (channel: string, whombat: string) => interpolate(w.channelOn, { channel, whombat }),
    privateOn: (whombat: string) => interpolate(w.privateOn, { whombat }),
    privateFavouriteLabel: (whombat: string, favourite: boolean) =>
      interpolate(favourite ? w.removePrivateLabel : w.addPrivateLabel, { whombat }),
    favouriteLabel: (channel: string, whombat: string, favourite: boolean) =>
      interpolate(favourite ? w.removeLabel : w.addLabel, { channel, whombat }),
    messageIn: (channel: string, whombat: string) => interpolate(w.messageIn, { channel, whombat }),
    replyIn: (channel: string, whombat: string) => interpolate(w.replyIn, { channel, whombat }),
  };
}
