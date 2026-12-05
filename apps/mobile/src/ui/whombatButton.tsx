/**
 * The open Whombat in a tab's top row (docs/app/decisions/whombat-switcher.md): its first letter in a round mark, its
 * name and a chevron, between the title and Search; with All Whombats on, the layers mark and “All Whombats”. A tap
 * opens the switcher's sheet. A count on it says how much waits on the person's other Whombats (the notifications they
 * sent, `push/elsewhere.ts`), so it is clear when to switch; All Whombats shows those in its own lists and has none.
 * Where the row is narrow or the text large, the mark alone stands for it. On every Whombat the app opens, joined with
 * an account or without one (a community box lists the Whombats this phone joined); not in the demo world.
 */
import { unifiedWords } from '@whombat/client/unified';
import { type BurrowAccent, burrowAccentOf } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useAllOn } from '../all/host';
import { useBurrowName } from '../data/BurrowProvider';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { useElsewhere } from '../push/useElsewhere';
import { WhombatsSheet } from '../settings/WhombatsSheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from './glanceColors';
import { ChevronDown, Layers } from './icons';
import { SHELL_TARGET } from './places';
import { usePageFrame } from './screenShape';
import { Touchable } from './Touchable';

/** Below this page width, or above this text size, the mark stands alone. */
const NARROW_PAGE = 360;
const LARGE_TEXT = 1.3;

export function WhombatButton() {
  const managed = useManaged();
  if (!managed) return null;
  return <Button />;
}

/**
 * The open Whombat's name as the person knows it: where the organization's list names it, that name (as the switcher's
 * rows say it); else the box's own, which the phone keeps from then on so its list says it too. Null outside a box.
 */
export function useWhombatName(): string | null {
  const managed = useManaged();
  const own = useBurrowName()?.trim() || null;
  const listed = managed?.applianceName?.trim() || null;
  const nameSeen = managed?.community ? managed.nameSeen : undefined;
  useEffect(() => {
    if (own && nameSeen) nameSeen(own);
  }, [own, nameSeen]);
  if (!managed) return null;
  return (managed.community ? (own ?? listed) : (listed ?? own)) || managed.applianceId;
}

function Button() {
  const managed = useManaged();
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const page = usePageFrame();
  const { fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const elsewhere = useElsewhere(managed?.applianceId ?? null);
  const all = useAllOn();
  const own = useWhombatName();
  if (!managed) return null;
  const name = all ? w.allWhombats : (own ?? managed.applianceId);
  const currentKnown = managed.whombats.known(managed.applianceId);
  const currentAccent = currentKnown?.purpose || currentKnown?.accent ? burrowAccentOf(currentKnown) : null;
  const compact = page.right - page.left < NARROW_PAGE || fontScale > LARGE_TEXT;
  const waiting = all ? 0 : elsewhere.total;
  const label = w.label(name);
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="fade"
        ringRadius={SHELL_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={waiting > 0 ? `${label} ${w.elsewhere(waiting)}` : label}
        accessibilityState={{ expanded: open }}
        testID="whombat-button"
        style={{
          minHeight: SHELL_TARGET,
          minWidth: SHELL_TARGET,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <View
          style={{
            height: 34,
            borderRadius: 17,
            paddingLeft: 4,
            paddingRight: compact ? 4 : 8,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            backgroundColor: compact ? undefined : theme.colors.sf2,
          }}
        >
          {all ? <AllMark /> : <Mark name={name} accent={currentAccent} />}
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
              <ChevronDown size={14} color={theme.colors.mut} strokeWidth={2.25} />
            </>
          )}
          {waiting > 0 ? <Count count={waiting} /> : null}
        </View>
      </Touchable>
      <WhombatsSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Maps a Whombat's purpose accent to its theme token colour (no hex literals). */
export function whombatAccentColor(accent: BurrowAccent | null | undefined, theme: NativeTheme): string {
  switch (accent) {
    case 'green':
      return theme.colors.ok;
    case 'blue':
      return theme.chart.chart1;
    case 'amber':
      return theme.colors.warn;
    case 'purple':
      return theme.chart.chart4;
    case 'teal':
      return theme.chart.chart3;
    default:
      return theme.colors.btn;
  }
}

/**
 * The Whombat's first letter in a round mark tinted with its purpose accent colour (or `btn` when unset). `soft`: the
 * letter in that colour on a pale wash of it, as the switcher's rows draw it; `online` adds the dot at its foot (green
 * when it answers, grey when it doesn't). Decorative: the row's words say it.
 */
export function Mark({
  name,
  accent,
  size = 26,
  soft = false,
  online = null,
}: {
  name: string;
  accent?: BurrowAccent | null;
  size?: number;
  soft?: boolean;
  online?: boolean | null;
}) {
  const theme = useTheme();
  const letter = [...name.replace(/^wb-/i, '')][0]?.toLocaleUpperCase() ?? 'W';
  const fill = whombatAccentColor(accent, theme);
  const dot = Math.max(8, Math.round(size * 0.28));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: soft ? tint(fill, 0.16) : fill,
      }}
    >
      <Text
        size={size * 0.46}
        weight={700}
        color={soft ? fill : theme.colors.btnfg}
        maxFontSizeMultiplier={1}
      >
        {letter}
      </Text>
      {online === null ? null : (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            borderWidth: 2,
            borderColor: theme.colors.bg,
            backgroundColor: online ? theme.colors.ok : theme.colors.mut,
          }}
        />
      )}
    </View>
  );
}

/** All Whombats' mark: the layers glyph on a round `sf2` tile, the size of a Whombat's mark. Decorative. */
export function AllMark({ size = 26 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Layers size={Math.round(size * 0.5)} color={theme.colors.ink2} strokeWidth={1.9} />
    </View>
  );
}

/** What waits elsewhere, at the button's top end (`bad` with `btnfg`, ringed in the page's colour). Decorative. */
function Count({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        position: 'absolute',
        top: -4,
        right: -4,
        minWidth: 20,
        height: 20,
        paddingHorizontal: 5,
        borderRadius: 10,
        borderWidth: 2,
        borderColor: theme.colors.bg,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.bad,
      }}
    >
      <Text size={10.5} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
