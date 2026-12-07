/**
 * Add a box, in the switcher's sheet (docs/decisions/home.md): one row that opens the choice in place, a Whombat (the
 * way a phone adds one today) or a Whombat Home (joining one by its letters or an invite). Each choice is one button,
 * 44dp at least, read as its name and line. Where the phone can't add a Whombat here (the demo), only Home is offered.
 */
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { House, Plus, Server } from '../ui/icons';
import { Touchable } from '../ui/Touchable';

export function AddBoxChoice({
  open,
  onWhombat,
  onHome,
}: {
  /** The sheet shows: the choice starts folded each time it opens. */
  open: boolean;
  onWhombat?: () => void;
  onHome: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.addBox;
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    if (!open) setChoosing(false);
  }, [open]);
  const row = {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  } as const;
  return (
    <>
      <Touchable
        onPress={() => setChoosing((v) => !v)}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: choosing }}
        accessibilityLabel={words.menu.add}
        style={row}
      >
        <View style={{ width: 38, alignItems: 'center' }}>
          <Plus size={18} color={theme.colors.mut} />
        </View>
        <Text size={15.5} color={theme.colors.ink}>
          {words.menu.add}
        </Text>
      </Touchable>
      {choosing ? (
        <View accessibilityLabel={w.lead}>
          {onWhombat ? (
            <Choice icon={Server} title={w.whombat} line={w.whombatLine} onPress={onWhombat} />
          ) : null}
          <Choice icon={House} title={w.home} line={w.homeLine} onPress={onHome} />
        </View>
      ) : null}
    </>
  );
}

function Choice({
  icon: Icon,
  title,
  line,
  onPress,
}: {
  icon: typeof House;
  title: string;
  line: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${line}`}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10,
        paddingLeft: 72,
        paddingRight: 22,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Icon size={18} color={theme.colors.ink2} strokeWidth={1.9} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
    </Touchable>
  );
}
