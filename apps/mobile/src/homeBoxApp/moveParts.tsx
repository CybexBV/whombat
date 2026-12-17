/**
 * The parts every page of Migrate from Home Assistant shares on the phone (`docs/design-handoff/home-migrate/`, the
 * iPhone app's pictures): what each page is given, its frame (the app's bar with Back, named after the step before,
 * and Later; what scrolls; the step's one button full width at the bottom), the head with its kicker and “Step 2 of 3 ·
 * Bring in” over three bars, cards of rows, chips, notes, and the person's Whombats the move asks.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HaWhombatSource, haHandOverWhombats } from '@whombat/client/home-box/v2';
import type {
  HomeMigrateSplit,
  HomeMoveHead,
  HomeMoveIcon,
  HomeMoveWords,
  Migration,
} from '@whombat/client/home-box-app';
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import { useSessionProtocol } from '@whombat/client/react';
import { type ReactNode, useMemo, useRef } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { useBurrowName } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { demoHaFolder, demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { HOME_SIDE, HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { tint } from '../ui/glanceColors';
import { BackBar, Screen } from '../ui/headers';
import {
  Cable,
  Check,
  CircleHelp,
  CircleMinus,
  Eye,
  GitMerge,
  House,
  Layers,
  Lightbulb,
  type LucideIcon,
  Sparkles,
  Star,
  Thermometer,
  TriangleAlert,
  Zap,
} from '../ui/icons';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

/** Where the move is: a step opened by hand, What still needs Home Assistant, or the address and token. */
export interface MoveGo {
  step?: 'connect' | 'bring_in' | 'brought_in';
  status?: true;
  manual?: true;
}

/** What every page of the move has to hand. */
export interface MoveCtx {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  w: HomeMoveWords;
  m: Migration;
  /** The owner's name, for an admin's lines. */
  owner: string | null;
  role: 'owner' | 'admin';
  /** Opens a page of the move, over where it stands; `{}` is where it stands. */
  go: (to: MoveGo) => void;
  /** Leaves the move: Later, and Back from its first page. */
  later: () => void;
  /** What Back says on the first page: the page the move was opened from. */
  from: string;
  fail: (error: unknown) => void;
}

/**
 * The person's own Whombats the move asks which Home Assistants they reach: the Whombat open now and, with All Whombats
 * on, the others the phone holds a session with, each while that session is open and answers the move's calls. The
 * Whombats and the Home box never talk to each other: the phone asks each and gives the Home box what one hands over.
 * In the demo world the demo's Whombat answers with the made-up ones.
 */
export function useMoveWhombats(): HomeMigrateWhombat[] {
  const device = useHomeDevice();
  const managed = useManaged();
  const owner = useIsOwner();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const burrowName = useBurrowName();
  const protocol = useSessionProtocol();
  const { rawLocale } = useI18n();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;

  const demo = !managed ? (device?.demo ?? null) : null;
  const current = managed?.applianceId ?? null;
  const name = managed?.applianceName?.trim() || burrowName || current;
  const others = pool
    .filter((p) => p.device !== current)
    .map((p) => `${p.device}:${p.name}:${p.status}:${p.viewerRole ?? ''}`)
    .join(',');
  // `others`, `protocol` and the open Whombat's facts stand for what is asked: the list is made again only when one
  // changes, so each Whombat's question isn't asked again on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys cover `pool` and `all`
  return useMemo(() => {
    if (demo)
      return [
        {
          device: demo.whombat.device,
          name: demo.whombat.name,
          api: demoWhombatHomeApi(demo.app),
          folder: demoHaFolder,
        },
      ];
    const sources: HaWhombatSource[] = [];
    if (managed && current && name) sources.push({ device: current, name, owner, session: managed.session });
    for (const p of pool) {
      if (p.device === current) continue;
      const mine = p.viewerRole === 'owner';
      sources.push({
        device: p.device,
        name: p.name,
        owner: mine,
        session: mine && p.status === 'open' ? (all?.scopeOf(p.device)?.session ?? null) : null,
      });
    }
    return haHandOverWhombats(sources, () => locale.current);
  }, [demo, managed?.session, current, name, owner, others, protocol?.minor, all]);
}

/** The Home Assistant mark, in its maker's blue. Decorative: Home Assistant is named beside it. */
export function HaMark({ size }: { size: number }) {
  return <BrandMark mark="homeassistant" size={size} />;
}

const ICONS: Record<Exclude<HomeMoveIcon, 'ha'>, LucideIcon> = {
  home: House,
  cable: Cable,
  help: CircleHelp,
  alert: TriangleAlert,
  zap: Zap,
  sparkles: Sparkles,
  dash: CircleMinus,
  star: Star,
  eye: Eye,
  check: Check,
  bulb: Lightbulb,
  merge: GitMerge,
  layers: Layers,
  thermo: Thermometer,
};

/** One of the move's glyphs, or the Home Assistant mark. */
export function MoveIcon({ icon, size, color }: { icon: HomeMoveIcon; size: number; color: string }) {
  if (icon === 'ha') return <HaMark size={size} />;
  const Icon = ICONS[icon];
  return <Icon size={size} color={color} strokeWidth={1.75} />;
}

/** A sentence with one part set apart in mono (an address). */
export function SplitText({
  s,
  size = 13,
  color,
  lh = 1.45,
}: {
  s: HomeMigrateSplit;
  size?: number;
  color?: string;
  lh?: number;
}) {
  const theme = useTheme();
  const c = color ?? theme.colors.mut;
  return (
    <Text size={size} lh={lh} color={c}>
      {s.before}
      {s.hole ? (
        <Text size={size - 0.5} lh={lh} mono color={theme.colors.ink2}>
          {s.hole}
        </Text>
      ) : null}
      {s.after}
    </Text>
  );
}

/** The app's bar: Back, by the step before's name, and Later at the right; nothing at all while Take over runs. */
export type MoveBar = { back: string; onBack: () => void; later: (() => void) | null } | null;

/**
 * A page of the move: the bar, what scrolls, and the foot with the step's note and its one button, full width at the
 * bottom.
 */
export function MoveFrame({
  w,
  bar,
  foot,
  children,
  testID,
}: {
  w: HomeMoveWords;
  bar: MoveBar;
  foot?: ReactNode;
  children: ReactNode;
  testID: string;
}) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  return (
    <Screen>
      {bar ? (
        <BackBar
          label={bar.back}
          onPress={bar.onBack}
          right={
            bar.later ? (
              <Touchable
                onPress={bar.later}
                feedback="fade"
                ringRadius={10}
                accessibilityRole="button"
                accessibilityLabel={w.later}
                testID="home-move-later"
                style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 4, justifyContent: 'center' }}
              >
                <Text size={17} color={theme.colors.brand}>
                  {w.later}
                </Text>
              </Touchable>
            ) : undefined
          }
        />
      ) : (
        <View style={{ height: 52 }} />
      )}
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: foot ? 20 : 28 + bottomRoom,
          gap: 14,
        }}
        testID={testID}
      >
        {children}
      </ScrollView>
      {foot ? (
        <View
          testID="home-move-foot"
          style={{
            paddingHorizontal: HOME_SIDE,
            paddingTop: 12,
            paddingBottom: 12 + bottomRoom,
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            backgroundColor: theme.colors.bg,
          }}
        >
          {foot}
        </View>
      ) : null}
    </Screen>
  );
}

/** The small line over every page's title: Home Assistant's mark and “Migrate from Home Assistant”. */
export function Kicker({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <HaMark size={14} />
      <Text size={11} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
        {text}
      </Text>
    </View>
  );
}

/** A page's head: the kicker, its title, the lines under it, and on a step “Step 2 of 3 · Bring in” over three bars. */
export function MoveHead({
  kick,
  title,
  sub,
  lead,
  head,
}: {
  kick: string;
  title: string;
  sub?: string | null;
  lead?: string | null;
  head?: HomeMoveHead | null;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Kicker text={kick} />
      <Text size={24} weight={700} lh={1.2} tracking={-0.02} accessibilityRole="header">
        {title}
      </Text>
      {sub ? (
        <Text size={15} lh={1.45} color={theme.colors.mut}>
          {sub}
        </Text>
      ) : null}
      {lead ? (
        <Text size={15} lh={1.55} color={theme.colors.ink2} style={{ marginTop: 2 }}>
          {lead}
        </Text>
      ) : null}
      {head ? <StepBars head={head} /> : null}
    </View>
  );
}

function StepBars({ head }: { head: HomeMoveHead }) {
  const theme = useTheme();
  return (
    <View
      style={{ gap: 7, marginTop: 8 }}
      accessible
      accessibilityLabel={`${head.stepOf}: ${head.stepName}`}
      testID="home-move-steps"
    >
      <Text size={13} color={theme.colors.mut}>
        {`${head.stepOf} · `}
        <Text size={13} weight={600} color={theme.colors.ink}>
          {head.stepName}
        </Text>
      </Text>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {head.steps.map((s) => (
          <View
            key={s.n}
            style={{
              flex: 1,
              height: 4,
              borderRadius: 999,
              backgroundColor:
                s.state === 'done'
                  ? theme.colors.ok
                  : s.state === 'current'
                    ? theme.colors.ink
                    : theme.colors.line2,
            }}
          />
        ))}
      </View>
    </View>
  );
}

/** A glyph on a small tile: amber for what needs a look, green for what went well, the light's orange for favourites. */
export function MoveTile({
  icon,
  tone = null,
  size = 36,
}: {
  icon: HomeMoveIcon | LucideIcon;
  tone?: 'ok' | 'warn' | 'lit' | 'ai' | null;
  size?: number;
}) {
  const theme = useTheme();
  const color =
    tone === 'warn'
      ? theme.colors.warnText
      : tone === 'ok'
        ? theme.colors.okText
        : tone === 'lit'
          ? theme.chart.chart2
          : theme.colors.ink2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size >= 36 ? 10 : 8,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor:
          tone === 'warn'
            ? tint(theme.colors.warn, 0.13)
            : tone === 'ok'
              ? tint(theme.colors.ok, 0.13)
              : tone === 'lit'
                ? tint(theme.chart.chart2, 0.13)
                : theme.colors.sf2,
      }}
    >
      {typeof icon === 'string' ? (
        <MoveIcon icon={icon} size={size >= 36 ? 18 : 15} color={color} />
      ) : (
        (() => {
          const Glyph = icon;
          return <Glyph size={size >= 36 ? 18 : 15} color={color} strokeWidth={1.75} />;
        })()
      )}
    </View>
  );
}

/** A card with its head: a glyph on a tile, its title and the line under it. */
export function MoveCard({
  icon,
  tone = null,
  title,
  sub,
  children,
  testID,
}: {
  icon?: HomeMoveIcon | LucideIcon | null;
  tone?: 'ok' | 'warn' | 'lit' | 'ai' | null;
  title: string;
  sub?: string | null;
  children?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <View testID={testID}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 12,
            paddingTop: 14,
            paddingHorizontal: 16,
            paddingBottom: 10,
          }}
        >
          {icon ? <MoveTile icon={icon} tone={tone} /> : null}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text size={16} weight={700} tracking={-0.01} accessibilityRole="header">
              {title}
            </Text>
            {sub ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {sub}
              </Text>
            ) : null}
          </View>
        </View>
        {children}
      </View>
    </HomeCard>
  );
}

/** A row of a card: an optional glyph on a tile, its words, and a count at the right in mono. */
export function MoveRow({
  icon,
  tone = null,
  title,
  line,
  count,
  first = false,
  testID,
}: {
  icon?: HomeMoveIcon | null;
  tone?: 'ok' | 'warn' | null;
  title: string;
  line?: ReactNode;
  count?: string | null;
  first?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: icon ? 'flex-start' : 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 10,
        minHeight: 44,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {icon ? <MoveTile icon={icon} tone={tone} size={30} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14} weight={600} lh={1.4}>
          {title}
        </Text>
        {line ? (
          typeof line === 'string' ? (
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {line}
            </Text>
          ) : (
            line
          )
        ) : null}
      </View>
      {count ? (
        <Text size={13} mono color={theme.colors.ink2}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

/** A state as the design draws it: works (a green dot), a warning (its triangle), or plain; `busy` while it goes. */
export function MoveChip({
  tone,
  text,
  busy = false,
}: {
  tone: 'ok' | 'warn' | 'plain';
  text: string;
  busy?: boolean;
}) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  const ground =
    tone === 'ok'
      ? tint(theme.colors.ok, 0.13)
      : tone === 'warn'
        ? tint(theme.colors.warn, 0.13)
        : theme.colors.sf2;
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingVertical: 3,
        paddingHorizontal: 9,
        borderRadius: 999,
        backgroundColor: ground,
      }}
    >
      {busy ? <ActivityIndicator size="small" color={color} style={{ transform: [{ scale: 0.7 }] }} /> : null}
      {tone === 'ok' && !busy ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.ok }} />
      ) : null}
      {tone === 'warn' && !busy ? <TriangleAlert size={13} color={color} strokeWidth={2} /> : null}
      <Text size={12.5} weight={600} color={color}>
        {text}
      </Text>
    </View>
  );
}

/** A note in a tinted box: amber for what needs a look. */
export function MoveNote({
  icon: Icon,
  warn = false,
  text,
}: {
  icon: LucideIcon;
  warn?: boolean;
  text: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole={warn ? 'alert' : undefined}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.09) : theme.colors.sf2,
      }}
    >
      <Icon
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.ink2}
        strokeWidth={1.75}
        style={{ marginTop: 2 }}
      />
      <Text size={13.5} lh={1.5} color={warn ? theme.colors.warnText : theme.colors.ink2} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** A quiet line with its glyph, as Rooms' notes. */
export function MoveQuiet({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 2 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ marginTop: 1 }}
      >
        <Icon size={18} color={theme.colors.mut} strokeWidth={1.75} />
      </View>
      <Text size={13.5} lh={1.5} color={theme.colors.mut} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** A spinner with its words, while Home reads. */
export function MoveReading({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }}
    >
      <ActivityIndicator size="small" color={theme.colors.mut} />
      <Text size={14} color={theme.colors.mut}>
        {text}
      </Text>
    </View>
  );
}

/** A quiet link, in the brand colour, with what it leads to: “Enter an address and token instead ›”. */
export function MoveLink({
  label,
  onPress,
  icon: Icon,
  before = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  icon: LucideIcon;
  /** The glyph before the words (‹ back to the list) rather than after them. */
  before?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const glyph = <Icon size={16} color={theme.colors.ink} strokeWidth={2} />;
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minHeight: 44,
        borderRadius: 10,
      }}
    >
      {before ? glyph : null}
      <Text size={15} weight={600}>
        {label}
      </Text>
      {before ? null : glyph}
    </Touchable>
  );
}
