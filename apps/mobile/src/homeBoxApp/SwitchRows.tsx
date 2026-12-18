/**
 * The person's homes in the switcher's sheet (docs/decisions/home.md, multi-box.md): after their Whombats, under YOUR
 * HOMES with a hairline above, each home once with a house on Home's wood tone and its state dot, its name, its line
 * from what the phone just saw of it (“This home”, “Only on your home network”, “Last seen 5 min ago”, “Waiting for the
 * owner’s yes”) and what waits there as a count, as a Whombat's row has. A row runs edge to edge, 60dp, read as its
 * name, line and count. A home still waiting for the owner's yes has nothing to open.
 */
import {
  type HomeConnectionState,
  type HomeSeen,
  type HomeSwitchRow,
  homeBoxAppWords,
} from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check } from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { HomeMark } from './parts';

/**
 * When the phone last had each home's session open, in this run of the app: the sheet opens no session just to say how
 * a home is, so a home the person just left says “Last seen 2 min ago” and one not opened yet says what it is.
 */
const lastOpen = new Map<string, string>();

/** A home's page holds its session open now: remembered as last seen. */
export function noteHomeSeen(box: string, at: Date = new Date()): void {
  lastOpen.set(box, at.toISOString());
}

/** What the phone saw of a home: when it last had it open, never a stored address. */
export function phoneHomeSeen(box: string): HomeSeen | null {
  const at = lastOpen.get(box);
  return at ? { phase: null, lastSeen: at } : null;
}

/**
 * What the sheet says of each home: the open home's own session as it stands, so its dot is green while that session
 * answers, as its page's line is; every other home only from when the phone last had it open. The sheet opens no
 * session and asks nothing just to draw a dot, so a home the phone isn't connected to never looks live.
 */
export function phoneHomesSeen(
  open: { box: string; state: HomeConnectionState } | null,
): (box: string) => HomeSeen | null {
  return (box) => {
    const last = phoneHomeSeen(box);
    if (!open || open.box !== box) return last;
    const st = open.state;
    return {
      phase: st.phase,
      route: st.phase === 'open' ? (st.reach?.route ?? null) : null,
      lastSeen: last?.lastSeen ?? null,
    };
  };
}

export function HomeBoxSwitchRows({
  rows,
  onOpen,
  kicker = true,
}: {
  rows: readonly HomeSwitchRow[];
  onOpen: (box: string) => void;
  /** YOUR HOMES over the rows; off where it is the sheet's own title. */
  kicker?: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  if (rows.length === 0) return null;
  return (
    <>
      {kicker ? (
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
      ) : null}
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
          {r.here ? (
            <Check size={18} color={theme.colors.ink2} strokeWidth={2.25} />
          ) : r.waiting > 0 ? (
            <WaitingPill count={r.waiting} />
          ) : null}
        </Touchable>
      ))}
    </>
  );
}

/**
 * How much waits on a box, on an `ink` pill in Chat's unread colours: news, not trouble (red says something is broken).
 * Decorative: the row's name says it.
 */
export function WaitingPill({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        minWidth: 22,
        minHeight: 22,
        paddingHorizontal: 7,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.ink,
      }}
    >
      <Text size={12} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1.3}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
