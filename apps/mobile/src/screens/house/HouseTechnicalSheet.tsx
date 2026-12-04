import { formatHouseName, formatHouseStatus } from '@whombat/client/house';
import { houseHistoryAvailable } from '@whombat/client/house-history';
import { useSessionProtocol } from '@whombat/client/react';
import type { HouseTechnicalDevice, Principal } from '@whombat/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { PrincipalAvatar, WhombatAvatar } from '../../avatars/Avatars';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { HouseEnergySection } from './HouseEnergySection';
import { HouseSectionLabel } from './HouseIcons';
import { HouseDeviceDetailView } from './HouseRoomSheet';

export interface HouseTechnicalSheetProps {
  burrow: string;
  visible: boolean;
  devices: readonly HouseTechnicalDevice[];
  /** The house's own name for its Technical part, under the sheet's title; null when it has none. */
  name: string | null;
  /** How everything is doing in a few words (the Technical row's first part), under the title when there's no name. */
  line: string;
  assistantName: string;
  agent?: Principal | undefined;
  /** A member's sheet: no “ask the assistant” note, which is the owner's. */
  member?: boolean;
  onClose: () => void;
}

export function HouseTechnicalSheet({
  burrow,
  visible,
  devices,
  name,
  line,
  assistantName,
  agent,
  member = false,
  onClose,
}: HouseTechnicalSheetProps) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const [detailDeviceId, setDetailDeviceId] = useState<string | null>(null);
  const historyOn = houseHistoryAvailable(useSessionProtocol());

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
        <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
          <View>
            <Text size={22} weight={700}>
              {t('house.technical')}
            </Text>
            <Text size={13} color={theme.colors.mut}>
              {name ?? line}
            </Text>
          </View>

          <HouseSectionLabel>{t('house.tech.now')}</HouseSectionLabel>

          <View>
            {devices.map((dev, idx) => {
              const name = formatHouseName(dev.name, dev.nameKey, dev.nameNumber, null, locale);
              const sub = dev.status ? formatHouseStatus(dev.status, locale) : '';
              return (
                <Touchable
                  key={dev.deviceId}
                  onPress={() => setDetailDeviceId(dev.deviceId)}
                  feedback="wash"
                  ringRadius={0}
                  accessibilityRole="button"
                  accessibilityLabel={`${name}${sub ? `, ${sub}` : ''}`}
                  style={{
                    minHeight: 52,
                    paddingVertical: 10,
                    borderTopWidth: idx === 0 ? 0 : 1,
                    borderTopColor: theme.colors.line,
                    opacity: dev.stale ? 0.55 : 1,
                    justifyContent: 'center',
                  }}
                >
                  <Text size={15} weight={600}>
                    {name}
                  </Text>
                  {sub ? (
                    <Text size={12.5} color={theme.colors.mut}>
                      {sub}
                    </Text>
                  ) : null}
                </Touchable>
              );
            })}
          </View>

          {member ? null : (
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
                {t('house.tech.askNote', { assistant: assistantName })}
              </Text>
            </View>
          )}
          {historyOn ? <HouseEnergySection burrow={burrow} hideWhenEmpty /> : null}
        </SheetScrollView>
      )}
    </Sheet>
  );
}
