/**
 * Energy for any home on the web (Home API 2.8, docs/decisions/home.md): the Energy tab's Day, Week, Month and Year
 * with previous and next, the totals and the cost, the electricity bars (what came in above the line, what left below
 * it) and the car's and the gas's own bars; the energy settings for admins (which meter is which, the tariff); the calm
 * page of a home without a meter; and a device value's week, month and year beside its day.
 */

import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeBoxErrorText, homeChartScale, homeDay, homeList } from '@whombat/client/home-box';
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
  homeEnergyPeriodView,
  homeEnergyPricesWords,
  homeEnergyRoleSetting,
  homeEnergySetupSpoken,
  homeEnergySetupWords,
  homeEnergySourceRows,
  homeEnergySpoken,
  homeEnergyStep,
  homeEnergyWords,
  homeHistoryAxis,
  homePowers,
  homeTariffForm,
  homeTariffFromForm,
} from '@whombat/client/home-box-app';
import {
  useHomeEnergyPeriod,
  useHomeEnergySources,
  useHomeEnergySourcesSet,
  useHomeEnergyTariff,
  useHomeEnergyTariffSet,
  useHomeHistoryRange,
} from '@whombat/client/home-box-app/react';
import { ChevronLeft, ChevronRight, Gauge, Radar, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/Button';
import { TimeChart, type TimeSeries } from '../../components/charts/TimeChart';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { type HomeBoxHere, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeAsk } from '../homeBoxApp/HomeQuestion';
import ds from './HomeDiscovery.module.css';
import en from './HomeEnergy.module.css';
import { HomeEnergyContract } from './HomeEnergyContract';
import priceStyles from './HomeEnergyPrices.module.css';
import styles from './HomeSection.module.css';
import {
  CHART_PAD,
  CHART_PAD_NARROW,
  chartColor,
  Problem,
  Tiles,
  unitFormat,
  useNarrow,
  type Words,
} from './homeParts';

/** The open Home box when it speaks energy for any home (2.8), with what the person may do there; else null. */
export function useHomeEnergyHere(): { here: HomeBoxHere; app: HomeAppApi; admin: boolean } | null {
  const here = useHomeBoxHere();
  if (!here || !homeEnergySpoken(here.version)) return null;
  return { here, app: here.app, admin: homePowers(here.role ?? 'member').setUp };
}

/* The period ------------------------------------------------------------------------------------------------------ */

export function EnergyPeriodPart({
  app,
  admin,
  prices,
  o,
  w,
}: {
  app: HomeAppApi;
  admin: boolean;
  prices: boolean;
  o: HomeViewOptions;
  w: Words;
}) {
  const ew = homeEnergyWords(o.locale);
  const today = homeDay(o);
  const [period, setPeriod] = useState<EnergyPeriod>('day');
  const [day, setDay] = useState(today);
  const [settings, setSettings] = useState(false);
  const q = useHomeEnergyPeriod(app, { period, day });
  const view = q.data ? homeEnergyPeriodView(q.data, today, o) : null;

  return (
    <>
      <div className={en.bar}>
        <SegmentedControl
          options={HOME_ENERGY_PERIODS.map((p) => ({ value: p, label: ew.periods[p] }))}
          value={period}
          onChange={setPeriod}
          label={ew.periodGroup}
          variant="soft"
          className={en.segment}
        />
        <div className={en.stepper}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.iconBtn)}
            aria-label={ew.previous[period]}
            onClick={() => setDay((d) => homeEnergyStep(period, d, -1))}
          >
            <Icon icon={ChevronLeft} size={18} />
          </button>
          <h2 className={en.title} aria-live="polite" data-home-energy-period={period}>
            {view?.title ?? ' '}
          </h2>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.iconBtn)}
            aria-label={ew.next[period]}
            disabled={!view?.hasNext}
            onClick={() => setDay((d) => homeEnergyStep(period, d, 1))}
          >
            <Icon icon={ChevronRight} size={18} />
          </button>
        </div>
        {view && !q.isPlaceholderData ? <HomeAsk start={{ kind: 'energy', period, day }} /> : null}
        {admin && !prices ? (
          <button
            type="button"
            className={cx(styles.btn, styles.small, en.settingsBtn)}
            onClick={() => setSettings(true)}
            data-home-energy-settings=""
          >
            <Icon icon={SlidersHorizontal} size={15} />
            {ew.settings.open}
          </button>
        ) : null}
      </div>
      {q.isError && !q.data ? (
        <Problem w={w} text={homeBoxErrorText(q.error, o)} onRetry={() => void q.refetch()} />
      ) : view ? (
        <PeriodBody view={view} o={o} prices={prices} />
      ) : null}
      {admin && !prices ? (
        <EnergySettings app={app} open={settings} onClose={() => setSettings(false)} o={o} />
      ) : null}
    </>
  );
}

function PeriodBody({
  view,
  o,
  prices,
}: {
  view: HomeEnergyPeriodWords;
  o: HomeViewOptions;
  prices: boolean;
}) {
  const ew = homeEnergyWords(o.locale);
  const small = [view.car, view.gas].filter((c): c is HomeEnergyChart => c !== null);
  return (
    <>
      {view.tiles.length ? <Tiles tiles={view.tiles} /> : null}
      {prices && view.electricity?.series.some((s) => s.key === 'gridImport') ? (
        <p className={styles.shadow}>{homeEnergyPricesWords(o.locale).cost}</p>
      ) : null}
      {view.electricity ? <EnergyBarsCard chart={view.electricity} view={view} o={o} height={230} /> : null}
      {small.length ? (
        <div className={small.length === 2 ? styles.two : undefined}>
          {small.map((c) => (
            <EnergyBarsCard key={c.title} chart={c} view={view} o={o} height={170} />
          ))}
        </div>
      ) : null}
      {view.nothing ? <p className={en.nothing}>{ew.nothingYet}</p> : null}
    </>
  );
}

function EnergyBarsCard({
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
  const narrow = useNarrow();
  // Home reports one net cost for the whole bar, including gas and credits for export.
  const totals = homeEnergyWords(o.locale).totals;
  const grid = view.electricity?.series.some((series) => series.key === 'gridImport');
  const showCost = grid ? chart === view.electricity : chart === view.gas;
  const pointLabel = (index: number) => {
    const time = view.barLabel(index);
    if (!showCost) return time;
    return `${time} · ${totals.cost} · ${view.barCost(index) ?? totals.noTariff}`;
  };
  const amount = (v: number) => homeEnergyAmount(Math.abs(v), chart.unit, o.locale);
  const series: TimeSeries[] = chart.series.map((s) => ({
    key: s.key,
    label: s.name,
    color: `var(--${s.swatch})`,
    values: s.values,
    opacity: s.faint ? 0.42 : 0.9,
    format: amount,
  }));
  const tick = (v: number) =>
    new Intl.NumberFormat(o.locale ?? undefined, { maximumFractionDigits: 1, useGrouping: false }).format(
      Math.abs(v),
    );
  const pad = narrow ? CHART_PAD_NARROW : CHART_PAD;
  return (
    <section className={styles.card} data-home-energy-chart={chart.series[0]?.key}>
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3>{chart.title}</h3>
          <small>{chart.note}</small>
        </div>
        {chart.series.length > 1 ? (
          <div className={cx(styles.chEnd, en.legend)}>
            {chart.series.map((s) => (
              <span key={s.key}>
                <i
                  style={{ background: `var(--${s.swatch})`, opacity: s.faint ? 0.42 : 0.9 }}
                  aria-hidden="true"
                />
                {s.name}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div className={styles.chart}>
        <TimeChart
          label={chart.label}
          height={height}
          series={series}
          min={chart.min}
          max={chart.max}
          ticks={chart.ticks}
          tickLabel={tick}
          timeTicks={view.ticks}
          pointLabel={pointLabel}
          formatValue={amount}
          bars
          endDots={false}
          pad={{ ...pad, right: 12 }}
          soft
          axisText={12}
        />
      </div>
    </section>
  );
}

/* A home without a meter ------------------------------------------------------------------------------------------ */

export function EnergyEmpty({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const ew = homeEnergyWords(o.locale).empty;
  const base = useHomeBase();
  const canAdd =
    homePowers(here.role ?? 'member').setUp &&
    here.state.phase === 'open' &&
    homeDiscoverySpoken(here.state.api);
  return (
    <section className={cx(styles.card, en.empty)} data-home-energy-empty="">
      <span className={styles.ic} aria-hidden="true">
        <Icon icon={Gauge} size={18} />
      </span>
      <h2>{ew.title}</h2>
      <p>{ew.body}</p>
      {canAdd ? (
        <Link to={`${base}/connectors` as never} className={cx(styles.btn, styles.small, en.emptyAdd)}>
          <Icon icon={Radar} size={15} />
          {ew.add}
        </Link>
      ) : (
        <small>{ew.askAdmin}</small>
      )}
    </section>
  );
}

/* Energy settings ------------------------------------------------------------------------------------------------- */

export function EnergySettings({
  app,
  contract,
  open,
  onClose,
  o,
}: {
  app: HomeAppApi;
  contract?: { here: HomeBoxHere; today: string };
  open: boolean;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const ew = homeEnergyWords(o.locale).settings;
  const [panel, setPanel] = useState<'contract' | 'meters'>(contract ? 'contract' : 'meters');
  const [saving, setSaving] = useState(false);
  const meters = panel === 'meters';
  const sources = useHomeEnergySources(app, open && meters);
  const tariff = useHomeEnergyTariff(app, open && meters);
  return (
    <Modal
      open={open}
      onOpenChange={(v) => !v && !saving && onClose()}
      width="lg"
      className={contract && priceStyles.settings}
    >
      <ModalTitle>{ew.title}</ModalTitle>
      <EnergySetupLink o={o} onClose={onClose} />
      {contract ? (
        <SegmentedControl
          className={priceStyles.tabs}
          label={ew.title}
          variant="soft"
          value={panel}
          disabled={saving}
          onChange={setPanel}
          options={[
            { value: 'contract', label: homeEnergyPricesWords(o.locale).contract.title },
            { value: 'meters', label: `${ew.meters} · ${ew.tariff}` },
          ]}
        />
      ) : null}
      {contract ? (
        <div hidden={meters}>
          <HomeEnergyContract {...contract} o={o} onClose={onClose} onSaving={setSaving} />
        </div>
      ) : null}
      <div hidden={!meters} className={priceStyles.meterSettings}>
        <p className={cx(ds.muted, en.lead)}>{ew.sub}</p>
        {sources.data && tariff.data ? (
          <SettingsForm
            app={app}
            prices={!!contract}
            sources={sources.data.sources}
            tariff={tariff.data.tariff}
            onClose={onClose}
            o={o}
          />
        ) : sources.isError || tariff.isError ? (
          <p className={ds.feedbackWarn} role="alert">
            {homeBoxErrorText(sources.error ?? tariff.error, o)}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** From 2.56: what Home may do with all this has a page of its own. */
function EnergySetupLink({ o, onClose }: { o: HomeViewOptions; onClose: () => void }) {
  const here = useHomeBoxHere();
  if (!here || !homeEnergySetupSpoken(here.version)) return null;
  return (
    <Link
      to={`${here.base}/energy/setup` as never}
      className={cx(styles.btn, en.setupLink)}
      onClick={onClose}
      data-home-energy-settings-setup=""
    >
      {homeEnergySetupWords(o.locale).settingsLink}
      <Icon icon={ChevronRight} size={16} />
    </Link>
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
  prices,
  sources,
  tariff,
  onClose,
  o,
}: {
  app: HomeAppApi;
  prices: boolean;
  sources: Parameters<typeof homeEnergySourceRows>[0];
  tariff: Parameters<typeof homeTariffForm>[0];
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const ew = homeEnergyWords(o.locale).settings;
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

  const save = async (e: FormEvent) => {
    e.preventDefault();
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

  return (
    <form onSubmit={save} className={ds.stack}>
      <section className={en.group} aria-labelledby="home-energy-meters">
        <h3 id="home-energy-meters">{ew.meters}</h3>
        <div className={en.meters}>
          {rows.map((r) => {
            const p = picks[r.role] ?? { chosen: r.chosen, back: null };
            return (
              <div key={r.role} className={en.row}>
                <label className={ds.field}>
                  {r.label}
                  <select
                    className={ds.select}
                    value={p.chosen}
                    onChange={(e) =>
                      setPicks((all) => ({ ...all, [r.role]: { chosen: e.target.value, back: null } }))
                    }
                    data-home-energy-role={r.role}
                  >
                    {r.choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                {r.back && p.chosen === r.chosen && r.chosen !== 'auto' && r.chosen !== 'none' ? (
                  <label className={ds.field}>
                    {r.back.label}
                    <select
                      className={ds.select}
                      value={p.back ?? 'none'}
                      onChange={(e) =>
                        setPicks((all) => ({ ...all, [r.role]: { ...p, back: e.target.value } }))
                      }
                    >
                      {r.back.choices.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
      <section className={en.group} aria-labelledby="home-energy-tariff">
        <h3 id="home-energy-tariff">{ew.tariff}</h3>
        <p className={ds.muted}>
          {tariff ? ew.tariffNote : ew.noTariff}
          {prices && tariff ? ` ${homeEnergyPricesWords(o.locale).contract.fixed}` : null}
        </p>
        <div className={ds.formGrid}>
          {TARIFF_FIELDS.filter((f) => !f.low).map((f) => (
            <TariffInput
              key={f.field}
              label={labels[f.field]}
              value={form[f.field]}
              wrong={wrong === f.field}
              onChange={(v) => setForm((x) => ({ ...x, [f.field]: v }))}
            />
          ))}
        </div>
        <label className={ds.fieldInline}>
          <input
            type="checkbox"
            checked={form.low}
            onChange={(e) => setForm((x) => ({ ...x, low: e.target.checked }))}
          />
          {ew.low}
        </label>
        {form.low ? (
          <>
            <div className={cx(ds.formGrid, en.pairs)}>
              {TARIFF_FIELDS.filter((f) => f.low).map((f) => (
                <TariffInput
                  key={f.field}
                  label={labels[f.field]}
                  value={form[f.field]}
                  wrong={wrong === f.field}
                  time={f.time}
                  onChange={(v) => setForm((x) => ({ ...x, [f.field]: v }))}
                />
              ))}
            </div>
            <label className={ds.fieldInline}>
              <input
                type="checkbox"
                checked={form.weekends}
                onChange={(e) => setForm((x) => ({ ...x, weekends: e.target.checked }))}
              />
              {ew.weekends}
            </label>
          </>
        ) : null}
        {tariff ? (
          <div>
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              onClick={() => setForm(homeTariffForm(null, o))}
            >
              {ew.removeTariff}
            </button>
          </div>
        ) : null}
      </section>
      {problem ? (
        <p className={ds.feedbackWarn} role="alert">
          {problem}
        </p>
      ) : null}
      <div className={ds.rowActions}>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          {ew.cancel}
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={saving}>
          {saving ? ew.saving : ew.save}
        </Button>
      </div>
    </form>
  );
}

function TariffInput({
  label,
  value,
  wrong,
  time,
  onChange,
}: {
  label: string;
  value: string;
  wrong: boolean;
  time?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <label className={ds.field}>
      {label}
      <span className={en.money}>
        {time ? null : <span aria-hidden="true">€</span>}
        <input
          type="text"
          inputMode={time ? 'numeric' : 'decimal'}
          className={cx(ds.input, ds.inputMono)}
          placeholder={time ? '23:00' : '0.00'}
          value={value}
          aria-invalid={wrong || undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    </label>
  );
}

/* A device value's week, month and year ---------------------------------------------------------------------------- */

export function HistoryRanges({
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
    <SegmentedControl
      options={HOME_HISTORY_RANGES.map((r) => ({ value: r, label: ew.periods[r] }))}
      value={value}
      onChange={onChange}
      label={ew.history.group}
      size="sm"
      variant="soft"
    />
  );
}

/** A device value over a week, a month or a year: the box's hourly or daily figures, with the range switcher. */
export function RangeHistoryCard({
  app,
  values,
  range,
  onRange,
  o,
}: {
  app: HomeAppApi;
  values: readonly { id: string; name: string }[];
  range: HistoryRange;
  onRange: (range: HistoryRange) => void;
  o: HomeViewOptions;
}) {
  const ew = homeEnergyWords(o.locale);
  const narrow = useNarrow();
  const q = useHomeHistoryRange(app, { values: values.map((v) => v.id), day: homeDay(o), range });
  const history = q.data?.range === range ? q.data : null;
  const axis = history ? homeHistoryAxis(history, o) : null;
  const first = history?.series[0];
  const fmt = first ? unitFormat(first.unit, o) : null;
  const series: TimeSeries[] = (history?.series ?? []).map((s, i) => ({
    key: s.value,
    label: values.find((v) => v.id === s.value)?.name ?? s.value,
    color: chartColor(i),
    values: s.home,
    ...(history?.series.length === 1 ? { area: true } : {}),
  }));
  const scale = homeChartScale(series.flatMap((s) => s.values));
  const names = homeList(
    values.map((v) => v.name),
    o.locale,
  );
  return (
    <section className={styles.card} data-home-history-range={range}>
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3>{axis ? fill(ew.history.title, { name: names, when: axis.when }) : names}</h3>
        </div>
        <div className={styles.chEnd}>
          <HistoryRanges value={range} onChange={onRange} o={o} />
        </div>
      </div>
      {history && axis && fmt ? (
        <div className={styles.chart}>
          <TimeChart
            label={fill(ew.history.title, { name: names, when: axis.when })}
            height={220}
            series={series}
            min={scale.min}
            max={scale.max}
            ticks={scale.ticks}
            tickLabel={fmt.tick}
            timeTicks={axis.timeTicks}
            pointLabel={axis.pointLabel}
            formatValue={fmt.value}
            extend={Math.max(0, axis.points - (first?.home.length ?? 0))}
            endDots={false}
            pad={{ ...(narrow ? CHART_PAD_NARROW : CHART_PAD), right: 16 }}
            soft
            axisText={12}
          />
        </div>
      ) : q.isError ? (
        <p className={cx(en.nothing, en.pad)} role="alert">
          {homeBoxErrorText(q.error, o)}
        </p>
      ) : (
        <div className={en.chartWait} style={{ height: 220 }} />
      )}
    </section>
  );
}

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);
