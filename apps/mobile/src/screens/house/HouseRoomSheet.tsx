import {
  formatHouseCause,
  formatHouseError,
  formatHouseHvacMode,
  formatHouseName,
  formatHousePower,
  formatHouseSourceNotAnswering,
  formatHouseStatus,
  formatHouseTemp,
  houseRefusal,
} from '@whombat/client/house';
import {
  useHouseAct,
  useHouseDevicePages,
  useHouseRoomWatch,
  useHouseTapState,
} from '@whombat/client/house/react';
import type { HouseWatchReporter } from '@whombat/client/session';
import type { ProjectedHouseCapability, ProjectedHouseDevice } from '@whombat/core';
import { useEffect, useState } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ChevronLeft, Minus, Plus, TriangleAlert } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { roomIconComponent } from './HouseIcons';

export function formatReadingValue(cap: ProjectedHouseCapability, locale: string): string {
  const s = cap.state;
  if (!s.available) return formatHouseStatus({ kind: 'unavailable' }, locale);
  if (s.temperature != null) {
    return formatHouseTemp(s.temperature, cap.meta.unit === '°F' ? 'F' : 'C');
  }
  if (s.powerW != null) return formatHousePower(s.powerW);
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
  const name = detail.device
    ? formatHouseName(detail.device.name, detail.device.nameKey, detail.device.nameNumber, null, locale)
    : t('house.moreDetail');

  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 12 }}>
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
            {name}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {t('house.device.count', { count: detail.totalReadings })}
          </Text>
        </View>
      </View>

      <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
        {t('house.device.allReadings')}
      </Text>

      {detail.isLoading ? (
        <Text size={14} color={theme.colors.mut}>
          {t('house.loading')}
        </Text>
      ) : (
        <View
          style={{
            backgroundColor: theme.colors.sf,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: theme.colors.line,
            overflow: 'hidden',
          }}
        >
          {detail.allReadings.map((cap, idx) => (
            <View
              key={cap.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingHorizontal: 14,
                paddingVertical: 12,
                borderTopWidth: idx === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={500}>
                  {formatHouseName(cap.name, cap.nameKey, cap.nameNumber, cap.phase, locale)}
                </Text>
                {cap.meta.deviceClass ? (
                  <Text size={12.5} color={theme.colors.mut}>
                    {cap.meta.deviceClass}
                  </Text>
                ) : null}
              </View>
              <Text size={15} weight={600} style={{ fontVariant: ['tabular-nums'] }}>
                {formatReadingValue(cap, locale)}
              </Text>
            </View>
          ))}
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
    </ScrollView>
  );
}

export interface HouseRoomSheetProps {
  burrow: string;
  roomId: string | null;
  groupName?: string | undefined;
  assistantName: string;
  meName?: string | undefined;
  reporter: HouseWatchReporter | null;
  onClose: () => void;
  onToast: (message: string) => void;
}

export function HouseRoomSheet({
  burrow,
  roomId,
  groupName,
  assistantName,
  meName,
  reporter,
  onClose,
  onToast,
}: HouseRoomSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const roomQuery = useHouseRoomWatch(burrow, roomId, reporter);
  const act = useHouseAct(burrow);
  const taps = useHouseTapState();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);

  useEffect(() => {
    if (!roomId) setDetailDeviceId(null);
  }, [roomId]);

  const room = roomQuery.room;
  const downSource = roomQuery.sourcesNotAnswering[0] ?? null;
  const downWords = downSource ? formatHouseSourceNotAnswering(downSource, locale) : null;
  const stale = Boolean(room?.stale || downSource);

  type CapEntry = { device: ProjectedHouseDevice; cap: ProjectedHouseCapability };
  const lights: CapEntry[] = [];
  const covers: CapEntry[] = [];
  const climates: CapEntry[] = [];
  const controls: CapEntry[] = [];
  const readings: CapEntry[] = [];

  for (const device of roomQuery.devices) {
    for (const cap of device.capabilities) {
      if (cap.kind === 'light') lights.push({ device, cap });
      else if (cap.kind === 'cover' && !cap.meta.doorKind) covers.push({ device, cap });
      else if (cap.kind === 'climate') climates.push({ device, cap });
      else if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'button') {
        controls.push({ device, cap });
      } else if (
        cap.kind === 'sensor' ||
        cap.kind === 'energy' ||
        cap.kind === 'valve' ||
        cap.kind === 'binary'
      ) {
        readings.push({ device, cap });
      }
    }
  }

  const runAction = async (
    cap: ProjectedHouseCapability,
    device: ProjectedHouseDevice,
    optimistic: unknown,
    action: Parameters<typeof act.mutateAsync>[0]['action'],
  ) => {
    try {
      const res = await taps.run(cap.id, optimistic, () =>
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
    room?.temperature != null ? formatHouseTemp(room.temperature, room.tempUnit) : null,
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
        <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View
              style={{
                width: 38,
                height: 38,
                borderRadius: 11,
                backgroundColor: (room?.lightsOn ?? 0) > 0 ? theme.house.litDot : theme.colors.sf2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <RoomIcon
                size={20}
                color={(room?.lightsOn ?? 0) > 0 ? theme.house.litDotInk : theme.colors.ink2}
                strokeWidth={1.8}
              />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={20} weight={700} numberOfLines={1}>
                {room?.name ?? t('house.loading')}
              </Text>
              {subParts.length > 0 ? (
                <Text size={13} color={theme.colors.mut}>
                  {subParts.join(' · ')}
                </Text>
              ) : null}
            </View>
          </View>

          {downWords ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                padding: 12,
                borderRadius: 12,
                backgroundColor: theme.colors.sf2,
                borderWidth: 1,
                borderColor: theme.colors.warn,
              }}
            >
              <TriangleAlert size={18} color={theme.colors.warnText} strokeWidth={1.8} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={13.5} weight={600} color={theme.colors.warnText}>
                  {downWords.title}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {downWords.subtitle}
                </Text>
              </View>
            </View>
          ) : null}

          {roomQuery.isLoading && !room ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.loading')}
            </Text>
          ) : null}

          {lights.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {t('house.room.lights')}
              </Text>
              <View
                style={{
                  backgroundColor: theme.colors.sf,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  overflow: 'hidden',
                  opacity: stale ? 0.55 : 1,
                }}
              >
                {lights.map(({ device, cap }, idx) => {
                  const tap = taps.entries[cap.id];
                  const isOn = typeof tap?.optimistic === 'boolean' ? tap.optimistic : cap.state.on === true;
                  const name = formatHouseName(
                    cap.name || device.name,
                    cap.nameKey ?? device.nameKey,
                    cap.nameNumber ?? device.nameNumber,
                    cap.phase,
                    locale,
                  );
                  const isMe = Boolean(
                    meName &&
                      cap.state.cause?.byName &&
                      cap.state.cause.byName.toLowerCase() === meName.toLowerCase(),
                  );
                  const causeText = isOn ? formatHouseCause(cap.state.cause, locale, isMe) : null;
                  const tapErr =
                    tap?.outcome?.kind === 'failed'
                      ? formatHouseError(tap.outcome.errorCode, locale, { reason: tap.outcome.reason })
                      : null;
                  const subtitle = tap?.pending
                    ? t('house.loading')
                    : (tapErr ?? (isOn ? (causeText ?? t('house.room.on')) : t('house.room.off')));
                  return (
                    <View
                      key={cap.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text size={15} weight={600}>
                          {name}
                        </Text>
                        <Text
                          size={13}
                          color={
                            tapErr
                              ? theme.colors.bad
                              : isOn && causeText
                                ? theme.house.litInk
                                : theme.colors.mut
                          }
                        >
                          {subtitle}
                        </Text>
                      </View>
                      <Switch
                        style={{ minHeight: 44 }}
                        value={isOn}
                        disabled={stale || !cap.canAct || Boolean(tap?.pending)}
                        accessibilityLabel={name}
                        onValueChange={(next) =>
                          void runAction(cap, device, next, { kind: next ? 'turn_on' : 'turn_off' })
                        }
                      />
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {covers.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {t('house.room.blinds')}
              </Text>
              <View
                style={{
                  backgroundColor: theme.colors.sf,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  overflow: 'hidden',
                  opacity: stale ? 0.55 : 1,
                }}
              >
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
                  const disabled = stale || !cap.canAct || Boolean(tap?.pending);
                  return (
                    <View
                      key={cap.id}
                      style={{
                        gap: 8,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                      }}
                    >
                      <View>
                        <Text size={15} weight={600}>
                          {name}
                        </Text>
                        <Text size={13} color={theme.colors.mut}>
                          {statusLabel}
                        </Text>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Button
                          label={t('house.room.open')}
                          variant="secondary"
                          disabled={disabled}
                          onPress={() =>
                            void runAction(cap, device, 'open', { kind: 'set_cover', command: 'open' })
                          }
                        />
                        {cap.meta.supportsStop !== false ? (
                          <Button
                            label={t('house.room.stop')}
                            variant="secondary"
                            disabled={disabled}
                            onPress={() =>
                              void runAction(cap, device, 'stopped', { kind: 'set_cover', command: 'stop' })
                            }
                          />
                        ) : null}
                        <Button
                          label={t('house.room.close')}
                          variant="secondary"
                          disabled={disabled}
                          onPress={() =>
                            void runAction(cap, device, 'closed', { kind: 'set_cover', command: 'close' })
                          }
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {climates.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {t('house.room.temperature')}
              </Text>
              <View
                style={{
                  backgroundColor: theme.colors.sf,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  overflow: 'hidden',
                  opacity: stale ? 0.55 : 1,
                }}
              >
                {climates.map(({ device, cap }, idx) => {
                  const tap = taps.entries[cap.id];
                  const unit = cap.meta.unit === '°F' ? 'F' : 'C';
                  const step = cap.meta.step ?? (unit === 'F' ? 1 : 0.5);
                  const min = cap.climateLimits?.minTemp ?? cap.meta.min ?? 5;
                  const max = cap.climateLimits?.maxTemp ?? cap.meta.max ?? 30;
                  const current = cap.state.temperature ?? room?.temperature ?? null;
                  const target =
                    typeof tap?.optimistic === 'number'
                      ? tap.optimistic
                      : (cap.state.targetTemp ?? current ?? 20);
                  const mode = cap.state.hvacMode ?? 'heat';
                  const modes = cap.meta.hvacModes ?? [];
                  const name = formatHouseName(
                    cap.name || device.name,
                    cap.nameKey ?? device.nameKey,
                    cap.nameNumber ?? device.nameNumber,
                    cap.phase,
                    locale,
                  );
                  const disabled = stale || !cap.canAct || Boolean(tap?.pending);
                  const canMode = !stale && Boolean(cap.canActMode) && !tap?.pending;
                  const sub = formatHouseStatus(
                    {
                      kind: 'climate',
                      ...(cap.state.hvacAction ? { action: cap.state.hvacAction } : {}),
                      ...(current != null ? { temperature: current } : {}),
                      targetTemp: target,
                      unit,
                    },
                    locale,
                  );
                  const stepTemp = (delta: number) => {
                    const next = Math.round((target + delta) * 10) / 10;
                    if (next < min || next > max) return;
                    void runAction(cap, device, next, { kind: 'set_temperature', temperature: next });
                  };
                  return (
                    <View
                      key={cap.id}
                      style={{
                        gap: 10,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: idx === 0 ? 0 : 1,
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
                            {name}
                          </Text>
                          <Text size={13} color={theme.colors.mut}>
                            {sub}
                          </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Touchable
                            disabled={disabled || target - step < min}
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
                          <Text
                            size={16}
                            weight={700}
                            style={{ minWidth: 50, textAlign: 'center', fontVariant: ['tabular-nums'] }}
                          >
                            {formatHouseTemp(target, unit)}
                          </Text>
                          <Touchable
                            disabled={disabled || target + step > max}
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
                      </View>
                      {modes.length > 1 && canMode ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                          {modes.map((m) => (
                            <Button
                              key={m}
                              label={formatHouseHvacMode(m, locale)}
                              variant={mode === m ? 'primary' : 'secondary'}
                              disabled={disabled}
                              onPress={() =>
                                void runAction(cap, device, m, { kind: 'set_climate_mode', mode: m })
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

          {controls.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {t('house.room.controls')}
              </Text>
              <View
                style={{
                  backgroundColor: theme.colors.sf,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  overflow: 'hidden',
                  opacity: stale ? 0.55 : 1,
                }}
              >
                {controls.map(({ device, cap }, idx) => {
                  const tap = taps.entries[cap.id];
                  const isOn = typeof tap?.optimistic === 'boolean' ? tap.optimistic : cap.state.on === true;
                  const name = formatHouseName(
                    cap.name || device.name,
                    cap.nameKey ?? device.nameKey,
                    cap.nameNumber ?? device.nameNumber,
                    cap.phase,
                    locale,
                  );
                  return (
                    <View
                      key={cap.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text size={15} weight={600}>
                          {name}
                        </Text>
                        <Text size={13} color={theme.colors.mut}>
                          {formatReadingValue(cap, locale)}
                        </Text>
                      </View>
                      {cap.kind === 'button' ? (
                        <Button
                          label={t('house.room.press')}
                          variant="secondary"
                          disabled={stale || !cap.canAct || Boolean(tap?.pending)}
                          onPress={() => void runAction(cap, device, true, { kind: 'press' })}
                        />
                      ) : (
                        <Switch
                          style={{ minHeight: 44 }}
                          value={isOn}
                          disabled={stale || !cap.canAct || Boolean(tap?.pending)}
                          accessibilityLabel={name}
                          onValueChange={(next) =>
                            void runAction(cap, device, next, { kind: next ? 'turn_on' : 'turn_off' })
                          }
                        />
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {readings.length > 0 ? (
            <View style={{ gap: 8 }}>
              <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
                {t('house.room.readings')}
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
                {readings.map(({ device, cap }, idx) => {
                  const name = formatHouseName(
                    cap.name || device.name,
                    cap.nameKey ?? device.nameKey,
                    cap.nameNumber ?? device.nameNumber,
                    cap.phase,
                    locale,
                  );
                  return (
                    <View
                      key={cap.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        paddingHorizontal: 14,
                        paddingVertical: 12,
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text size={15} weight={600}>
                          {name}
                        </Text>
                        <Text size={13} color={theme.colors.mut}>
                          {formatReadingValue(cap, locale)}
                        </Text>
                      </View>
                      {device.extraReadingCount > 0 ? (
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
          ) : null}

          {!roomQuery.isLoading &&
          lights.length === 0 &&
          covers.length === 0 &&
          climates.length === 0 &&
          controls.length === 0 &&
          readings.length === 0 ? (
            <Text size={14} color={theme.colors.mut}>
              {t('house.room.empty')}
            </Text>
          ) : null}

          {roomQuery.hasMore ? (
            <Button
              label={t('house.room.loadMore')}
              variant="secondary"
              busy={roomQuery.isFetching}
              onPress={roomQuery.more}
            />
          ) : null}

          {room ? (
            <View
              style={{
                padding: 12,
                borderRadius: 12,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text size={13.5} color={theme.colors.mut}>
                {t('house.room.askNote', { assistant: assistantName, room: room.name })}
              </Text>
            </View>
          ) : null}
        </ScrollView>
      )}
    </Sheet>
  );
}
