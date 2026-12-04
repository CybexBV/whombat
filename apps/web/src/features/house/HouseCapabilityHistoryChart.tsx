/**
 * Compact capability history chart for Whombat House device detail (web).
 *
 * Uses the repository's `TimeChart` engine and `@whombat/tokens` CSS variables only.
 * Displays mean/min/max area lines for measurements and per-bucket bars for totals (energy/water).
 */
import {
  buildCapabilityChartModel,
  formatHistoryCount,
  formatHistoryTick,
  formatHistoryValue,
  HOUSE_HISTORY_RANGE_OPTIONS,
  type HouseHistoryImportStopReason,
} from '@whombat/client/house-history';
import {
  useHouseCapabilityHistory,
  useHouseHistoryImport,
  useStartHouseHistoryImport,
} from '@whombat/client/house-history/react';
import type { HouseHistoryRange } from '@whombat/core';
import { useMemo, useState } from 'react';
import { TimeChart, type TimeSeries } from '../../components/charts';
import { useWebI18n } from '../../i18n/provider';
import styles from './HouseHistory.module.css';
import { MonoFigures } from './MonoFigures';

export interface HouseCapabilityHistoryChartProps {
  burrow: string;
  deviceId: string;
  capabilityId: string;
  /** Displayed capability name (used in accessible labels). */
  name: string;
  /** House timezone (IANA, e.g. `Europe/Amsterdam`). */
  timeZone?: string;
  /** Optional default range (`24h` by default). */
  initialRange?: Exclude<HouseHistoryRange, 'custom'>;
  /** When true (owner on a device with HA entity mapping), shows an on-demand HA import trigger. */
  canImportFromHa?: boolean;
  /** Compact height in px (default 140). */
  height?: number;
}

type PresetRange = Exclude<HouseHistoryRange, 'custom'>;

export const HOUSE_HISTORY_STOP_KEY = {
  source_unavailable: 'houseHistory.importUnavailable',
  access_denied: 'houseHistory.importDenied',
  nothing_to_import: 'houseHistory.importNothing',
  source_refused: 'houseHistory.importFailed',
} as const satisfies Record<HouseHistoryImportStopReason, string>;

const RANGE_KEY: Record<
  PresetRange,
  'houseHistory.range.24h' | 'houseHistory.range.7d' | 'houseHistory.range.30d' | 'houseHistory.range.1y'
> = {
  '24h': 'houseHistory.range.24h',
  '7d': 'houseHistory.range.7d',
  '30d': 'houseHistory.range.30d',
  '1y': 'houseHistory.range.1y',
};

export function HouseCapabilityHistoryChart({
  burrow,
  deviceId,
  capabilityId,
  name,
  timeZone = 'UTC',
  initialRange = '24h',
  canImportFromHa = false,
  height = 140,
}: HouseCapabilityHistoryChartProps) {
  const { t, tp, locale } = useWebI18n();
  const [range, setRange] = useState<PresetRange>(initialRange);

  const { data, isLoading, isError } = useHouseCapabilityHistory(burrow, capabilityId, {
    range,
    resolution: 'auto',
  });
  const importMutation = useStartHouseHistoryImport(burrow);
  const imported = useHouseHistoryImport(burrow, deviceId, {
    enabled: canImportFromHa,
    requestError: importMutation.error,
  });
  const importing = importMutation.isPending || imported.status.kind === 'running';
  const status = imported.status;
  const importedHours = (n: number) =>
    tp('houseHistory.importDone', n, { count: formatHistoryCount(n, locale) });
  const importLine =
    status.kind === 'done'
      ? importedHours(status.importedHours)
      : status.kind === 'partial'
        ? `${importedHours(status.importedHours)} · ${tp('houseHistory.importMissed', status.missedSensors)}`
        : status.kind === 'upToDate'
          ? t('houseHistory.importUpToDate')
          : status.kind === 'failed'
            ? t(status.reason ? HOUSE_HISTORY_STOP_KEY[status.reason] : 'houseHistory.importFailed')
            : null;
  const importFailed = status.kind === 'failed';

  const model = useMemo(
    () => (data ? buildCapabilityChartModel(data, locale, timeZone) : null),
    [data, locale, timeZone],
  );

  const unit = data?.unit ?? null;
  const formatVal = (v: number) => formatHistoryValue(v, unit, locale);
  const formatTick = (v: number) => formatHistoryTick(v, unit, locale);

  const series: TimeSeries[] = useMemo(() => {
    if (!model) return [];
    return [
      {
        key: capabilityId,
        label: model.isTotal ? t('houseHistory.series.change') : t('houseHistory.series.average'),
        color: model.isTotal ? 'var(--chart3)' : 'var(--chart1)',
        values: model.values,
        area: !model.isTotal,
        format: (v) => formatHistoryValue(v, unit, locale),
      },
    ];
  }, [capabilityId, locale, model, t, unit]);

  const hasPoints = Boolean(data && data.points.length > 0 && model);

  return (
    <section
      className={styles.card}
      aria-label={t('houseHistory.chartLabel', { name, range: t(RANGE_KEY[range]) })}
    >
      <div className={styles.header}>
        <div className={styles.heading}>
          <span className={styles.kicker}>{t('houseHistory.title')}</span>
          <h3 className={styles.title}>{name}</h3>
        </div>
        <fieldset className={styles.pick} aria-label={t('houseHistory.range.label')}>
          {HOUSE_HISTORY_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt}
              type="button"
              className={styles.pickBtn}
              aria-pressed={range === opt}
              onClick={() => setRange(opt)}
            >
              {t(RANGE_KEY[opt])}
            </button>
          ))}
        </fieldset>
      </div>

      {data && hasPoints ? (
        <dl className={styles.stats}>
          {data.statKind === 'measurement' ? (
            <>
              <div className={styles.statItem}>
                <dt>{t('houseHistory.stat.avg')}</dt>
                <dd>
                  <MonoFigures>{formatHistoryValue(data.summary.mean, unit, locale)}</MonoFigures>
                </dd>
              </div>
              <div className={styles.statItem}>
                <dt>{t('houseHistory.stat.min')}</dt>
                <dd>
                  <MonoFigures>{formatHistoryValue(data.summary.min, unit, locale)}</MonoFigures>
                </dd>
              </div>
              <div className={styles.statItem}>
                <dt>{t('houseHistory.stat.max')}</dt>
                <dd>
                  <MonoFigures>{formatHistoryValue(data.summary.max, unit, locale)}</MonoFigures>
                </dd>
              </div>
            </>
          ) : (
            <>
              <div className={styles.statItem}>
                <dt>{t('houseHistory.stat.total')}</dt>
                <dd>
                  <MonoFigures>{formatHistoryValue(data.summary.totalChange, unit, locale)}</MonoFigures>
                </dd>
              </div>
              {data.summary.latestState !== null ? (
                <div className={styles.statItem}>
                  <dt>{t('houseHistory.stat.latest')}</dt>
                  <dd>
                    <MonoFigures>{formatHistoryValue(data.summary.latestState, unit, locale)}</MonoFigures>
                  </dd>
                </div>
              ) : null}
            </>
          )}
        </dl>
      ) : null}

      <div className={styles.plotWrap}>
        {isLoading ? (
          <p className={styles.empty}>{t('houseHistory.loading')}</p>
        ) : isError ? (
          <p className={styles.error}>{t('houseHistory.failed')}</p>
        ) : !hasPoints || !model ? (
          <p className={styles.empty}>{t('houseHistory.empty')}</p>
        ) : (
          <TimeChart
            label={t('houseHistory.chartLabel', { name, range: t(RANGE_KEY[range]) })}
            height={height}
            series={series}
            min={model.min}
            max={model.max}
            ticks={model.ticks}
            tickLabel={formatTick}
            timeTicks={model.timeTicks}
            pointLabel={(idx) => model.pointLabels[idx] ?? ''}
            formatValue={formatVal}
            bars={model.isTotal}
            endDots={!model.isTotal}
            soft
          />
        )}
      </div>

      {canImportFromHa ? (
        <div className={styles.foot}>
          <button
            type="button"
            className={styles.actionBtn}
            disabled={importing}
            onClick={() => importMutation.mutate({ deviceId })}
          >
            {importing ? t('houseHistory.importing') : t('houseHistory.importButton')}
          </button>
          <span role="status" className={importFailed ? styles.error : styles.importNote}>
            {importLine}
          </span>
        </div>
      ) : null}
    </section>
  );
}
