/**
 * Energy for any home on the phone (Home API 2.8, docs/decisions/home.md): the Energy tab's Day, Week, Month and Year
 * with previous and next, the totals and the cost, the electricity bars (what came in above the line, what left below
 * it) and the car's and the gas's own bars; the energy settings for admins (which meter is which, the tariff) in a
 * sheet; the calm card of a home without a meter; and a device value's week, month and year. The bars are the app's
 * own SVG, as the day charts are (`HomeChart.tsx`), colours only from the theme. Words and arithmetic are
 * `@whombat/client/home-box-app`'s, the web's too.
 */
import { type HomeViewOptions, homeBoxErrorText, homeDay } from '@whombat/client/home-box';
import {
  type EnergyPeriod,
  type EnergyRole,
  type HistoryRange,
  HOME_ENERGY_PERIODS,
  HOME_HISTORY_RANGES,
  type HomeAppApi,
  type HomeEnergyChart,
  type HomeEnergyPeriodWords,
  type HomeTariffField,
  type HomeTariffForm,
  homeDiscoverySpoken,
  homeEnergyAmount,
  homeEnergyEmpty,
  homeEnergyPeriodView,
  homeEnergyPricesSpoken,
  homeEnergyPricesWords,
  homeEnergyRoleSetting,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
  homeEnergySourceRows,
  homeEnergySpoken,
  homeEnergyStep,
  homeEnergyWords,
  homeHistoryAxis,
  homeTariffForm,
  homeTariffFromForm,
} from '@whombat/client/home-box-app';
import {
  useHomeEnergyContract,
  useHomeEnergyPeriod,
  useHomeEnergySources,
  useHomeEnergySourcesSet,
  useHomeEnergyTariff,
  useHomeEnergyTariffSet,
  useHomeHistoryRange,
} from '@whombat/client/home-box-app/react';
import { useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, Platform, type ScrollView, Switch, View } from 'react-native';
import Svg, { G, Line, Rect, Text as SvgText } from 'react-native-svg';
import { fitTicks } from '../../data/chartTicks';
import { type HomeChartLine, homeChartPlan } from '../../data/homeSection';
import { plainMenu } from '../../data/plainMenu';
import { HomeAsk } from '../../homeBoxApp/HomeQuestion';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { FormField } from '../../ui/formField';
import { ChevronLeft, ChevronRight, Gauge, SlidersHorizontal } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button, SectionLabel } from '../../ui/primitives';
import { Segmented } from '../../ui/Segmented';
import { Sheet, SheetScrollView, useAfterSheet } from '../../ui/sheet';
import { swatchColor } from '../../ui/swatchColor';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { EnergyContractSettings } from './EnergyContractSettings';
import { EnergyPlot } from './EnergyPlot';
import { EnergyProviderHeader } from './EnergyProviderEditor';
import { HomeDayChart } from './HomeChart';
import { HomeCard, HomeCardHead, HomeIconTile, HomeSmallButton, HomeTiles } from './parts';

const MONO = textMetrics({ size: 12, family: 'mono' }).fontFamily;
const MONO_CHAR = 7.2;
const PAD = { top: 10, bottom: 24 };

/** The Home box these pages are about while it speaks energy for any home (2.8); the version is kept on a drop. */
export function useHomeEnergyScope() {
  const scope = useHomeBoxScope();
  const version = scope?.state.phase === 'open' ? scope.state.api : scope?.version;
  if (!scope || !homeEnergySpoken(version)) return null;
  return { scope, app: scope.app, admin: scope.powers.setUp, prices: homeEnergyPricesSpoken(version) };
}

/** Whether the first period read says the home has no meter at all (the calm card instead of the tab). */
export function useHomeEnergyEmpty(app: HomeAppApi | null, o: HomeViewOptions): boolean {
  const q = useHomeEnergyPeriod(app, { period: 'day', day: homeDay(o) }, app !== null);
  return !!q.data && homeEnergyEmpty(q.data);
}

/* The period ------------------------------------------------------------------------------------------------------ */

export function EnergyPeriodPart({ app, admin, o }: { app: HomeAppApi; admin: boolean; o: HomeViewOptions }) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale);
  const today = homeDay(o);
  const [period, setPeriod] = useState<EnergyPeriod>('day');
  const [day, setDay] = useState(today);
  const q = useHomeEnergyPeriod(app, { period, day });
  const view = q.data ? homeEnergyPeriodView(q.data, today, o) : null;
  const step = (by: -1 | 1) => setDay((d) => homeEnergyStep(period, d, by));
  return (
    <>
      <Segmented
        options={HOME_ENERGY_PERIODS.map((p) => ({ value: p, label: ew.periods[p] }))}
        value={period}
        onChange={setPeriod}
        label={ew.periodGroup}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <StepButton icon="left" label={ew.previous[period]} onPress={() => step(-1)} />
        <Text
          size={16.5}
          weight={700}
          tracking={-0.01}
          accessibilityRole="header"
          accessibilityLiveRegion="polite"
          style={{ flex: 1, textAlign: 'center' }}
        >
          {view?.title ?? ' '}
        </Text>
        <StepButton icon="right" label={ew.next[period]} disabled={!view?.hasNext} onPress={() => step(1)} />
      </View>
      {q.isError && !q.data ? (
        <Text size={13.5} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {homeBoxErrorText(q.error, o)}
        </Text>
      ) : view ? (
        <PeriodBody view={view} o={o} />
      ) : null}
      {view && !q.isPlaceholderData ? <HomeAsk start={{ kind: 'energy', period, day }} /> : null}
      {admin ? <EnergySettings app={app} o={o} /> : null}
    </>
  );
}

export function StepButton({
  icon,
  label,
  disabled = false,
  onPress,
}: {
  icon: 'left' | 'right';
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const Icon = icon === 'left' ? ChevronLeft : ChevronRight;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      feedback="wash"
      ringRadius={theme.radii.button}
      onPress={onPress}
      style={{
        width: 44,
        height: 44,
        borderRadius: theme.radii.button,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Icon size={18} color={theme.colors.ink} strokeWidth={1.75} />
    </Touchable>
  );
}

function PeriodBody({ view, o }: { view: HomeEnergyPeriodWords; o: HomeViewOptions }) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale);
  const scope = useHomeEnergyScope();
  return (
    <>
      {view.tiles.length ? <HomeTiles tiles={view.tiles} /> : null}
      {scope?.prices && view.electricity?.series.some((s) => s.key === 'gridImport') ? (
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {homeEnergyPricesWords(o.locale).cost}
        </Text>
      ) : null}
      {[view.electricity, view.car, view.gas]
        .filter((c): c is HomeEnergyChart => c !== null)
        .map((c, i) => (
          <HomeCard key={`${view.title}:${c.title}`}>
            <HomeCardHead title={c.title} sub={c.note} />
            <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 10 }}>
              {c.series.length > 1 ? <BarsLegend chart={c} /> : null}
              <HomeEnergyBars chart={c} view={view} o={o} height={i === 0 ? 210 : 150} />
            </View>
          </HomeCard>
        ))}
      {view.nothing ? (
        <Text size={13.5} color={theme.colors.mut} style={{ textAlign: 'center' }}>
          {ew.nothingYet}
        </Text>
      ) : null}
    </>
  );
}

function BarsLegend({ chart }: { chart: HomeEnergyChart }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4, paddingHorizontal: 4 }}
    >
      {chart.series.map((s) => (
        <View key={s.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
          <View
            style={{
              width: 10,
              height: 10,
              borderRadius: 3,
              backgroundColor: swatchColor(theme, s.swatch),
              opacity: s.faint ? 0.42 : 0.9,
            }}
          />
          <Text size={13} color={theme.colors.ink2}>
            {s.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The period's bars: what came in stacked up from the line, what left stacked down from it, the scale's figures on the
 * left and the time words under the bars that fit. A tap or accessibility action reads a bar and its net cost.
 */
export function HomeEnergyBars({
  chart,
  view,
  o,
  height,
}: {
  chart: HomeEnergyChart;
  view: HomeEnergyPeriodWords;
  o: HomeViewOptions;
  height: number;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const n = Math.max(0, ...chart.series.map((s) => s.values.length));
  const [picked, setPicked] = useState<number | null>(null);
  const index = Math.min(n - 1, picked ?? Math.max(0, view.now));
  const ew = homeEnergyWords(o.locale);
  const readings = chart.series.map((s) => {
    const v = s.values[index];
    return `${s.name} · ${v == null ? '—' : homeEnergyAmount(Math.abs(v), chart.unit, o.locale)}`;
  });
  // This is the period's net amount, including gas. Never attribute it to the car, sun or battery.
  const grid = view.electricity?.series.some((s) => s.key === 'gridImport');
  const priced = grid ? chart === view.electricity : chart === view.gas;
  const cost = priced ? `${ew.totals.cost} · ${view.barCost(index) ?? ew.totals.noTariff}` : null;
  const detail = n ? [view.barLabel(index), ...readings, cost].filter(Boolean).join(' · ') : ew.nothingYet;
  const tick = (v: number) =>
    new Intl.NumberFormat(o.locale ?? undefined, { maximumFractionDigits: 1, useGrouping: false }).format(
      Math.abs(v),
    );
  const totals = chart.series.map((s) => {
    if (s.values.every((v) => v == null)) return `${s.name} —`;
    const sum = s.values.reduce<number>((a, v) => a + Math.abs(v ?? 0), 0);
    return `${s.name} ${homeEnergyAmount(sum, chart.unit, o.locale)}`;
  });
  const left = Math.max(26, Math.ceil(Math.max(...chart.ticks.map((t) => tick(t).length)) * MONO_CHAR + 8));
  return (
    <>
      <EnergyPlot
        label={`${chart.label}: ${totals.join(', ')}`}
        value={detail}
        height={height}
        width={width}
        left={left}
        onWidth={setWidth}
        index={index}
        count={n}
        onSelect={setPicked}
      >
        {width > left + 4 && n > 0
          ? (() => {
              const right = 4;
              const band = (width - left - right) / n;
              const barW = Math.max(1, band - Math.min(4, band * 0.25));
              const span = chart.max - chart.min || 1;
              const y = (v: number) =>
                PAD.top +
                (1 - (Math.max(chart.min, Math.min(v, chart.max)) - chart.min) / span) *
                  (height - PAD.top - PAD.bottom);
              const x = (i: number) => left + (i + 0.5) * band;
              const words = fitTicks(view.ticks, x);
              return (
                <Svg width={width} height={height} pointerEvents="none">
                  <Rect
                    x={x(index) - band / 2}
                    y={PAD.top}
                    width={band}
                    height={height - PAD.top - PAD.bottom}
                    fill={theme.colors.sel}
                  />
                  {chart.ticks.map((v) => (
                    <Line
                      key={`g${v}`}
                      x1={left}
                      x2={width - right}
                      y1={y(v)}
                      y2={y(v)}
                      stroke={v === 0 ? theme.colors.line2 : theme.colors.line}
                      strokeWidth={1}
                    />
                  ))}
                  {chart.ticks.map((v) => (
                    <SvgText
                      key={`t${v}`}
                      x={left - 8}
                      y={y(v) + 4}
                      textAnchor="end"
                      fontFamily={MONO}
                      fontSize={12}
                      fill={theme.colors.mut}
                    >
                      {tick(v)}
                    </SvgText>
                  ))}
                  {words.map((t, k) => (
                    <SvgText
                      key={`x${t.index}`}
                      x={x(t.index)}
                      y={height - 6}
                      textAnchor={k === 0 && t.index === 0 ? 'start' : 'middle'}
                      fontFamily={MONO}
                      fontSize={12}
                      fill={view.now === t.index ? theme.colors.ink : theme.colors.mut}
                    >
                      {t.label}
                    </SvgText>
                  ))}
                  {Array.from({ length: n }, (_, i) => {
                    let up = 0;
                    let down = 0;
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: one stack per bar, in time order
                      <G key={i}>
                        {chart.series.map((s) => {
                          const v = s.values[i];
                          if (v == null || v === 0) return null;
                          const from = v > 0 ? up : down;
                          if (v > 0) up += v;
                          else down += v;
                          const top = y(Math.max(from, from + v));
                          const bottom = y(Math.min(from, from + v));
                          return (
                            <Rect
                              key={s.key}
                              x={x(i) - barW / 2}
                              y={top}
                              width={barW}
                              height={Math.max(0, bottom - top)}
                              rx={Math.min(2, barW / 3)}
                              fill={swatchColor(theme, s.swatch)}
                              fillOpacity={s.faint ? 0.42 : 0.9}
                            />
                          );
                        })}
                      </G>
                    );
                  })}
                </Svg>
              );
            })()
          : null}
      </EnergyPlot>
      {n > 0 ? (
        <View
          style={{ gap: 4, paddingHorizontal: 4 }}
          accessible
          accessibilityLiveRegion="polite"
          accessibilityLabel={detail}
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6 }}>
            <Text weight={600} size={14}>
              {view.barLabel(index)}
            </Text>
            {cost ? (
              <Text size={14} weight={600}>
                {cost}
              </Text>
            ) : null}
          </View>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {readings.join(' · ')}
          </Text>
        </View>
      ) : null}
    </>
  );
}

/* A home without a meter ------------------------------------------------------------------------------------------ */

export function EnergyEmptyCard({
  scope,
  o,
  onDiscover,
}: {
  scope: HomeBoxHere;
  o: HomeViewOptions;
  onDiscover?: () => void;
}) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale).empty;
  const canAdd =
    !!onDiscover &&
    scope.powers.setUp &&
    scope.state.phase === 'open' &&
    homeDiscoverySpoken(scope.state.api);
  return (
    <HomeCard>
      <View style={{ padding: 18, gap: 10, alignItems: 'flex-start' }}>
        <HomeIconTile icon={Gauge} />
        <Text size={18} weight={700} tracking={-0.01} accessibilityRole="header">
          {ew.title}
        </Text>
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {ew.body}
        </Text>
        {canAdd ? (
          <HomeSmallButton label={ew.add} onPress={onDiscover} />
        ) : (
          <Text size={13} color={theme.colors.mut}>
            {ew.askAdmin}
          </Text>
        )}
      </View>
    </HomeCard>
  );
}

/* Energy settings ------------------------------------------------------------------------------------------------- */

/** On a box with prices the settings live beside them, including in a home with no meter. */
export function EnergySettings({
  app,
  o,
  prices,
}: {
  app: HomeAppApi;
  o: HomeViewOptions;
  prices?: { scope: HomeBoxHere; today: string };
}) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale);
  const [page, setPage] = useState<EnergySettingsPage | null>(null);
  return (
    <>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={ew.settings.open}
        feedback="wash"
        ringRadius={theme.radii.button}
        onPress={() => setPage(prices ? 'contract' : 'fixed')}
        style={{
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          borderRadius: theme.radii.button,
        }}
      >
        <SlidersHorizontal size={16} color={theme.colors.brand} strokeWidth={1.75} />
        <Text size={13.5} weight={600} color={theme.colors.brand}>
          {ew.settings.open}
        </Text>
      </Touchable>
      <EnergySettingsSheet app={app} o={o} prices={prices} page={page} setPage={setPage} toSetup />
    </>
  );
}

export type EnergySettingsPage = 'contract' | 'fixed';

/** The settings' own sheet, also opened from the setup of what Home may do when its prices are missing. */
export function EnergySettingsSheet({
  app,
  o,
  prices,
  page,
  setPage,
  toSetup = false,
}: {
  app: HomeAppApi;
  o: HomeViewOptions;
  prices?: { scope: HomeBoxHere; today: string } | undefined;
  page: EnergySettingsPage | null;
  setPage: (page: EnergySettingsPage | null) => void;
  /** Leads on to what Home may do with the energy (2.56). */
  toSetup?: boolean;
}) {
  const ew = homeEnergyWords(o.locale);
  const navigation = useAppNavigation();
  const here = useHomeBoxScope();
  const after = useAfterSheet();
  const version = here?.state.phase === 'open' ? here.state.api : here?.version;
  const setup = toSetup && here && homeEnergySetupSpoken(version) ? here.box : null;
  const close = () => setPage(null);
  const scope = prices?.scope;
  const contract = useHomeEnergyContract(scope?.app ?? null, {
    box: scope?.box ?? '',
    role: scope?.role,
    version: scope?.state.phase === 'open' ? scope.state.api : scope?.version,
    connected: scope?.state.phase === 'open',
    enabled: page === 'contract',
    today: prices?.today,
    locale: o.locale,
  });
  const p = contract.provider;
  const title = p.reviewing ? p.words.reviewTitle : p.words.choose;
  const scroll = useRef<ScrollView>(null);
  const step = contract.advisor.open
    ? contract.advisor.result
      ? 'review'
      : 'advisor'
    : p.open
      ? p.reviewing
        ? 'review'
        : p.selected
          ? 'rates'
          : 'search'
      : contract.form?.mode;
  // A plan may be far down the list. Keep the date field mounted when typing takes us back to search.
  useLayoutEffect(() => {
    if (step === 'review' || step === 'rates') Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [step]);
  // iOS reports a swipe after the sheet is already down. Android Back can return to the contract in place.
  const dismiss =
    contract.advisor.open && Platform.OS !== 'ios'
      ? contract.advisor.close
      : p.open && Platform.OS !== 'ios'
        ? p.cancel
        : close;
  return (
    <>
      <Sheet
        onDismissed={after.onDismissed}
        visible={page !== null}
        onClose={dismiss}
        dismissible={!contract.saving}
        label={p.open ? title : ew.settings.title}
        title={p.open ? undefined : ew.settings.title}
        maxHeight={p.open ? '90%' : '85%'}
      >
        {p.open ? <EnergyProviderHeader provider={p} title={title} /> : null}
        <SheetScrollView
          key={page}
          ref={scroll}
          keyboardDismissMode={p.open || contract.advisor.open ? 'on-drag' : 'none'}
          contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}
        >
          {setup && !p.open && !contract.advisor.open ? (
            <Button
              wrap
              variant="secondary"
              label={homeEnergySetupWords(o.locale).settingsLink}
              onPress={() => {
                close();
                after.later(() =>
                  navigation.navigate('HomeEnergySetup', { box: setup, back: ew.settings.title }),
                );
              }}
            />
          ) : null}
          {page === 'contract' && prices ? (
            <EnergyContractSettings state={contract} o={o} openFixed={() => setPage('fixed')} />
          ) : page === 'fixed' ? (
            <>
              {prices ? (
                <Button
                  wrap
                  variant="secondary"
                  label={homeEnergyPricesWords(o.locale).contract.title}
                  onPress={() => setPage('contract')}
                />
              ) : null}
              <FixedSettings app={app} o={o} onClose={close} />
            </>
          ) : null}
        </SheetScrollView>
      </Sheet>
    </>
  );
}

function FixedSettings({ app, o, onClose }: { app: HomeAppApi; o: HomeViewOptions; onClose: () => void }) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale).settings;
  const sources = useHomeEnergySources(app);
  const tariff = useHomeEnergyTariff(app);
  return (
    <>
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {ew.sub}
      </Text>
      {sources.data && tariff.data ? (
        <SettingsForm
          app={app}
          sources={sources.data.sources}
          tariff={tariff.data.tariff}
          onClose={onClose}
          o={o}
        />
      ) : sources.isError || tariff.isError ? (
        <Text size={13.5} color={theme.colors.warnText}>
          {homeBoxErrorText(sources.error ?? tariff.error, o)}
        </Text>
      ) : null}
    </>
  );
}

const TARIFF_FIELDS: { field: HomeTariffField; low: boolean; time?: boolean }[] = [
  { field: 'importPerKwh', low: false },
  { field: 'exportPerKwh', low: false },
  { field: 'gasPerM3', low: false },
  { field: 'lowImport', low: true },
  { field: 'lowExport', low: true },
  { field: 'lowStart', low: true, time: true },
  { field: 'lowEnd', low: true, time: true },
];

function SettingsForm({
  app,
  sources,
  tariff,
  onClose,
  o,
}: {
  app: HomeAppApi;
  sources: Parameters<typeof homeEnergySourceRows>[0];
  tariff: Parameters<typeof homeTariffForm>[0];
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale).settings;
  const scope = useHomeEnergyScope();
  const rows = homeEnergySourceRows(sources, o);
  const [picks, setPicks] = useState<Record<string, { chosen: string; back: string | null }>>(() =>
    Object.fromEntries(rows.map((r) => [r.role, { chosen: r.chosen, back: r.back?.chosen ?? null }])),
  );
  const [form, setForm] = useState<HomeTariffForm>(() => homeTariffForm(tariff, o));
  const [problem, setProblem] = useState<string | null>(null);
  const [wrong, setWrong] = useState<HomeTariffField | null>(null);
  const setSources = useHomeEnergySourcesSet(app);
  const setTariff = useHomeEnergyTariffSet(app);
  const saving = setSources.isPending || setTariff.isPending;
  const labels: Record<HomeTariffField, string> = {
    importPerKwh: ew.importPerKwh,
    exportPerKwh: ew.exportPerKwh,
    gasPerM3: ew.gasPerM3,
    lowImport: ew.lowImport,
    lowExport: ew.lowExport,
    lowStart: ew.lowStart,
    lowEnd: ew.lowEnd,
  };
  const empty = !form.importPerKwh.trim() && !form.exportPerKwh.trim() && !form.gasPerM3.trim() && !form.low;

  const save = async () => {
    setProblem(null);
    setWrong(null);
    const changed = rows.filter(
      (r) => picks[r.role]?.chosen !== r.chosen || (picks[r.role]?.back ?? null) !== (r.back?.chosen ?? null),
    );
    const parsed = empty ? null : homeTariffFromForm(form);
    if (parsed && !parsed.ok) {
      setWrong(parsed.field);
      setProblem(parsed.field === 'lowStart' || parsed.field === 'lowEnd' ? ew.badTime : ew.badPrice);
      return;
    }
    try {
      if (changed.length) {
        const input: Partial<Record<EnergyRole, ReturnType<typeof homeEnergyRoleSetting>>> = {};
        for (const r of changed) {
          const p = picks[r.role];
          if (p) input[r.role] = homeEnergyRoleSetting(sources, r.role, p.chosen, p.back);
        }
        await setSources.mutateAsync(input as never);
      }
      const next = parsed?.ok ? parsed.tariff : null;
      if (JSON.stringify(next) !== JSON.stringify(tariff)) await setTariff.mutateAsync({ tariff: next });
      onClose();
    } catch (error) {
      setProblem(homeBoxErrorText(error, o) || ew.failed);
    }
  };

  const field = (f: (typeof TARIFF_FIELDS)[number]) => (
    <FormField
      key={f.field}
      label={labels[f.field]}
      value={form[f.field]}
      onChangeText={(v) => setForm((x) => ({ ...x, [f.field]: v }))}
      error={wrong === f.field ? problem : null}
      placeholder={f.time ? '23:00' : '0.00'}
      keyboardType={f.time ? 'numbers-and-punctuation' : 'decimal-pad'}
      mono
    />
  );

  return (
    <>
      <SectionLabel>{ew.meters}</SectionLabel>
      <HomeCard>
        {rows.flatMap((r, i) => {
          const p = picks[r.role] ?? { chosen: r.chosen, back: null };
          const chosen = r.choices.find((c) => c.id === p.chosen)?.label ?? '';
          const last = i === rows.length - 1;
          const out = [
            <PickerRow
              key={r.role}
              label={r.label}
              value={chosen}
              spoken={`${r.label}: ${chosen}`}
              menu={plainMenu([
                r.choices.map((c) => ({ id: c.id, title: c.label, checked: c.id === p.chosen })),
              ])}
              onPick={(id) => setPicks((all) => ({ ...all, [r.role]: { chosen: id, back: null } }))}
              last={last && !(r.back && p.chosen === r.chosen && r.chosen !== 'auto' && r.chosen !== 'none')}
            />,
          ];
          if (r.back && p.chosen === r.chosen && r.chosen !== 'auto' && r.chosen !== 'none') {
            const back = r.back;
            const backChosen = back.choices.find((c) => c.id === (p.back ?? 'none'))?.label ?? '';
            out.push(
              <PickerRow
                key={`${r.role}-back`}
                label={back.label}
                value={backChosen}
                spoken={`${back.label}: ${backChosen}`}
                menu={plainMenu([
                  back.choices.map((c) => ({
                    id: c.id,
                    title: c.label,
                    checked: c.id === (p.back ?? 'none'),
                  })),
                ])}
                onPick={(id) => setPicks((all) => ({ ...all, [r.role]: { ...p, back: id } }))}
                last={last}
              />,
            );
          }
          return out;
        })}
      </HomeCard>
      <SectionLabel>{ew.tariff}</SectionLabel>
      <Text size={13} lh={1.45} color={theme.colors.mut}>
        {tariff ? ew.tariffNote : ew.noTariff}
      </Text>
      {scope?.prices ? (
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {homeEnergyPricesWords(o.locale).contract.fixed}
        </Text>
      ) : null}
      {TARIFF_FIELDS.filter((f) => !f.low).map(field)}
      <LabelledSwitch label={ew.low} value={form.low} onChange={(low) => setForm((x) => ({ ...x, low }))} />
      {form.low ? (
        <>
          {TARIFF_FIELDS.filter((f) => f.low).map(field)}
          <LabelledSwitch
            label={ew.weekends}
            value={form.weekends}
            onChange={(weekends) => setForm((x) => ({ ...x, weekends }))}
          />
        </>
      ) : null}
      {tariff ? (
        <HomeSmallButton ghost label={ew.removeTariff} onPress={() => setForm(homeTariffForm(null, o))} />
      ) : null}
      {problem && !wrong ? (
        <Text size={13} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {problem}
        </Text>
      ) : null}
      <Button
        variant="primary"
        size="lg"
        label={saving ? ew.saving : ew.save}
        onPress={() => void save()}
        disabled={saving}
      />
    </>
  );
}

function LabelledSwitch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}
    >
      <Text size={15} style={{ flex: 1 }}>
        {label}
      </Text>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={label}
        {...switchColors(theme, value)}
        style={{ minHeight: 44 }}
      />
    </View>
  );
}

/* A device value's week, month and year ---------------------------------------------------------------------------- */

export function HistoryRangeSwitch({
  value,
  onChange,
  o,
}: {
  value: HistoryRange;
  onChange: (range: HistoryRange) => void;
  o: HomeViewOptions;
}) {
  const ew = homeEnergyWords(o.locale);
  return (
    <Segmented
      options={HOME_HISTORY_RANGES.map((r) => ({ value: r, label: ew.periods[r] }))}
      value={value}
      onChange={onChange}
      label={ew.history.group}
    />
  );
}

/** A device value over a week, a month or a year, drawn as the day's chart is. */
export function RangeHistoryChart({
  app,
  values,
  range,
  nowWord,
  bothWord,
  o,
}: {
  app: HomeAppApi;
  values: readonly { id: string; name: string }[];
  range: Exclude<HistoryRange, 'day'>;
  nowWord: string;
  bothWord: string;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const ew = homeEnergyWords(o.locale);
  const q = useHomeHistoryRange(app, { values: values.map((v) => v.id), day: homeDay(o), range });
  const history = q.data?.range === range ? q.data : null;
  if (!history) {
    return q.isError ? (
      <Text size={13.5} color={theme.colors.warnText}>
        {homeBoxErrorText(q.error, o)}
      </Text>
    ) : (
      <View style={{ height: 200 }} />
    );
  }
  const axis = homeHistoryAxis(history, o);
  const swatches = ['chart1', 'chart2', 'chart3', 'chart4'] as const;
  const lines: HomeChartLine[] = history.series.map((s, i) => ({
    key: s.value,
    name: values.find((v) => v.id === s.value)?.name ?? s.value,
    values: [...s.home],
    swatch: swatches[i % swatches.length] ?? 'chart1',
    ...(history.series.length === 1 ? { area: true } : {}),
  }));
  const names = values.map((v) => v.name).join(', ');
  return (
    <View style={{ gap: 6 }}>
      <Text size={13} color={theme.colors.mut}>
        {axis.when}
      </Text>
      <HomeDayChart
        plan={homeChartPlan(lines, history.series[0]?.unit ?? '', o.locale)}
        points={axis.points}
        timeTicks={axis.timeTicks}
        now={axis.now}
        nowWord={nowWord}
        bothWord={bothWord}
        label={ew.history.title.replace('{name}', names).replace('{when}', axis.when)}
      />
    </View>
  );
}
