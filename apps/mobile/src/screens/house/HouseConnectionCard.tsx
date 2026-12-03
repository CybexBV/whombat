import { StackActions } from '@react-navigation/native';
import { useHouseStatus } from '@whombat/client/house/status';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { SettingsPage } from '../../settings/SettingsPages';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { House } from '../../ui/icons';
import { Button } from '../../ui/primitives';

/**
 * Card shown on Home Assistant / Victron / Protect connection pages:
 * - `in-house`: replaces HA's Controls, Rooms, and Home now panels with a link to House.
 * - `setup`: invites the owner to set up House from this connection when no house exists yet.
 */
export function HouseConnectionBanner({
  variant,
  backLabel,
}: {
  variant: 'in-house' | 'setup';
  backLabel?: string;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const isSetup = variant === 'setup';

  return (
    <View
      style={{
        backgroundColor: theme.colors.sf,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        padding: 16,
        gap: 12,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            backgroundColor: theme.colors.sf2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <House size={19} color={theme.colors.ink2} strokeWidth={1.8} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text size={15.5} weight={600}>
            {isSetup ? t('house.conn.setupTitle') : t('house.conn.inHouseTitle')}
          </Text>
          <Text size={13.5} color={theme.colors.mut}>
            {isSetup ? t('house.conn.setupBody') : t('house.conn.inHouseBody')}
          </Text>
        </View>
      </View>
      <Button
        label={isSetup ? t('house.conn.setupAction') : t('house.conn.openHouse')}
        variant={isSetup ? 'primary' : 'secondary'}
        onPress={() => {
          if (isSetup) {
            navigation.navigate('HouseSetup', { back: backLabel ?? t('places.connections') });
          } else {
            navigation.dispatch(StackActions.popTo('Tabs', { screen: 'House' }));
          }
        }}
      />
    </View>
  );
}

/** Settings → House page: opens House setup when no house exists, or jumps to House once active. */
export function SettingsHouseScreen() {
  const { slug } = useBurrowBase();
  const { t } = useMobileT();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const house = useHouseStatus(slug);
  const name = house.houseStatus?.exists ? house.houseStatus.name : t('house.place');

  return (
    <SettingsPage title={t('house.settingsPage.title')}>
      <Text size={14.5} color={theme.colors.mut}>
        {t('house.settingsPage.lead')}
      </Text>
      <View
        style={{
          backgroundColor: theme.colors.sf,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.line,
          padding: 16,
          gap: 12,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <House size={19} color={theme.colors.ink2} strokeWidth={1.8} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text size={15.5} weight={600}>
              {house.shown ? name : t('house.setup.title')}
            </Text>
            <Text size={13.5} color={theme.colors.mut}>
              {house.shown
                ? t('house.settingsPage.alreadySetUp', { name })
                : t('house.settingsPage.notSetUp')}
            </Text>
          </View>
        </View>
        <Button
          label={house.shown ? t('house.conn.openHouse') : t('house.conn.setupAction')}
          variant={house.shown ? 'secondary' : 'primary'}
          onPress={() => {
            if (house.shown) {
              navigation.dispatch(StackActions.popTo('Tabs', { screen: 'House' }));
            } else {
              navigation.navigate('HouseSetup', { back: t('house.settingsPage.title') });
            }
          }}
        />
      </View>
    </SettingsPage>
  );
}
