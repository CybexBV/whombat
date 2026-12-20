/**
 * The face of a name button at the top of a page (docs/app/decisions/whombat-switcher.md): on an `sf2` pill the mark,
 * the name, what waits elsewhere and a chevron; where the row is narrow or the text large, the mark alone with the
 * count at its top end. Whombat's button (`whombatButton.tsx`) and a home's (`homeBoxApp/HomeNameButton.tsx`) both draw
 * it, each with its own mark and sheet, so neither app loads the other's.
 */
import type { ReactNode } from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronDown } from './icons';
import { usePageFrame } from './screenShape';

/**
 * The smallest target, 44pt on iPhone and 48dp on Android, as the shell's (`places.tsx`): said here too, so a home's
 * pages draw the button without the Places menu.
 */
export const NAME_BUTTON_TARGET = Platform.OS === 'ios' ? 44 : 48;

/** Below this page width, or above this text size, the mark stands alone. */
const NARROW_PAGE = 360;
const LARGE_TEXT = 1.3;

/** The button's 44 pt (48 dp) target around its face. */
export const NAME_BUTTON_TARGET_STYLE = {
  minHeight: NAME_BUTTON_TARGET,
  minWidth: NAME_BUTTON_TARGET,
  justifyContent: 'center',
  alignItems: 'center',
} as const;

/** Whether the mark stands alone here: a narrow page, or large text. */
export function useCompactName(reserved = 0): boolean {
  const page = usePageFrame();
  const { fontScale } = useWindowDimensions();
  return page.right - page.left - reserved < NARROW_PAGE || fontScale > LARGE_TEXT;
}

/**
 * What the button shows: on an `sf2` pill the mark, the name, what waits elsewhere and the chevron, each beside the
 * other so nothing covers the chevron; compact, the mark alone with the count at its top end.
 */
export function NameFace({
  mark,
  name,
  compact,
  waiting,
}: {
  mark: ReactNode;
  name: string;
  compact: boolean;
  waiting: number;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        height: 34,
        borderRadius: 17,
        paddingLeft: 4,
        paddingRight: compact ? 4 : 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: compact ? undefined : theme.colors.sf2,
      }}
    >
      {mark}
      {compact ? null : (
        <>
          <Text
            size={14}
            weight={600}
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={{ maxWidth: 112 }}
          >
            {name}
          </Text>
          {waiting > 0 ? <Count count={waiting} /> : null}
          <ChevronDown size={14} color={theme.colors.mut} strokeWidth={2.25} />
        </>
      )}
      {compact && waiting > 0 ? <Count count={waiting} floating /> : null}
    </View>
  );
}

/**
 * What waits elsewhere: a mono count on an `ink` pill, the colours of Chat's unread count (news, not trouble). On the
 * pill it sits after the name; `floating`, at the mark's top end, ringed in the page's colour. Decorative.
 */
function Count({ count, floating = false }: { count: number; floating?: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        minWidth: 20,
        height: 20,
        paddingHorizontal: 5,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.ink,
        ...(floating
          ? { position: 'absolute', top: -4, right: -4, borderWidth: 2, borderColor: theme.colors.bg }
          : null),
      }}
    >
      <Text size={10.5} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
