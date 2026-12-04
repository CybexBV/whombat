import {
  formatHouseError,
  formatHouseHvacMode,
  formatHouseName,
  formatHousePower,
  formatHouseReadingRow,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseTemp,
  houseAlertLines,
  houseRefusal,
  houseRoomSheetEmpty,
  houseRoomSheetSections,
  isHouseSetting,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDevicePages,
  useHouseRoomWatch,
  useHouseSceneRunner,
  useHouseTapState,
  useHouseTimeZone,
} from '@whombat/client/house/react';
import {
  houseDeviceFromHomeAssistant,
  houseHistoryAvailable,
  houseReadingHasHistory,
} from '@whombat/client/house-history';
import { useBootstrap, useMyRole, useSessionProtocol } from '@whombat/client/react';
import type { HouseWatchReporter } from '@whombat/client/session';
import type { Principal, ProjectedHouseCapability, ProjectedHouseDevice } from '@whombat/core';
import { Fragment, useEffect, useState } from 'react';
import { Platform, Switch, View } from 'react-native';
import { PrincipalAvatar, WhombatAvatar } from '../../avatars/Avatars';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronLeft, ChevronRight, Minus, Plus } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HouseCapabilityHistoryChart } from './HouseCapabilityHistoryChart';
import { HouseSectionLabel, roomIconComponent } from './HouseIcons';
import { HouseRoomScenes, HouseRoomStills } from './HouseLater';
import { HouseSettingRow } from './HouseSettingRow';
import { houseLightLine } from './lightLine';

export function formatReadingValue(cap: ProjectedHouseCapability, locale: string): string {
  const s = cap.state;
  if (!s.available) return formatHouseStatus({ kind: 'unavailable' }, locale);
  if (s.temperature != null) {
    return formatHouseTemp(s.temperature, cap.meta.unit === '°F' ? 'F' : 'C', { locale });
  }
  if (s.powerW != null) return formatHousePower(s.powerW, { locale });
  if (typeof s.value === 'number') {
    return formatHouseStatus(
      { kind: 'reading', value: s.value, ...(s.unit ? { unit: s.unit } : {}) },
      locale,
    );
  }
  if (typeof s.value === 'string' && s.value.trim()) return s.value;
  if (typeof s.value === 'boolean') return formatHouseStatus({ kind: s.value ? 'on' : 'off' }, locale);
  if (s.on != null) return formatHouseStatus({ kind: s.on ? 'on' : 'off' }, locale);
  return formatHouseStatus({ kind: 'unavailable' }, locale);
}

/** The back button, title and line at the top of a device's page or one of its readings. */
function HouseDetailHeader({ title, sub, onBack }: { title: string; sub: string; onBack: () => void }) {
  const { t } = useMobileT();
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Touchable
        onPress={onBack}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={t('house.device.backToRoom')}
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
        <ChevronLeft size={20} color={theme.colors.ink} strokeWidth={1.9} />
      </Touchable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={19} weight={700} numberOfLines={1}>
          {title}
        </Text>
        <Text size={13} color={theme.colors.mut} numberOfLines={1}>
          {sub}
        </Text>
      </View>
    </View>
  );
}

/** Paged readings list for a single device (room device or Technical device). */
export function HouseDeviceDetailView({
  burrow,
  deviceId,
  onBack,
}: {
  burrow: string;
  deviceId: string;
  onBack: () => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const detail = useHouseDevicePages(burrow, deviceId);
  const historyOn = houseHistoryAvailable(useSessionProtocol());
  const owner = useMyRole(burrow).role === 'owner';
  const houseZone = useHouseTimeZone(burrow);
  const [readingId, setReadingId] = useState<string | null>(null);
  const name = detail.device
    ? formatHouseName(detail.device.name, detail.device.nameKey, detail.device.nameNumber, null, locale)
    : t('house.moreDetail');
  const reading = readingId ? (detail.allReadings.find((c) => c.id === readingId) ?? null) : null;

  if (reading && detail.device) {
    const label = formatHouseName(reading.name, reading.nameKey, reading.nameNumber, reading.phase, locale);
    return (
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 12 }}>
        <HouseDetailHeader title={label} sub={name} onBack={() => setReadingId(null)} />
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingVertical: 11,
          }}
        >
          <Text size={15} weight={600} style={{ flex: 1, minWidth: 0 }}>
            {t('house.tech.now')}
          </Text>
          <Text mono size={14} color={theme.colors.mut}>
            {formatReadingValue(reading, locale)}
          </Text>
        </View>
        <HouseCapabilityHistoryChart
          burrow={burrow}
          deviceId={detail.device.id}
          capabilityId={reading.id}
          name={label}
          timeZone={houseZone}
          canImportFromHa={owner && houseDeviceFromHomeAssistant(detail.allReadings)}
        />
      </SheetScrollView>
    );
  }

  return (
    <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 12 }}>
      <HouseDetailHeader
        title={name}
        sub={t('house.device.count', { count: detail.totalReadings })}
        onBack={onBack}
      />
      <HouseSectionLabel>{t('house.device.allReadings')}</HouseSectionLabel>

      {detail.isLoading ? (
        <Text size={14} color={theme.colors.mut}>
          {t('house.loading')}
        </Text>
      ) : (
        <View>
          {detail.allReadings.map((cap, idx) => {
            const label = formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale);
            // A setting (a choice or a number) changes here; everything else is a reading.
            return detail.device && isHouseSetting(cap) ? (
              <HouseSettingRow
                key={cap.id}
                burrow={burrow}
                deviceId={detail.device.id}
                cap={cap}
                label={label}
                locale={locale}
                first={idx === 0}
                disabled={detail.sourcesNotAnswering.length > 0}
              />
            ) : historyOn && houseReadingHasHistory(cap) ? (
              // A reading with a history opens its page: the value now, then how it went.
              <Touchable
                key={cap.id}
                onPress={() => setReadingId(cap.id)}
                feedback="wash"
                ringRadius={0}
                accessibilityRole="button"
                accessibilityLabel={`${label}, ${formatReadingValue(cap, locale)}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  minHeight: 44,
                  paddingVertical: 11,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={15} weight={600}>
                    {label}
                  </Text>
                </View>
                <Text mono size={14} color={theme.colors.mut}>
                  {formatReadingValue(cap, locale)}
                </Text>
                <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.9} />
              </Touchable>
            ) : (
              <View
                key={cap.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  paddingVertical: 11,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={15} weight={600}>
                    {label}
                  </Text>
                </View>
                <Text mono size={14} color={theme.colors.mut}>
                  {formatReadingValue(cap, locale)}
                </Text>
              </View>
            );
          })}
        </View>
      )}

      {detail.hasMore ? (
        <Button
          label={t('house.device.loadMore')}
          variant="secondary"
          busy={detail.isFetching}
          onPress={detail.more}
        />
      ) : null}
    </SheetScrollView>
  );
}

export interface HouseRoomSheetProps {
  burrow: string;
  roomId: string | null;
  groupName?: string | undefined;
  assistantName: string;
  agent?: Principal | undefined;
  meName?: string | undefined;
  reporter: HouseWatchReporter | null;
  /** A member's sheet: no “ask the assistant” note, which is the owner's. */
  member?: boolean;
  onClose: () => void;
  onToast: (message: string) => void;
}

export function HouseRoomSheet({
  burrow,
  roomId,
  groupName,
  assistantName,
  agent,
  meName,
  reporter,
  member = false,
  onClose,
  onToast,
}: HouseRoomSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const roomQuery = useHouseRoomWatch(burrow, roomId, reporter);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  // Alerts say their times in the house's own time zone.
  const timeZone = bootstrap?.burrow.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const act = useHouseAct(burrow);
  const taps = useHouseTapState();
  const sceneRunner = useHouseSceneRunner(burrow, locale, onToast);
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);
  const [pickingModeCapId, setPickingModeCapId] = useState<string | null>(null);

  useEffect(() => {
    if (!roomId) {
      setDetailDeviceId(null);
      setPickingModeCapId(null);
    }
  }, [roomId]);

  const room = roomQuery.room;
  const downSource = roomQuery.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const stale = Boolean(room?.stale || downSource);

  const sections = houseRoomSheetSections(roomQuery.devices);
  const roomAlerts = houseAlertLines(roomQuery.pages[0]?.alerts, locale, { timeZone });
  const { lights, covers, climates, controls, readings } = sections;
  // Devices whose own section has no More detail of its own (a light, a thermostat) get one after the sections.
  const readingDeviceIds = new Set(readings.map((r) => r.device.id));
  const devicesWithExtra = roomQuery.devices.filter(
    (d) => d.extraReadingCount > 0 && !readingDeviceIds.has(d.id),
  );

  const runAction = async (
    key: string,
    device: ProjectedHouseDevice,
    cap: ProjectedHouseCapability,
    optimistic: unknown,
    action: Parameters<typeof act.mutateAsync>[0]['action'],
  ) => {
    try {
      const res = await taps.run(key, optimistic, () =>
        act.mutateAsync({ deviceId: device.id, capabilityId: cap.id, action }),
      );
      if (res && res.outcome !== 'done') {
        onToast(formatHouseError(res.errorCode, locale));
      }
    } catch (err) {
      const ref = houseRefusal(err);
      onToast(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
    }
  };

  const RoomIcon = roomIconComponent(room?.icon);
  const subParts = [
    groupName,
    room?.temperature != null ? formatHouseTemp(room.temperature, room.tempUnit, { locale }) : null,
    downWords?.lastHeard,
  ].filter(Boolean);

  return (
    <Sheet visible={Boolean(roomId)} onClose={onClose} label={room?.name ?? t('house.rooms')} maxHeight="90%">
      {detailDeviceId ? (
        <HouseDeviceDetailView
          burrow={burrow}
          deviceId={detailDeviceId}
          onBack={() => setDetailDeviceId(null)}
        />
      ) : (
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 11,
                backgroundColor: theme.colors.sf2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <RoomIcon size={20} color={theme.colors.ink2} strokeWidth={1.8} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={22} weight={700} numberOfLines={1}>
                {room?.name ?? t('house.loading')}
              </Text>
              {subParts.length > 0 ? (
                <Text size={13} color={theme.colors.mut}>
                  {subParts.join(' · ')}
                </Text>
              ) : null}
            </View>
          </View>

          {roomQuery.isLoading && !room ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.loading')}
            </Text>
          ) : null}

          <View style={{ gap: 16, opacity: stale ? 0.55 : 1 }}>
            {lights.length > 0 ? (
              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.room.lights')}</HouseSectionLabel>
                <View>
                  {lights.map(({ device, cap }, idx) => {
                    const tap = taps.entries[cap.id];
                    const isOn =
                      typeof tap?.optimistic === 'boolean' ? tap.optimistic : cap.state.on === true;
                    const name = formatHouseName(
                      cap.name || device.name,
                      cap.nameKey ?? device.nameKey,
                      cap.nameNumber ?? device.nameNumber,
                      cap.phase,
                      locale,
                    );
                    const causeText = houseLightLine(cap, isOn, locale, meName);
                    const tapErr =
                      tap?.outcome?.kind === 'failed'
                        ? formatHouseError(tap.outcome.errorCode, locale, { reason: tap.outcome.reason })
                        : null;
                    const subtitle = tap?.pending ? t('house.loading') : (tapErr ?? causeText);
                    return (
                      <View
                        key={cap.id}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          paddingVertical: 10,
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text size={15} weight={600}>
                            {name}
                          </Text>
                          <Text
                            size={12.5}
                            color={tapErr ? theme.colors.bad : isOn ? theme.house.litInk : theme.colors.mut}
                          >
                            {subtitle}
                          </Text>
                        </View>
                        {!stale && cap.canAct && cap.available && !cap.state.stale ? (
                          <View style={{ minHeight: 44, justifyContent: 'center' }}>
                            <Switch
                              value={isOn}
                              disabled={Boolean(tap?.pending)}
                              accessibilityLabel={name}
                              onValueChange={(next) =>
                                void runAction(cap.id, device, cap, next, {
                                  kind: next ? 'turn_on' : 'turn_off',
                                })
                              }
                              accessibilityRole="switch"
                              {...switchColors(theme, isOn)}
                              // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                              style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {covers.length > 0 ? (
              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.room.blinds')}</HouseSectionLabel>
                <View>
                  {covers.map(({ device, cap }, idx) => {
                    const tap = taps.entries[cap.id];
                    const name = formatHouseName(
                      cap.name || device.name,
                      cap.nameKey ?? device.nameKey,
                      cap.nameNumber ?? device.nameNumber,
                      cap.phase,
                      locale,
                    );
                    const statusLabel = cap.state.coverState
                      ? formatHouseStatus(
                          {
                            kind: 'cover',
                            state: cap.state.coverState,
                            ...(cap.state.position != null ? { position: cap.state.position } : {}),
                          },
                          locale,
                        )
                      : formatHouseStatus({ kind: 'unavailable' }, locale);
                    const canMove = !stale && cap.canAct && cap.available && !cap.state.stale;
                    const busy = Boolean(tap?.pending);
                    return (
                      <View
                        key={cap.id}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          paddingVertical: 10,
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text size={15} weight={600}>
                            {name}
                          </Text>
                          <Text size={12.5} color={theme.colors.mut}>
                            {busy ? t('house.loading') : statusLabel}
                          </Text>
                        </View>
                        {canMove ? (
                          <View style={{ flexDirection: 'row', gap: 6 }}>
                            <Button
                              label={t('house.room.close')}
                              variant="secondary"
                              disabled={busy}
                              onPress={() =>
                                void runAction(cap.id, device, cap, 'closed', {
                                  kind: 'set_cover',
                                  command: 'close',
                                })
                              }
                            />
                            {cap.meta.supportsStop !== false ? (
                              <Button
                                label={t('house.room.stop')}
                                variant="secondary"
                                disabled={busy}
                                onPress={() =>
                                  void runAction(cap.id, device, cap, 'stopped', {
                                    kind: 'set_cover',
                                    command: 'stop',
                                  })
                                }
                              />
                            ) : null}
                            {cap.state.coverState === 'closed' ? (
                              <Button
                                label={t('house.room.open')}
                                variant="secondary"
                                disabled={busy}
                                onPress={() =>
                                  void runAction(cap.id, device, cap, 'open', {
                                    kind: 'set_cover',
                                    command: 'open',
                                  })
                                }
                              />
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {climates.length > 0 ? (
              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.room.temperature')}</HouseSectionLabel>
                <View>
                  {climates.map(({ device, cap }, idx) => {
                    const tap = taps.entries[cap.id];
                    const modeTap = taps.entries[`${cap.id}:mode`];
                    const unit = cap.meta.unit === '°F' ? 'F' : 'C';
                    const step = cap.meta.step ?? (unit === 'F' ? 1 : 0.5);
                    const min = cap.climateLimits?.minTemp ?? cap.meta.min ?? 5;
                    const max = cap.climateLimits?.maxTemp ?? cap.meta.max ?? 30;
                    const current = cap.state.temperature ?? room?.temperature ?? null;
                    const target =
                      typeof tap?.optimistic === 'number'
                        ? tap.optimistic
                        : (cap.state.targetTemp ?? current ?? 20);
                    const currentMode =
                      typeof modeTap?.optimistic === 'string'
                        ? modeTap.optimistic
                        : (cap.state.hvacMode ?? 'heat');
                    const modes = cap.meta.hvacModes ?? [];
                    const canStep = !stale && cap.canAct && cap.available && !cap.state.stale;
                    const canMode = !stale && Boolean(cap.canActMode) && cap.available && !cap.state.stale;
                    const nowLine =
                      current != null
                        ? t('house.room.tempNow', {
                            temp: formatHouseTemp(current, unit, { decimals: 1, locale }),
                          })
                        : formatHouseTemp(target, unit, { decimals: 1, locale });
                    // What heats the room, as the source names it (“Floor heating”).
                    const climateSub = formatHouseName(
                      device.name,
                      device.nameKey,
                      device.nameNumber,
                      null,
                      locale,
                    );
                    const stepTemp = (delta: number) => {
                      const next = Math.round((target + delta) * 10) / 10;
                      if (next < min || next > max) return;
                      void runAction(cap.id, device, cap, next, {
                        kind: 'set_temperature',
                        temperature: next,
                      });
                    };
                    const pickingMode = pickingModeCapId === cap.id;
                    return (
                      <Fragment key={cap.id}>
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            paddingVertical: 10,
                            borderTopWidth: idx === 0 ? 0 : 1,
                            borderTopColor: theme.colors.line,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text size={15} weight={600}>
                              {nowLine}
                            </Text>
                            <Text size={12.5} color={theme.colors.mut}>
                              {climateSub}
                            </Text>
                          </View>
                          {canStep ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Touchable
                                disabled={Boolean(tap?.pending) || target - step < min}
                                onPress={() => stepTemp(-step)}
                                feedback="wash"
                                ringRadius={10}
                                accessibilityRole="button"
                                accessibilityLabel={t('house.room.cooler')}
                                style={{
                                  minWidth: 44,
                                  minHeight: 44,
                                  borderRadius: 10,
                                  borderWidth: 1,
                                  borderColor: theme.colors.line2,
                                  backgroundColor: theme.colors.bg,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <Minus size={18} color={theme.colors.ink} strokeWidth={2} />
                              </Touchable>
                              <Text mono size={14} weight={500} style={{ minWidth: 50, textAlign: 'center' }}>
                                {formatHouseTemp(target, unit, { decimals: 1, locale })}
                              </Text>
                              <Touchable
                                disabled={Boolean(tap?.pending) || target + step > max}
                                onPress={() => stepTemp(step)}
                                feedback="wash"
                                ringRadius={10}
                                accessibilityRole="button"
                                accessibilityLabel={t('house.room.warmer')}
                                style={{
                                  minWidth: 44,
                                  minHeight: 44,
                                  borderRadius: 10,
                                  borderWidth: 1,
                                  borderColor: theme.colors.line2,
                                  backgroundColor: theme.colors.bg,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                <Plus size={18} color={theme.colors.ink} strokeWidth={2} />
                              </Touchable>
                            </View>
                          ) : (
                            <Text mono size={14} color={theme.colors.mut}>
                              {t('house.room.setTo', {
                                temp: formatHouseTemp(target, unit, { decimals: 1, locale }),
                              })}
                            </Text>
                          )}
                        </View>
                        {modes.length > 0 ? (
                          <View
                            style={{
                              gap: 10,
                              paddingVertical: 10,
                              borderTopWidth: 1,
                              borderTopColor: theme.colors.line,
                            }}
                          >
                            <View
                              style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                              }}
                            >
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Text size={15} weight={600}>
                                  {t('house.room.mode')}
                                </Text>
                                <Text size={12.5} color={theme.colors.mut}>
                                  {formatHouseHvacMode(currentMode, locale)}
                                </Text>
                              </View>
                              <Button
                                label={t('house.forYouChange')}
                                variant="secondary"
                                disabled={!canMode || Boolean(modeTap?.pending)}
                                onPress={() => setPickingModeCapId((cur) => (cur === cap.id ? null : cap.id))}
                              />
                            </View>
                            {pickingMode && canMode ? (
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {modes.map((m) => (
                                  <Button
                                    key={m}
                                    label={formatHouseHvacMode(m, locale)}
                                    variant={currentMode === m ? 'primary' : 'secondary'}
                                    disabled={Boolean(modeTap?.pending)}
                                    onPress={() => {
                                      setPickingModeCapId(null);
                                      void runAction(`${cap.id}:mode`, device, cap, m, {
                                        kind: 'set_climate_mode',
                                        mode: m,
                                      });
                                    }}
                                  />
                                ))}
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {controls.length > 0 ? (
              <View style={{ gap: 6 }}>
                <HouseSectionLabel>{t('house.room.controls')}</HouseSectionLabel>
                <View>
                  {controls.map(({ device, cap }, idx) => {
                    const tap = taps.entries[cap.id];
                    const isOn =
                      typeof tap?.optimistic === 'boolean' ? tap.optimistic : cap.state.on === true;
                    const name = formatHouseName(
                      cap.name || device.name,
                      cap.nameKey ?? device.nameKey,
                      cap.nameNumber ?? device.nameNumber,
                      cap.phase,
                      locale,
                    );
                    const canDo = !stale && cap.canAct && cap.available && !cap.state.stale;
                    if (isHouseSetting(cap)) {
                      return (
                        <HouseSettingRow
                          key={cap.id}
                          burrow={burrow}
                          deviceId={device.id}
                          cap={cap}
                          label={name}
                          locale={locale}
                          first={idx === 0}
                          disabled={stale}
                        />
                      );
                    }
                    return (
                      <View
                        key={cap.id}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          paddingVertical: 10,
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text size={15} weight={600}>
                            {name}
                          </Text>
                          <Text size={12.5} color={theme.colors.mut}>
                            {formatReadingValue(cap, locale)}
                          </Text>
                        </View>
                        {canDo ? (
                          cap.kind === 'button' ? (
                            <Button
                              label={t('house.room.press')}
                              variant="secondary"
                              disabled={Boolean(tap?.pending)}
                              onPress={() => void runAction(cap.id, device, cap, true, { kind: 'press' })}
                            />
                          ) : (
                            <View style={{ minHeight: 44, justifyContent: 'center' }}>
                              <Switch
                                value={isOn}
                                disabled={Boolean(tap?.pending)}
                                accessibilityLabel={name}
                                onValueChange={(next) =>
                                  void runAction(cap.id, device, cap, next, {
                                    kind: next ? 'turn_on' : 'turn_off',
                                  })
                                }
                                accessibilityRole="switch"
                                {...switchColors(theme, isOn)}
                                // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                                style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                              />
                            </View>
                          )
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {readings.map(({ device, caps }) => (
              <View key={device.id} style={{ gap: 6 }}>
                <HouseSectionLabel>
                  {formatHouseName(device.name, device.nameKey, device.nameNumber, null, locale)}
                </HouseSectionLabel>
                <View>
                  {caps.map((cap, idx) => {
                    const row = formatHouseReadingRow(cap, locale);
                    const alertNote = roomAlerts.find((a) => a.capabilityId === cap.id)?.detail ?? null;
                    return (
                      <View
                        key={cap.id}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          paddingVertical: 10,
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                        }}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text size={15} weight={600}>
                            {row.value}
                          </Text>
                          {row.line ? (
                            <Text size={12.5} color={theme.colors.mut}>
                              {row.line}
                            </Text>
                          ) : null}
                          {alertNote ? (
                            <Text size={12.5} color={theme.colors.warnText}>
                              {alertNote}
                            </Text>
                          ) : null}
                        </View>
                        {idx === 0 && device.extraReadingCount > 0 ? (
                          <Button
                            label={t('house.moreDetail')}
                            variant="secondary"
                            onPress={() => setDetailDeviceId(device.id)}
                          />
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}

            {devicesWithExtra.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {devicesWithExtra.map((dev) => (
                  <Button
                    key={dev.id}
                    label={`${formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale)} · ${t('house.moreDetail')}`}
                    variant="secondary"
                    onPress={() => setDetailDeviceId(dev.id)}
                  />
                ))}
              </View>
            ) : null}

            {!roomQuery.isLoading && houseRoomSheetEmpty(sections) ? (
              <Text size={14} color={theme.colors.mut}>
                {t('house.room.empty')}
              </Text>
            ) : null}

            <HouseRoomScenes
              scenes={roomQuery.pages[0]?.scenes}
              locale={locale}
              disabled={stale}
              runner={sceneRunner}
            />
            <HouseRoomStills burrow={burrow} devices={roomQuery.devices} locale={locale} />

            {roomQuery.hasMore ? (
              <Button
                label={t('house.room.loadMore')}
                variant="secondary"
                busy={roomQuery.isFetching}
                onPress={roomQuery.more}
              />
            ) : null}

            {room && !stale && !member ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  borderRadius: 12,
                  backgroundColor: theme.colors.sf,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                }}
              >
                {agent ? <PrincipalAvatar principal={agent} size={26} /> : <WhombatAvatar size={26} />}
                <Text size={13.5} color={theme.colors.mut} style={{ flex: 1 }}>
                  {t('house.room.askNote', { assistant: assistantName, room: room.name })}
                </Text>
              </View>
            ) : null}
          </View>
        </SheetScrollView>
      )}
    </Sheet>
  );
}
