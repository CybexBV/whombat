/** What the charger's card and its sheet share on the phone: the head, what leads, the facts and how to charge. */
import type {
  ChargerChip,
  ChargerChoice,
  ChargerFact,
  ChargerLead,
  ChargerMode,
  ChargerView,
} from '@whombat/client/home-box-app';
import type { HomeChargerPlace, HomeChargerState } from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../../homeBoxApp/here';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { mixColor } from '../../../ui/HomeMark';
import {
  Check,
  Clock,
  EvCharger,
  type LucideIcon,
  Plug,
  Sun,
  TriangleAlert,
  WifiOff,
  Zap,
} from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';

const CHIP_ICONS: Record<NonNullable<ChargerChip['icon']>, LucideIcon> = {
  bolt: Zap,
  clock: Clock,
  sun: Sun,
  plug: Plug,
  check: Check,
  warning: TriangleAlert,
  offline: WifiOff,
};

const versionOf = (scope: HomeBoxHere | null) =>
  (scope?.state.phase === 'open' ? scope.state.api : scope?.version) ?? null;

/** The charger's place in the open Home box. */
export function useChargerPlace(o: HomeChargerPlace['o'], canChoose: boolean): HomeChargerPlace {
  const scope = useHomeBoxScope();
  const phase = scope?.state.phase;
  const version = versionOf(scope);
  return useMemo(
    () => ({
      app: scope?.app ?? null,
      api: scope?.api ?? null,
      box: scope?.box ?? '',
      version,
      connected: phase === 'open',
      connecting: phase === 'connecting',
      canChoose: canChoose && phase === 'open',
      locale: o.locale ?? null,
      o,
    }),
    [scope?.app, scope?.api, scope?.box, version, phase, canChoose, o],
  );
}

/** `fit`: in a narrow slot. Its letters stand closer and shrink a little before a word is cut off. */
export function ChargerLabel({ text, color, fit }: { text: string; color?: string; fit?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      mono
      size={11}
      weight={500}
      tracking={fit ? 0.03 : 0.06}
      uppercase
      numberOfLines={1}
      adjustsFontSizeToFit={fit}
      minimumFontScale={0.8}
      color={color ?? theme.colors.mut}
    >
      {text}
    </Text>
  );
}

/** The charger's tile, its name and room, and what it is doing. */
export function ChargerHead({ view, end }: { view: ChargerView; end: ReactNode }) {
  const theme = useTheme();
  const { colors } = theme;
  const tone = view.stage === 'charging' ? colors.ok : view.stage === 'problem' ? colors.bad : null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tone ? tint(tone, 0.14) : colors.sf2,
        }}
      >
        <EvCharger size={19} color={tone ?? colors.ink2} strokeWidth={1.75} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={16.5} weight={700} tracking={-0.01} lh={1.35} accessibilityRole="header">
          {view.name}
        </Text>
        {view.room ? (
          <Text size={13} lh={1.4} color={colors.mut}>
            {view.room}
          </Text>
        ) : null}
      </View>
      <Chip chip={view.chip} />
      {end}
    </View>
  );
}

function Chip({ chip }: { chip: ChargerChip }) {
  const { colors } = useTheme();
  const color = chip.tone === 'go' ? colors.okText : chip.tone === 'bad' ? colors.bad : colors.ink2;
  const Icon = chip.icon ? CHIP_ICONS[chip.icon] : null;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 28,
        paddingHorizontal: 10,
        borderRadius: 999,
        backgroundColor:
          chip.tone === 'go'
            ? tint(colors.ok, 0.14)
            : chip.tone === 'bad'
              ? tint(colors.bad, 0.14)
              : colors.sf2,
      }}
    >
      {Icon ? <Icon size={14} color={color} strokeWidth={2} /> : null}
      <Text size={13} weight={600} color={color} numberOfLines={1}>
        {chip.text}
      </Text>
    </View>
  );
}

export function ChargerLeadPart({ lead }: { lead: ChargerLead }) {
  const { colors } = useTheme();
  const color = lead.old ? colors.mut : colors.ink;
  return (
    <View>
      <ChargerLabel text={lead.label} />
      {lead.word ? (
        <Text size={27} weight={700} tracking={-0.02} lh={1.12} color={color} style={{ marginVertical: 7 }}>
          {lead.figure}
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, marginVertical: 5 }}>
          <Text
            mono
            size={46}
            weight={500}
            tracking={-0.05}
            lh={1.1}
            color={color}
            numberOfLines={1}
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1.2}
            style={{ flexShrink: 1 }}
          >
            {lead.figure}
          </Text>
          {lead.unit ? (
            <Text mono size={16} weight={500} color={colors.mut}>
              {lead.unit}
            </Text>
          ) : null}
        </View>
      )}
      <Text size={14} lh={1.4} color={colors.ink2}>
        {lead.line}
      </Text>
    </View>
  );
}

export function ChargerFacts({
  facts,
  columns,
  side = 16,
}: {
  facts: readonly ChargerFact[];
  columns: number;
  side?: number;
}) {
  const { colors } = useTheme();
  const rows: ChargerFact[][] = [];
  for (let i = 0; i < facts.length; i += columns) rows.push(facts.slice(i, i + columns));
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: colors.line2 }}>
      {rows.map((row, i) => (
        <View
          key={row[0]?.key}
          style={{ flexDirection: 'row', borderTopWidth: i ? 1 : 0, borderTopColor: colors.line }}
        >
          {row.map((f, j) => (
            <View
              key={f.key}
              accessible
              accessibilityLabel={`${f.label}: ${spokenFigure(f)}`}
              style={{
                flex: 1,
                minWidth: 0,
                paddingTop: 11,
                paddingBottom: 12,
                paddingLeft: side,
                paddingRight: 6,
                borderLeftWidth: j ? 1 : 0,
                borderLeftColor: colors.line,
              }}
            >
              <ChargerLabel text={f.label} fit />
              <Text
                mono
                size={16}
                weight={500}
                tracking={-0.02}
                lh={1.45}
                numberOfLines={1}
                adjustsFontSizeToFit
                color={f.old ? colors.mut : colors.ink}
                style={{ marginTop: 3 }}
              >
                {f.figure}
                {f.unit ? (
                  <Text mono size={12} color={colors.mut}>
                    {f.unit.startsWith('/') || f.unit === '%' ? f.unit : ` ${f.unit}`}
                  </Text>
                ) : null}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

export const spokenFigure = (f: { figure: string; unit: string | null }) =>
  f.unit ? `${f.figure} ${f.unit}` : f.figure;

/** Everything the card says, for a screen reader that hears the card as one button. */
export function chargerSpoken(view: ChargerView): string {
  const { lead, chip } = view;
  return [
    view.name,
    view.room,
    chip.text,
    `${lead.label} ${spokenFigure(lead)}`,
    lead.line,
    ...view.facts.slice(0, 3).map((f) => `${f.label} ${spokenFigure(f)}`),
  ]
    .filter(Boolean)
    .join(', ');
}

/** How Home charges the car: a press is sent at once, and turns only when the Home box has taken it. */
export function ChargerModes({
  choice,
  state,
  marked = null,
  onPick,
}: {
  choice: ChargerChoice;
  state: Pick<HomeChargerState, 'may' | 'pressed'>;
  /** Looked at but not sent yet: Cheapest while its goal is still being set. */
  marked?: ChargerMode | null;
  onPick: (mode: ChargerMode) => void;
}) {
  const theme = useTheme();
  const { colors } = theme;
  if (choice.modes.length === 0) {
    const says = choice.only?.says ?? choice.blocked;
    return says ? (
      <Text size={14} lh={1.45} color={colors.ink2}>
        {choice.only ? <Text weight={700}>{`${choice.only.label}  `}</Text> : null}
        {says}
      </Text>
    ) : null;
  }
  const { pressed, may } = state;
  // In the dark a card lies lower than its track: ink lifts the picked one instead.
  const lifted = theme.dark ? mixColor(colors.ink, colors.sf2, 0.12) : colors.sf;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={choice.title}
      style={{ flexDirection: 'row', gap: 2, padding: 3, borderRadius: 11, backgroundColor: colors.sf2 }}
    >
      {choice.modes.map(({ mode, label }) => {
        const on = choice.mode === mode;
        const waiting = pressed.mode === mode;
        return (
          <Touchable
            key={mode}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ selected: on, checked: on, busy: waiting, disabled: !may }}
            disabled={!may}
            feedback={on ? 'none' : 'wash'}
            ringRadius={9}
            onPress={() => onPick(mode)}
            testID={`charger-mode-${mode}`}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 'auto',
              minHeight: 46,
              paddingHorizontal: 6,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              borderRadius: 9,
              borderWidth: 1.5,
              borderColor: waiting || (marked === mode && !on) ? colors.line2 : 'transparent',
              backgroundColor: on ? lifted : 'transparent',
              opacity: may ? 1 : 0.55,
            }}
          >
            {waiting ? <ActivityIndicator size="small" color={colors.ink2} /> : null}
            <Text
              size={13.5}
              weight={600}
              color={on ? colors.ink : waiting ? colors.ink2 : colors.mut}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {label}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** Under the choice: why it doesn't show at the charger yet, or why the last one wasn't taken. */
export function ChargerChoiceNote({ wait, error }: { wait: string | null; error: string | null }) {
  const { colors } = useTheme();
  const text = error ?? wait;
  if (!text) return null;
  return (
    <Text
      size={13}
      lh={1.45}
      color={error ? colors.bad : colors.mut}
      accessibilityLiveRegion="polite"
      accessibilityRole={error ? 'alert' : undefined}
      style={{ marginTop: 9 }}
    >
      {text}
    </Text>
  );
}
