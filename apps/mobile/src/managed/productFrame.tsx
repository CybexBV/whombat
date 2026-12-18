/**
 * What the account screens' frame (`ui.tsx`) shows of the app it is in. Whombat's build: Whombat's logo at the top and
 * Dusty beside a tip. Whombat Home's build: Home's house and name at the top, as Home's own pages on the web show them,
 * and a tip as a plain note beside the house: Home works without an assistant, so nobody speaks it.
 */
import type { AppProduct } from '@whombat/protocol/session';
import { View } from 'react-native';
import { HomeMark } from '../homeBoxApp/parts';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { WhombatLogo } from '../ui/WhombatLogo';

/** The app's name at the top of a frame without a Back button. */
export function FrameBrand({ product = PRODUCT }: { product?: AppProduct }) {
  const { rawLocale } = useI18n();
  if (product !== 'home') return <WhombatLogo variant="lockup" height={23} label="Whombat" />;
  const name = mobileTranslator(rawLocale).t('productNav.homeBrand.name');
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={name}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
    >
      <HomeMark size={30} />
      <Text size={16} weight={700} tracking={-0.01}>
        {name}
      </Text>
    </View>
  );
}

/** Whombat Home's tip: the same note on `sf2`, beside Home's house and without a speech bubble's corner. */
export function HomeTip({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 22,
        paddingTop: 28,
      }}
    >
      <HomeMark size={40} />
      <View
        style={{
          flex: 1,
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: 16,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {text}
        </Text>
      </View>
    </View>
  );
}
