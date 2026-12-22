/**
 * The charger's sheet: the drawing and four facts, then this charge, the plan and the past months. It reads the same
 * charger as the card, so both move together. The charger's own page opens once the sheet is down.
 */
import {
  type ChargerMode,
  type ChargerSource,
  type ChargerTab,
  type ChargerView,
  chargerAmountStep,
  chargerAmps,
  chargerModeSays,
  chargerNoPower,
  chargerPowerChart,
  chargerProgress,
  chargerReadyStep,
  homeChargerWords,
} from '@whombat/client/home-box-app';
import {
  type HomeChargerPlace,
  type HomeChargerState,
  useChargerHistory,
  useChargerPlan,
  useHomeCharger,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useAppNavigation } from '../../../navigation/appNavigation';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { Check, ChevronRight, Minus, Plus, TriangleAlert, WifiOff, X, Zap } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Segmented } from '../../../ui/Segmented';
import { Sheet, SheetScrollView, useAfterSheet } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { UnderlineTabs } from '../../../ui/UnderlineTabs';
import { EnergyChargerOffer } from '../EnergyChargerOffer';
import { StepButton } from '../EnergyPeriod';
import { HomeSmallButton } from '../parts';
import {
  ChargerKeys,
  ChargerPriceBars,
  ChargerRowHead,
  ChargerSmall,
  ChargerStackBars,
} from './ChargerCharts';
import { ChargerDrawing } from './ChargerScene';
import {
  ChargerChoiceNote,
  ChargerFacts,
  ChargerHead,
  ChargerLabel,
  ChargerLeadPart,
  ChargerModes,
  spokenFigure,
} from './chargerParts';
import { DashSlider } from './parts';

const SIDE = 20;

/** Where the sheet opens: by itself on what matters now, or on the plan with Cheapest already in mind. */
export interface ChargerOpen {
  /** Which of the home's chargers; the first one without it. */
  device?: string;
  tab?: ChargerTab;
  choosing?: boolean;
}

export function ChargerSheet({
  place,
  opened,
  back,
  onClose,
}: {
  place: HomeChargerPlace;
  opened: ChargerOpen | null;
  /** The page the charger's own page goes back to. */
  back: string;
  onClose: () => void;
}) {
  const w = homeChargerWords(place.o.locale);
  const navigation = useAppNavigation();
  const scope = useHomeBoxScope();
  const after = useAfterSheet();
  const openDevice = (device: string) => {
    onClose();
    after.later(() =>
      navigation.navigate('HomeDevice', { device, back, ...(scope ? { homeBox: scope.box } : {}) }),
    );
  };
  const openSetup = (unit: string) => {
    onClose();
    after.later(() => scope && navigation.navigate('HomeEnergySetup', { box: scope.box, unit, back }));
  };
  return (
    <Sheet
      visible={opened !== null}
      onClose={onClose}
      onDismissed={after.onDismissed}
      label={w.more}
      closeLabel={w.close}
      maxHeight="94%"
      surface="sf"
    >
      {opened ? (
        <Inside place={place} opened={opened} onClose={onClose} onDevice={openDevice} onSetUp={openSetup} />
      ) : null}
    </Sheet>
  );
}

function CloseButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={12}
      onPress={onPress}
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <X size={18} color={theme.colors.ink} strokeWidth={1.75} />
    </Touchable>
  );
}

function Inside({
  place,
  opened,
  onClose,
  onDevice,
  onSetUp,
}: {
  place: HomeChargerPlace;
  opened: ChargerOpen;
  onClose: () => void;
  onDevice: (device: string) => void;
  onSetUp: (unit: string) => void;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const w = homeChargerWords(place.o.locale);
  // As tall on every tab, so the tabs don't jump away from the finger.
  const height = useWindowDimensions().height * 0.86;
  const [device, setDevice] = useState<string | null>(opened.device ?? null);
  const [picked, setPicked] = useState<ChargerTab | null>(opened.tab ?? null);
  const [choosing, setChoosing] = useState(opened.choosing === true);
  // What the sheet opened on stays, though the charger may move on meanwhile.
  const [first, setFirst] = useState<ChargerTab | null>(null);
  const state = useHomeCharger(place, device);
  const { view, charger, chargers } = state;
  if (view && first === null) setFirst(view.tab);
  if (!view || !charger)
    return (
      <View style={{ height, flexShrink: 1, paddingHorizontal: SIDE, gap: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text
            size={14}
            color={colors.mut}
            accessibilityRole={state.failed ? 'alert' : undefined}
            style={{ flex: 1 }}
          >
            {state.failed ?? w.loading}
          </Text>
          <CloseButton label={w.close} onPress={onClose} />
        </View>
      </View>
    );
  const wanted = picked ?? first ?? view.tab;
  const tab = view.tabs.some((t) => t.tab === wanted) ? wanted : view.tab;
  const { note } = view;
  const NoteIcon = note?.tone === 'bad' ? TriangleAlert : WifiOff;
  return (
    <View style={{ height, flexShrink: 1 }}>
      <View style={{ paddingHorizontal: SIDE, paddingBottom: 10 }}>
        <ChargerHead view={view} end={<CloseButton label={w.close} onPress={onClose} />} />
      </View>
      <SheetScrollView style={{ flex: 1 }} stickyHeaderIndices={[1]}>
        <View>
          {chargers.length > 1 ? (
            <View style={{ paddingHorizontal: SIDE, paddingBottom: 14 }}>
              <Segmented
                label={w.chargers}
                options={chargers.map((c) => ({ value: c.device, label: c.name }))}
                value={charger.device}
                onChange={(next) => {
                  setDevice(next === chargers[0]?.device ? null : next);
                  setPicked(null);
                  setFirst(null);
                  setChoosing(false);
                  state.forget();
                }}
              />
            </View>
          ) : null}
          <View style={{ paddingHorizontal: SIDE, gap: 12 }}>
            <ChargerLeadPart lead={view.lead} />
            <ChargerDrawing scene={view.scene} />
          </View>
          <ChargerFacts facts={view.facts} columns={2} side={SIDE} />
          <Shares sources={view.sources} title={w.source.title} />
          {note ? (
            <View
              style={{
                flexDirection: 'row',
                gap: 10,
                paddingVertical: 12,
                paddingHorizontal: SIDE,
                borderTopWidth: 1,
                borderTopColor: colors.line,
                backgroundColor: note.tone === 'bad' ? tint(colors.bad, 0.09) : colors.sf2,
              }}
            >
              <View style={{ marginTop: 1 }}>
                <NoteIcon
                  size={18}
                  color={note.tone === 'bad' ? colors.bad : colors.mut}
                  strokeWidth={1.75}
                />
              </View>
              <Text size={14} lh={1.45} color={colors.ink2} style={{ flex: 1 }}>
                {note.text}
              </Text>
            </View>
          ) : null}
          <View style={{ height: 1, backgroundColor: colors.line }} />
        </View>
        <View style={{ backgroundColor: colors.sf, paddingHorizontal: SIDE, paddingTop: 6 }}>
          <UnderlineTabs
            tabs={view.tabs.map((t) => ({ key: t.tab, label: t.label }))}
            value={tab}
            onChange={setPicked}
            label={view.name}
            bleed={SIDE}
          />
        </View>
        <View
          key={charger.device}
          style={{ gap: 20, paddingTop: 18, paddingHorizontal: SIDE, paddingBottom: 22 }}
        >
          {tab === 'charge' ? <ThisCharge state={state} view={view} /> : null}
          {tab === 'plan' ? (
            <Plan
              place={place}
              state={state}
              view={view}
              choosing={choosing}
              setChoosing={setChoosing}
              onSetUp={onSetUp}
            />
          ) : null}
          {tab === 'history' ? <History place={place} state={state} /> : null}
          {/* Without hours to plan there is no Plan tab, where why Home doesn't steer the charger stands otherwise. */}
          {view.choice.blocked && !view.tabs.some((t) => t.tab === 'plan') ? (
            <View>
              <ChargerSmall text={view.choice.blocked} />
              <EnergyChargerOffer charger={charger} o={place.o} onSetUp={onSetUp} />
            </View>
          ) : null}
        </View>
      </SheetScrollView>
      <ChargerRow
        label={w.device.replace('{name}', view.name)}
        side={SIDE}
        onPress={() => onDevice(charger.device)}
      />
    </View>
  );
}

/** A row that leads on: the last of the sheet, and the Energy tab's way into it. */
export function ChargerRow({ label, side, onPress }: { label: string; side: number; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 50,
        paddingVertical: 12,
        paddingHorizontal: side,
        borderTopWidth: 1,
        borderTopColor: colors.line,
      }}
    >
      <Text size={14.5} weight={600} style={{ flex: 1 }}>
        {label}
      </Text>
      <ChevronRight size={18} color={colors.mut} />
    </Touchable>
  );
}

/** Where the power comes from, as shares of one bar. */
function Shares({ sources, title }: { sources: readonly ChargerSource[]; title: string }) {
  const theme = useTheme();
  const { colors } = theme;
  const on = sources.filter((r) => r.on);
  if (on.length === 0) return null;
  return (
    <View
      accessible
      accessibilityLabel={`${title}: ${on.map((r) => `${r.name} ${spokenFigure(r)}`).join(', ')}`}
      style={{
        paddingTop: 14,
        paddingHorizontal: SIDE,
        paddingBottom: 16,
        borderTopWidth: 1,
        borderTopColor: colors.line,
        gap: 11,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 2, height: 8, borderRadius: 4, overflow: 'hidden' }}>
        {on.map((r) => (
          <View
            key={r.key}
            style={{ flexGrow: r.watts, flexBasis: 0, minWidth: 3, backgroundColor: theme.chart[r.paint] }}
          />
        ))}
      </View>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          columnGap: 14,
          rowGap: 2,
        }}
      >
        {on.map((r) => (
          <View key={r.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: theme.chart[r.paint] }} />
            <Text size={14} color={colors.ink2}>
              {r.name}
            </Text>
            <Text mono size={14} weight={500}>
              {spokenFigure(r)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/* This charge ----------------------------------------------------------------------------------------------------- */

function ThisCharge({ state, view }: { state: HomeChargerState; view: ChargerView }) {
  const { colors } = useTheme();
  const { charger, o } = state;
  if (!charger) return null;
  const chart = chargerPowerChart(charger, o);
  const goal = chargerProgress(charger.plan, o.locale);
  const none = chart
    ? null
    : chargerNoPower(charger, view.stage === 'plan' ? (charger.plan?.hours[0]?.start ?? null) : null, o);
  return (
    <>
      {view.problem ? (
        <View>
          <ChargerRowHead title={view.problem.title} />
          <View style={{ gap: 12 }}>
            {view.problem.steps.map((step, i) => (
              <View
                key={step}
                accessible
                accessibilityLabel={`${i + 1}. ${step}`}
                style={{ flexDirection: 'row', gap: 12 }}
              >
                <View
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 13,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: colors.sf2,
                  }}
                >
                  <Text mono size={13} weight={500} maxFontSizeMultiplier={1.2}>
                    {String(i + 1)}
                  </Text>
                </View>
                <Text size={15} lh={1.5} style={{ flex: 1 }}>
                  {step}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {goal ? (
        <View accessible accessibilityLabel={`${goal.title}: ${goal.spoken}`}>
          <ChargerRowHead title={goal.title} right={goal.spoken} />
          <View style={{ height: 26, borderRadius: 9, overflow: 'hidden', backgroundColor: colors.sf2 }}>
            <View style={{ height: 26, width: `${goal.share}%`, backgroundColor: colors.ok }} />
          </View>
        </View>
      ) : null}
      {chart ? (
        <View>
          <ChargerRowHead title={chart.title}>
            <ChargerKeys keys={chart.keys} />
          </ChargerRowHead>
          <ChargerStackBars {...chart} height={132} every={2} />
        </View>
      ) : view.stage === 'problem' ? null : (
        <View style={{ alignItems: 'center', gap: 8, paddingVertical: 40 }}>
          <Zap size={24} color={colors.mut} strokeWidth={1.75} />
          <Text size={16} weight={700} style={{ textAlign: 'center' }}>
            {none?.title}
          </Text>
          <Text size={14.5} lh={1.45} color={colors.mut} style={{ textAlign: 'center' }}>
            {none?.line}
          </Text>
        </View>
      )}
    </>
  );
}

/* Plan ------------------------------------------------------------------------------------------------------------ */

function Stepper({
  label,
  value,
  unit = null,
  sub,
  less,
  more,
  onLess,
  onMore,
}: {
  label: string;
  value: string;
  unit?: string | null;
  sub: string | null;
  less: string;
  more: string;
  onLess: (() => void) | null;
  onMore: (() => void) | null;
}) {
  const { colors } = useTheme();
  const button = (say: string, Icon: typeof Plus, press: (() => void) | null) => (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${say}`}
      accessibilityState={{ disabled: !press }}
      disabled={!press}
      feedback="wash"
      ringRadius={12}
      onPress={press ?? undefined}
      style={{
        width: 46,
        height: 46,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: press ? 1 : 0.35,
      }}
    >
      <Icon size={18} color={colors.ink} strokeWidth={1.75} />
    </Touchable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <ChargerLabel text={label} />
        {sub ? (
          <Text size={13} lh={1.4} color={colors.mut}>
            {sub}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {button(less, Minus, onLess)}
        <View
          accessible
          accessibilityLabel={`${label}: ${value}${unit ? ` ${unit}` : ''}`}
          accessibilityLiveRegion="polite"
          style={{ minWidth: 88, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center' }}
        >
          <Text mono size={22} weight={500} tracking={-0.03} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {value}
          </Text>
          {unit ? (
            <Text mono size={14} color={colors.mut} maxFontSizeMultiplier={1.2} style={{ marginLeft: 3 }}>
              {unit}
            </Text>
          ) : null}
        </View>
        {button(more, Plus, onMore)}
      </View>
    </View>
  );
}

function Plan({
  place,
  state,
  view,
  choosing,
  setChoosing,
  onSetUp,
}: {
  place: HomeChargerPlace;
  state: HomeChargerState;
  view: ChargerView;
  choosing: boolean;
  setChoosing: (on: boolean) => void;
  onSetUp: (unit: string) => void;
}) {
  const { colors } = useTheme();
  const { locale } = place.o;
  const w = homeChargerWords(locale);
  const { charger, may, busy, pressed } = state;
  const plan = useChargerPlan(place, state, true);
  if (!charger) return null;
  const { choice } = view;
  const mode = choosing ? 'cheapest' : choice.mode;
  const editing = plan.advice || mode === 'cheapest';
  const pick = (next: ChargerMode) => {
    state.forget();
    if (next === choice.mode) {
      setChoosing(false);
      plan.drop();
    } else if (next === 'cheapest' && !charger.control.goal) setChoosing(true);
    else {
      setChoosing(false);
      state.choose({ mode: next });
    }
  };
  const { goal, words } = plan;
  const less = chargerAmountStep(goal.kWh, -1);
  const more = chargerAmountStep(goal.kWh, 1);
  const current = charger.control.current;
  const still = !plan.advice && !may;
  const SumIcon = words.sum?.tone === 'warn' ? TriangleAlert : Check;
  return (
    <>
      <View>
        <View style={{ marginBottom: 7 }}>
          <ChargerLabel text={view.stage === 'nocar' ? w.next : w.how} />
        </View>
        <ChargerModes choice={choice} state={state} marked={choosing ? 'cheapest' : null} onPick={pick} />
        {mode && !choice.only ? (
          <Text size={14} lh={1.45} color={colors.mut} style={{ marginTop: 9 }}>
            {chargerModeSays(charger, mode, locale)}
          </Text>
        ) : null}
        <ChargerChoiceNote wait={choosing ? null : choice.wait} error={state.error} />
        <EnergyChargerOffer charger={charger} o={place.o} onSetUp={onSetUp} />
      </View>
      {editing ? (
        <View style={{ gap: 18 }}>
          {plan.advice ? (
            <View>
              <Text size={15} weight={600} accessibilityRole="header">
                {w.plan.adviceTitle}
              </Text>
              <ChargerSmall text={w.plan.adviceSub} top={2} />
            </View>
          ) : null}
          <Stepper
            label={w.plan.readyBy}
            value={words.readyBy}
            sub={words.day}
            less={w.plan.earlier}
            more={w.plan.later}
            onLess={still ? null : () => plan.set({ readyBy: chargerReadyStep(goal.readyBy, -1) })}
            onMore={still ? null : () => plan.set({ readyBy: chargerReadyStep(goal.readyBy, 1) })}
          />
          <Stepper
            label={w.plan.amount}
            value={words.amount.figure}
            unit={words.amount.unit}
            sub={words.amountSub}
            less={w.plan.less}
            more={w.plan.more}
            onLess={still || less === null ? null : () => plan.set({ kWh: less })}
            onMore={still || more === null ? null : () => plan.set({ kWh: more })}
          />
          {plan.chart ? <ChargerPriceBars chart={plan.chart} /> : null}
          {words.sum ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {words.sum.tone === 'plain' ? null : (
                <View style={{ marginTop: 1 }}>
                  <SumIcon
                    size={18}
                    color={words.sum.tone === 'warn' ? colors.warnText : colors.ok}
                    strokeWidth={1.75}
                  />
                </View>
              )}
              <Text
                size={14.5}
                lh={1.45}
                color={colors.ink2}
                accessibilityLiveRegion="polite"
                style={{ flex: 1 }}
              >
                {words.sum.text}
              </Text>
            </View>
          ) : null}
          {!plan.advice && plan.changed ? (
            <Button
              label={choice.mode === 'cheapest' ? w.plan.use : w.plan.start}
              disabled={!may}
              busy={busy}
              wrap
              onPress={() => {
                plan.use();
                setChoosing(false);
              }}
            />
          ) : null}
        </View>
      ) : null}
      {current && current.max > current.min && (mode === 'cheapest' || mode === 'now') ? (
        <View>
          <ChargerRowHead title={w.plan.current} right={chargerAmps(pressed.amps ?? current.amps, locale)} />
          {/* The knob ends where the panel does. */}
          <View style={{ marginHorizontal: 10 }}>
            <DashSlider
              value={current.amps}
              {...(pressed.amps !== null && {
                dimming: { level: pressed.amps, waiting: true, group: null },
              })}
              min={Math.ceil(current.min)}
              max={Math.floor(current.max)}
              lit={false}
              disabled={!may}
              label={w.plan.current}
              valueText={(v) => chargerAmps(v, locale)}
              onSet={(amps) => state.choose({ amps })}
            />
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 }}
          >
            <Text size={12.5} color={colors.mut}>
              {w.plan.slower}
            </Text>
            <Text size={12.5} color={colors.mut}>
              {w.plan.faster}
            </Text>
          </View>
        </View>
      ) : null}
    </>
  );
}

/* History --------------------------------------------------------------------------------------------------------- */

const ROWS = 5;

function History({ place, state }: { place: HomeChargerPlace; state: HomeChargerState }) {
  const { colors } = useTheme();
  const words = homeChargerWords(place.o.locale);
  const w = words.history;
  const { view, error, turning, show, read } = useChargerHistory(place, state, true);
  const [all, setAll] = useState<string | null>(null);
  if (!view)
    return (
      <View style={{ gap: 10, alignItems: 'flex-start' }}>
        <Text size={14} lh={1.45} color={colors.mut} accessibilityLiveRegion="polite">
          {error ?? w.loading}
        </Text>
        {error ? <HomeSmallButton label={words.retry} onPress={() => void read.refetch()} /> : null}
      </View>
    );
  const rows = all === view.title ? view.rows : view.rows.slice(0, ROWS);
  return (
    <View style={{ gap: 20, opacity: turning ? 0.55 : 1 }} accessibilityState={{ busy: turning }}>
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <StepButton
            icon="left"
            label={w.previous}
            disabled={!view.previous}
            onPress={() => show(view.previous)}
          />
          <Text
            size={15}
            weight={600}
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            style={{ flex: 1, textAlign: 'center' }}
          >
            {sentence(view.title)}
          </Text>
          <StepButton icon="right" label={w.next} disabled={!view.next} onPress={() => show(view.next)} />
        </View>
        <ChargerKeys keys={view.keys} />
      </View>
      {view.empty ? (
        <ChargerSmall text={view.empty} top={0} />
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            {view.tiles.map((t) => (
              <View
                key={t.key}
                accessible
                accessibilityLabel={`${t.label}: ${spokenFigure(t)}`}
                style={{ flex: 1, minWidth: 0, gap: 4 }}
              >
                <ChargerLabel text={t.label} />
                <Text mono size={20} weight={500} tracking={-0.03} numberOfLines={1} adjustsFontSizeToFit>
                  {t.figure}
                  {t.unit ? (
                    <Text mono size={13} color={colors.mut}>
                      {t.unit === '%' ? t.unit : ` ${t.unit}`}
                    </Text>
                  ) : null}
                </Text>
              </View>
            ))}
          </View>
          <ChargerStackBars
            bars={view.bars}
            ticks={view.ticks}
            marks={view.marks}
            spoken={view.spoken}
            height={104}
          />
        </>
      )}
      {rows.length > 0 ? (
        <View accessibilityRole="list" accessibilityLabel={w.list}>
          {rows.map((r) => (
            <View
              key={r.key}
              accessible
              accessibilityLabel={[r.day, r.span, r.kWh, r.cost].filter(Boolean).join(', ')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 14,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600}>
                  {sentence(r.day)}
                </Text>
                <Text size={13} lh={1.4} color={colors.mut}>
                  {r.span}
                </Text>
              </View>
              <Text mono size={14} weight={500}>
                {r.kWh}
              </Text>
              {r.cost ? (
                <Text
                  mono
                  size={14}
                  weight={500}
                  color={colors.mut}
                  style={{ minWidth: 64, textAlign: 'right' }}
                >
                  {r.cost}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      {view.rows.length > rows.length ? (
        <HomeSmallButton label={w.all(view.rows.length - rows.length)} onPress={() => setAll(view.title)} />
      ) : null}
      {view.note ? <ChargerSmall text={view.note} top={0} /> : null}
    </View>
  );
}

/** Dutch writes months and weekdays small; at the head of a line they start with a capital. */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
