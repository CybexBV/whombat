/**
 * Whombat's way to Whombat Home, as each place draws it (docs/decisions/product-apps.md): the menu's quiet row at its
 * foot, Manage's row after the Whombats, and the first screen's quiet button. Each shows Whombat Home's own app icon,
 * says it opens Whombat Home and follows its https link (`homeProductLink.ts`): the Home app where it is installed,
 * else Whombat Home in the browser, which offers the app. Nothing here reads a home or keeps anything of Home's.
 */
import { Image, type ImageSourcePropType, View } from 'react-native';
import { useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ArrowUpRight } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { openHomeProduct } from './homeProductLink';

const HOME_APP_ICON = require('../../assets/home-icon.png') as ImageSourcePropType;

/** Whombat Home's app icon, its corners rounded as a launcher rounds them. Decorative: the words beside it say it. */
export function HomeAppIcon({ size }: { size: number }) {
  return (
    <Image
      source={HOME_APP_ICON}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.225) }}
    />
  );
}

function useHomeAppWords() {
  const { t } = useMobileT();
  return {
    title: t('productNav.homeApp.title'),
    line: t('productNav.homeApp.line'),
    open: t('productNav.homeApp.open'),
    hint: t('productNav.homeApp.hint'),
  };
}

/**
 * The menu's row, among its actions at the foot (52dp, edge to edge under a hairline): the icon in the glyph column,
 * “Open Whombat Home” and the arrow that says it leaves Whombat.
 */
export function HomeAppSheetRow({ onPress = () => openHomeProduct() }: { onPress?: () => void }) {
  const theme = useTheme();
  const w = useHomeAppWords();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="link"
      accessibilityLabel={w.open}
      accessibilityHint={w.hint}
      testID="open-home-app"
      style={{
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 10,
        paddingHorizontal: 22,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <HomeAppIcon size={20} />
      <Text size={16} weight={500} color={theme.colors.ink2} style={{ flex: 1 }}>
        {w.open}
      </Text>
      <ArrowUpRight size={16} color={theme.colors.mut} strokeWidth={2} />
    </Touchable>
  );
}

/** Manage's row after the Whombats: the 44dp icon, “Whombat Home” over its line, and the arrow. */
export function HomeAppCard({ onPress = () => openHomeProduct() }: { onPress?: () => void }) {
  const theme = useTheme();
  const w = useHomeAppWords();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={16}
      accessibilityRole="link"
      accessibilityLabel={`${w.open}. ${w.line}`}
      accessibilityHint={w.hint}
      testID="manage-home-app"
      style={{
        minHeight: 70,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 13,
        paddingHorizontal: 18,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <HomeAppIcon size={44} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={15} weight={500}>
          {w.title}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.line}
        </Text>
      </View>
      <ArrowUpRight size={17} color={theme.colors.mut} strokeWidth={2} />
    </Touchable>
  );
}

/** The first screen's quiet button, under the ways into a Whombat. */
export function HomeAppButton({ onPress = () => openHomeProduct() }: { onPress?: () => void }) {
  const w = useHomeAppWords();
  return <Button label={w.open} variant="quiet" accessibilityHint={w.hint} onPress={onPress} wrap />;
}
