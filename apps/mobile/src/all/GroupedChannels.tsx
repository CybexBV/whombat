import { type NavigationProp, useNavigation } from '@react-navigation/native';
import { channelGroupWords, type GroupedChannel } from '@whombat/client/unified';
import { View } from 'react-native';
import { useManagesChannels } from '../data/role';
import { roomLabel } from '../data/rooms';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import type { TabParamList } from '../navigation/routes';
import type { RowWhombat } from '../screens/ChatInbox';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronDown, ChevronRight, Lock, Star } from '../ui/icons';
import { SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { WhombatMark } from '../ui/WhombatMark';
import { WorkingDot } from '../ui/workingDot';
import type { AllData, ChannelList } from './dataContext';
import { channelHop } from './model';
import { RowScope, sessionStillOpen, useForeignHop } from './scope';

const TARGET = 48;

/** Favourites keep their source in view even when its group is closed. */
export function GroupedChannels({ data, boxes }: { data: AllData; boxes: ReadonlyMap<string, RowWhombat> }) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const words = channelGroupWords(rawLocale);
  const { groups, favourites } = data.groups;
  if (!groups.length) return null;
  const sourceOf = (device: string) => {
    const source = data.channels.get(device);
    if (!source || (device !== data.mounted && source.scope?.device !== device)) return null;
    return source;
  };
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: colors.line,
      }}
    >
      {favourites.length ? (
        <>
          <SectionLabel>{words.favourites.toUpperCase()}</SectionLabel>
          {favourites.map((row) => {
            const box = boxes.get(row.device);
            const source = sourceOf(row.device);
            if (!box || !source) return null;
            return (
              <RowScope key={row.key} scope={source.scope}>
                <ChannelRow row={row} box={box} source={source} shortcut />
              </RowScope>
            );
          })}
        </>
      ) : null}
      <SectionLabel>{words.channels.toUpperCase()}</SectionLabel>
      {groups.map(({ device, rows, unread, collapsed }) => {
        const box = boxes.get(device);
        const source = sourceOf(device);
        if (!box || !source) return null;
        const label = words.groupLabel(box.name, collapsed);
        const Chevron = collapsed ? ChevronRight : ChevronDown;
        return (
          <RowScope key={device} scope={source.scope}>
            <Touchable
              feedback="wash"
              ringRadius={radii.button}
              disabled={!source.prefs}
              accessibilityLabel={collapsed && unread ? t('rooms.unread', { label, count: unread }) : label}
              accessibilityState={{ expanded: !collapsed }}
              onPress={() => source.toggle()}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                minHeight: TARGET,
                gap: 9,
                paddingLeft: 6,
                paddingRight: 15,
              }}
            >
              <WhombatMark device={device} name={box.name} accent={box.accent} size={22} />
              <Text weight={600} size={15.5} numberOfLines={1} style={{ flex: 1 }}>
                {box.name}
              </Text>
              {collapsed && unread > 0 ? <Count unread={unread} /> : null}
              <Chevron size={17} color={colors.mut} strokeWidth={2} />
            </Touchable>
            {!collapsed ? (
              <View style={{ marginLeft: 17, borderLeftWidth: 1, borderLeftColor: colors.line2 }}>
                {rows.map((row) => (
                  <ChannelRow key={row.key} row={row} box={box} source={source} />
                ))}
              </View>
            ) : null}
          </RowScope>
        );
      })}
    </View>
  );
}

function ChannelRow({
  row,
  source,
  box,
  shortcut = false,
}: {
  row: GroupedChannel;
  source: ChannelList;
  box: RowWhombat;
  shortcut?: boolean;
}) {
  const { rawLocale } = useI18n();
  const { colors, radii } = useTheme();
  const words = channelGroupWords(rawLocale);
  const managed = useManaged();
  const hop = useForeignHop();
  const navigation = useNavigation<NavigationProp<TabParamList, 'ChatRoom'>>();
  const { channel, device, favourite } = row;
  const { id, name, unread, mentions, working } = channel;
  const locked = useManagesChannels() && channel.visibility === 'picked';
  const assistant = useTheAgentHere()?.name;
  const label = roomLabel(
    {
      kind: 'channel',
      key: id,
      channel,
      label: words.channelOn(name, box.name),
      unread,
      mentions,
      working,
      locked,
    },
    rawLocale,
    assistant,
  );
  const open = () => {
    if (!sessionStillOpen(managed, device)) return;
    if (hop) hop(channelHop(id));
    else if (!source.scope) navigation.setParams({ room: id });
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Touchable
        feedback="wash"
        ringRadius={radii.button}
        accessibilityLabel={label}
        onPress={open}
        style={{
          flex: 1,
          minHeight: TARGET,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          paddingLeft: shortcut ? 6 : 16,
          paddingRight: 4,
        }}
      >
        {shortcut ? (
          <WhombatMark device={device} name={box.name} accent={box.accent} size={22} />
        ) : (
          <Text mono size={15} color={colors.mut}>
            #
          </Text>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={unread || mentions ? 600 : 400} color={colors.ink2} numberOfLines={1}>
            {shortcut ? `#${name}` : name}
          </Text>
          {shortcut ? (
            <Text size={12.5} color={colors.mut} numberOfLines={1}>
              {box.name}
            </Text>
          ) : null}
        </View>
        {locked ? <Lock size={13} color={colors.mut} strokeWidth={1.9} /> : null}
        {working ? <WorkingDot /> : null}
        {unread || mentions ? <Count unread={unread} mentions={mentions} /> : null}
      </Touchable>
      <Touchable
        feedback="wash"
        ringRadius={radii.button}
        disabled={!source.prefs}
        accessibilityLabel={words.favouriteLabel(name, box.name, favourite)}
        accessibilityState={{ selected: favourite }}
        onPress={() => source.toggle(id)}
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
        {mentions ? `@${mentions}` : unread > 99 ? '99+' : String(unread)}
      </Text>
    </View>
  );
}
