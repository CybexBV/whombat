import { formatHouseRoomLine } from '@whombat/client/house';
import { HOUSE_FOR_YOU_MAX, type HouseOverview, type HouseTileRef } from '@whombat/core';
import { ScrollView, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { Sheet } from '../../ui/sheet';

function refKey(ref: HouseTileRef): string {
  if (ref.kind === 'room') return `room:${ref.roomId}`;
  if (ref.kind === 'door') return `door:${ref.deviceId}:${ref.capabilityId}`;
  if (ref.kind === 'device') return `device:${ref.deviceId}`;
  return 'technical';
}

function tileRefKey(tile: HouseOverview['forYou'][number]): string {
  if (tile.kind === 'room') return `room:${tile.roomId}`;
  if (tile.kind === 'door') return `door:${tile.deviceId}:${tile.capabilityId}`;
  if (tile.kind === 'device') return `device:${tile.deviceId}`;
  return 'technical';
}

export interface HousePickSheetProps {
  visible: boolean;
  overview: HouseOverview;
  onPin: (ref: HouseTileRef, label: string) => void;
  onClose: () => void;
}

export function HousePickSheet({ visible, overview, onPin, onClose }: HousePickSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const pinned = new Set(overview.forYou.map(tileRefKey));
  const full = overview.forYou.length >= HOUSE_FOR_YOU_MAX;

  const rooms = overview.groups.flatMap((g) => g.rooms.map((r) => ({ group: g.name, room: r })));
  const doors = overview.doors ?? [];
  const hasTech = (overview.technical?.length ?? 0) > 0;

  return (
    <Sheet visible={visible} onClose={onClose} label={t('house.pick.title')} maxHeight="88%">
      <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
        <View>
          <Text size={20} weight={700}>
            {t('house.pick.title')}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {t('house.pick.subtitle', { max: HOUSE_FOR_YOU_MAX })}
          </Text>
        </View>

        {full ? (
          <Text size={13.5} color={theme.colors.warnText}>
            {t('house.pick.full')}
          </Text>
        ) : null}

        {rooms.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
              {t('house.pick.rooms')}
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
              {rooms.map(({ group, room }, idx) => {
                const ref: HouseTileRef = { kind: 'room', roomId: room.id };
                const already = pinned.has(refKey(ref));
                return (
                  <View
                    key={room.id}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text size={15} weight={600}>
                        {room.name}
                      </Text>
                      <Text size={13} color={theme.colors.mut}>
                        {[group, formatHouseRoomLine(room, locale)].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Button
                      label={already ? t('house.pick.added') : t('house.forYouAdd')}
                      variant="secondary"
                      disabled={already || full}
                      onPress={() => onPin(ref, room.name)}
                    />
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {doors.length > 0 ? (
          <View style={{ gap: 8 }}>
            <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
              {t('house.pick.doors')}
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
              {doors.map((d, idx) => {
                const ref: HouseTileRef = {
                  kind: 'door',
                  deviceId: d.deviceId,
                  capabilityId: d.capabilityId,
                };
                const already = pinned.has(refKey(ref));
                return (
                  <View
                    key={`${d.deviceId}:${d.capabilityId}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      paddingHorizontal: 14,
                      paddingVertical: 11,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <Text size={15} weight={600} style={{ flex: 1, minWidth: 0 }}>
                      {d.name}
                    </Text>
                    <Button
                      label={already ? t('house.pick.added') : t('house.forYouAdd')}
                      variant="secondary"
                      disabled={already || full}
                      onPress={() => onPin(ref, d.name)}
                    />
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {hasTech ? (
          <View style={{ gap: 8 }}>
            <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
              {t('house.pick.other')}
            </Text>
            <View
              style={{
                backgroundColor: theme.colors.sf,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line,
                paddingHorizontal: 14,
                paddingVertical: 11,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <Text size={15} weight={600}>
                {t('house.energyTitle')}
              </Text>
              <Button
                label={pinned.has('technical') ? t('house.pick.added') : t('house.forYouAdd')}
                variant="secondary"
                disabled={pinned.has('technical') || full}
                onPress={() => onPin({ kind: 'technical' }, t('house.energyTitle'))}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
