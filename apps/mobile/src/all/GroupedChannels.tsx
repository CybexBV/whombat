import { type NavigationProp, StackActions, useNavigation } from '@react-navigation/native';
import {
  channelFavourites,
  channelGroupWords,
  type GroupedChannel,
  type GroupedPrivate,
  unifiedWords,
  type WhombatPoolStatus,
} from '@whombat/client/unified';
import { lazy, Suspense, useState } from 'react';
import { View } from 'react-native';
import { useManagesChannels } from '../data/role';
import { roomLabel } from '../data/rooms';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useBeside } from '../navigation/panes';
import type { TabParamList } from '../navigation/routes';
import type { RowWhombat } from '../screens/ChatInbox';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronDown, ChevronRight, Lock, Plus, Star } from '../ui/icons';
import { SectionLabel } from '../ui/primitives';
import { useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { WhombatMark } from '../ui/WhombatMark';
import { WorkingDot } from '../ui/workingDot';
import type { AllData, ChannelList } from './dataContext';
import { channelHop } from './model';
import { RowScope, sessionStillOpen, useForeignHop } from './scope';

const NewChannelSheet = lazy(async () => ({
  default: (await import('../screens/ChannelSheets')).NewChannelSheet,
}));

const TARGET = 48;
type Box = Pick<RowWhombat, 'name' | 'accent'> & { status?: WhombatPoolStatus };
type Row = GroupedPrivate | GroupedChannel;

export interface ChannelSelection {
  device: string | null;
  channel: string | null;
  selectPrivate(device: string | null): void;
  opened(): void;
}

/** All private chats, shortcuts, then one heading per Whombat, even while its session is unavailable. */
export function GroupedChannels({
  data,
  boxes,
  selection,
}: {
  data: AllData;
  boxes: ReadonlyMap<string, Box>;
  selection?: ChannelSelection;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const words = channelGroupWords(rawLocale);
  const mounted = useManaged();
  const manages = useManagesChannels();
  const connection = mounted?.connection?.status;
  const offlineLabel = unifiedWords(rawLocale).switcher.offline;
  const { groups } = data.groups;
  const favourites = channelFavourites(groups);
  const privateRows = groups.flatMap((group) => group.privateRow ?? []);
  const privateUnread = privateRows.reduce((total, row) => total + row.unread, 0);
  const all = !selection?.device && !selection?.channel;
  const sourceOf = (device: string) => {
    const source = data.channels.get(device);
    if (!source || (device === data.mounted ? source.scope : source.scope?.device !== device)) return null;
    return source;
  };
  const entry = (row: Row, box: Box, source: ChannelList, shortcut = false) => {
    const selected =
      'channel' in row
        ? data.mounted === row.device && selection?.channel === row.channel.id
        : !selection?.channel && selection?.device === row.device;
    return (
      <ChannelRow
        key={row.key}
        row={row}
        box={box}
        source={source}
        selected={selected}
        selection={selection}
        shortcut={shortcut}
      />
    );
  };
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 8 }}>
      {privateRows.length ? (
        <Touchable
          feedback="wash"
          ringRadius={radii.button}
          accessibilityLabel={
            privateUnread
              ? t('rooms.unread', { label: words.allPrivateChats, count: privateUnread })
              : words.allPrivateChats
          }
          accessibilityState={{ selected: all }}
          onPress={() => selection?.selectPrivate(null)}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            minHeight: TARGET,
            gap: 8,
            paddingHorizontal: 8,
            borderRadius: radii.button,
            backgroundColor: all ? colors.sel : undefined,
          }}
        >
          <Lock size={17} color={colors.ink2} strokeWidth={1.9} />
          <Text size={15} weight={all || privateUnread ? 600 : 500} style={{ flex: 1 }}>
            {words.allPrivateChats}
          </Text>
          {privateUnread > 0 ? <Count unread={privateUnread} /> : null}
        </Touchable>
      ) : null}
      {favourites.length ? (
        <View
          style={{ marginTop: 6, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: colors.line }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 8 }}>
            <Star size={14} color={colors.mut} fill={colors.mut} />
            <SectionLabel>{words.favourites.toUpperCase()}</SectionLabel>
          </View>
          {favourites.map((row) => {
            const box = boxes.get(row.device);
            const source = sourceOf(row.device);
            if (!box || !source) return null;
            return (
              <RowScope key={row.key} scope={source.scope}>
                {entry(row, box, source, true)}
              </RowScope>
            );
          })}
        </View>
      ) : null}
      {groups.map(({ device, privateRow, rows, unread, collapsed }) => {
        const box = boxes.get(device);
        if (!box) return null;
        const source = sourceOf(device);
        const viewer = source?.scope?.role;
        const canCreate = source?.channels && (viewer ? viewer.role === 'owner' || viewer.admin : manages);
        const expandable = source && (!!privateRow || rows.length > 0 || canCreate);
        // The mounted Whombat has its own live session outside the pool.
        const offline =
          !expandable &&
          (device === data.mounted
            ? connection === 'closed' || connection === 'reconnecting'
            : !!box.status && box.status !== 'open' && box.status !== 'connecting');
        const label = words.groupLabel(box.name, collapsed);
        const Chevron = collapsed ? ChevronRight : ChevronDown;
        const heading = (
          <>
            <WhombatMark
              device={device}
              name={box.name}
              accent={box.accent}
              size={22}
              online={offline ? false : null}
            />
            <Text weight={600} size={15.5} numberOfLines={2} style={{ flex: 1 }}>
              {box.name}
            </Text>
            {expandable && collapsed && unread > 0 ? <Count unread={unread} /> : null}
            {expandable ? <Chevron size={17} color={colors.mut} strokeWidth={2} /> : null}
          </>
        );
        const style = {
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: TARGET,
          gap: 8,
          paddingLeft: 6,
          paddingRight: 15,
        } as const;
        if (!source || !expandable)
          return (
            <View
              key={device}
              accessible
              accessibilityRole="header"
              accessibilityLabel={offline ? `${box.name}, ${offlineLabel}` : box.name}
              style={style}
            >
              {heading}
            </View>
          );
        return (
          <RowScope key={device} scope={source.scope}>
            <Touchable
              feedback="wash"
              ringRadius={radii.button}
              disabled={!source.prefs}
              accessibilityLabel={collapsed && unread ? t('rooms.unread', { label, count: unread }) : label}
              accessibilityState={{ expanded: !collapsed }}
              onPress={() => source.toggle()}
              style={style}
            >
              {heading}
            </Touchable>
            {!collapsed ? (
              <View
                style={{ marginLeft: 16, paddingLeft: 5, borderLeftWidth: 1, borderLeftColor: colors.line2 }}
              >
                {privateRow ? entry(privateRow, box, source) : null}
                {rows.map((row) => entry(row, box, source))}
                {canCreate ? (
                  <NewChannelRow
                    key={source.scope ? source.scope.managed?.cacheScope : mounted?.cacheScope}
                    source={source}
                    name={box.name}
                    selection={selection}
                  />
                ) : null}
              </View>
            ) : null}
          </RowScope>
        );
      })}
    </View>
  );
}

/** The new channel opens exactly where picking an existing channel would take the person. */
function useOpenChannel(source: ChannelList, selection: ChannelSelection | undefined) {
  const managed = useManaged();
  const hop = useForeignHop();
  const navigation = useNavigation<NavigationProp<TabParamList, 'ChatRoom'>>();
  const beside = useBeside();
  return (id: string) => {
    if (!sessionStillOpen(managed, source.device)) return;
    if (hop) hop(channelHop(id));
    else if (!source.scope) {
      // Changing the list in place must not leave the previous conversation open beside it.
      if (beside && selection?.channel !== id) navigation.dispatch(StackActions.popToTop());
      navigation.setParams({ room: id });
    }
    selection?.opened();
  };
}

function NewChannelRow({
  source,
  name,
  selection,
}: {
  source: ChannelList;
  name: string;
  selection: ChannelSelection | undefined;
}) {
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const managed = useManaged();
  const live = () => sessionStillOpen(managed, source.device);
  const open = useOpenChannel(source, selection);
  const after = useAfterSheet();
  // Keep the first name suggestion stable if someone else adds a channel while this form is open.
  const [form, setForm] = useState<{ first: boolean; visible: boolean } | null>(null);
  const label = t('rooms.newChannel');
  return (
    <>
      <Touchable
        feedback="wash"
        ringRadius={radii.button}
        accessibilityLabel={`${label} · ${name}`}
        onPress={() => {
          if (live()) setForm({ first: !source.channels?.length, visible: true });
        }}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: TARGET, gap: 7, paddingLeft: 6 }}
      >
        <Plus size={15} color={colors.ink2} strokeWidth={2} />
        <Text size={15} color={colors.ink2} style={{ flex: 1 }}>
          {label}
        </Text>
      </Touchable>
      {form ? (
        <Suspense fallback={null}>
          <NewChannelSheet
            destination={name}
            canSubmit={live}
            visible={form.visible}
            first={form.first}
            onClose={() => setForm(null)}
            onMade={(channel) => {
              setForm({ ...form, visible: false });
              after.later(() => {
                setForm(null);
                open(channel.id);
              });
            }}
            onDismissed={after.onDismissed}
          />
        </Suspense>
      ) : null}
    </>
  );
}

function ChannelRow({
  row,
  source,
  box,
  shortcut,
  selected,
  selection,
}: {
  row: Row;
  source: ChannelList;
  box: Box;
  shortcut: boolean;
  selected: boolean;
  selection: ChannelSelection | undefined;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const words = channelGroupWords(rawLocale);
  const managed = useManaged();
  const openChannel = useOpenChannel(source, selection);
  const { device, favourite } = row;
  const channel = 'channel' in row ? row.channel : null;
  const unread = 'channel' in row ? row.channel.unread : row.unread;
  const mentions = channel?.mentions ?? 0;
  const working = channel?.working ?? false;
  const locked = useManagesChannels() && channel?.visibility === 'picked';
  const assistant = useTheAgentHere()?.name;
  const label = channel
    ? roomLabel(
        {
          kind: 'channel',
          key: channel.id,
          channel,
          label: words.channelOn(channel.name, box.name),
          unread,
          mentions,
          working,
          locked,
        },
        rawLocale,
        assistant,
      )
    : unread
      ? t('rooms.unread', { label: words.privateOn(box.name), count: unread })
      : words.privateOn(box.name);
  const open = () => {
    if (channel) openChannel(channel.id);
    else if (sessionStillOpen(managed, device)) selection?.selectPrivate(device);
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: selected ? colors.sel : undefined,
        borderRadius: radii.button,
      }}
    >
      <Touchable
        feedback="wash"
        ringRadius={radii.button}
        accessibilityLabel={label}
        accessibilityState={{ selected }}
        onPress={open}
        style={{
          flex: 1,
          minHeight: TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          paddingLeft: 6,
          paddingVertical: 4,
        }}
      >
        {shortcut ? (
          <WhombatMark device={device} name={box.name} accent={box.accent} size={22} />
        ) : (
          <View style={{ alignItems: 'center', width: 15 }}>
            {channel ? (
              <Text mono size={15} color={colors.mut}>
                #
              </Text>
            ) : (
              <Lock size={15} color={colors.mut} strokeWidth={1.9} />
            )}
          </View>
        )}
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: 5,
            rowGap: 2,
          }}
        >
          <View style={{ flexGrow: 1, flexBasis: 64, flexShrink: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {shortcut && !channel ? <Lock size={13} color={colors.mut} strokeWidth={1.9} /> : null}
              <Text
                size={15}
                weight={selected || unread || mentions ? 600 : 400}
                color={selected ? colors.ink : colors.ink2}
                numberOfLines={2}
                style={{ flexShrink: 1 }}
              >
                {channel ? (shortcut ? `#${channel.name}` : channel.name) : words.private}
              </Text>
            </View>
            {shortcut ? (
              <Text size={12.5} color={colors.mut} numberOfLines={2}>
                {box.name}
              </Text>
            ) : null}
          </View>
          {locked || working || unread || mentions ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {locked ? <Lock size={13} color={colors.mut} strokeWidth={1.9} /> : null}
              {working ? <WorkingDot /> : null}
              {unread || mentions ? <Count unread={unread} mentions={mentions} /> : null}
            </View>
          ) : null}
        </View>
      </Touchable>
      <Touchable
        feedback="wash"
        ringRadius={radii.button}
        disabled={!source.prefs}
        accessibilityLabel={
          channel
            ? words.favouriteLabel(channel.name, box.name, favourite)
            : words.privateFavouriteLabel(box.name, favourite)
        }
        accessibilityState={{ selected: favourite }}
        onPress={() => source.toggle(channel?.id ?? null)}
        style={{ width: TARGET, height: TARGET, alignItems: 'center', justifyContent: 'center' }}
      >
        <Star
          size={17}
          strokeWidth={1.75}
          color={favourite ? colors.brand : colors.mut}
          fill={favourite ? colors.brand : 'none'}
        />
      </Touchable>
    </View>
  );
}

function Count({ unread, mentions = 0 }: { unread: number; mentions?: number }) {
  const { colors, radii } = useTheme();
  return (
    <View
      style={{
        minWidth: 20,
        alignItems: 'center',
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: radii.pill,
        backgroundColor: mentions ? colors.brand : colors.btn,
      }}
    >
      <Text size={11} mono weight={500} color={colors.btnfg}>
        {mentions ? `@${mentions > 99 ? '99+' : mentions}` : unread > 99 ? '99+' : String(unread)}
      </Text>
    </View>
  );
}
