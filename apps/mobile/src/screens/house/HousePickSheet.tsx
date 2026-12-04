import {
  formatHouseTechnicalName,
  type HouseForYouOptionKind,
  houseForYouOptions,
} from '@whombat/client/house';
import { useHouseDevicesPages } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseOverview, type HouseTileRef } from '@whombat/core';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { HousePickScenes } from './HouseLater';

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
  /** A member can't list the house's devices: they pin rooms, doors and Technical. */
  member?: boolean;
  onPin: (ref: HouseTileRef) => void;
  onClose: () => void;
}

export function HousePickSheet({
  burrow,
  visible,
  overview,
  member = false,
  onPin,
  onClose,
}: HousePickSheetProps) {
  const { t } = useMobileT();
  return (
    <Sheet visible={visible} onClose={onClose} label={t('house.pick.title')} maxHeight="88%">
      {visible ? (
        <HousePickSheetBody burrow={burrow} overview={overview} member={member} onPin={onPin} />
      ) : null}
    </Sheet>
  );
}

function HousePickSheetBody({
  burrow,
  overview,
  member,
  onPin,
}: {
  burrow: string;
  overview: HouseOverview;
  member: boolean;
  onPin: (ref: HouseTileRef) => void;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
  const [query, setQuery] = useState('');
  // The box pages its devices and searches them itself, so a house of hundreds can still pin any light.
  const devices = useHouseDevicesPages(burrow, 'all', query, { enabled: !member });
  // A house that fits on one page lists everything at once, as the reference does; a larger one gets a search.
  const searchable = devices.hasMore || query.trim() !== '';
  const full = overview.forYou.length >= HOUSE_FOR_YOU_MAX;
  const technicalWord = t('house.technical');
  const technicalName = formatHouseTechnicalName(overview, rawLocale ?? 'en') ?? technicalWord;
  const technicalNames = [technicalName, technicalWord];
  const options = houseForYouOptions(overview, devices.devices, { query, technicalNames }).map((option) => ({
    ...option,
    label: option.name ?? technicalName,
    kindLabel: [t(KIND_WORD[option.kind]), option.where].filter(Boolean).join(' · '),
  }));

  return (
    <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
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

      {searchable ? (
        <TextInput
          style={{
            minHeight: 44,
            paddingHorizontal: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            fontSize: 15,
          }}
          value={query}
          onChangeText={setQuery}
          placeholder={t('house.pick.search')}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={t('house.pick.search')}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      ) : null}

      {options.length === 0 && !devices.isFetching ? (
        <Text size={14} color={theme.colors.mut}>
          {query.trim() ? t('house.pick.noMatch', { query: query.trim() }) : t('house.pick.empty')}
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

      <HousePickScenes
        burrow={burrow}
        overview={overview}
        locale={rawLocale ?? 'en'}
        query={query}
        full={full}
        pinLabel={t('house.pick.pin')}
        onPin={onPin}
      />

      {devices.hasMore ? (
        <Button
          label={t('house.pick.more')}
          variant="secondary"
          busy={devices.isFetching}
          onPress={devices.more}
        />
      ) : null}
    </SheetScrollView>
  );
}
