import { membersWords, myRoleIn } from '@whombat/client';
import { useChannels, useMe } from '@whombat/client/react';
import {
  type ChannelGroup,
  type ChannelPrefs,
  channelGroups,
  channelGroupWords,
  channelPrefsKey,
  type GroupedChannel,
  parseChannelPrefs,
  serializeChannelPrefs,
  shortCount,
  toggleChannelFavourite,
  toggleChannelGroup,
} from '@whombat/client/unified';
import type { Channel } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { ChevronDown, ChevronRight, Lock, Star } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import sidebar from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { AppLink } from '../files/AppLink';
import styles from './AllChannels.module.css';
import { allChatHref, type ReadyBox } from './allContext';
import { WhombatMark, WhombatTag } from './WhombatMark';

interface Rooms {
  services: ReadyBox['services'];
  owner: boolean;
  manage: boolean;
  key: string | null;
  prefs: ChannelPrefs;
  channels: readonly Channel[] | undefined;
  failed: boolean;
  retry(): void;
}

function savedChoices(key: string | null) {
  try {
    return parseChannelPrefs(key ? localStorage.getItem(key) : null);
  } catch {
    return parseChannelPrefs();
  }
}

/** One read per session for both the sidebar and the route. An id in local storage never opens a channel. */
export function BoxRooms({
  box,
  onRead,
}: {
  box: ReadyBox;
  onRead: (device: string, rooms: Rooms | null) => void;
}) {
  const me = useMe({});
  const list = useChannels(box.burrow);
  const { device, burrow, services } = box;
  const { refetch: readMe } = me;
  const { refetch: readChannels } = list;
  const session = useSyncExternalStore(
    useCallback((changed) => services.session.onState(changed), [services]),
    () => services.session.state(),
  );
  const member = me.data?.memberships.some((m) => m.burrowSlug === burrow || m.burrowId === burrow);
  const viewer = session.status === 'open' && member && !me.error ? me.data : undefined;
  // The session knows the signed-in person even when an older /me names the owner.
  const account = session.status === 'open' ? session.info.account?.id : null;
  const key = channelPrefsKey(device, viewer && (account ?? viewer.account.id));
  const prefs = useMemo(() => savedChoices(key), [key]);
  const channels = viewer && !list.error ? list.data?.channels : undefined;
  const failed = !!list.error || !!me.error || (!!me.data && !viewer);
  useLayoutEffect(() => {
    const role = myRoleIn(viewer, burrow);
    const owner = !!viewer && role.role === 'owner';
    onRead(device, {
      services,
      owner,
      manage: owner || role.admin,
      key,
      prefs,
      channels,
      failed,
      retry: () => {
        if (!viewer) void readMe();
        void readChannels();
      },
    });
    return () => onRead(device, null);
  }, [device, burrow, services, viewer, key, prefs, channels, failed, readMe, readChannels, onRead]);
  return null;
}

export function useAllChannels(ready: readonly ReadyBox[]) {
  const [rooms, setRooms] = useState(new Map<string, Rooms>());
  const [choices, setChoices] = useState(new Map<string, ChannelPrefs>());
  const onRead = useCallback((device: string, read: Rooms | null) => {
    setRooms((previous) => {
      const next = new Map(previous);
      if (read) next.set(device, read);
      else next.delete(device);
      return next;
    });
  }, []);
  const sources = useMemo(() => {
    const available = new Map<string, Rooms & { box: ReadyBox }>();
    for (const box of ready) {
      const read = rooms.get(box.device);
      if (box.status !== 'open' || !read || read.services !== box.services) continue;
      const prefs = (read.key && choices.get(read.key)) || read.prefs;
      available.set(box.device, { ...read, box, prefs });
    }
    return available;
  }, [ready, rooms, choices]);
  const groups = useMemo(
    () =>
      channelGroups(
        Array.from(sources, ([device, read]) => ({ device, channels: read.channels, prefs: read.prefs })),
      ),
    [sources],
  );
  const toggle = (device: string, id?: string) => {
    const read = sources.get(device);
    if (!read?.key) return;
    const prefs = id ? toggleChannelFavourite(read.prefs, id) : toggleChannelGroup(read.prefs);
    const key = read.key;
    setChoices((current) => new Map(current).set(key, prefs));
    try {
      localStorage.setItem(key, serializeChannelPrefs(prefs));
    } catch {
      // A browser that refuses storage still keeps the choices while All Whombats is open.
    }
  };
  return { sources, ...groups, toggle, onRead };
}

type ChannelList = ReturnType<typeof useAllChannels>;
interface SidebarProps {
  rooms: ChannelList;
  active: GroupedChannel | null;
}

export function AllChannels({ rooms, active }: SidebarProps) {
  const { tag } = useWebI18n();
  const w = channelGroupWords(tag);
  const { favourites, groups } = rooms;
  return (
    <>
      {favourites.length > 0 && (
        <section aria-label={w.favourites} data-favourites="">
          <h2 className={cx(sidebar.labelText, styles.favourites)}>{w.favourites}</h2>
          {favourites.map((row) => (
            <ChannelRow key={row.key} row={row} rooms={rooms} active={active} shortcut />
          ))}
        </section>
      )}
      {groups.map((group) => (
        <Group key={group.device} group={group} rooms={rooms} active={active} />
      ))}
    </>
  );
}

function Group({ group, rooms, active }: SidebarProps & { group: ChannelGroup }) {
  const { t, tag } = useWebI18n();
  const id = useId();
  const w = channelGroupWords(tag);
  const { device, collapsed, unread } = group;
  const source = rooms.sources.get(device);
  if (!source) return null;
  const label = w.groupLabel(source.box.name, collapsed);
  const count = collapsed && unread > 0;
  return (
    <section data-channel-group={device} aria-label={source.box.name}>
      <button
        type="button"
        className={cx(sidebar.channelRow, styles.heading)}
        aria-expanded={!collapsed}
        aria-controls={id}
        disabled={!source.key}
        title={label}
        aria-label={count ? `${label}, ${unread} ${t('sidebar.unread')}` : label}
        onClick={() => rooms.toggle(device)}
      >
        <WhombatMark device={device} name={source.box.name} accent={source.box.accent} small />
        <span className={cx(sidebar.channelName, styles.boxName)}>{source.box.name}</span>
        {count && <span className={sidebar.unread}>{shortCount(unread)}</span>}
        <Icon icon={collapsed ? ChevronRight : ChevronDown} size={14} className={sidebar.brandChevron} />
      </button>
      <div id={id} hidden={collapsed}>
        {!collapsed &&
          group.rows.map((row) => <ChannelRow key={row.key} row={row} rooms={rooms} active={active} />)}
      </div>
    </section>
  );
}

function ChannelRow({
  row,
  rooms,
  active,
  shortcut,
}: SidebarProps & { row: GroupedChannel; shortcut?: boolean }) {
  const { t, tag } = useWebI18n();
  const w = channelGroupWords(tag);
  const members = membersWords(tag);
  const { device, channel, favourite } = row;
  const source = rooms.sources.get(device);
  if (!source) return null;
  const { box, manage } = source;
  const selected = row.key === active?.key;
  const label = w.channelOn(channel.name, box.name);
  const picked = manage && channel.visibility === 'picked';
  const mentions = !selected && channel.mentions > 0;
  const unread = !selected && channel.unread > 0;
  const spoken = [
    label,
    mentions
      ? members.mentioned(channel.mentions, { count: channel.mentions })
      : unread
        ? `${channel.unread} ${t('sidebar.unread')}`
        : null,
    picked ? members.onlyPicked : null,
    channel.working ? interpolate(members.working, { assistant: box.assistant }) : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className={cx(styles.row, selected && styles.selected)}>
      <AppLink
        href={allChatHref(device, channel.id)}
        className={cx(
          sidebar.channelRow,
          styles.link,
          shortcut && styles.shortcut,
          (unread || mentions) && sidebar.channelNew,
        )}
        data-channel={channel.id}
        data-box={device}
        title={label}
        aria-label={spoken}
        aria-current={selected ? 'page' : undefined}
      >
        <span className={styles.line}>
          <span className={sidebar.channelGlyph} aria-hidden="true">
            #
          </span>
          <span className={sidebar.channelName}>{channel.name}</span>
          {picked && <Icon icon={Lock} size={12} className={sidebar.channelLock} />}
          {channel.working && <span className={sidebar.working} aria-hidden="true" />}
          {(mentions || unread) && (
            <span className={cx(sidebar.unread, mentions && sidebar.mention)} aria-hidden="true">
              {mentions ? `@${shortCount(channel.mentions)}` : shortCount(channel.unread)}
            </span>
          )}
        </span>
        {shortcut && (
          <WhombatTag device={device} name={box.name} accent={box.accent} className={styles.shortcutSource} />
        )}
      </AppLink>
      {source.key && (
        <button
          type="button"
          className={styles.star}
          data-favourite={channel.id}
          aria-label={w.favouriteLabel(channel.name, box.name, favourite)}
          aria-pressed={favourite}
          title={favourite ? w.removeFavourite : w.addFavourite}
          onClick={() => rooms.toggle(device, channel.id)}
        >
          <Icon icon={Star} size={15} />
        </button>
      )}
    </div>
  );
}
