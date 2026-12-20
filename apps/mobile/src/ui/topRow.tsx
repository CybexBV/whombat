/**
 * A tab's top row (app chat-inbox-phone.md): one row of 52 under the status bar with Places as its ☰ at the left, the
 * tab's title (24/700), what the tab keeps beside its title, the open Whombat (`WhombatButton`, which switches to another
 * and counts what waits there) and Search as its magnifier at the right (in All Whombats too, where it looks through
 * all of them). The icons are 44pt targets (48dp on Android)
 * with the words they had as their names. Pages pushed over the tabs have no such row:
 * ‹ Back comes first, with Places at the right where the page has room.
 */
import { type ReactNode, useContext } from 'react';
import { View } from 'react-native';
import { useAllOn } from '../all/host';
import { placeOfScreen } from '../data/places';
import { useIsOwner } from '../data/role';
import { tabWords } from '../data/shell';
import { useI18n, useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { LinedHeader, TabRootContext } from './headers';
import { Search } from './icons';
import { PlacesButton, SHELL_TARGET } from './places';
import { Touchable } from './Touchable';
import { WhombatButton } from './whombatButton';

/** The row's height: the mockup's 52, never under the target. */
export const TAB_TOP_HEIGHT = Math.max(52, SHELL_TARGET);

export function TabTop({
  title,
  leading,
  subtitle,
  right,
  lined = true,
}: {
  title: string;
  /** In All Whombats, the channel drawer takes the place of the Places button. */
  leading?: ReactNode;
  subtitle?: string;
  /** What the tab shows beside its title (Chat's Feedback). */
  right?: ReactNode;
  /** A hairline under the row; off where the row under it draws its own (Chat's filters). */
  lined?: boolean;
}) {
  const theme = useTheme();
  const navigation = useAppNavigation();
  // Places and Search are the owner's: a member has only Chat's channels and their Settings (members-channels.md).
  // All Whombats has no Places (they are one Whombat's, which the person picks in the switcher), but it has Search,
  // which looks through all of the person's Whombats at once.
  const owner = useIsOwner();
  const all = useAllOn();
  const tabRoot = useContext(TabRootContext);
  const tab = owner && !all ? tabRoot : null;
  const search = all || owner ? tabRoot : null;
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const here = search ? tabWords(rawLocale)[search] : title;
  const row = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingLeft: tab || leading ? 6 : 16,
    paddingRight: 6,
  } as const;
  const content = (
    <>
      {tab ? <PlacesButton current={placeOfScreen(tab)} here={here} iconOnly /> : null}
      {leading}
      <View style={{ flex: 1, minWidth: 56, marginLeft: 2 }}>
        <Text size={24} weight={700} tracking={-0.02} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? (
          <Text size={13} weight={500} color={theme.colors.mut} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      <WhombatButton reserved={leading ? SHELL_TARGET : 0} />
      {search ? (
        <Touchable
          onPress={() => navigation.navigate('Search', { back: here })}
          feedback="wash"
          ringRadius={SHELL_TARGET / 2}
          accessibilityRole="link"
          accessibilityLabel={t('places.search')}
          style={{
            minHeight: SHELL_TARGET,
            minWidth: SHELL_TARGET,
            borderRadius: SHELL_TARGET / 2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Search size={22} color={theme.colors.ink2} strokeWidth={1.75} />
        </Touchable>
      ) : null}
    </>
  );
  // With its line it is one of the lined headers, so with two pages its line meets the other page's.
  return lined ? (
    <LinedHeader style={row} minHeight={TAB_TOP_HEIGHT}>
      {content}
    </LinedHeader>
  ) : (
    <View style={[row, { minHeight: TAB_TOP_HEIGHT }]}>{content}</View>
  );
}
