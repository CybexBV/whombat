/**
 * Energy section for Whombat House Technical (web).
 *
 * Shows grid in/out, solar, battery, home total, period buckets (`day`, `week`, `month`, `year`) on
 * `TimeChart`, and paged per-device consumption. Uses `@whombat/tokens` CSS variables only.
 */
import {
  buildEnergyChartModel,
  formatEnergyPeriodTitle,
  formatHistoryTick,
  formatHistoryValue,
  HOUSE_ENERGY_PERIOD_OPTIONS,
  shiftEnergyDate,
} from '@whombat/client/house-history';
import { useHouseEnergyInfinite } from '@whombat/client/house-history/react';
import type { HouseEnergyPeriod } from '@whombat/core';
import { useEffect, useMemo, useState } from 'react';
import { TimeChart, type TimeSeries } from '../../components/charts';
import { useWebI18n } from '../../i18n/provider';
import styles from './HouseHistory.module.css';
import { MonoFigures } from './MonoFigures';

export interface HouseEnergySectionProps {
  burrow: string;
  /** Optional initial period (`day` by default). */
  initialPeriod?: HouseEnergyPeriod;
  /** Optional initial anchor date (`YYYY-MM-DD`); defaults to today in the house timezone. */
  initialDate?: string;
  /**
   * Leaves the section out while the box has nothing to show (an older box, or no counters recorded yet), as Technical
   * does; once it has shown figures it stays, so stepping to an empty period says so.
   */
  hideWhenEmpty?: boolean;
}

const PERIOD_KEY: Record<
  HouseEnergyPeriod,
  | 'houseEnergy.period.day'
  | 'houseEnergy.period.week'
  | 'houseEnergy.period.month'
  | 'houseEnergy.period.year'
> = {
  day: 'houseEnergy.period.day',
  week: 'houseEnergy.period.week',
  month: 'houseEnergy.period.month',
  year: 'houseEnergy.period.year',
};

export function HouseEnergySection({
  burrow,
  initialPeriod = 'day',
  initialDate,
  hideWhenEmpty = false,
}: HouseEnergySectionProps) {
  const { t, locale } = useWebI18n();
  const [period, setPeriod] = useState<HouseEnergyPeriod>(initialPeriod);
  const [date, setDate] = useState<string | undefined>(initialDate);

  const query = useHouseEnergyInfinite(burrow, {
    period,
    ...(date ? { date } : {}),
  });

  const first = query.data?.pages[0] ?? null;
  const activeDate = date ?? first?.date;
  const devices = useMemo(() => query.data?.pages.flatMap((page) => page.devices) ?? [], [query.data]);
  const maxDeviceKwh = useMemo(() => Math.max(0, ...devices.map((d) => d.energyKwh)), [devices]);

  const chartModel = useMemo(() => (first ? buildEnergyChartModel(first, locale) : null), [first, locale]);

  const chartSeries: TimeSeries[] = useMemo(() => {
    if (!first || !chartModel || !first.hasHouseFlow) return [];
    const list: TimeSeries[] = [];
    if (first.totals.gridInKwh !== null) {
      list.push({
        key: 'gridIn',
        label: t('houseEnergy.flow.gridIn'),
        color: 'var(--chart1)',
        values: chartModel.gridIn,
        format: (v) => formatHistoryValue(v, 'kWh', locale),
      });
    }
    if (first.totals.solarKwh !== null) {
      list.push({
        key: 'solar',
        label: t('houseEnergy.flow.solarUsed'),
        color: 'var(--chart3)',
        values: chartModel.solarUsed,
        format: (v) => formatHistoryValue(v, 'kWh', locale),
      });
    }
    if (first.totals.batteryOutKwh !== null) {
      list.push({
        key: 'batteryOut',
        label: t('houseEnergy.flow.batteryOut'),
        color: 'var(--chart4)',
        values: chartModel.batteryOut,
        format: (v) => formatHistoryValue(v, 'kWh', locale),
      });
    }
    // The bars stack what the home used, by where it came from; what went back to the grid is its own figure above.
    return list;
  }, [chartModel, first, locale, t]);

  const periodTitle = activeDate ? formatEnergyPeriodTitle(period, activeDate, locale) : '';

  const stepDate = (delta: -1 | 1) => {
    if (!activeDate) return;
    setDate(shiftEnergyDate(period, activeDate, delta));
  };

  const flowCards = useMemo(() => {
    if (!first?.hasHouseFlow) return [];
    const cards: { key: string; label: string; value: string; color: string; meta?: string }[] = [];
    if (first.totals.gridInKwh !== null) {
      cards.push({
        key: 'gridIn',
        label: t('houseEnergy.flow.gridIn'),
        value: formatHistoryValue(first.totals.gridInKwh, 'kWh', locale),
        color: 'var(--chart1)',
      });
    }
    if (first.totals.gridOutKwh !== null) {
      cards.push({
        key: 'gridOut',
        label: t('houseEnergy.flow.gridOut'),
        value: formatHistoryValue(first.totals.gridOutKwh, 'kWh', locale),
        color: 'var(--chart2)',
      });
    }
    if (first.totals.solarKwh !== null) {
      cards.push({
        key: 'solar',
        label: t('houseEnergy.flow.solar'),
        value: formatHistoryValue(first.totals.solarKwh, 'kWh', locale),
        color: 'var(--chart3)',
      });
    }
    if (first.totals.batteryInKwh !== null || first.totals.batteryOutKwh !== null) {
      cards.push({
        key: 'battery',
        label: t('houseEnergy.flow.battery'),
        value: formatHistoryValue(first.totals.batteryOutKwh ?? first.totals.batteryInKwh, 'kWh', locale),
        color: 'var(--chart4)',
        ...(first.totals.batteryInKwh !== null && first.totals.batteryOutKwh !== null
          ? {
              meta: `${t('houseEnergy.flow.batteryIn')}: ${formatHistoryValue(first.totals.batteryInKwh, 'kWh', locale)}`,
            }
          : {}),
      });
    }
    if (first.totals.homeKwh !== null) {
      cards.push({
        key: 'home',
        label: t('houseEnergy.flow.home'),
        value: formatHistoryValue(first.totals.homeKwh, 'kWh', locale),
        color: 'var(--brand)',
        ...(first.totals.selfSufficiencyPct !== null
          ? { meta: t('houseEnergy.flow.selfSufficiency', { pct: first.totals.selfSufficiencyPct }) }
          : {}),
      });
    }
    return cards;
  }, [first, locale, t]);

  const hasAnyData = flowCards.length > 0 || devices.length > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (hasAnyData) setShown(true);
  }, [hasAnyData]);
  if (hideWhenEmpty && !shown && !hasAnyData) return null;

  return (
    <section className={styles.card} aria-label={t('houseEnergy.title')}>
      <div className={styles.header}>
        <div className={styles.heading}>
          <h2 className={styles.title}>{t('houseEnergy.title')}</h2>
          {periodTitle ? <span className={styles.sub}>{periodTitle}</span> : null}
        </div>
        <div className={styles.controls}>
          <fieldset className={styles.pick} aria-label={t('houseEnergy.period.label')}>
            {HOUSE_ENERGY_PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                className={styles.pickBtn}
                aria-pressed={period === opt}
                onClick={() => setPeriod(opt)}
              >
                {t(PERIOD_KEY[opt])}
              </button>
            ))}
          </fieldset>
          {activeDate ? (
            <div className={styles.navGroup}>
              <button
                type="button"
                className={styles.navBtn}
                aria-label={t('houseEnergy.prevPeriod')}
                onClick={() => stepDate(-1)}
              >
                ←
              </button>
              <button
                type="button"
                className={styles.navBtn}
                aria-label={t('houseEnergy.nextPeriod')}
                onClick={() => stepDate(1)}
              >
                →
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {query.isLoading ? (
        <p className={styles.empty}>{t('houseEnergy.loading')}</p>
      ) : query.isError ? (
        <p className={styles.error}>{t('houseEnergy.failed')}</p>
      ) : !first || !hasAnyData ? (
        <p className={styles.empty}>{t('houseEnergy.empty')}</p>
      ) : (
        <>
          {flowCards.length > 0 ? (
            <div className={styles.flowGrid}>
              {flowCards.map((c) => (
                <div key={c.key} className={styles.flowTile}>
                  <span className={styles.flowHead}>
                    <i className={styles.swatch} style={{ background: c.color }} aria-hidden="true" />
                    {c.label}
                  </span>
                  <span className={styles.flowValue}>
                    <MonoFigures>{c.value}</MonoFigures>
                  </span>
                  {c.meta ? <span className={styles.flowMeta}>{c.meta}</span> : null}
                </div>
              ))}
            </div>
          ) : null}

          {chartModel && !chartModel.empty && chartSeries.length > 0 ? (
            <div className={styles.plotWrap}>
              <TimeChart
                label={t('houseEnergy.chartLabel', { period: periodTitle || t(PERIOD_KEY[period]) })}
                height={160}
                series={chartSeries}
                min={0}
                max={chartModel.max}
                ticks={chartModel.ticks}
                tickLabel={(v) => formatHistoryTick(v, 'kWh', locale)}
                timeTicks={chartModel.timeTicks}
                pointLabel={(idx) => chartModel.pointLabels[idx] ?? ''}
                formatValue={(v) => formatHistoryValue(v, 'kWh', locale)}
                bars
                endDots={false}
                soft
              />
            </div>
          ) : null}

          {devices.length > 0 ? (
            <div className={styles.devicesSection}>
              <span className={styles.kicker}>{t('houseEnergy.byDevice')}</span>
              <ul className={styles.deviceList}>
                {devices.map((dev) => {
                  const pct =
                    dev.sharePct !== null
                      ? dev.sharePct
                      : maxDeviceKwh > 0
                        ? Math.round((dev.energyKwh / maxDeviceKwh) * 100)
                        : 0;
                  return (
                    <li key={dev.capabilityId} className={styles.deviceRow}>
                      <div className={styles.deviceTop}>
                        <span>
                          <span className={styles.deviceName}>{dev.name}</span>
                          {dev.roomName && dev.roomName !== dev.name ? (
                            <span className={styles.deviceRoom}>{dev.roomName}</span>
                          ) : null}
                        </span>
                        <span className={styles.deviceValue}>
                          <MonoFigures>{formatHistoryValue(dev.energyKwh, 'kWh', locale)}</MonoFigures>
                        </span>
                      </div>
                      <div className={styles.meterTrack} aria-hidden="true">
                        <div
                          className={styles.meterFill}
                          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              {query.hasNextPage ? (
                <div className={styles.foot}>
                  <button
                    type="button"
                    className={styles.actionBtn}
                    disabled={query.isFetchingNextPage}
                    onClick={() => void query.fetchNextPage()}
                  >
                    {query.isFetchingNextPage ? t('houseEnergy.loadingMore') : t('houseEnergy.showMore')}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
