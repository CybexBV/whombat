/**
 * The person's Home boxes in the switcher's sheet (docs/decisions/home.md, the Home box mock's phone sheet): after their
 * Whombats, under YOUR HOMES with a hairline above, each Home box once with a house on Home's wood tone and its state
 * dot, its name and its line (“On your home network”, “Through Burrow HQ”, “This home”, “Waiting for the owner’s yes”,
 * “Can’t reach it now”). A row runs edge to edge, 60dp, read as its name and line. A Home box still waiting for the
 * owner's yes has nothing to open.
 */
import { type HomeSwitchRow, homeBoxAppWords } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { HomeMark } from './parts';

export function HomeBoxSwitchRows({
  rows,
  onOpen,
}: {
  rows: readonly HomeSwitchRow[];
  onOpen: (box: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  if (rows.length === 0) return null;
  return (
    <>
      <Text
        size={11}
        weight={500}
        mono
        tracking={0.05}
        color={theme.colors.mut}
        accessibilityRole="header"
        style={{
          paddingHorizontal: 22,
          paddingTop: 14,
          paddingBottom: 6,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        {homeBoxAppWords(rawLocale).menu.kicker}
      </Text>
      {rows.map((r) => (
        <Touchable
          key={r.box}
          onPress={() => onOpen(r.box)}
          disabled={!r.opens}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ selected: r.here, disabled: !r.opens }}
          accessibilityLabel={r.label}
          testID={`homebox-${r.box}`}
          style={{
            minHeight: 60,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 14,
            paddingVertical: 10,
            paddingHorizontal: 22,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <HomeMark size={36} dot={r.dot} ring={theme.colors.sf} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text size={16} weight={600} numberOfLines={1}>
              {r.name}
            </Text>
            <Text size={14} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
              {r.line}
            </Text>
          </View>
          {r.here ? <Check size={18} color={theme.colors.ink2} strokeWidth={2.25} /> : null}
        </Touchable>
      ))}
    </>
  );
}
