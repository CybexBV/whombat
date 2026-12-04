/**
 * Compact capability history chart for Whombat House device detail on the phone.
 *
 * Built on the repository's `LineChart` and `ColumnChart` (`HostCharts`), `OneCard`, `Text`,
 * and `useTheme()` tokens only, with 44px touch targets and TalkBack scrubbing.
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
import { Pressable, View } from 'react-native';
import type { ChartSwatch, HostReadout } from '../../data/hostStatus';
import { useI18n, useMobileT } from '../../i18n';
import { ColumnChart, LineChart } from '../../managed/HostCharts';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { MonoLabel, OneCard } from '../../ui/assistant';

export interface HouseCapabilityHistoryChartProps {
  burrow: string;
  deviceId: string;
  capabilityId: string;
  name: string;
  timeZone?: string;
  initialRange?: Exclude<HouseHistoryRange, 'custom'>;
  canImportFromHa?: boolean;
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
  const theme = useTheme();
  const { t, tp } = useMobileT();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en-GB';
  const [range, setRange] = useState<PresetRange>(initialRange);
  const [selected, setSelected] = useState<number | null>(null);

  const { data, isLoading, isError } = useHouseCapabilityHistory(burrow, capabilityId, {
    range,
    resolution: 'auto',
  });
  const importMutation = useStartHouseHistoryImport(burrow);
  const imported = useHouseHistoryImport(burrow, deviceId, {
    enabled: canImportFromHa,
    requestError: importMutation.error,
  });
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
  const importing = importMutation.isPending || imported.status.kind === 'running';

  const model = useMemo(
    () => (data ? buildCapabilityChartModel(data, locale, timeZone) : null),
    [data, locale, timeZone],
  );

  // One slot per stretch of time across the range: empty slots are gaps.
  const count = model?.values.length ?? 0;
  const picked = selected !== null && selected < count ? selected : null;
  const unit = data?.unit ?? null;
  const swatch: ChartSwatch = model?.isTotal ? 'chart3' : 'chart1';
  // The readout starts on the last slot that has a value: the newest few minutes may have none yet.
  const lastValue = model && model.lastIndex >= 0 ? model.lastIndex : count - 1;

  const readout: HostReadout | null = useMemo(() => {
    if (!model || !data || count === 0) return null;
    const idx = picked ?? lastValue;
    const val = model.values[idx] ?? null;
    return {
      title: model.pointLabels[idx] ?? '',
      lines: [
        {
          swatch,
          value: formatHistoryValue(val, unit, locale),
          rest: model.isTotal ? t('houseHistory.series.change') : t('houseHistory.series.average'),
        },
      ],
    };
  }, [count, data, lastValue, locale, model, picked, swatch, t, unit]);

  const stride = Math.max(1, Math.round(count / 24));
  const step = (delta: number) =>
    setSelected((s) => Math.max(0, Math.min(count - 1, (s ?? lastValue) + delta * stride)));

  const spoken = t('houseHistory.chartLabel', { name, range: t(RANGE_KEY[range]) });

  return (
    <OneCard label={t('houseHistory.title')}>
      <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 10 }}>
        {/* A long name keeps its words: the range picker goes under it when both don't fit on one line. */}
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <Text size={16} weight={700} color={theme.colors.ink} style={{ flexShrink: 1 }}>
            {name}
          </Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={t('houseHistory.range.label')}
            style={{
              flexDirection: 'row',
              backgroundColor: theme.colors.sf2,
              borderRadius: 10,
              padding: 2,
              gap: 2,
            }}
          >
            {HOUSE_HISTORY_RANGE_OPTIONS.map((opt) => {
              const active = range === opt;
              return (
                <Pressable
                  key={opt}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t(RANGE_KEY[opt])}
                  onPress={() => {
                    setRange(opt);
                    setSelected(null);
                  }}
                  style={{
                    minHeight: 44,
                    minWidth: 44,
                    paddingHorizontal: 8,
                    borderRadius: 8,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: active ? theme.colors.sf : 'transparent',
                  }}
                >
                  <Text
                    size={13}
                    weight={active ? 600 : 500}
                    color={active ? theme.colors.ink : theme.colors.mut}
                  >
                    {t(RANGE_KEY[opt])}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {data && count > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {data.statKind === 'measurement' ? (
              <>
                <StatPill
                  label={t('houseHistory.stat.avg')}
                  value={formatHistoryValue(data.summary.mean, unit, locale)}
                />
                <StatPill
                  label={t('houseHistory.stat.min')}
                  value={formatHistoryValue(data.summary.min, unit, locale)}
                />
                <StatPill
                  label={t('houseHistory.stat.max')}
                  value={formatHistoryValue(data.summary.max, unit, locale)}
                />
              </>
            ) : (
              <>
                <StatPill
                  label={t('houseHistory.stat.total')}
                  value={formatHistoryValue(data.summary.totalChange, unit, locale)}
                />
                {data.summary.latestState !== null ? (
                  <StatPill
                    label={t('houseHistory.stat.latest')}
                    value={formatHistoryValue(data.summary.latestState, unit, locale)}
                  />
                ) : null}
              </>
            )}
          </View>
        ) : null}

        {isLoading ? (
          <Text size={13.5} color={theme.colors.mut}>
            {t('houseHistory.loading')}
          </Text>
        ) : isError ? (
          <Text size={13.5} color={theme.colors.bad}>
            {t('houseHistory.failed')}
          </Text>
        ) : !model || count === 0 ? (
          <Text size={13.5} color={theme.colors.mut}>
            {t('houseHistory.empty')}
          </Text>
        ) : (
          <View style={{ gap: 4 }}>
            {readout && picked !== null ? (
              <MonoLabel>{`${readout.title} · ${readout.lines[0]?.value ?? ''}`}</MonoLabel>
            ) : null}
            {model.isTotal ? (
              <ColumnChart
                columns={model.values.map((v) => [v !== null && v > 0 ? v : 0])}
                swatches={['chart3']}
                max={model.max}
                ticks={model.ticks}
                tickLabel={(v) => formatHistoryTick(v, unit, locale)}
                words={model.timeTicks}
                height={height}
                label={spoken}
                readout={readout}
                selected={picked}
                onPick={setSelected}
                onStep={step}
              />
            ) : (
              <LineChart
                series={[{ key: capabilityId, values: model.values, swatch: 'chart1', area: true }]}
                min={model.min}
                max={model.max}
                ticks={model.ticks}
                tickLabel={(v) => formatHistoryTick(v, unit, locale)}
                timeTicks={model.timeTicks}
                height={height}
                label={spoken}
                readout={readout}
                selected={picked}
                onPick={setSelected}
                onStep={step}
              />
            )}
          </View>
        )}

        {canImportFromHa ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('houseHistory.importButton')}
              accessibilityState={{ disabled: importing }}
              disabled={importing}
              onPress={() => importMutation.mutate({ deviceId })}
              style={{
                minHeight: 44,
                paddingHorizontal: 14,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                justifyContent: 'center',
                opacity: importing ? 0.5 : 1,
              }}
            >
              <Text size={13.5} weight={600} color={theme.colors.ink2}>
                {importing ? t('houseHistory.importing') : t('houseHistory.importButton')}
              </Text>
            </Pressable>
            {importLine ? (
              <Text
                size={12.5}
                color={
                  status.kind === 'failed'
                    ? theme.colors.bad
                    : status.kind === 'partial'
                      ? theme.colors.warnText
                      : theme.colors.ok
                }
                accessibilityLiveRegion="polite"
              >
                {importLine}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </OneCard>
  );
}

function StatPill({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
      <Text size={12.5} color={theme.colors.mut}>
        {label}
      </Text>
      <Text size={13} mono weight={600} color={theme.colors.ink}>
        {value}
      </Text>
    </View>
  );
}
