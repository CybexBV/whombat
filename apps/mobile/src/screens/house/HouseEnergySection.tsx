/**
 * Energy section for Whombat House Technical on the phone.
 *
 * Displays grid in/out, solar, battery, home total, period bars (`day`, `week`, `month`, `year`) on
 * `ColumnChart`, and paged per-device consumption with `Meter` bars. Theme tokens only, 44px touch targets.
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
import { Pressable, View } from 'react-native';
import type { ChartSwatch, HostReadout } from '../../data/hostStatus';
import { useI18n, useMobileT } from '../../i18n';
import { ColumnChart, Meter, swatchColor } from '../../managed/HostCharts';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { MonoLabel, OneCard } from '../../ui/assistant';

export interface HouseEnergySectionProps {
  burrow: string;
  initialPeriod?: HouseEnergyPeriod;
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
  const theme = useTheme();
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en-GB';
  const [period, setPeriod] = useState<HouseEnergyPeriod>(initialPeriod);
  const [date, setDate] = useState<string | undefined>(initialDate);
  const [selected, setSelected] = useState<number | null>(null);

  const query = useHouseEnergyInfinite(burrow, {
    period,
    ...(date ? { date } : {}),
  });

  const first = query.data?.pages[0] ?? null;
  const activeDate = date ?? first?.date;
  const devices = useMemo(() => query.data?.pages.flatMap((page) => page.devices) ?? [], [query.data]);
  const maxDeviceKwh = useMemo(() => Math.max(0, ...devices.map((d) => d.energyKwh)), [devices]);

  const chartModel = useMemo(() => (first ? buildEnergyChartModel(first, locale) : null), [first, locale]);

  const activeSeries = useMemo(() => {
    if (!first?.hasHouseFlow || !chartModel) return [];
    const list: { key: string; label: string; swatch: ChartSwatch; values: readonly (number | null)[] }[] =
      [];
    if (first.totals.gridInKwh !== null) {
      list.push({
        key: 'gridIn',
        label: t('houseEnergy.flow.gridIn'),
        swatch: 'chart1',
        values: chartModel.gridIn,
      });
    }
    if (first.totals.solarKwh !== null) {
      list.push({
        key: 'solar',
        label: t('houseEnergy.flow.solarUsed'),
        swatch: 'chart3',
        values: chartModel.solarUsed,
      });
    }
    if (first.totals.batteryOutKwh !== null) {
      list.push({
        key: 'batteryOut',
        label: t('houseEnergy.flow.batteryOut'),
        swatch: 'chart4',
        values: chartModel.batteryOut,
      });
    }
    // The columns stack what the home used, by where it came from; what went back to the grid is its own figure above.
    return list;
  }, [chartModel, first, t]);

  const bucketCount = first?.buckets.length ?? 0;
  const picked = selected !== null && selected < bucketCount ? selected : null;

  const columns = useMemo(() => {
    if (activeSeries.length === 0 || bucketCount === 0) return [];
    return Array.from({ length: bucketCount }, (_, i) =>
      activeSeries.map((s) => {
        const v = s.values[i];
        return v !== null && v !== undefined && v > 0 ? v : 0;
      }),
    );
  }, [activeSeries, bucketCount]);

  const readout: HostReadout | null = useMemo(() => {
    if (!chartModel || bucketCount === 0 || activeSeries.length === 0) return null;
    const idx = picked ?? bucketCount - 1;
    return {
      title: chartModel.pointLabels[idx] ?? '',
      lines: activeSeries.map((s) => ({
        swatch: s.swatch,
        value: formatHistoryValue(s.values[idx] ?? 0, 'kWh', locale),
        rest: s.label,
      })),
    };
  }, [activeSeries, bucketCount, chartModel, locale, picked]);

  const stride = Math.max(1, Math.round(bucketCount / 12));
  const step = (delta: number) =>
    setSelected((s) => Math.max(0, Math.min(bucketCount - 1, (s ?? bucketCount - 1) + delta * stride)));

  const periodTitle = activeDate ? formatEnergyPeriodTitle(period, activeDate, locale) : '';

  const flowTiles = useMemo(() => {
    if (!first?.hasHouseFlow) return [];
    const list: { key: string; label: string; value: string; color: string; meta?: string }[] = [];
    if (first.totals.gridInKwh !== null) {
      list.push({
        key: 'gridIn',
        label: t('houseEnergy.flow.gridIn'),
        value: formatHistoryValue(first.totals.gridInKwh, 'kWh', locale),
        color: swatchColor(theme, 'chart1'),
      });
    }
    if (first.totals.gridOutKwh !== null) {
      list.push({
        key: 'gridOut',
        label: t('houseEnergy.flow.gridOut'),
        value: formatHistoryValue(first.totals.gridOutKwh, 'kWh', locale),
        color: swatchColor(theme, 'chart2'),
      });
    }
    if (first.totals.solarKwh !== null) {
      list.push({
        key: 'solar',
        label: t('houseEnergy.flow.solar'),
        value: formatHistoryValue(first.totals.solarKwh, 'kWh', locale),
        color: swatchColor(theme, 'chart3'),
      });
    }
    if (first.totals.batteryInKwh !== null || first.totals.batteryOutKwh !== null) {
      list.push({
        key: 'battery',
        label: t('houseEnergy.flow.battery'),
        value: formatHistoryValue(first.totals.batteryOutKwh ?? first.totals.batteryInKwh, 'kWh', locale),
        color: swatchColor(theme, 'chart4'),
        ...(first.totals.batteryInKwh !== null && first.totals.batteryOutKwh !== null
          ? {
              meta: `${t('houseEnergy.flow.batteryIn')}: ${formatHistoryValue(first.totals.batteryInKwh, 'kWh', locale)}`,
            }
          : {}),
      });
    }
    if (first.totals.homeKwh !== null) {
      list.push({
        key: 'home',
        label: t('houseEnergy.flow.home'),
        value: formatHistoryValue(first.totals.homeKwh, 'kWh', locale),
        color: theme.colors.brand,
        ...(first.totals.selfSufficiencyPct !== null
          ? { meta: t('houseEnergy.flow.selfSufficiency', { pct: first.totals.selfSufficiencyPct }) }
          : {}),
      });
    }
    return list;
  }, [first, locale, t, theme]);

  const hasAnyData = flowTiles.length > 0 || devices.length > 0;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (hasAnyData) setShown(true);
  }, [hasAnyData]);
  if (hideWhenEmpty && !shown && !hasAnyData) return null;

  return (
    <OneCard label={t('houseEnergy.title')} meta={periodTitle || undefined}>
      <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 12 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={t('houseEnergy.period.label')}
            style={{
              flexDirection: 'row',
              backgroundColor: theme.colors.sf2,
              borderRadius: 10,
              padding: 2,
              gap: 2,
            }}
          >
            {HOUSE_ENERGY_PERIOD_OPTIONS.map((opt) => {
              const active = period === opt;
              return (
                <Pressable
                  key={opt}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t(PERIOD_KEY[opt])}
                  onPress={() => {
                    setPeriod(opt);
                    setSelected(null);
                  }}
                  style={{
                    minHeight: 44,
                    paddingHorizontal: 10,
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
                    {t(PERIOD_KEY[opt])}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {activeDate ? (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('houseEnergy.prevPeriod')}
                onPress={() => {
                  setDate(shiftEnergyDate(period, activeDate, -1));
                  setSelected(null);
                }}
                style={{
                  minWidth: 44,
                  minHeight: 44,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text size={16} color={theme.colors.ink2}>
                  ←
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('houseEnergy.nextPeriod')}
                onPress={() => {
                  setDate(shiftEnergyDate(period, activeDate, 1));
                  setSelected(null);
                }}
                style={{
                  minWidth: 44,
                  minHeight: 44,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.line2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text size={16} color={theme.colors.ink2}>
                  →
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {query.isLoading ? (
          <Text size={13.5} color={theme.colors.mut}>
            {t('houseEnergy.loading')}
          </Text>
        ) : query.isError ? (
          <Text size={13.5} color={theme.colors.bad}>
            {t('houseEnergy.failed')}
          </Text>
        ) : !first || !hasAnyData ? (
          <Text size={13.5} color={theme.colors.mut}>
            {t('houseEnergy.empty')}
          </Text>
        ) : (
          <>
            {flowTiles.length > 0 ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {flowTiles.map((tile) => (
                  <View
                    key={tile.key}
                    style={{
                      // Two to a row, each as wide as the other whatever its figure; the last one alone fills its row.
                      flexGrow: 1,
                      flexBasis: '40%',
                      minWidth: 130,
                      backgroundColor: theme.colors.sf2,
                      borderRadius: 12,
                      paddingVertical: 9,
                      paddingHorizontal: 11,
                      gap: 2,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: tile.color }} />
                      <Text size={12.5} color={theme.colors.mut}>
                        {tile.label}
                      </Text>
                    </View>
                    <Text size={16} mono weight={600} color={theme.colors.ink}>
                      {tile.value}
                    </Text>
                    {tile.meta ? (
                      <Text size={11.5} color={theme.colors.mut}>
                        {tile.meta}
                      </Text>
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}

            {chartModel && !chartModel.empty && columns.length > 0 ? (
              <View style={{ gap: 4 }}>
                {readout && picked !== null ? (
                  <MonoLabel>
                    {`${readout.title} · ${readout.lines.map((l) => `${l.rest} ${l.value}`).join(' · ')}`}
                  </MonoLabel>
                ) : null}
                <ColumnChart
                  columns={columns}
                  swatches={activeSeries.map((s) => s.swatch)}
                  max={chartModel.max}
                  ticks={chartModel.ticks}
                  tickLabel={(v) => formatHistoryTick(v, 'kWh', locale)}
                  words={chartModel.timeTicks}
                  height={150}
                  label={t('houseEnergy.chartLabel', { period: periodTitle || t(PERIOD_KEY[period]) })}
                  readout={readout}
                  selected={picked}
                  onPick={setSelected}
                  onStep={step}
                />
              </View>
            ) : null}

            {devices.length > 0 ? (
              <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 10, gap: 10 }}>
                <MonoLabel>{t('houseEnergy.byDevice')}</MonoLabel>
                {devices.map((dev) => {
                  const pct =
                    dev.sharePct !== null
                      ? dev.sharePct
                      : maxDeviceKwh > 0
                        ? Math.round((dev.energyKwh / maxDeviceKwh) * 100)
                        : 0;
                  return (
                    <View key={dev.capabilityId} style={{ gap: 4 }}>
                      <View
                        style={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          alignItems: 'baseline',
                          gap: 8,
                        }}
                      >
                        <Text
                          size={14}
                          weight={600}
                          color={theme.colors.ink}
                          numberOfLines={1}
                          style={{ flexShrink: 1 }}
                        >
                          {dev.name}
                          {/* A device alone in a room of its own name (Laadpaal in Laadpaal) says it once. */}
                          {dev.roomName && dev.roomName !== dev.name ? (
                            <Text size={12.5} color={theme.colors.mut}>
                              {` · ${dev.roomName}`}
                            </Text>
                          ) : null}
                        </Text>
                        <Text size={13} mono color={theme.colors.ink2}>
                          {formatHistoryValue(dev.energyKwh, 'kWh', locale)}
                        </Text>
                      </View>
                      <Meter pct={pct} color={swatchColor(theme, 'chart1')} flush />
                    </View>
                  );
                })}
                {query.hasNextPage ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('houseEnergy.showMore')}
                    disabled={query.isFetchingNextPage}
                    onPress={() => void query.fetchNextPage()}
                    style={{
                      minHeight: 44,
                      paddingHorizontal: 14,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: theme.colors.line2,
                      alignSelf: 'flex-start',
                      justifyContent: 'center',
                      opacity: query.isFetchingNextPage ? 0.5 : 1,
                    }}
                  >
                    <Text size={13.5} weight={600} color={theme.colors.ink2}>
                      {query.isFetchingNextPage ? t('houseEnergy.loadingMore') : t('houseEnergy.showMore')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </View>
    </OneCard>
  );
}
