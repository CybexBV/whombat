/**
 * A setting as one row you tap to change: its icon, its name and the choice in force, opening the choices (iOS's own menu
 * on iPhone, a sheet elsewhere) with that one ticked; a pick hands back its id. Profile's Language and Theme. Whombat's
 * own: it loads the native menu module, which Whombat Home's shared pages leave out.
 */
import { useState } from 'react';
import { View } from 'react-native';
import { plainMenu } from '../data/nativeMenu';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronRight, type LucideIcon } from '../ui/icons';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { Touchable } from '../ui/Touchable';

export function ChoiceRow({
  icon: Icon,
  title,
  options,
  value,
  onPick,
  disabled = false,
  first = false,
}: {
  icon: LucideIcon;
  title: string;
  options: readonly { id: string; label: string }[];
  value: string;
  onPick: (id: string) => void;
  disabled?: boolean;
  first?: boolean;
}) {
  const theme = useTheme();
  const [sheet, setSheet] = useState(false);
  const chosen = options.find((o) => o.id === value)?.label ?? '';
  const spec = plainMenu([options.map((o) => ({ id: o.id, title: o.label, checked: o.id === value }))]);
  const pick = (id: string) => {
    setSheet(false);
    if (id !== value && options.some((o) => o.id === id)) onPick(id);
  };
  const face = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        minHeight: 56,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <Icon size={20} color={theme.colors.ink2} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={16} weight={600}>
          {title}
        </Text>
        <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
          {chosen}
        </Text>
      </View>
      <ChevronRight size={18} color={theme.colors.mut} />
    </View>
  );
  const label = `${title}, ${chosen}`;
  return hasNativeMenu && !disabled ? (
    <NativeMenu spec={spec} onPick={pick} trigger="tap" label={label}>
      {face}
    </NativeMenu>
  ) : (
    <>
      <Touchable
        onPress={() => setSheet(true)}
        disabled={disabled}
        feedback="wash"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
      >
        {face}
      </Touchable>
      <MenuSheet spec={spec} visible={sheet} label={title} onClose={() => setSheet(false)} onPick={pick} />
    </>
  );
}
