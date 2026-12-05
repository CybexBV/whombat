/**
 * The open Whombat in a tab's top row (docs/app/decisions/whombat-switcher.md): its first letter in a round mark, its
 * name and a chevron, between the title and Search. A tap opens the switcher's sheet. A count on it says how much
 * waits on the person's other Whombats (the notifications they sent, `push/elsewhere.ts`), so it is clear when to
 * switch. Where the row is narrow or the text large, the mark alone stands for it. On every Whombat the app opens,
 * joined with an account or without one (a community box lists the Whombats this phone joined); not in the demo world.
 */
import { switcherCopy } from '@whombat/client/managed';
import { type BurrowAccent, burrowAccentOf } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useBurrowName } from '../data/BurrowProvider';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useElsewhere } from '../push/useElsewhere';
import { WhombatsSheet } from '../settings/WhombatsSheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronDown } from './icons';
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

function Button() {
  const managed = useManaged();
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const page = usePageFrame();
  const { fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const elsewhere = useElsewhere(managed?.applianceId ?? null);
  const own = useBurrowName()?.trim() || null;
  const listed = managed?.applianceName?.trim() || null;
  // Where the organization's list names the Whombat, that name (as the switcher's rows say it); else the box's own,
  // which the phone keeps from then on so its list says it too.
  const nameSeen = managed?.community ? managed.nameSeen : undefined;
  useEffect(() => {
    if (own && nameSeen) nameSeen(own);
  }, [own, nameSeen]);
  if (!managed) return null;
  const name = (managed.community ? (own ?? listed) : (listed ?? own)) || managed.applianceId;
  const currentKnown = managed.whombats.known(managed.applianceId);
  const currentAccent = currentKnown?.purpose || currentKnown?.accent ? burrowAccentOf(currentKnown) : null;
  const compact = page.right - page.left < NARROW_PAGE || fontScale > LARGE_TEXT;
  const waiting = elsewhere.total;
  const label = switcherCopy(rawLocale).label(name);
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="fade"
        ringRadius={SHELL_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={waiting > 0 ? `${label}. ${t('whombats.elsewhere', { count: waiting })}` : label}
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
          <Mark name={name} accent={currentAccent} />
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
      <WhombatsSheet
        visible={open}
        current={managed.applianceId}
        whombats={managed.whombats}
        waiting={elsewhere.of}
        onAll={() => managed.switchAppliance()}
        {...(managed.openUnified && { onUnified: () => managed.openUnified?.() })}
        onClose={() => setOpen(false)}
      />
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

/** The Whombat's first letter in a round mark tinted with its purpose accent colour (or `btn` when unset). */
export function Mark({
  name,
  accent,
  size = 26,
}: {
  name: string;
  accent?: BurrowAccent | null;
  size?: number;
}) {
  const theme = useTheme();
  const letter = [...name.replace(/^wb-/i, '')][0]?.toLocaleUpperCase() ?? 'W';
  const fill = whombatAccentColor(accent, theme);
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
        backgroundColor: fill,
      }}
    >
      <Text size={size * 0.46} weight={700} color={theme.colors.btnfg} maxFontSizeMultiplier={1}>
        {letter}
      </Text>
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
