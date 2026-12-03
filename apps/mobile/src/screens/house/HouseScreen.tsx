import { useIsFocused } from '@react-navigation/native';
import {
  formatHouseDoorAction,
  formatHouseDoorConfirm,
  formatHouseDoorState,
  formatHouseError,
  formatHouseName,
  formatHousePower,
  formatHouseRoomLine,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseSummaryParts,
  formatHouseTemp,
  formatHouseTime,
  houseRefusal,
} from '@whombat/client/house';
import {
  useHouseDoor,
  useHouseForYouSet,
  useHouseOverview,
  useHouseWatchReporter,
} from '@whombat/client/house/react';
import { useBootstrap, useSubscription } from '@whombat/client/react';
import {
  HOUSE_FOR_YOU_MAX,
  type HouseDoorActionKind,
  type HouseTile,
  type HouseTileRef,
  topics,
} from '@whombat/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { showToast } from '../../data/toast';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Screen } from '../../ui/headers';
import { ChevronRight, Lightbulb, Plus, Settings, TriangleAlert, Wrench, X, Zap } from '../../ui/icons';
import { Button, ErrorState } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Sheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { TabTop } from '../../ui/topRow';
import { doorIconComponent, roomIconComponent } from './HouseIcons';
import { HousePickSheet } from './HousePickSheet';
import { HouseRoomSheet } from './HouseRoomSheet';
import { HouseSettingsSheet } from './HouseSettingsSheet';
import { HouseTechnicalSheet } from './HouseTechnicalSheet';

type OpenSheet =
  | { kind: 'room'; roomId: string; groupName?: string }
  | { kind: 'tech' }
  | { kind: 'pick' }
  | { kind: 'settings' }
  | null;

interface DoorConfirmState {
  deviceId: string;
  capabilityId: string;
  name: string;
  command: HouseDoorActionKind;
}

function tileRefOf(tile: HouseTile): HouseTileRef {
  if (tile.kind === 'room') return { kind: 'room', roomId: tile.roomId };
  if (tile.kind === 'door') return { kind: 'door', deviceId: tile.deviceId, capabilityId: tile.capabilityId };
  if (tile.kind === 'device') return { kind: 'device', deviceId: tile.deviceId };
  return { kind: 'technical' };
}

function tileRefKey(ref: HouseTileRef): string {
  if (ref.kind === 'room') return `room:${ref.roomId}`;
  if (ref.kind === 'door') return `door:${ref.deviceId}:${ref.capabilityId}`;
  if (ref.kind === 'device') return `device:${ref.deviceId}`;
  return 'technical';
}

function formatTechnicalTileSub(
  tile: Extract<HouseTile, { kind: 'technical' }>,
  locale: string,
  haDown: boolean,
): string {
  const parts: string[] = [];
  for (const s of tile.statuses ?? []) {
    const label = formatHouseName(s.name, s.nameKey, s.nameNumber, null, locale);
    const val =
      s.status.kind === 'power'
        ? formatHousePower(s.status.powerW, { kwOnly: true })
        : formatHouseStatus(s.status, locale);
    parts.push(`${label} ${val}`);
  }
  if (!haDown && tile.gridPowerW != null) {
    parts.push(
      `${formatHouseName('Grid', 'grid', null, null, locale)} ${formatHousePower(tile.gridPowerW, { kwOnly: true })}`,
    );
  }
  return parts.join(' · ');
}

export function HouseScreen() {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const navigation = useAppNavigation();
  const assistantName = useAgentWords().Name;

  const overviewQuery = useHouseOverview({ params: { burrow: slug } });
  const { data: bootstrap } = useBootstrap({ params: { burrow: slug } });
  const focused = useIsFocused();
  // Subscribe to the burrow's House topic only while this House screen is focused, and re-read on return.
  useSubscription(
    focused && bootstrap?.burrow.id && overviewQuery.data ? topics.house(bootstrap.burrow.id) : null,
  );
  const wasFocused = useRef(focused);
  useEffect(() => {
    if (focused && !wasFocused.current) {
      void overviewQuery.refetch();
    }
    wasFocused.current = focused;
  }, [focused, overviewQuery.refetch]);
  const reporter = useHouseWatchReporter();
  const doorMutation = useHouseDoor(slug);
  const forYouSet = useHouseForYouSet(slug);

  const [editing, setEditing] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [confirmDoor, setConfirmDoor] = useState<DoorConfirmState | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const toast = useCallback((msg: string) => {
    showToast(msg);
  }, []);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await overviewQuery.refetch();
    } finally {
      setRefreshing(false);
    }
  }, [overviewQuery]);

  if (overviewQuery.isLoading && !overviewQuery.data) {
    return (
      <Screen>
        <TabTop title={t('house.place')} />
        <View style={{ padding: 20 }}>
          <Text size={15} color={theme.colors.mut}>
            {t('house.loading')}
          </Text>
        </View>
      </Screen>
    );
  }

  if (overviewQuery.isError && !overviewQuery.data) {
    const ref = houseRefusal(overviewQuery.error);
    if (ref?.status === 404) {
      return (
        <Screen>
          <TabTop title={t('house.place')} />
          <View style={{ padding: 20, gap: 12 }}>
            <Text size={19} weight={700}>
              {t('house.notSetUpTitle')}
            </Text>
            <Text size={14.5} color={theme.colors.mut}>
              {t('house.notSetUpBody')}
            </Text>
            <Button
              label={t('house.notSetUpAction')}
              variant="primary"
              onPress={() => navigation.navigate('HouseSetup', { back: t('house.place') })}
            />
          </View>
        </Screen>
      );
    }
    return (
      <Screen>
        <TabTop title={t('house.place')} />
        <ErrorState text={t('house.loadFailed')} onRetry={() => void overviewQuery.refetch()} />
      </Screen>
    );
  }

  const overview = overviewQuery.data;
  if (!overview) return null;

  const downSource = overview.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const haDown = Boolean(downSource);
  const summaryParts = formatHouseSummaryParts(overview.summary, { compact: true, locale });

  const sendDoorCommand = async (target: DoorConfirmState) => {
    try {
      const res = await doorMutation.mutateAsync({
        deviceId: target.deviceId,
        capabilityId: target.capabilityId,
        action: { kind: 'door', command: target.command },
      });
      if (res.outcome === 'done') {
        const key =
          target.command === 'open'
            ? 'house.toast.opened'
            : target.command === 'close'
              ? 'house.toast.closed'
              : target.command === 'lock'
                ? 'house.toast.locked'
                : 'house.toast.unlocked';
        toast(t(key, { name: target.name }));
      } else {
        toast(formatHouseError(res.errorCode, locale));
      }
    } catch (err) {
      const ref = houseRefusal(err);
      toast(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    }
  };

  const onDoorPress = (
    deviceId: string,
    capabilityId: string,
    name: string,
    command: HouseDoorActionKind,
    asksFirst: boolean,
  ) => {
    const target = { deviceId, capabilityId, name, command };
    if (asksFirst) setConfirmDoor(target);
    else void sendDoorCommand(target);
  };

  const removeForYouTile = async (tile: HouseTile, name: string) => {
    const dropKey = tileRefKey(tileRefOf(tile));
    const next: HouseTileRef[] = overview.forYou.map(tileRefOf).filter((r) => tileRefKey(r) !== dropKey);
    await forYouSet.mutateAsync({ tiles: next });
    toast(t('house.toast.removedTile', { name }));
  };

  const pinForYouTile = async (ref: HouseTileRef, label: string) => {
    const existing = overview.forYou.map(tileRefOf);
    if (existing.length >= HOUSE_FOR_YOU_MAX) return;
    await forYouSet.mutateAsync({ tiles: [...existing, ref] });
    toast(t('house.toast.pinned', { name: label }));
    setSheet(null);
  };

  const groupNameOfRoom = (roomId: string): string | undefined =>
    overview.groups.find((g) => g.rooms.some((r) => r.id === roomId))?.name;

  const techNames = (overview.technical ?? [])
    .map((d) => formatHouseName(d.name, d.nameKey, d.nameNumber, null, locale))
    .join(', ');
  const techSub =
    haDown && downSource
      ? t('house.technicalDownLine', { when: formatHouseTime(downSource.since, { locale }) })
      : t('house.technicalNormal');

  const confirmCopy = confirmDoor
    ? formatHouseDoorConfirm(confirmDoor.name, confirmDoor.command, locale)
    : null;

  return (
    <Screen>
      <TabTop title={overview.name} />
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 28 + bottomRoom,
          gap: 20,
        }}
      >
        {/* Summary line + House settings gear */}
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            {summaryParts.length > 0 ? (
              <Text size={14} color={theme.colors.mut}>
                {summaryParts.join(' · ')}
              </Text>
            ) : null}
          </View>
          <Touchable
            onPress={() => setSheet({ kind: 'settings' })}
            feedback="wash"
            ringRadius={10}
            accessibilityRole="button"
            accessibilityLabel={t('house.settingsButton')}
            style={{
              minWidth: 44,
              minHeight: 44,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.line2,
              backgroundColor: theme.colors.sf,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Settings size={20} color={theme.colors.ink2} strokeWidth={1.8} />
          </Touchable>
        </View>

        {/* Source-not-answering banner */}
        {downWords ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              padding: 12,
              borderRadius: 14,
              backgroundColor: theme.colors.sf2,
              borderWidth: 1,
              borderColor: theme.colors.warn,
            }}
          >
            <TriangleAlert size={19} color={theme.colors.warnText} strokeWidth={1.8} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={14} weight={600} color={theme.colors.warnText}>
                {downWords.title}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {downWords.subtitle}
              </Text>
            </View>
            <Button
              label={downWords.settingsButton}
              variant="secondary"
              onPress={() => setSheet({ kind: 'settings' })}
            />
          </View>
        ) : null}

        {/* For you (2-column grid matching #samphone-1) */}
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text size={17} weight={700} accessibilityRole="header">
              {t('house.forYou')}
            </Text>
            <Button
              label={editing ? t('house.forYouDone') : t('house.forYouChange')}
              variant="quiet"
              onPress={() => setEditing((v) => !v)}
            />
          </View>

          {overview.forYou.length === 0 && !editing ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.forYouEmpty')}
            </Text>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {overview.forYou.map((tile) => {
                const key = tileRefKey(tileRefOf(tile));
                if (tile.kind === 'room') {
                  const lit = tile.lightsOn > 0;
                  const RoomIcon = roomIconComponent(tile.icon);
                  const line = formatHouseRoomLine(tile, locale);
                  return (
                    <View
                      key={key}
                      style={{
                        width: '48%',
                        flexGrow: 1,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: lit ? theme.house.litDot : theme.colors.line,
                        backgroundColor: lit ? theme.house.lit : theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        overflow: 'hidden',
                      }}
                    >
                      <Touchable
                        onPress={() =>
                          editing
                            ? void removeForYouTile(tile, tile.name)
                            : setSheet({
                                kind: 'room',
                                roomId: tile.roomId,
                                groupName: groupNameOfRoom(tile.roomId),
                              })
                        }
                        feedback="wash"
                        ringRadius={16}
                        accessibilityRole="button"
                        accessibilityLabel={
                          editing ? t('house.forYouRemove', { name: tile.name }) : tile.name
                        }
                        style={{ minHeight: 96, padding: 13, justifyContent: 'space-between', gap: 8 }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 8,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            <RoomIcon
                              size={18}
                              color={lit ? theme.house.litInk : theme.colors.ink2}
                              strokeWidth={1.8}
                            />
                            <Text size={14.5} weight={600} numberOfLines={1} style={{ flex: 1 }}>
                              {tile.name}
                            </Text>
                          </View>
                          {editing ? <X size={16} color={theme.colors.mut} strokeWidth={2} /> : null}
                        </View>
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'baseline',
                            justifyContent: 'space-between',
                            gap: 6,
                          }}
                        >
                          <Text
                            size={13}
                            color={lit ? theme.house.litInk : theme.colors.mut}
                            numberOfLines={1}
                            style={{ flex: 1 }}
                          >
                            {line}
                          </Text>
                          {tile.temperature != null ? (
                            <Text size={14} weight={600} style={{ fontVariant: ['tabular-nums'] }}>
                              {formatHouseTemp(tile.temperature, tile.tempUnit)}
                            </Text>
                          ) : null}
                        </View>
                      </Touchable>
                    </View>
                  );
                }

                if (tile.kind === 'technical') {
                  const sub = formatTechnicalTileSub(tile, locale, haDown);
                  return (
                    <View
                      key={key}
                      style={{
                        width: '48%',
                        flexGrow: 1,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: theme.colors.line,
                        backgroundColor: theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        overflow: 'hidden',
                      }}
                    >
                      <Touchable
                        onPress={() =>
                          editing
                            ? void removeForYouTile(tile, t('house.energyTitle'))
                            : setSheet({ kind: 'tech' })
                        }
                        feedback="wash"
                        ringRadius={16}
                        accessibilityRole="button"
                        accessibilityLabel={
                          editing
                            ? t('house.forYouRemove', { name: t('house.energyTitle') })
                            : t('house.energyTitle')
                        }
                        style={{ minHeight: 96, padding: 13, justifyContent: 'space-between', gap: 8 }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Zap size={18} color={theme.colors.ink2} strokeWidth={1.8} />
                            <Text size={14.5} weight={600}>
                              {t('house.energyTitle')}
                            </Text>
                          </View>
                          {editing ? <X size={16} color={theme.colors.mut} strokeWidth={2} /> : null}
                        </View>
                        <Text size={13} color={theme.colors.mut} numberOfLines={2}>
                          {sub}
                        </Text>
                      </Touchable>
                    </View>
                  );
                }

                if (tile.kind === 'door') {
                  const DoorIcon = doorIconComponent(tile.doorKind, tile.open);
                  const statusLabel = formatHouseDoorState(
                    {
                      doorKind: tile.doorKind,
                      open: tile.open,
                      locked: tile.locked,
                      alarmState: null,
                      needsCode: false,
                      available: tile.available,
                    },
                    locale,
                  );
                  const openWarn = tile.open === true || tile.locked === false;
                  const primaryAction = tile.actions[0] ?? null;
                  return (
                    <View
                      key={key}
                      style={{
                        width: '48%',
                        flexGrow: 1,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: theme.colors.line,
                        backgroundColor: theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        padding: 13,
                        gap: 8,
                        justifyContent: 'space-between',
                      }}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <DoorIcon size={18} color={theme.colors.ink2} strokeWidth={1.8} />
                        <Text size={14.5} weight={600} numberOfLines={1} style={{ flex: 1 }}>
                          {tile.name}
                        </Text>
                      </View>
                      <Text size={13} color={openWarn ? theme.colors.warnText : theme.colors.mut}>
                        {statusLabel}
                      </Text>
                      {editing ? (
                        <Button
                          label={t('house.settings.remove')}
                          variant="secondary"
                          onPress={() => void removeForYouTile(tile, tile.name)}
                        />
                      ) : primaryAction && tile.canAct && !tile.stale ? (
                        <Button
                          label={formatHouseDoorAction(primaryAction.kind, locale)}
                          variant="secondary"
                          onPress={() =>
                            onDoorPress(
                              tile.deviceId,
                              tile.capabilityId,
                              tile.name,
                              primaryAction.kind,
                              primaryAction.asksFirst,
                            )
                          }
                        />
                      ) : null}
                    </View>
                  );
                }

                if (tile.kind !== 'device') return null;

                // Device tile
                const name = formatHouseName(tile.name, tile.nameKey, tile.nameNumber, null, locale);
                const lit = tile.on === true;
                return (
                  <View
                    key={key}
                    style={{
                      width: '48%',
                      flexGrow: 1,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: lit ? theme.house.litDot : theme.colors.line,
                      backgroundColor: lit ? theme.house.lit : theme.colors.sf,
                      opacity: tile.stale ? 0.55 : 1,
                      overflow: 'hidden',
                    }}
                  >
                    <Touchable
                      onPress={() => {
                        if (editing) {
                          void removeForYouTile(tile, name);
                        } else if (tile.roomId) {
                          setSheet({
                            kind: 'room',
                            roomId: tile.roomId,
                            groupName: groupNameOfRoom(tile.roomId),
                          });
                        }
                      }}
                      feedback="wash"
                      ringRadius={16}
                      accessibilityRole="button"
                      accessibilityLabel={editing ? t('house.forYouRemove', { name }) : name}
                      style={{ minHeight: 96, padding: 13, justifyContent: 'space-between', gap: 8 }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <View
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}
                        >
                          <Lightbulb
                            size={18}
                            color={lit ? theme.house.litInk : theme.colors.ink2}
                            strokeWidth={1.8}
                          />
                          <Text size={14.5} weight={600} numberOfLines={1} style={{ flex: 1 }}>
                            {name}
                          </Text>
                        </View>
                        {editing ? <X size={16} color={theme.colors.mut} strokeWidth={2} /> : null}
                      </View>
                      <Text size={13} color={lit ? theme.house.litInk : theme.colors.mut}>
                        {tile.status ? formatHouseStatus(tile.status, locale) : ''}
                      </Text>
                    </Touchable>
                  </View>
                );
              })}

              {editing && overview.forYou.length < HOUSE_FOR_YOU_MAX ? (
                <Touchable
                  onPress={() => setSheet({ kind: 'pick' })}
                  feedback="wash"
                  ringRadius={16}
                  accessibilityRole="button"
                  accessibilityLabel={t('house.forYouAdd')}
                  style={{
                    width: '48%',
                    flexGrow: 1,
                    minHeight: 96,
                    borderRadius: 16,
                    borderWidth: 1,
                    borderStyle: 'dashed',
                    borderColor: theme.colors.line2,
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                  }}
                >
                  <Plus size={20} color={theme.colors.mut} strokeWidth={2} />
                  <Text size={14} weight={600} color={theme.colors.mut}>
                    {t('house.forYouAdd')}
                  </Text>
                </Touchable>
              ) : null}
            </View>
          )}
        </View>

        {/* Rooms by group (rlist cards matching #samphone-1) */}
        <View style={{ gap: 14 }}>
          <Text size={17} weight={700} accessibilityRole="header">
            {t('house.rooms')}
          </Text>
          {overview.groups.map((group) => (
            <View key={group.id} style={{ gap: 6 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {group.name}
              </Text>
              <View
                style={{
                  backgroundColor: theme.colors.sf,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  overflow: 'hidden',
                }}
              >
                {group.rooms.map((room, idx) => {
                  const lit = room.lightsOn > 0;
                  const RoomIcon = roomIconComponent(room.icon);
                  const line = formatHouseRoomLine(room, locale);
                  return (
                    <Touchable
                      key={room.id}
                      onPress={() => setSheet({ kind: 'room', roomId: room.id, groupName: group.name })}
                      feedback="wash"
                      ringRadius={0}
                      accessibilityRole="button"
                      accessibilityLabel={`${room.name}${line ? `, ${line}` : ''}`}
                      style={{
                        minHeight: 56,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                        opacity: room.stale ? 0.55 : 1,
                      }}
                    >
                      <View
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 10,
                          backgroundColor: lit ? theme.house.litDot : theme.colors.sf2,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <RoomIcon
                          size={18}
                          color={lit ? theme.house.litDotInk : theme.colors.ink2}
                          strokeWidth={1.8}
                        />
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text size={15} weight={600} numberOfLines={1}>
                          {room.name}
                        </Text>
                        {line ? (
                          <Text
                            size={13}
                            color={lit ? theme.house.litInk : theme.colors.mut}
                            numberOfLines={1}
                          >
                            {line}
                          </Text>
                        ) : null}
                      </View>
                      {room.temperature != null ? (
                        <Text
                          size={14}
                          weight={600}
                          color={theme.colors.ink2}
                          style={{ fontVariant: ['tabular-nums'] }}
                        >
                          {formatHouseTemp(room.temperature, room.tempUnit)}
                        </Text>
                      ) : null}
                      <ChevronRight size={17} color={theme.colors.mut} strokeWidth={1.8} />
                    </Touchable>
                  );
                })}
              </View>
            </View>
          ))}
        </View>

        {/* Doors and gates (1-column list matching #samphone-1) */}
        {overview.doors && overview.doors.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Text size={17} weight={700} accessibilityRole="header">
              {t('house.doors')}
            </Text>
            <View
              style={{
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
                overflow: 'hidden',
              }}
            >
              {overview.doors.map((door, idx) => {
                const DoorIcon = doorIconComponent(door.doorKind, door.open);
                const statusLabel = formatHouseDoorState(door, locale);
                const openWarn = door.open === true || door.locked === false;
                return (
                  <View
                    key={`${door.deviceId}:${door.capabilityId}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                      opacity: door.stale ? 0.55 : 1,
                    }}
                  >
                    <View
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        backgroundColor: theme.colors.sf2,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <DoorIcon size={18} color={theme.colors.ink2} strokeWidth={1.8} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text size={15} weight={600} numberOfLines={1}>
                        {door.name}
                      </Text>
                      <Text size={13} color={openWarn ? theme.colors.warnText : theme.colors.mut}>
                        {statusLabel}
                      </Text>
                    </View>
                    {door.canAct && !door.stale && door.actions.length > 0 ? (
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {door.actions.map((action) => (
                          <Button
                            key={action.kind}
                            label={formatHouseDoorAction(action.kind, locale)}
                            variant="secondary"
                            onPress={() =>
                              onDoorPress(
                                door.deviceId,
                                door.capabilityId,
                                door.name,
                                action.kind,
                                action.asksFirst,
                              )
                            }
                          />
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Technical row */}
        {overview.technical && overview.technical.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Text size={17} weight={700} accessibilityRole="header">
              {t('house.technical')}
            </Text>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingHorizontal: 14,
                paddingVertical: 12,
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
              }}
            >
              <View
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  backgroundColor: theme.colors.sf2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Wrench size={18} color={theme.colors.ink2} strokeWidth={1.8} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600} numberOfLines={2}>
                  {techNames}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {techSub}
                </Text>
              </View>
              <Button
                label={t('house.moreDetail')}
                variant="secondary"
                onPress={() => setSheet({ kind: 'tech' })}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>

      <HouseRoomSheet
        burrow={slug}
        roomId={sheet?.kind === 'room' ? sheet.roomId : null}
        groupName={sheet?.kind === 'room' ? (sheet.groupName ?? groupNameOfRoom(sheet.roomId)) : undefined}
        assistantName={assistantName}
        meName={bootstrap?.me.name}
        reporter={reporter}
        onClose={() => setSheet(null)}
        onToast={toast}
      />

      <HouseTechnicalSheet
        burrow={slug}
        visible={sheet?.kind === 'tech'}
        devices={overview.technical ?? []}
        assistantName={assistantName}
        onClose={() => setSheet(null)}
      />

      <HousePickSheet
        visible={sheet?.kind === 'pick'}
        overview={overview}
        onPin={(ref, label) => void pinForYouTile(ref, label)}
        onClose={() => setSheet(null)}
      />

      <HouseSettingsSheet
        burrow={slug}
        visible={sheet?.kind === 'settings'}
        onClose={() => setSheet(null)}
        onRemoved={() => {
          setSheet(null);
          navigation.navigate('Tabs', { screen: 'ChatRoom' });
        }}
        onToast={toast}
      />

      {/* Door confirmation sheet */}
      <Sheet
        visible={Boolean(confirmDoor && confirmCopy)}
        onClose={() => setConfirmDoor(null)}
        label={confirmCopy?.title ?? ''}
      >
        {confirmDoor && confirmCopy ? (
          <View style={{ paddingHorizontal: 18, paddingBottom: 24, gap: 12 }}>
            <Text size={19} weight={700}>
              {confirmCopy.title}
            </Text>
            <Text size={14.5} color={theme.colors.mut}>
              {confirmCopy.body}
            </Text>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
              <Button
                label={confirmCopy.cancel}
                variant="secondary"
                style={{ flex: 1 }}
                onPress={() => setConfirmDoor(null)}
              />
              <Button
                label={confirmCopy.confirm}
                variant="primary"
                style={{ flex: 1 }}
                onPress={() => {
                  const target = confirmDoor;
                  setConfirmDoor(null);
                  void sendDoorCommand(target);
                }}
              />
            </View>
          </View>
        ) : null}
      </Sheet>
    </Screen>
  );
}
