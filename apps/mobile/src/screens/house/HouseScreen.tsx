import { useIsFocused } from '@react-navigation/native';
import {
  formatHouseDeviceTileStatus,
  formatHouseDoorAction,
  formatHouseDoorConfirm,
  formatHouseDoorState,
  formatHouseError,
  formatHouseName,
  formatHouseRoomLine,
  formatHouseSourceNotAnswering,
  formatHouseSummaryParts,
  formatHouseTechnicalName,
  formatHouseTechnicalNames,
  formatHouseTechnicalTileLines,
  formatHouseTemp,
  houseAlarmArmNotice,
  houseAlarmSummaryLine,
  houseAlarmUrgent,
  houseAlarmWords,
  houseDeviceTileLit,
  houseDoorButtons,
  houseMemberForYouHint,
  houseMemberNotShared,
  houseMembersWords,
  houseNeedsLookLine,
  houseOwnerName,
  houseRefusal,
  houseRoomAlertNote,
  houseRoomLineWithAlert,
  houseTechnicalLineParts,
  houseTileRefKey,
  houseTileRefOf,
} from '@whombat/client/house';
import {
  useHouseDoor,
  useHouseForYouSet,
  useHouseOverview,
  useHouseSceneRunner,
  useHouseTapState,
  useHouseWatchReporter,
} from '@whombat/client/house/react';
import { useBootstrap, useChannelPeople, useMyRole, useSubscription } from '@whombat/client/react';
import {
  HOUSE_FOR_YOU_MAX,
  type HouseDoorActionKind,
  type HouseDoorSummary,
  type HouseTile,
  type HouseTileRef,
  topics,
} from '@whombat/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { useIsOwner } from '../../data/role';
import { showToast } from '../../data/toast';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Screen } from '../../ui/headers';
import { Flame, Plus, Settings, X } from '../../ui/icons';
import { Button, ErrorState } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { usePageFrame } from '../../ui/screenShape';
import { Sheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { TabTop } from '../../ui/topRow';
import { hitSlopFor } from '../../ui/touchTarget';
import { deviceIconComponent, doorIconComponent, HouseSectionLabel, roomIconComponent } from './HouseIcons';
import {
  HouseAlarmCard,
  HouseAlarmTile,
  HouseAlertList,
  HousePeopleSection,
  HouseSceneTile,
} from './HouseLater';
import { HouseMovingNeedsWord } from './HouseMovingScreens';
import { HouseMySharingSheet } from './HouseMySharing';
import { HousePickSheet } from './HousePickSheet';
import { HouseRoomSheet } from './HouseRoomSheet';
import { type HouseSettingsPage, HouseSettingsSheet } from './HouseSettingsSheet';
import { HouseTakeoverCard } from './HouseTakeoverScreens';
import { HouseTechnicalSheet } from './HouseTechnicalSheet';
import { HOUSE_PAGE_GUTTER, HOUSE_TILE_GAP, houseTileWidth } from './tileLayout';

type OpenSheet =
  | { kind: 'room'; roomId: string; groupName?: string }
  | { kind: 'tech' }
  | { kind: 'pick' }
  | { kind: 'settings'; page?: HouseSettingsPage; sub?: 'alarm' }
  | { kind: 'mine' }
  | null;

interface DoorConfirmState {
  deviceId: string;
  capabilityId: string;
  name: string;
  command: HouseDoorActionKind;
}

function RemoveTileButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={16}
      hitSlop={hitSlopFor(32)}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        width: 32,
        height: 32,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <X size={16} color={theme.colors.ink2} strokeWidth={2} />
    </Touchable>
  );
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

  const myRole = useMyRole(slug);
  // A member's page is the owner's as the box projects it for them (what the owner lets them do), without settings.
  const isMember = myRole.known && myRole.role !== 'owner';
  const isOwner = myRole.known && myRole.role === 'owner';
  const ownerName = houseOwnerName(useChannelPeople(isMember ? slug : null).data?.people);
  const mw = houseMembersWords(locale);
  const overviewQuery = useHouseOverview({ params: { burrow: slug } });
  // Only the owner moves devices off Home Assistant, so only the owner is asked about it.
  const owner = useIsOwner();
  const { data: bootstrap } = useBootstrap({ params: { burrow: slug } });
  const agent = bootstrap?.principals.find((p) => p.kind === 'agent');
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
  const taps = useHouseTapState();
  const [tileRowWidth, setTileRowWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const page = usePageFrame();
  const tileWidth = houseTileWidth(tileRowWidth, fontScale, page.right - page.left);

  const [editing, setEditing] = useState(false);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [confirmDoor, setConfirmDoor] = useState<DoorConfirmState | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const toast = useCallback((msg: string) => {
    showToast(msg);
  }, []);
  const scenes = useHouseSceneRunner(slug, locale, toast);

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
    if (isMember && (ref?.status === 404 || ref?.status === 403)) {
      return (
        <Screen>
          <TabTop title={t('house.place')} />
          <View style={{ padding: 20, gap: 12 }}>
            <Text size={14.5} color={theme.colors.mut}>
              {houseMemberNotShared(ownerName, locale)}
            </Text>
          </View>
        </Screen>
      );
    }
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
  const doors = overview.doors ?? [];
  const urgentAlarms = doors.filter(houseAlarmUrgent);
  const calmDoors = doors.filter((door) => !houseAlarmUrgent(door));
  const alarmCard = (door: HouseDoorSummary) => (
    <HouseAlarmCard
      key={`${door.deviceId}:${door.capabilityId}`}
      burrow={slug}
      door={door}
      locale={locale}
      busy={taps.busy(`door:${door.capabilityId}`)}
      canChangeSettings={isOwner && door.isWhombatAlarm === true}
      onCommand={(command, asksFirst) =>
        onDoorPress(door.deviceId, door.capabilityId, door.name, command, asksFirst)
      }
      onSettings={() => setSheet({ kind: 'settings', sub: 'alarm' })}
    />
  );
  const summaryParts = formatHouseSummaryParts(overview.summary, { compact: true, locale });
  const needsLook = houseNeedsLookLine(overview.summary.needsLookCount, locale);
  // A sounding alarm is named before anything else.
  const alarmLine = houseAlarmSummaryLine(doors, locale);
  // Alerts say their times in the house's own time zone.
  const timeZone = bootstrap?.burrow.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const roomSub = (
    room: { temperature: number | null; lightsOn: number },
    roomLine: string | null,
    alertNote: string | null,
    temperature: string | null,
  ) => houseRoomLineWithAlert({ temperature, roomLine, lightsOn: room.lightsOn }, alertNote);

  const sendDoorCommand = async (target: DoorConfirmState) => {
    // Once per door until the box answers: a quick second tap never sends the command twice.
    const res = await taps.runOnce(`door:${target.capabilityId}`, target.command, async () => {
      try {
        return await doorMutation.mutateAsync({
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          action: { kind: 'door', command: target.command },
        });
      } catch (err) {
        const ref = houseRefusal(err);
        toast(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
        throw err;
      }
    });
    if (!res) return;
    if (res.outcome !== 'done') {
      toast(formatHouseError(res.errorCode, locale));
      return;
    }
    // Arming names what it left out and what isn't reporting; the alarm card shows the rest.
    const armNotice = houseAlarmArmNotice(res.bypassedSensors, locale);
    if (armNotice) {
      toast(armNotice);
      return;
    }
    if (!['open', 'close', 'lock', 'unlock'].includes(target.command)) return;
    const key =
      target.command === 'open'
        ? 'house.toast.opened'
        : target.command === 'close'
          ? 'house.toast.closed'
          : target.command === 'lock'
            ? 'house.toast.locked'
            : 'house.toast.unlocked';
    toast(t(key, { name: target.name }));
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

  const removeForYouTile = async (tile: HouseTile) => {
    const dropKey = houseTileRefKey(houseTileRefOf(tile));
    const next: HouseTileRef[] = overview.forYou
      .map(houseTileRefOf)
      .filter((r) => houseTileRefKey(r) !== dropKey);
    await forYouSet.mutateAsync({ tiles: next });
  };

  const pinForYouTile = async (ref: HouseTileRef) => {
    const existing = overview.forYou.map(houseTileRefOf);
    if (existing.length >= HOUSE_FOR_YOU_MAX) return;
    await forYouSet.mutateAsync({ tiles: [...existing, ref] });
    setSheet(null);
  };

  const groupNameOfRoom = (roomId: string): string | undefined =>
    overview.groups.find((g) => g.rooms.some((r) => r.id === roomId))?.name;

  const techNames = formatHouseTechnicalNames(
    (overview.technical ?? []).map((d) => formatHouseName(d.name, d.nameKey, d.nameNumber, null, locale)),
  );
  const techParts = houseTechnicalLineParts(overview.technical ?? [], overview.sourcesNotAnswering, locale);
  const techLine = techParts.join(' · ');
  const techOwnName = formatHouseTechnicalName(overview, locale);
  const techName = techOwnName ?? t('house.technical');

  const confirmCopy = confirmDoor
    ? formatHouseDoorConfirm(confirmDoor.name, confirmDoor.command, locale)
    : null;

  return (
    <Screen>
      <TabTop title={t('house.place')} />
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
        contentContainerStyle={{
          paddingHorizontal: HOUSE_PAGE_GUTTER,
          paddingTop: 12,
          paddingBottom: 28 + bottomRoom,
          gap: 22,
        }}
      >
        {/* Summary line + House settings gear */}
        <View
          style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            {summaryParts.length > 0 || needsLook || alarmLine ? (
              <Text size={13.5} color={theme.colors.mut}>
                {alarmLine ? (
                  <Text size={13.5} weight={600} color={theme.colors.bad}>
                    {summaryParts.length > 0 || needsLook ? `${alarmLine} · ` : alarmLine}
                  </Text>
                ) : null}
                {needsLook ? (
                  <Text size={13.5} color={theme.colors.warnText}>
                    {summaryParts.length > 0 ? `${needsLook} · ` : needsLook}
                  </Text>
                ) : null}
                {summaryParts.join(' · ')}
              </Text>
            ) : null}
          </View>
          {isMember ? null : (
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
          )}
        </View>

        {/* While it sounds or waits to be disarmed, the alarm comes first where nobody can miss it. */}
        {urgentAlarms.length > 0 ? (
          <View style={{ gap: 8 }} accessibilityLabel={houseAlarmWords(locale).title}>
            {urgentAlarms.map(alarmCard)}
          </View>
        ) : null}

        {/* Source-not-answering banner (plain alert with muted left bar) */}
        {downWords ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 14,
              paddingVertical: 12,
              borderRadius: 14,
              backgroundColor: theme.colors.sf,
              borderWidth: 1,
              borderColor: theme.colors.line,
              borderLeftWidth: 3,
              borderLeftColor: theme.colors.mut,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text size={15} weight={600}>
                {downWords.title}
              </Text>
              <Text size={13.5} color={theme.colors.mut}>
                {downWords.subtitle}
              </Text>
            </View>
            {isMember ? null : (
              <Button
                label={downWords.settingsButton}
                variant="secondary"
                onPress={() => setSheet({ kind: 'settings' })}
              />
            )}
          </View>
        ) : null}

        {/* What a move off Home Assistant waits for; the owner's only (the ops refuse anyone else). */}
        <HouseMovingNeedsWord
          burrow={owner ? slug : null}
          onOpenMove={(moveId) => setSheet({ kind: 'settings', page: { kind: 'move', moveId } })}
          onOpenAutomations={() =>
            setSheet({ kind: 'settings', page: { kind: 'haAutomations', sourceId: null } })
          }
        />

        {/* For you (2-column grid matching #samphone-1) */}
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text size={16.5} weight={700} accessibilityRole="header">
              {t('house.forYou')}
            </Text>
            <Button
              label={editing ? t('house.forYouDone') : t('house.forYouChange')}
              accessibilityLabel={`${editing ? t('house.forYouDone') : t('house.forYouChange')}: ${t('house.forYou')}`}
              variant="secondary"
              onPress={() => setEditing((v) => !v)}
            />
          </View>

          {overview.forYou.length === 0 && !editing ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.forYouEmpty')}
            </Text>
          ) : (
            <View
              style={{ flexDirection: 'row', flexWrap: 'wrap', gap: HOUSE_TILE_GAP }}
              onLayout={(e) => setTileRowWidth(e.nativeEvent.layout.width)}
            >
              {overview.forYou.map((tile) => {
                const key = houseTileRefKey(houseTileRefOf(tile));
                if (tile.kind === 'room') {
                  const lit = tile.lightsOn > 0;
                  const RoomIcon = roomIconComponent(tile.icon);
                  const alertNote = houseRoomAlertNote(tile.alert ? [tile.alert] : null, locale);
                  const roomLine = roomSub(
                    tile,
                    formatHouseRoomLine(tile, locale),
                    alertNote,
                    tile.temperature != null
                      ? formatHouseTemp(tile.temperature, tile.tempUnit, { locale })
                      : null,
                  );
                  const inner = (
                    <View style={{ flex: 1, justifyContent: 'space-between', gap: 8 }}>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'flex-start',
                            gap: 8,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <View
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 9,
                              backgroundColor: lit ? theme.house.litDot : theme.colors.sf2,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <RoomIcon
                              size={17}
                              color={lit ? theme.house.litDotInk : theme.colors.ink2}
                              strokeWidth={1.8}
                            />
                          </View>
                          <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
                            {tile.name}
                          </Text>
                        </View>
                        {editing ? (
                          <RemoveTileButton
                            label={t('house.forYouRemove', { name: tile.name })}
                            onPress={() => void removeForYouTile(tile)}
                          />
                        ) : null}
                      </View>
                      <Text
                        size={13}
                        lh={1.35}
                        color={
                          alertNote ? theme.colors.warnText : lit ? theme.house.litInk : theme.colors.mut
                        }
                        numberOfLines={2}
                      >
                        {roomLine}
                      </Text>
                    </View>
                  );
                  return (
                    <View
                      key={key}
                      style={{
                        width: tileWidth,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: lit ? 'transparent' : theme.colors.line,
                        backgroundColor: lit ? theme.house.lit : theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        overflow: 'hidden',
                      }}
                    >
                      {editing ? (
                        <View style={{ minHeight: 112, padding: 12 }}>{inner}</View>
                      ) : (
                        <Touchable
                          onPress={() =>
                            setSheet({
                              kind: 'room',
                              roomId: tile.roomId,
                              groupName: groupNameOfRoom(tile.roomId),
                            })
                          }
                          feedback="wash"
                          ringRadius={16}
                          accessibilityRole="button"
                          accessibilityLabel={`${tile.name}${roomLine ? `, ${roomLine}` : ''}`}
                          style={{ minHeight: 112, padding: 12 }}
                        >
                          {inner}
                        </Touchable>
                      )}
                    </View>
                  );
                }

                if (tile.kind === 'scene') {
                  return (
                    <HouseSceneTile
                      key={key}
                      tile={tile}
                      locale={locale}
                      width={tileWidth}
                      editing={editing}
                      stale={haDown || !scenes.available}
                      busy={scenes.busy(tile.sceneId)}
                      onRun={() => void scenes.run(tile.sceneId, tile.name)}
                      corner={
                        <RemoveTileButton
                          label={t('house.forYouRemove', { name: tile.name })}
                          onPress={() => void removeForYouTile(tile)}
                        />
                      }
                    />
                  );
                }

                if (tile.kind === 'technical') {
                  // About as many characters as the tile's line holds at this text size (13pt, 12pt padding each side).
                  const lineChars =
                    typeof tileWidth === 'number'
                      ? Math.floor((tileWidth - 26) / (7.2 * fontScale))
                      : undefined;
                  const lines = formatHouseTechnicalTileLines(tile, locale, {
                    gridAnswering: !haDown,
                    lineChars,
                    maxLines: 3,
                  });
                  const sub = lines.join(', ');
                  const inner = (
                    <View style={{ flex: 1, justifyContent: 'space-between', gap: 8 }}>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'flex-start',
                            gap: 8,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <View
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 9,
                              backgroundColor: theme.colors.sf2,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Flame size={17} color={theme.colors.ink2} strokeWidth={1.8} />
                          </View>
                          <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
                            {techName}
                          </Text>
                        </View>
                        {editing ? (
                          <RemoveTileButton
                            label={t('house.forYouRemove', { name: techName })}
                            onPress={() => void removeForYouTile(tile)}
                          />
                        ) : null}
                      </View>
                      <View>
                        {lines.map((line) => (
                          <Text key={line} size={13} lh={1.35} color={theme.colors.mut} numberOfLines={1}>
                            {line}
                          </Text>
                        ))}
                      </View>
                    </View>
                  );
                  return (
                    <View
                      key={key}
                      style={{
                        width: tileWidth,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: theme.colors.line,
                        backgroundColor: theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        overflow: 'hidden',
                      }}
                    >
                      {editing ? (
                        <View style={{ minHeight: 112, padding: 12 }}>{inner}</View>
                      ) : (
                        <Touchable
                          onPress={() => setSheet({ kind: 'tech' })}
                          feedback="wash"
                          ringRadius={16}
                          accessibilityRole="button"
                          accessibilityLabel={`${techName}${sub ? `, ${sub}` : ''}`}
                          style={{ minHeight: 112, padding: 12 }}
                        >
                          {inner}
                        </Touchable>
                      )}
                    </View>
                  );
                }

                if (tile.kind === 'door' && tile.doorKind === 'alarm') {
                  const doorKey = `door:${tile.capabilityId}`;
                  return (
                    <HouseAlarmTile
                      key={key}
                      burrow={slug}
                      tile={tile}
                      doors={doors}
                      locale={locale}
                      width={tileWidth}
                      editing={editing}
                      busy={taps.busy(doorKey)}
                      pending={taps.entries[doorKey]?.pending === true}
                      removeButton={
                        <RemoveTileButton
                          label={t('house.forYouRemove', { name: tile.name })}
                          onPress={() => void removeForYouTile(tile)}
                        />
                      }
                      onCommand={(command, asksFirst) =>
                        onDoorPress(tile.deviceId, tile.capabilityId, tile.name, command, asksFirst)
                      }
                    />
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
                  const buttons = houseDoorButtons(tile);
                  const primaryAction = buttons.actions[0] ?? null;
                  const doorKey = `door:${tile.capabilityId}`;
                  return (
                    <View
                      key={key}
                      style={{
                        width: tileWidth,
                        minHeight: 112,
                        borderRadius: 16,
                        borderWidth: 1,
                        borderColor: theme.colors.line,
                        backgroundColor: theme.colors.sf,
                        opacity: tile.stale ? 0.55 : 1,
                        padding: 12,
                        gap: 8,
                        justifyContent: 'space-between',
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'flex-start',
                            gap: 8,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <View
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 9,
                              backgroundColor: theme.colors.sf2,
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <DoorIcon size={17} color={theme.colors.ink2} strokeWidth={1.8} />
                          </View>
                          <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
                            {tile.name}
                          </Text>
                        </View>
                        {editing ? (
                          <RemoveTileButton
                            label={t('house.forYouRemove', { name: tile.name })}
                            onPress={() => void removeForYouTile(tile)}
                          />
                        ) : null}
                      </View>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                        }}
                      >
                        <Text
                          size={13}
                          color={openWarn ? theme.colors.warnText : theme.colors.mut}
                          style={{ flex: 1 }}
                        >
                          {statusLabel}
                        </Text>
                        {!editing && primaryAction ? (
                          <Button
                            label={formatHouseDoorAction(primaryAction.kind, locale)}
                            accessibilityLabel={`${formatHouseDoorAction(primaryAction.kind, locale)}: ${tile.name}`}
                            variant="secondary"
                            disabled={buttons.disabled || taps.busy(doorKey)}
                            busy={taps.entries[doorKey]?.pending === true}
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
                    </View>
                  );
                }

                if (tile.kind !== 'device') return null;

                // Device tile
                const name = formatHouseName(tile.name, tile.nameKey, tile.nameNumber, null, locale);
                const lit = houseDeviceTileLit(tile);
                const statusWord = formatHouseDeviceTileStatus(tile, locale);
                const DeviceIcon = deviceIconComponent(tile.capabilityKind);
                const inner = (
                  <View style={{ flex: 1, justifyContent: 'space-between', gap: 8 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'flex-start',
                          gap: 8,
                          flex: 1,
                          minWidth: 0,
                        }}
                      >
                        <View
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 9,
                            backgroundColor: lit ? theme.house.litDot : theme.colors.sf2,
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <DeviceIcon
                            size={17}
                            color={lit ? theme.house.litDotInk : theme.colors.ink2}
                            strokeWidth={1.8}
                          />
                        </View>
                        <Text size={14} weight={600} lh={1.2} numberOfLines={2} style={{ flex: 1 }}>
                          {name}
                        </Text>
                      </View>
                      {editing ? (
                        <RemoveTileButton
                          label={t('house.forYouRemove', { name })}
                          onPress={() => void removeForYouTile(tile)}
                        />
                      ) : null}
                    </View>
                    <Text size={13} color={lit ? theme.house.litInk : theme.colors.mut}>
                      {statusWord}
                    </Text>
                  </View>
                );
                return (
                  <View
                    key={key}
                    style={{
                      width: tileWidth,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: lit ? 'transparent' : theme.colors.line,
                      backgroundColor: lit ? theme.house.lit : theme.colors.sf,
                      opacity: tile.stale ? 0.55 : 1,
                      overflow: 'hidden',
                    }}
                  >
                    {editing ? (
                      <View style={{ minHeight: 112, padding: 12 }}>{inner}</View>
                    ) : (
                      <Touchable
                        onPress={() => {
                          if (tile.roomId) {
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
                        accessibilityLabel={name}
                        style={{ minHeight: 112, padding: 12 }}
                      >
                        {inner}
                      </Touchable>
                    )}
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
                    width: tileWidth,
                    minHeight: 112,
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

          {editing ? (
            <Text size={13} color={theme.colors.mut}>
              {isMember ? mw.page.editHint : t('house.forYouEditHint')}
            </Text>
          ) : isMember ? (
            <Text size={13} color={theme.colors.mut}>
              {houseMemberForYouHint(ownerName, locale)}
            </Text>
          ) : null}
        </View>

        <HouseAlertList
          overview={overview}
          locale={locale}
          timeZone={timeZone}
          onShow={(line) => {
            if (line.roomId) {
              setSheet({ kind: 'room', roomId: line.roomId, groupName: groupNameOfRoom(line.roomId) });
            }
          }}
        />

        <HouseTakeoverCard
          burrow={owner ? slug : null}
          onTakeOver={(offer) => setSheet({ kind: 'settings', page: { kind: 'takeover', offer } })}
        />

        <HousePeopleSection
          people={overview.people}
          meId={bootstrap?.me.id}
          locale={locale}
          onOpenMine={() => setSheet({ kind: 'mine' })}
        />

        {/* Rooms by group (rlist cards matching #samphone-1) */}
        <View style={{ gap: 14 }}>
          <Text size={16.5} weight={700} accessibilityRole="header">
            {t('house.rooms')}
          </Text>
          {overview.groups.map((group) => (
            <View key={group.id} style={{ gap: 8 }}>
              <HouseSectionLabel>{group.name}</HouseSectionLabel>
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
                  const alertNote = houseRoomAlertNote(room.alerts, locale);
                  // The temperature sits at the row's end, so the line leaves it out.
                  const line = roomSub(room, formatHouseRoomLine(room, locale), alertNote, null);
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
                        paddingVertical: 11,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                        opacity: room.stale ? 0.55 : 1,
                      }}
                    >
                      <View
                        style={{
                          width: 32,
                          height: 32,
                          borderRadius: 9,
                          backgroundColor: lit ? theme.house.litDot : theme.colors.sf2,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <RoomIcon
                          size={17}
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
                            size={12.5}
                            color={
                              alertNote ? theme.colors.warnText : lit ? theme.house.litInk : theme.colors.mut
                            }
                            numberOfLines={1}
                          >
                            {line}
                          </Text>
                        ) : null}
                      </View>
                      {room.temperature != null ? (
                        <Text mono size={13} color={theme.colors.mut}>
                          {formatHouseTemp(room.temperature, room.tempUnit, { locale })}
                        </Text>
                      ) : null}
                    </Touchable>
                  );
                })}
              </View>
            </View>
          ))}
        </View>

        {/* Doors and gates (one card per door matching #samphone-1) */}
        {calmDoors.length > 0 ? (
          <View style={{ gap: 10 }}>
            <Text size={16.5} weight={700} accessibilityRole="header">
              {t('house.doors')}
            </Text>
            <View style={{ gap: 8 }}>
              {calmDoors.map((door) => {
                if (door.doorKind === 'alarm') return alarmCard(door);
                const DoorIcon = doorIconComponent(door.doorKind, door.open);
                const statusLabel = formatHouseDoorState(door, locale);
                const openWarn = door.open === true || door.locked === false;
                const buttons = houseDoorButtons(door);
                const doorKey = `door:${door.capabilityId}`;
                return (
                  <View
                    key={`${door.deviceId}:${door.capabilityId}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 10,
                      backgroundColor: theme.colors.sf,
                      borderRadius: 14,
                      borderWidth: 1,
                      borderColor: theme.colors.line,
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
                      <Text size={14.5} weight={600} numberOfLines={1}>
                        {door.name}
                      </Text>
                      <Text size={12.5} color={openWarn ? theme.colors.warnText : theme.colors.mut}>
                        {statusLabel}
                      </Text>
                    </View>
                    {buttons.actions.length > 0 ? (
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {buttons.actions.map((action) => (
                          <Button
                            key={action.kind}
                            label={formatHouseDoorAction(action.kind, locale)}
                            accessibilityLabel={`${formatHouseDoorAction(action.kind, locale)}: ${door.name}`}
                            variant="secondary"
                            disabled={buttons.disabled || taps.busy(doorKey)}
                            busy={taps.entries[doorKey]?.pending === true}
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
            <Text size={16.5} weight={700} accessibilityRole="header">
              {t('house.technical')}
            </Text>
            {/* More detail under the words, not beside them: on a phone the names of five devices beside a button
                take a line each, and with large text break inside their words. */}
            <View
              style={{
                gap: 10,
                paddingHorizontal: 14,
                paddingVertical: 12,
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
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
                  <Flame size={18} color={theme.colors.ink2} strokeWidth={1.8} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={15} weight={600}>
                    {techNames}
                  </Text>
                  <Text size={13} color={theme.colors.mut}>
                    {techLine}
                  </Text>
                </View>
              </View>
              <View style={{ alignSelf: 'flex-start', marginLeft: 46 }}>
                <Button
                  label={t('house.moreDetail')}
                  variant="secondary"
                  onPress={() => setSheet({ kind: 'tech' })}
                />
              </View>
            </View>
          </View>
        ) : null}
      </ScrollView>

      <HouseRoomSheet
        burrow={slug}
        roomId={sheet?.kind === 'room' ? sheet.roomId : null}
        groupName={sheet?.kind === 'room' ? (sheet.groupName ?? groupNameOfRoom(sheet.roomId)) : undefined}
        assistantName={assistantName}
        agent={agent}
        meName={bootstrap?.me.name}
        reporter={reporter}
        member={isMember}
        onClose={() => setSheet(null)}
        onToast={toast}
      />

      <HouseTechnicalSheet
        burrow={slug}
        visible={sheet?.kind === 'tech'}
        devices={overview.technical ?? []}
        name={techOwnName}
        line={techParts[0] ?? ''}
        assistantName={assistantName}
        agent={agent}
        member={isMember}
        onClose={() => setSheet(null)}
      />

      <HousePickSheet
        burrow={slug}
        member={isMember}
        visible={sheet?.kind === 'pick'}
        overview={overview}
        onPin={(ref) => void pinForYouTile(ref)}
        onClose={() => setSheet(null)}
      />

      <HouseMySharingSheet
        burrow={slug}
        visible={sheet?.kind === 'mine'}
        locale={locale}
        owner={!isMember}
        onClose={() => setSheet(null)}
      />

      <HouseSettingsSheet
        burrow={slug}
        visible={sheet?.kind === 'settings' && !isMember}
        initialPage={sheet?.kind === 'settings' ? (sheet.page ?? null) : null}
        initialSub={sheet?.kind === 'settings' ? sheet.sub : undefined}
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
