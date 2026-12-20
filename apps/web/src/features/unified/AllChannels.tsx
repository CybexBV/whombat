import { type InboxFilter, membersWords } from '@whombat/client';
import { queryHook, useChatRooms, useMe } from '@whombat/client/react';
import {
  type ChannelGroup,
  type ChannelPrefs,
  channelFavourites,
  channelGroups,
  channelGroupWords,
  type GroupedChannel,
  type GroupedPrivate,
  shortCount,
  unifiedWords,
} from '@whombat/client/unified';
import { type Channel, seesChannel } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { type BurrowPrincipal, MEMBERS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { ChevronDown, ChevronRight, Lock, Star } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import sidebar from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useChannelChoices } from '../../managed/channelChoices';
import { channelChoiceKey } from '../../managed/placeStorage';
import { AppLink } from '../files/AppLink';
import styles from './AllChannels.module.css';
import { type AllBox, allChatHref, privateChatHref, type ReadyBox } from './allContext';
import { type BoxReadListener, useBoxReads } from './useBoxReads';
import { WhombatMark, WhombatTag } from './WhombatMark';

interface Rooms {
  owner: boolean;
  member: boolean;
  manage: boolean;
  privateUnread: number;
  key: string | null;
  prefs: ChannelPrefs;
  toggle(id?: string): void;
  channels: readonly Channel[] | undefined;
  failed: 'membership' | 'channels' | null;
  retry(): void;
}

function choicesFor({ services, device }: ReadyBox, session = services.session.state()) {
  if (session.status !== 'open') return null;
  return channelChoiceKey(
    services.queryClient,
    session.info.account?.id,
    services.fixtures ? device : undefined,
  );
}

const useLiveChannels = queryHook(api.channels.list);

/** A saved read can arrive after mount. The browser cache marks those reads stale with a timestamp of 1. */
function liveRead<T>(read: {
  data: T | undefined;
  dataUpdatedAt: number;
  isFetchedAfterMount: boolean;
  error: Error | null;
}) {
  return read.isFetchedAfterMount && read.dataUpdatedAt > 1 && !read.error ? read.data : undefined;
}

/** A saved read, a favourite and the pool's last viewer never grant access to this session. */
export function BoxRooms({ box, onRead }: { box: ReadyBox; onRead: BoxReadListener<Rooms> }) {
  const { burrow, services } = box;
  const me = useMe({}, { refetchOnMount: 'always' });
  const list = useLiveChannels({ params: { burrow }, query: {} }, { retry: false, refetchOnMount: 'always' });
  const { refetch: readMe } = me;
  const { refetch: readChannels } = list;
  const session = useSyncExternalStore(
    useCallback((changed) => services.session.onState(changed), [services]),
    () => services.session.state(),
  );
  const info = session.status === 'open' && session.info.channel === 'app' ? session.info : null;
  const account = info?.account;
  const fresh = liveRead(me);
  const membership = fresh?.memberships.find((m) => m.burrowSlug === burrow || m.burrowId === burrow);
  const principal: BurrowPrincipal | undefined = account?.principals.find(
    (p) => p.burrowId === membership?.burrowId,
  );
  const matched =
    account &&
    account.id === fresh?.account.id &&
    (!account.principals.length || (principal && principal.principalId === membership?.principalId))
      ? membership
      : undefined;
  const member = membership?.role === 'member';
  // Only a box from before invitations can omit the role of its sole owner.
  const owner =
    !!matched &&
    !matched.admin &&
    !matched.access &&
    !principal?.admin &&
    principal?.role !== 'member' &&
    (matched.role === 'owner' || (!member && !protocolAtLeast(info?.protocol, MEMBERS_MINOR)));
  const viewer = owner || member ? matched : undefined;
  const manage = owner || (member && viewer?.admin === true);
  const chat = useChatRooms(burrow, owner);
  const privateUnread = chat.error ? 0 : (chat.chat?.unread ?? 0);
  const key = viewer ? choicesFor(box, session) : null;
  const listed = liveRead(list)?.channels;
  const channels = useMemo(() => {
    if (!viewer) return;
    if (manage) return listed;
    return listed?.filter((channel) =>
      seesChannel(channel, { principalId: viewer.principalId, role: 'member' }),
    );
  }, [viewer, listed, manage]);
  const { prefs, toggle } = useChannelChoices(key, channels);
  const failed = me.error || (fresh && !viewer) ? 'membership' : list.error ? 'channels' : null;
  useLayoutEffect(() => {
    return onRead(box, {
      owner,
      member,
      manage,
      privateUnread,
      key,
      prefs,
      toggle,
      channels,
      failed,
      retry: () => {
        if (!viewer) void readMe();
        void readChannels();
      },
    });
  }, [
    box,
    viewer,
    owner,
    member,
    manage,
    privateUnread,
    key,
    prefs,
    toggle,
    channels,
    failed,
    readMe,
    readChannels,
    onRead,
  ]);
  return null;
}

export function useAllChannels(ready: readonly ReadyBox[], boxes: readonly AllBox[]) {
  const { reads: rooms, onRead } = useBoxReads<Rooms>(ready);
  const sources = useMemo(() => {
    const available = new Map<string, Rooms & { box: ReadyBox }>();
    for (const box of ready) {
      const read = rooms.get(box.device);
      if (box.status !== 'open' || !read) continue;
      available.set(box.device, { ...read, box });
    }
    return available;
  }, [ready, rooms]);
  const { groups } = useMemo(
    () =>
      channelGroups(
        boxes.map(({ device }) => {
          const read = sources.get(device);
          return {
            device,
            keepEmpty: true,
            channels: read?.channels,
            ...(read && { prefs: read.prefs }),
            ...(read?.owner && { privateUnread: read.privateUnread }),
          };
        }),
      ),
    [boxes, sources],
  );
  const toggle = (device: string, id?: string) => {
    const read = sources.get(device);
    if (read?.key && choicesFor(read.box) === read.key) read.toggle(id);
  };
  return { sources, groups, boxes, toggle, onRead };
}

type ChannelList = ReturnType<typeof useAllChannels>;
type Row = GroupedChannel | GroupedPrivate;
interface SidebarProps {
  rooms: ChannelList;
  active: Row | null;
  filter?: InboxFilter;
}

export function AllChannels({
  rooms,
  active,
  filter = 'all',
  aggregate = false,
}: SidebarProps & { aggregate?: boolean }) {
  const { tag, t } = useWebI18n();
  const w = channelGroupWords(tag);
  const { groups } = rooms;
  const favourites = channelFavourites(groups);
  const hasPrivate = groups.some((group) => group.privateRow);
  const unread = groups.reduce((sum, group) => sum + (group.privateRow?.unread ?? 0), 0);
  return (
    <>
      {hasPrivate && (
        <AppLink
          href={privateChatHref(null, filter)}
          className={cx(
            sidebar.channelRow,
            styles.aggregate,
            aggregate && sidebar.channelOn,
            unread > 0 && sidebar.channelNew,
          )}
          aria-label={unread ? `${w.allPrivateChats}, ${unread} ${t('sidebar.unread')}` : w.allPrivateChats}
          aria-current={aggregate ? 'page' : undefined}
          data-channel="all-private"
        >
          <Icon icon={Lock} size={14} className={sidebar.channelGlyph} />
          <span className={cx(sidebar.channelName, styles.aggregateName)}>{w.allPrivateChats}</span>
          {unread > 0 && (
            <span className={sidebar.unread} aria-hidden="true">
              {shortCount(unread)}
            </span>
          )}
        </AppLink>
      )}
      {favourites.length > 0 && (
        <section aria-label={w.favourites} data-favourites="">
          <h2 className={cx(sidebar.labelText, styles.favourites)}>
            <Icon icon={Star} size={13} />
            {w.favourites}
          </h2>
          {favourites.map((row) => (
            <ChannelRow key={row.key} row={row} rooms={rooms} active={active} filter={filter} shortcut />
          ))}
        </section>
      )}
      {groups.map((group) => (
        <Group key={group.device} group={group} rooms={rooms} active={active} filter={filter} />
      ))}
    </>
  );
}

function Group({ group, rooms, active, filter = 'all' }: SidebarProps & { group: ChannelGroup }) {
  const { t, tag } = useWebI18n();
  const id = useId();
  const w = channelGroupWords(tag);
  const { device, collapsed, unread, privateRow } = group;
  const selected = active?.device === device ? active : null;
  const source = rooms.sources.get(device);
  const box = source?.box ?? rooms.boxes.find((b) => b.device === device);
  if (!box) return null;
  const empty = !privateRow && !group.rows.length;
  const offline = box.status !== 'open' && box.status !== 'connecting';
  const label = empty
    ? offline
      ? `${box.name}, ${unifiedWords(tag).switcher.offline}`
      : box.name
    : w.groupLabel(box.name, collapsed);
  const count = collapsed && unread > 0;
  const heading = (
    <>
      <WhombatMark
        device={device}
        name={box.name}
        accent={box.accent}
        small
        online={offline ? false : undefined}
      />
      <span className={cx(sidebar.channelName, styles.boxName)}>{box.name}</span>
    </>
  );
  const className = cx(sidebar.channelRow, styles.heading);
  return (
    <section data-channel-group={device} aria-label={box.name}>
      {empty ? (
        <h3 className={className} title={label} aria-label={label}>
          {heading}
        </h3>
      ) : (
        <button
          type="button"
          className={className}
          aria-expanded={!collapsed}
          aria-controls={id}
          disabled={!source?.key}
          title={label}
          aria-label={count ? `${label}, ${unread} ${t('sidebar.unread')}` : label}
          onClick={() => rooms.toggle(device)}
        >
          {heading}
          {count && <span className={sidebar.unread}>{shortCount(unread)}</span>}
          <Icon icon={collapsed ? ChevronRight : ChevronDown} size={14} className={sidebar.brandChevron} />
        </button>
      )}
      <div id={id} hidden={collapsed}>
        {!collapsed && privateRow && (
          <ChannelRow row={privateRow} rooms={rooms} active={active} filter={filter} />
        )}
        {!collapsed &&
          group.rows.map((row) => <ChannelRow key={row.key} row={row} rooms={rooms} active={active} />)}
      </div>
      {/* Keep the current channel in sight without changing the saved fold or duplicating a shortcut. */}
      {collapsed && selected && !selected.favourite && (
        <ChannelRow row={selected} rooms={rooms} active={selected} filter={filter} folded />
      )}
    </section>
  );
}

function ChannelRow({
  row,
  rooms,
  active,
  shortcut,
  filter,
  folded,
}: SidebarProps & { row: Row; shortcut?: boolean; folded?: boolean }) {
  const { t, tag } = useWebI18n();
  const w = channelGroupWords(tag);
  const members = membersWords(tag);
  const { device, favourite } = row;
  const source = rooms.sources.get(device);
  if (!source) return null;
  const { box, manage } = source;
  const selected = row.key === active?.key;
  const channel = 'channel' in row ? row.channel : null;
  const id = channel?.id ?? 'private';
  const label = channel ? w.channelOn(channel.name, box.name) : w.privateOn(box.name);
  const picked = manage && channel?.visibility === 'picked';
  const mentions = !selected && channel ? channel.mentions : 0;
  const unread = 'channel' in row ? (selected ? 0 : row.channel.unread) : folded ? 0 : row.unread;
  const spoken = [
    label,
    mentions
      ? members.mentioned(mentions, { count: mentions })
      : unread
        ? `${unread} ${t('sidebar.unread')}`
        : null,
    picked ? members.onlyPicked : null,
    channel?.working ? interpolate(members.working, { assistant: box.assistant }) : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <div className={cx(styles.row, selected && styles.selected)}>
      <AppLink
        href={channel ? allChatHref(device, channel.id) : privateChatHref(device, filter)}
        className={cx(
          sidebar.channelRow,
          styles.link,
          shortcut && styles.shortcut,
          (unread > 0 || mentions > 0) && sidebar.channelNew,
        )}
        data-channel={id}
        data-box={device}
        title={label}
        aria-label={spoken}
        aria-current={selected ? 'page' : undefined}
      >
        <span className={styles.line}>
          <span className={sidebar.channelGlyph} aria-hidden="true">
            {channel ? '#' : <Icon icon={Lock} size={14} />}
          </span>
          <span className={sidebar.channelName}>{channel?.name ?? w.private}</span>
          {picked && <Icon icon={Lock} size={12} className={sidebar.channelLock} />}
          {channel?.working && <span className={sidebar.working} aria-hidden="true" />}
          {(mentions > 0 || unread > 0) && (
            <span className={cx(sidebar.unread, mentions > 0 && sidebar.mention)} aria-hidden="true">
              {mentions ? `@${shortCount(mentions)}` : shortCount(unread)}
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
          data-favourite={id}
          aria-label={
            channel
              ? w.favouriteLabel(channel.name, box.name, favourite)
              : w.privateFavouriteLabel(box.name, favourite)
          }
          aria-pressed={favourite}
          title={favourite ? w.removeFavourite : w.addFavourite}
          onClick={() => rooms.toggle(device, id)}
        >
          <Icon icon={Star} size={15} />
        </button>
      )}
    </div>
  );
}
