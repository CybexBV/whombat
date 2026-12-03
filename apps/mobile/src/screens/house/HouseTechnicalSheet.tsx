import { formatHouseName, formatHouseStatus } from '@whombat/client/house';
import type { HouseTechnicalDevice } from '@whombat/core';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { Sheet } from '../../ui/sheet';
import { HouseDeviceDetailView } from './HouseRoomSheet';

export interface HouseTechnicalSheetProps {
  burrow: string;
  visible: boolean;
  devices: readonly HouseTechnicalDevice[];
  assistantName: string;
  onClose: () => void;
}

export function HouseTechnicalSheet({
  burrow,
  visible,
  devices,
  assistantName,
  onClose,
}: HouseTechnicalSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) setDetailDeviceId(null);
  }, [visible]);

  return (
    <Sheet visible={visible} onClose={onClose} label={t('house.technical')} maxHeight="88%">
      {detailDeviceId ? (
        <HouseDeviceDetailView
          burrow={burrow}
          deviceId={detailDeviceId}
          onBack={() => setDetailDeviceId(null)}
        />
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
          <View>
            <Text size={20} weight={700}>
              {t('house.technical')}
            </Text>
            <Text size={13} color={theme.colors.mut}>
              {t('house.tech.subtitle')}
            </Text>
          </View>

          <Text size={12} weight={600} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
            {t('house.tech.now')}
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
            {devices.map((dev, idx) => {
              const name = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
              const sub = dev.status ? formatHouseStatus(dev.status, locale) : '';
              return (
                <View
                  key={dev.deviceId}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    borderTopWidth: idx === 0 ? 0 : 1,
                    borderTopColor: theme.colors.line,
                    opacity: dev.stale ? 0.55 : 1,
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
                  <Button
                    label={t('house.moreDetail')}
                    variant="secondary"
                    onPress={() => setDetailDeviceId(dev.deviceId)}
                  />
                </View>
              );
            })}
          </View>

          <View style={{ padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}>
            <Text size={13.5} color={theme.colors.mut}>
              {t('house.tech.askNote', { assistant: assistantName })}
            </Text>
          </View>
        </ScrollView>
      )}
    </Sheet>
  );
}
