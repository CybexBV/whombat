import { type HouseForYouOptionKind, houseForYouOptions } from '@whombat/client/house';
import { useHouseDevicesPages } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseOverview, type HouseTileRef } from '@whombat/core';
import { ScrollView, View } from 'react-native';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { Sheet } from '../../ui/sheet';

const KIND_WORD = {
  room: 'house.kindRoom',
  light: 'house.kindLight',
  switch: 'house.kindSwitch',
  cover: 'house.kindCover',
  climate: 'house.kindClimate',
  door: 'house.kindDoor',
  technical: 'house.kindTechnical',
} as const satisfies Record<HouseForYouOptionKind, string>;

export interface HousePickSheetProps {
  burrow: string;
  visible: boolean;
  overview: HouseOverview;
  onPin: (ref: HouseTileRef) => void;
  onClose: () => void;
}

export function HousePickSheet({ burrow, visible, overview, onPin, onClose }: HousePickSheetProps) {
  const { t } = useMobileT();
  return (
    <Sheet visible={visible} onClose={onClose} label={t('house.pick.title')} maxHeight="88%">
      {visible ? <HousePickSheetBody burrow={burrow} overview={overview} onPin={onPin} /> : null}
    </Sheet>
  );
}

function HousePickSheetBody({
  burrow,
  overview,
  onPin,
}: {
  burrow: string;
  overview: HouseOverview;
  onPin: (ref: HouseTileRef) => void;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const devices = useHouseDevicesPages(burrow, 'all');
  const full = overview.forYou.length >= HOUSE_FOR_YOU_MAX;
  const options = houseForYouOptions(overview, devices.devices).map((option) => ({
    ...option,
    label: option.name ?? t('house.technicalTileTitle'),
    kindLabel: [t(KIND_WORD[option.kind]), option.where].filter(Boolean).join(' · '),
  }));

  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
      <View>
        <Text size={22} weight={700}>
          {t('house.pick.title')}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {t('house.pick.subtitle', { count: overview.forYou.length, max: HOUSE_FOR_YOU_MAX })}
        </Text>
      </View>

      {full ? (
        <Text size={13.5} color={theme.colors.warnText}>
          {t('house.pick.full')}
        </Text>
      ) : null}

      {options.length === 0 ? (
        <Text size={14} color={theme.colors.mut}>
          {t('house.pick.empty')}
        </Text>
      ) : (
        <View>
          {options.map((opt, idx) => (
            <View
              key={opt.key}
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
                  {opt.label}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {opt.kindLabel}
                </Text>
              </View>
              <Button
                label={t('house.pick.pin')}
                variant="secondary"
                disabled={full}
                onPress={() => onPin(opt.ref)}
              />
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}
