/**
 * The person's Home boxes in the switcher's sheet (docs/decisions/home.md): after their Whombats, each Home box once,
 * with a house, its name and a line (through which Whombat, waiting for the owner's yes, or out of reach). A row is one
 * button, 44dp at least, read as its name and line. A Home box still waiting for the owner's yes has nothing to open.
 */
import type { HomeSwitchRow } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, House } from '../ui/icons';
import { Touchable } from '../ui/Touchable';

export function HomeBoxSwitchRows({
  rows,
  onOpen,
}: {
  rows: readonly HomeSwitchRow[];
  onOpen: (box: string) => void;
}) {
  const theme = useTheme();
  return (
    <>
      {rows.map((r) => {
        const waiting = r.state === 'waiting';
        return (
          <Touchable
            key={r.box}
            onPress={() => onOpen(r.box)}
            disabled={waiting}
            feedback="wash"
            accessibilityRole="button"
            accessibilityState={{ selected: r.here, disabled: waiting }}
            accessibilityLabel={r.label}
            testID={`homebox-${r.box}`}
            style={{
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingVertical: 10,
              paddingHorizontal: 22,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.sf2,
              }}
            >
              <House size={19} color={r.reachable ? theme.colors.ink : theme.colors.mut} strokeWidth={1.9} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text size={15.5} weight={600} numberOfLines={1}>
                {r.name}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
                {r.line}
              </Text>
            </View>
            {r.here ? <Check size={20} color={theme.colors.ink} strokeWidth={2.25} /> : null}
          </Touchable>
        );
      })}
    </>
  );
}
