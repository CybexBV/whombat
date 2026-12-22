/**
 * Home → Energy on the phone (Whombat Home's design reference, energy at phone width): Sun, Battery, Grid and Using
 * now as four tiles, today's chart of Using and Sun, the battery's day, the Victron GX's values, the car charger, what
 * the Shellys measure, and the quiet line of how gently Home reads. While the Home box switches (1.2), the Victron's
 * and the car charger's writable values carry their controls (`controls.tsx`). From 2.8 the Day, Week, Month and Year
 * of any meter stand where today's chart was (`EnergyPeriod.tsx`), and a home without a meter gets its calm card. From
 * 2.37 the owner at home reviews the equipment whose writes wait for a pin here (`EquipmentReview.tsx`).
 */
import {
  type HomeBoxApi,
  type HomeControlContext,
  type HomeTarget,
  type HomeViewOptions,
  homeBoxWords,
  homeChargerControls,
  homeDay,
  homeEnergyView,
} from '@whombat/client/home-box';
import { useHomeDevice, useHomeEnergy, useHomeHistory } from '@whombat/client/home-box/react';
import { useState } from 'react';
import { View } from 'react-native';
import { type HomeChartLine, homeChartPlan, homeFill } from '../../data/homeSection';
import { HomeWeatherRow } from '../../homeBoxApp/HomeConnectRows';
import { useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BatteryMedium, Car, Info, Plug, Sun } from '../../ui/icons';
import { type HomeControls, HomeValueControlRow } from './controls';
import { ChargerMore } from './dashboards/ChargerMore';
import { EnergyNowCard } from './EnergyNowCard';
import { EnergyEmptyCard, EnergyPeriodPart, useHomeEnergyEmpty, useHomeEnergyScope } from './EnergyPeriod';
import { EquipmentReviewCard } from './EquipmentReview';
import { HomeDayChart, HomeLegend, homeDayOf } from './HomeChart';
import {
  HomeCard,
  HomeCardHead,
  HomeQuietLine,
  HomeReading,
  HomeRow,
  HomeSmallButton,
  HomeTiles,
} from './parts';

/** The Victron GX's values shown before All. */
const VICTRON_FIRST = 5;

export function EnergyTab({
  api,
  open,
  ctx,
  controls,
  o,
  onDiscover,
}: {
  api: HomeBoxApi | null;
  open: (to: HomeTarget) => void;
  ctx: HomeControlContext;
  controls: HomeControls;
  o: HomeViewOptions;
  /** Opens Find devices, for the card of a home without a meter. */
  onDiscover?: () => void;
}) {
  const w = homeBoxWords(o.locale);
  const { t } = useMobileT();
  const theme = useTheme();
  const energy = useHomeEnergy(api);
  const e = energy.data;
  // The rooms the Victron GX and the car charger hang in, from their own pages.
  const victron = useHomeDevice(api, e?.victron?.device ?? null);
  const charger = useHomeDevice(api, e?.charger?.device ?? null);
  const day = homeDay(o);
  const periods = useHomeEnergyScope();
  const empty = useHomeEnergyEmpty(periods?.app ?? null, o);
  const flowIds = e && !periods ? [e.chart.using, e.chart.sun].filter((v): v is string => v !== null) : [];
  const flows = useHomeHistory(api, flowIds.length ? { values: flowIds, day } : null);
  const battery = useHomeHistory(api, e?.chart.battery ? { values: [e.chart.battery], day } : null);
  const [allVictron, setAllVictron] = useState(false);

  if (!e) return <HomeReading failed={energy.isError} onRetry={() => void energy.refetch()} />;
  if (periods && empty)
    return (
      <>
        <EnergyEmptyCard scope={periods.scope} o={o} onDiscover={onDiscover} />
        <EquipmentReviewCard o={o} />
      </>
    );
  const view = homeEnergyView(
    e,
    { victron: victron.data?.device.roomName ?? null, charger: charger.data?.device.roomName ?? null },
    o,
    ctx,
  );
  const chargerControls = charger.data ? homeChargerControls(charger.data, ctx, o) : [];

  // Sun's wash under Using's line, as drawn.
  const flowLines: HomeChartLine[] = (flows.data?.series ?? [])
    .map(
      (s): HomeChartLine =>
        s.value === e.chart.sun
          ? { key: 'sun', name: w.energy.legendSun, values: [...s.home], swatch: 'chart2', area: true }
          : { key: 'using', name: w.energy.legendUsing, values: [...s.home], swatch: 'chart1' },
    )
    .sort((a, b) => (a.key === 'sun' ? -1 : b.key === 'sun' ? 1 : 0));
  const batterySeries = battery.data?.series[0];
  const victronRows = view.victron
    ? allVictron
      ? view.victron.rows
      : view.victron.rows.slice(0, VICTRON_FIRST)
    : [];

  return (
    <>
      {!periods || e.victron ? <HomeTiles tiles={view.tiles} icons={{ sun: Sun }} /> : null}
      <EnergyNowCard o={o} back={w.section.backToHome} open={open} />
      <HomeWeatherRow />
      {periods ? <EnergyPeriodPart app={periods.app} admin={periods.admin && !periods.prices} o={o} /> : null}
      {flowIds.length ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Text size={16.5} weight={700} accessibilityRole="header">
                {w.energy.chartTitle}
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {view.chartNote}
              </Text>
            </View>
            <HomeLegend
              items={[
                { key: 'using', label: w.energy.legendUsing, swatch: 'chart1' },
                { key: 'sun', label: w.energy.legendSun, swatch: 'chart2' },
              ]}
            />
            {flows.data && flowLines.length ? (
              <HomeDayChart
                plan={homeChartPlan(flowLines, flows.data.series[0]?.unit ?? 'W', o.locale)}
                {...homeDayOf(flows.data)}
                nowWord={w.device.now}
                bothWord={t('home.chartBoth')}
                label={w.energy.chartTitle}
              />
            ) : (
              <View style={{ height: 200 }} />
            )}
          </View>
        </HomeCard>
      ) : null}
      {e.chart.battery ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Text size={16.5} weight={700} accessibilityRole="header">
                {w.energy.batteryDay}
              </Text>
              {view.batteryLowest ? (
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {view.batteryLowest}
                </Text>
              ) : null}
            </View>
            {battery.data && batterySeries ? (
              <HomeDayChart
                plan={homeChartPlan(
                  [
                    {
                      key: 'battery',
                      name: w.energy.battery,
                      values: [...batterySeries.home],
                      swatch: 'chart3',
                      area: true,
                    },
                  ],
                  batterySeries.unit,
                  o.locale,
                )}
                {...homeDayOf(battery.data)}
                nowWord={w.device.now}
                bothWord={t('home.chartBoth')}
                label={w.energy.batteryDay}
                height={160}
              />
            ) : (
              <View style={{ height: 160 }} />
            )}
          </View>
        </HomeCard>
      ) : null}
      {view.victron ? (
        <HomeCard>
          <HomeCardHead
            icon={BatteryMedium}
            title={w.energy.victronTitle}
            sub={view.victron.sub}
            right={
              view.victron.rows.length > VICTRON_FIRST ? (
                <HomeSmallButton
                  ghost
                  label={
                    allVictron
                      ? w.energy.fewerValues
                      : homeFill(w.energy.allValues, { count: view.victron.rows.length })
                  }
                  onPress={() => setAllVictron((all) => !all)}
                />
              ) : null
            }
          />
          {victronRows.map((row, i) => (
            <HomeRow
              key={row.id}
              first={i === 0}
              plainName
              name={row.name}
              note={row.differs}
              noteWarn
              value={row.value}
              warn={!!row.differs}
            />
          ))}
          {view.victron.controls.map((row, i) => (
            <HomeValueControlRow
              key={row.id}
              first={i === 0 && victronRows.length === 0}
              row={row}
              controls={controls}
            />
          ))}
        </HomeCard>
      ) : null}
      {view.charger && e.charger && chargerControls.length ? (
        <HomeCard>
          <HomeCardHead
            icon={Car}
            title={w.energy.chargerTitle}
            sub={view.charger.sub}
            right={<Chip text={view.charger.chip} />}
          />
          {chargerControls.map((row, i) =>
            row.control.kind === 'switch' ? (
              <HomeValueControlRow
                key={row.id}
                first={i === 0}
                row={row}
                controls={controls}
                under={view.charger?.last ?? null}
                value={view.charger?.line ?? row.value}
                sub={view.charger?.watts ?? null}
                onOpen={() => open({ kind: 'device', device: e.charger?.device ?? '' })}
              />
            ) : (
              <HomeValueControlRow key={row.id} first={i === 0} row={row} controls={controls} />
            ),
          )}
          <ChargerMore o={o} back={w.section.backToHome} />
        </HomeCard>
      ) : view.charger && e.charger ? (
        <HomeCard>
          <HomeCardHead
            icon={Car}
            title={w.energy.chargerTitle}
            sub={view.charger.sub}
            right={<Chip text={view.charger.chip} />}
          />
          <HomeRow
            first
            plainName
            name={view.charger.line}
            note={view.charger.last}
            value={view.charger.watts}
            off={e.charger.watts <= 0}
            onPress={() => open({ kind: 'device', device: e.charger?.device ?? '' })}
          />
          <ChargerMore o={o} back={w.section.backToHome} />
        </HomeCard>
      ) : null}
      {view.shellys.rows.length ? (
        <HomeCard>
          <HomeCardHead icon={Plug} title={w.energy.shellysTitle} sub={view.shellys.sub} />
          {view.shellys.rows.map((row, i) => (
            <HomeRow
              key={row.id}
              first={i === 0}
              plainName
              name={row.name}
              note={row.room}
              value={row.watts}
              off={row.off}
              onPress={() => open({ kind: 'device', device: row.id })}
            />
          ))}
        </HomeCard>
      ) : null}
      <EquipmentReviewCard o={o} />
      <HomeQuietLine icon={Info} text={view.readGently} />
    </>
  );
}

/** A state word in a quiet pill at a card's right (the charger's “Connected”). */
function Chip({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.colors.sf2,
        borderWidth: 1,
        borderColor: theme.colors.line,
      }}
    >
      <Text size={12.5} weight={500} color={theme.colors.ink2}>
        {text}
      </Text>
    </View>
  );
}
