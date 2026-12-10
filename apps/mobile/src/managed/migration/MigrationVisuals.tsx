/**
 * The guided passkey setup's pictures on the phone: the scattered “before” beside the one “now”, the one key as a
 * wallet card wired to the three places it opens, and each Whombat's four stages. Drawn with react-native-svg and
 * coloured only from the theme, so they read the same in light and dark and stay sharp from a narrow phone to a
 * tablet. Every picture repeats what the words beside it say, so the drawings are hidden from screen readers.
 */
import type { MigrationBoxPlan, MigrationKeyAction } from '@whombat/client/managed';
import { nativeFontFamilies } from '@whombat/tokens';
import Fingerprint from 'lucide-react-native/icons/fingerprint-pattern';
import { type ReactNode, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import Svg, { Circle, G, Path, Rect, Text as SvgText } from 'react-native-svg';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import {
  ArrowDown,
  ArrowRight,
  Check,
  Globe,
  HardDrive,
  KeyRound,
  LinkIcon,
  Lock,
  type LucideIcon,
  Plus,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from '../../ui/icons';
import { whombatAccentColor } from '../../ui/whombatButton';

type Theme = ReturnType<typeof useTheme>;

/** The one address everything moves to, and the old ones the “before” scatters: domains, not copy. */
const APP_DOMAIN = 'app.whombat.com';
const OLD_DOMAINS = ['work.whombat.app', 'home.whombat.app', 'whombat.app'] as const;

/** From this width the two halves of the diagram sit side by side (a tablet, a phone on its side). */
const SIDE_BY_SIDE = 560;

const hidden = {
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;

/* ───────────────────────────── Small glyphs drawn inside an SVG ───────────────────────────── */

/** Lucide's outlines (24 × 24), as paths so they can sit inside one drawing. */
const GLYPHS = {
  key: [
    'M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z',
    'M16.5 7.5h.01',
  ],
  lock: [
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
    'M7 11V7a5 5 0 0 1 10 0v4',
  ],
  mail: [
    'm22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7',
    'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  ],
  house: [
    'M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8',
    'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  ],
  briefcase: [
    'M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16',
    'M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z',
  ],
  archive: [
    'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
    'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8',
    'M10 12h4',
  ],
  check: ['M20 6 9 17l-5-5'],
} as const;

function Glyph({
  name,
  x,
  y,
  size,
  color,
  weight = 2,
}: {
  name: keyof typeof GLYPHS;
  x: number;
  y: number;
  size: number;
  color: string;
  weight?: number;
}) {
  const scale = size / 24;
  return (
    <G transform={`translate(${x} ${y}) scale(${scale})`}>
      {GLYPHS[name].map((d) => (
        <Path
          key={d}
          d={d}
          fill="none"
          stroke={color}
          strokeWidth={weight}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </G>
  );
}

/** The three loose keys' colours: three of the purpose accents, as the old separate passkeys. */
function oldKeyTones(theme: Theme): readonly [string, string, string] {
  return [
    whombatAccentColor('blue', theme),
    whombatAccentColor('amber', theme),
    whombatAccentColor('purple', theme),
  ];
}

/* ───────────────────────────── Step 1: before and now ───────────────────────────── */

const ART_W = 300;
const ART_H = 176;

/** Three windows on three addresses, each with a key of its own, their dotted paths tangled. */
function BeforeArt() {
  const theme = useTheme();
  const c = theme.colors;
  const tones = oldKeyTones(theme);
  const mono = nativeFontFamilies.mono[500];
  const windows = [
    { x: 12, y: 14, rot: -5, tone: tones[0], domain: OLD_DOMAINS[0] },
    { x: 136, y: 30, rot: 4, tone: tones[1], domain: OLD_DOMAINS[1] },
    { x: 50, y: 74, rot: -1.5, tone: tones[2], domain: OLD_DOMAINS[2] },
  ];
  const loose = [
    { x: 244, y: 146, tone: tones[0] },
    { x: 134, y: 152, tone: tones[1] },
    { x: 26, y: 150, tone: tones[2] },
  ];
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${ART_W} ${ART_H}`}>
      <G fill="none" stroke={tint(c.mut, 0.6)} strokeWidth={1.4} strokeDasharray="3 4" strokeLinecap="round">
        <Path d="M62 72 C 30 118, 230 108, 254 156" />
        <Path d="M222 92 C 262 136, 70 118, 144 162" />
        <Path d="M120 146 C 150 186, 20 148, 36 160" />
      </G>
      {windows.map((w) => (
        <G key={w.domain} transform={`rotate(${w.rot} ${w.x + 75} ${w.y + 38})`}>
          <Rect x={w.x} y={w.y} width={150} height={76} rx={9} fill={c.sf} stroke={c.line2} strokeWidth={1} />
          <Path d={`M${w.x} ${w.y + 19} H${w.x + 150}`} stroke={c.line} strokeWidth={1} />
          <Circle cx={w.x + 10} cy={w.y + 9.5} r={2.3} fill={c.line2} />
          <Circle cx={w.x + 18} cy={w.y + 9.5} r={2.3} fill={c.line2} />
          <Circle cx={w.x + 26} cy={w.y + 9.5} r={2.3} fill={c.line2} />
          <SvgText x={w.x + 35} y={w.y + 12.6} fontSize={8.6} fontFamily={mono} fill={c.mut}>
            {w.domain}
          </SvgText>
          <Rect x={w.x + 13} y={w.y + 30} width={74} height={6} rx={3} fill={c.sf2} />
          <Rect x={w.x + 13} y={w.y + 43} width={52} height={6} rx={3} fill={c.sf2} />
          <Rect x={w.x + 13} y={w.y + 56} width={62} height={6} rx={3} fill={c.sf2} />
          <Circle cx={w.x + 127} cy={w.y + 46} r={12} fill={w.tone} />
          <Glyph name="key" x={w.x + 120} y={w.y + 39} size={14} color={c.btnfg} />
        </G>
      ))}
      {loose.map((k) => (
        <G key={k.x}>
          <Circle cx={k.x + 10} cy={k.y + 10} r={10} fill={k.tone} />
          <Glyph name="key" x={k.x + 3.5} y={k.y + 3.5} size={13} color={c.btnfg} />
        </G>
      ))}
    </Svg>
  );
}

/** One app on app.whombat.com: email in, one glowing key, calm solid lines out to every Whombat and Whombat Home. */
function NowArt() {
  const theme = useTheme();
  const c = theme.colors;
  const mono = nativeFontFamilies.mono[500];
  const nodes = [
    { cx: 80, glyph: 'briefcase' as const },
    { cx: 150, glyph: 'house' as const },
    { cx: 220, glyph: 'archive' as const },
  ];
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${ART_W} ${ART_H}`}>
      <Rect
        x={22}
        y={6}
        width={256}
        height={164}
        rx={14}
        fill={c.sf}
        stroke={tint(c.ok, 0.45)}
        strokeWidth={1}
      />
      <Path d="M22 30 H278" stroke={c.line} strokeWidth={1} />
      <Circle cx={35} cy={18} r={2.5} fill={c.line2} />
      <Circle cx={44} cy={18} r={2.5} fill={c.line2} />
      <Circle cx={53} cy={18} r={2.5} fill={c.line2} />
      <Rect x={92} y={10} width={116} height={15} rx={7.5} fill={tint(c.ok, 0.12)} />
      <Glyph name="lock" x={99} y={13} size={9} color={c.okText} weight={2.4} />
      <SvgText x={112} y={21} fontSize={8.6} fontFamily={mono} fill={c.okText}>
        {APP_DOMAIN}
      </SvgText>
      {/* Email sign-in. */}
      <Rect x={104} y={40} width={92} height={20} rx={10} fill={c.sf2} stroke={c.line2} strokeWidth={1} />
      <Glyph name="mail" x={112} y={44} size={12} color={c.brand} />
      <Rect x={130} y={47.5} width={56} height={5} rx={2.5} fill={c.line2} />
      <Path d="M150 60 V72" stroke={c.ok} strokeWidth={1.6} strokeLinecap="round" />
      {/* The one key, glowing. */}
      <Circle cx={150} cy={93} r={30} fill={tint(c.ok, 0.08)} />
      <Circle cx={150} cy={93} r={24} fill={tint(c.ok, 0.16)} />
      <Circle cx={150} cy={93} r={17} fill={c.ok} />
      <Glyph name="key" x={140} y={83} size={20} color={c.sf} />
      <G fill="none" stroke={c.ok} strokeWidth={1.6} strokeLinecap="round">
        {nodes.map((n) => (
          <Path key={n.cx} d={`M150 110 C 150 126, ${n.cx} 126, ${n.cx} 136`} />
        ))}
      </G>
      {nodes.map((n) => (
        <G key={n.cx}>
          <Circle cx={n.cx} cy={150} r={14} fill={c.sf} stroke={c.ok} strokeWidth={1.3} />
          <Glyph name={n.glyph} x={n.cx - 7} y={143} size={14} color={c.okText} />
        </G>
      ))}
    </Svg>
  );
}

export interface BeforeAfterWords {
  beforeLabel: string;
  beforeTitle: string;
  beforeCaption: string;
  afterLabel: string;
  afterTitle: string;
  /** The phone's wording of the “now” caption. */
  afterCaption: string;
}

function CompareCard({
  now,
  label,
  title,
  caption,
  art,
}: {
  now: boolean;
  label: string;
  title: string;
  caption: string;
  art: ReactNode;
}) {
  const theme = useTheme();
  const c = theme.colors;
  return (
    <View
      style={{
        flex: 1,
        padding: 14,
        gap: 12,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: now ? tint(c.ok, 0.4) : c.line,
        backgroundColor: c.sf,
      }}
    >
      <View style={{ flexDirection: 'row' }}>
        <View
          style={{
            paddingVertical: 3,
            paddingHorizontal: 9,
            borderRadius: 999,
            backgroundColor: now ? tint(c.ok, 0.14) : c.sf2,
          }}
        >
          <Text size={11} weight={500} mono tracking={0.05} uppercase color={now ? c.okText : c.mut}>
            {label}
          </Text>
        </View>
      </View>
      <View
        {...hidden}
        style={{
          width: '100%',
          maxWidth: 420,
          alignSelf: 'center',
          aspectRatio: ART_W / ART_H,
          borderRadius: 12,
          backgroundColor: now ? tint(c.ok, 0.05) : c.bg,
          overflow: 'hidden',
        }}
      >
        {art}
      </View>
      <View style={{ gap: 4 }}>
        <Text size={15.5} weight={600} lh={1.3}>
          {title}
        </Text>
        <Text size={13.5} lh={1.45} color={c.ink2}>
          {caption}
        </Text>
      </View>
    </View>
  );
}

/** Step 1's centrepiece: the scattered “before” and the one “now”, stacked on a phone, side by side when wide. */
export function BeforeAfterDiagram({ words }: { words: BeforeAfterWords }) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const wide = width >= SIDE_BY_SIDE;
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));
  const Arrow = wide ? ArrowRight : ArrowDown;
  return (
    <View
      testID="migration-before-now"
      onLayout={onLayout}
      style={{ flexDirection: wide ? 'row' : 'column', alignItems: 'stretch', gap: 10 }}
    >
      <CompareCard
        now={false}
        label={words.beforeLabel}
        title={words.beforeTitle}
        caption={words.beforeCaption}
        art={<BeforeArt />}
      />
      <View
        {...hidden}
        style={{ alignItems: 'center', justifyContent: 'center', marginVertical: wide ? 0 : -22 }}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.colors.btn,
            borderWidth: 3,
            borderColor: theme.colors.bg,
            zIndex: 1,
          }}
        >
          <Arrow size={16} color={theme.colors.btnfg} strokeWidth={2.2} />
        </View>
      </View>
      <CompareCard
        now
        label={words.afterLabel}
        title={words.afterTitle}
        caption={words.afterCaption}
        art={<NowArt />}
      />
    </View>
  );
}

/* ───────────────────────────── Step 2: the one key ───────────────────────────── */

const ACTION_ICON: Record<MigrationKeyAction, LucideIcon> = { reuse: Check, adopt: Sparkles, create: Plus };

/** The badge's colour per action: green for a key that's ready, amber for one upgraded in place, plain for a new one. */
function actionColors(theme: Theme, action: MigrationKeyAction): { fill: string; glyph: string } {
  const c = theme.colors;
  if (action === 'reuse') return { fill: c.ok, glyph: c.btnfg };
  if (action === 'adopt') return { fill: c.warn, glyph: c.btnfg };
  return { fill: tint(c.btnfg, 0.2), glyph: c.btnfg };
}

/** The one passkey as a wallet card, its stems down to the three places it opens. */
export function PasskeyWalletCard({
  action,
  domain,
  name,
  email,
  scopes,
}: {
  action: MigrationKeyAction;
  domain: string;
  name: string;
  email: string;
  scopes: { web: string; mobile: string; backups: string };
}) {
  const theme = useTheme();
  const c = theme.colors;
  const badge = actionColors(theme, action);
  const BadgeIcon = ACTION_ICON[action];
  const soft = tint(c.btnfg, 0.72);
  const tiles: { id: string; icon: LucideIcon; label: string }[] = [
    { id: 'web', icon: Globe, label: scopes.web },
    { id: 'mobile', icon: Smartphone, label: scopes.mobile },
    { id: 'backups', icon: HardDrive, label: scopes.backups },
  ];
  return (
    <View testID="migration-key-vault" style={{ width: '100%', maxWidth: 460, alignSelf: 'center' }}>
      <View
        style={{
          minHeight: 176,
          padding: 18,
          gap: 18,
          borderRadius: 22,
          backgroundColor: c.btn,
          overflow: 'hidden',
          boxShadow: theme.shadows.toast.boxShadow,
        }}
      >
        <View {...hidden} style={{ position: 'absolute', top: 0, right: 0 }}>
          <Svg width={210} height={170} viewBox="0 0 210 170">
            <G fill="none" stroke={tint(c.btnfg, 0.1)} strokeWidth={1.2}>
              <Circle cx={200} cy={-6} r={124} />
              <Circle cx={200} cy={-6} r={90} />
              <Circle cx={200} cy={-6} r={56} />
            </G>
          </Svg>
        </View>
        <View {...hidden} style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <View
            style={{
              width: 50,
              height: 50,
              borderRadius: 16,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: tint(c.btnfg, 0.12),
            }}
          >
            <Fingerprint size={26} color={c.btnfg} strokeWidth={1.8} />
          </View>
          <View
            testID={`migration-key-badge-${action}`}
            style={{
              marginLeft: -10,
              marginTop: -6,
              width: 28,
              height: 28,
              borderRadius: 14,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: badge.fill,
              borderWidth: 2.5,
              borderColor: c.btn,
            }}
          >
            <BadgeIcon size={13} color={badge.glyph} strokeWidth={2.6} />
          </View>
        </View>
        <View style={{ gap: 4, paddingRight: 34 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Lock size={12} color={soft} strokeWidth={2.2} />
            <Text size={12} weight={500} mono color={soft} numberOfLines={1}>
              {domain}
            </Text>
          </View>
          <Text size={21} weight={700} tracking={-0.01} color={c.btnfg} numberOfLines={1}>
            {name}
          </Text>
          {email ? (
            <Text size={13.5} color={soft} numberOfLines={1}>
              {email}
            </Text>
          ) : null}
        </View>
        <View {...hidden} style={{ position: 'absolute', right: 16, bottom: 16 }}>
          <Svg width={26} height={26} viewBox="0 0 24 24">
            <G fill="none" stroke={tint(c.btnfg, 0.5)} strokeWidth={1.8} strokeLinecap="round">
              <Path d="M8 8.5a5 5 0 0 1 0 7" />
              <Path d="M11.5 6a8.5 8.5 0 0 1 0 12" />
              <Path d="M15 3.5a12 12 0 0 1 0 17" />
            </G>
          </Svg>
        </View>
      </View>
      <View {...hidden} style={{ height: 30, marginHorizontal: 4 }}>
        <Svg width="100%" height="100%" viewBox="0 0 300 30" preserveAspectRatio="none">
          <G fill="none" stroke={c.line2} strokeWidth={1.5} strokeLinecap="round">
            <Path d="M150 0 C 150 16, 50 14, 50 30" vectorEffect="non-scaling-stroke" />
            <Path d="M150 0 V30" vectorEffect="non-scaling-stroke" />
            <Path d="M150 0 C 150 16, 250 14, 250 30" vectorEffect="non-scaling-stroke" />
          </G>
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {tiles.map((t) => (
          <View
            key={t.id}
            testID={`migration-scope-${t.id}`}
            style={{
              flex: 1,
              minWidth: 0,
              alignItems: 'center',
              gap: 8,
              paddingVertical: 12,
              paddingHorizontal: 6,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: c.line,
              backgroundColor: c.sf,
            }}
          >
            <View
              {...hidden}
              style={{
                width: 36,
                height: 36,
                borderRadius: 18,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: c.sf2,
              }}
            >
              <t.icon size={17} color={c.ink2} strokeWidth={1.9} />
            </View>
            <Text size={12.5} weight={500} lh={1.3} style={{ textAlign: 'center' }}>
              {t.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/* ───────────────────────────── Step 3: where each Whombat stands ───────────────────────────── */

type StageBox = Pick<MigrationBoxPlan, 'status' | 'enrolled' | 'hasUnifiedKey'>;

/** Connect → passkey → backups → tidy: how far a Whombat got, and whether it waits on something outside the person. */
export function boxStage(box: StageBox): { reached: number; held: boolean } {
  switch (box.status) {
    case 'done':
      return { reached: 4, held: false };
    case 'ready_to_retire':
      return { reached: 3, held: false };
    case 'backups_pending':
      return { reached: 2, held: false };
    case 'open':
      return { reached: 1, held: false };
    case 'locked':
      return { reached: 0, held: false };
    case 'needs_update':
      return { reached: box.hasUnifiedKey ? 3 : 1, held: true };
    case 'offline':
      return { reached: !box.enrolled ? 0 : box.hasUnifiedKey ? 2 : 1, held: true };
  }
}

const STAGE_ICONS: readonly LucideIcon[] = [LinkIcon, KeyRound, ShieldCheck, Sparkles];

type StageState = 'done' | 'current' | 'held' | 'todo';

function StageDot({ state, icon: Icon, theme }: { state: StageState; icon: LucideIcon; theme: Theme }) {
  const c = theme.colors;
  const size = 24;
  const base = {
    width: size,
    height: size,
    borderRadius: size / 2,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  if (state === 'done')
    return (
      <View style={{ ...base, backgroundColor: c.ok }}>
        <Check size={13} color={c.sf} strokeWidth={3} />
      </View>
    );
  if (state === 'current')
    return (
      <View style={{ ...base, backgroundColor: tint(c.warn, 0.16), borderWidth: 1.5, borderColor: c.warn }}>
        <Icon size={12} color={c.warnText} strokeWidth={2.2} />
      </View>
    );
  if (state === 'held')
    return (
      <View
        style={{
          ...base,
          backgroundColor: c.sf,
          borderWidth: 1.5,
          borderStyle: 'dashed',
          borderColor: c.mut,
        }}
      >
        <Icon size={11} color={c.mut} strokeWidth={2} />
      </View>
    );
  return (
    <View style={{ ...base, backgroundColor: c.sf, borderWidth: 1, borderColor: c.line2 }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.line2 }} />
    </View>
  );
}

/** A Whombat's four stages as a compact track: finished ones green with a check, the next amber, a held one quiet. */
export function FourStageTrack({
  box,
  labels,
}: {
  box: StageBox;
  labels: { connect: string; key: string; backups: string; tidy: string };
}) {
  const theme = useTheme();
  const c = theme.colors;
  const { reached, held } = boxStage(box);
  const words = [labels.connect, labels.key, labels.backups, labels.tidy];
  return (
    <View {...hidden} testID="migration-box-track" style={{ flexDirection: 'row', paddingVertical: 2 }}>
      {words.map((label, i) => {
        const state: StageState = i < reached ? 'done' : i === reached ? (held ? 'held' : 'current') : 'todo';
        const lineIn = i < reached ? c.ok : c.line2;
        const lineOut = i + 1 < reached ? c.ok : c.line2;
        const icon = STAGE_ICONS[i] ?? Check;
        return (
          <View
            key={label}
            testID={`migration-stage-${i}-${state}`}
            style={{ flex: 1, alignItems: 'center', gap: 6 }}
          >
            <View style={{ width: '100%', height: 24, alignItems: 'center', justifyContent: 'center' }}>
              {i > 0 ? (
                <View
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: '50%',
                    top: 11,
                    height: 2,
                    backgroundColor: lineIn,
                  }}
                />
              ) : null}
              {i < 3 ? (
                <View
                  style={{
                    position: 'absolute',
                    left: '50%',
                    right: 0,
                    top: 11,
                    height: 2,
                    backgroundColor: lineOut,
                  }}
                />
              ) : null}
              <StageDot state={state} icon={icon} theme={theme} />
            </View>
            <Text
              size={11}
              weight={state === 'current' ? 600 : 500}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
              color={state === 'done' ? c.okText : state === 'current' ? c.warnText : c.mut}
              style={{ textAlign: 'center', paddingHorizontal: 2 }}
            >
              {label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/* ───────────────────────────── Step 4: all set ───────────────────────────── */

/** A calm seal for “you're all set”: a check in a green ring, a few short rays. */
export function CompletionSeal({ size = 64 }: { size?: number }) {
  const theme = useTheme();
  const c = theme.colors;
  return (
    <View {...hidden} style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox="0 0 72 72">
        <G stroke={tint(c.ok, 0.55)} strokeWidth={2} strokeLinecap="round">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <Path key={deg} d="M36 3 V9" transform={`rotate(${deg} 36 36)`} />
          ))}
        </G>
        <Circle cx={36} cy={36} r={23} fill={tint(c.ok, 0.16)} />
        <Circle cx={36} cy={36} r={17} fill={c.ok} />
        <Glyph name="check" x={26} y={26} size={20} color={c.sf} weight={3} />
      </Svg>
    </View>
  );
}
