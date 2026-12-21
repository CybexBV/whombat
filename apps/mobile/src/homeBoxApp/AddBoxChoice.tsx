/**
 * Add a box, in the switcher's sheet (docs/decisions/home.md): one row that opens the choice in place, a Whombat (the
 * way a phone adds one today) or a Whombat Home (joining one by its letters or an invite). Each choice is one button,
 * 44dp at least, read as its name and line. Where the phone adds no Whombat here (the Home app, the demo), the row is
 * Add a Whombat Home itself, in the Home entry's words, and opens it at once: a choice of one is no choice.
 * Manage your boxes offers the same two choices (`AddBoxOption`) under its own Add a box row.
 */
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { unifiedWords } from '@whombat/client/unified';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronRight, LayoutGrid, Plus } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';
import { useHomeTint } from './parts';

export function AddBoxChoice({
  open,
  onWhombat,
  onHome,
  onManage,
}: {
  /** The sheet shows: the choice starts folded each time it opens. */
  open: boolean;
  onWhombat?: () => void;
  onHome: () => void;
  onManage?: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.addBox;
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    if (!open) setChoosing(false);
  }, [open]);
  // As the sheet's other actions: 52dp, edge to edge under a hairline.
  const row = {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  } as const;
  if (!onWhombat) {
    const manage = unifiedWords(rawLocale).switcher.manageHomes;
    return (
      <>
        <Touchable
          onPress={onHome}
          feedback="wash"
          accessibilityRole="button"
          accessibilityLabel={words.standalone.phone.addHome}
          testID="add-box-home"
          style={row}
        >
          <Plus size={20} color={theme.colors.mut} strokeWidth={2} />
          <Text size={16} weight={500} color={theme.colors.ink2}>
            {words.standalone.phone.addHome}
          </Text>
        </Touchable>
        {onManage ? (
          <Touchable
            onPress={onManage}
            feedback="wash"
            accessibilityRole="button"
            accessibilityLabel={manage}
            style={row}
          >
            <LayoutGrid size={20} color={theme.colors.mut} strokeWidth={2} />
            <Text size={16} weight={500} color={theme.colors.ink2}>
              {manage}
            </Text>
          </Touchable>
        ) : null}
      </>
    );
  }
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
        <Plus size={20} color={theme.colors.mut} strokeWidth={2} />
        <Text size={16} weight={500} color={theme.colors.ink2}>
          {words.menu.add}
        </Text>
      </Touchable>
      {choosing ? (
        <View accessibilityLabel={w.lead}>
          <AddBoxOption title={w.whombat} line={w.whombatLine} onPress={onWhombat} />
          <AddBoxOption home title={w.home} line={w.homeLine} onPress={onHome} />
        </View>
      ) : null}
    </>
  );
}

/**
 * One of the two choices: the Whombat mark or the house on Home's wood tone, its words and a chevron. `inset` lines it up
 * under the row that opened it (the sheet's icon column by default).
 */
export function AddBoxOption({
  home = false,
  title,
  line,
  onPress,
  inset = 56,
}: {
  home?: boolean;
  title: string;
  line: string;
  onPress: () => void;
  inset?: number;
}) {
  const theme = useTheme();
  const tint = useHomeTint(theme.colors.sf);
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${line}`}
      testID={home ? 'add-box-home' : 'add-box-whombat'}
      style={{
        minHeight: 60,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 12,
        paddingLeft: inset,
        paddingRight: 22,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 36,
          height: 36,
          borderRadius: theme.radii.button,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: home ? tint : theme.colors.sf2,
        }}
      >
        <WhombatLogo product={home ? 'home' : 'whombat'} height={18} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text size={15.5} weight={600}>
          {title}
        </Text>
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
      <ChevronRight size={18} color={theme.colors.mut} strokeWidth={2} />
    </Touchable>
  );
}
