import { homeBoxWords, homeDay } from '@whombat/client/home-box';
import { useHomeDevice, useHomeEnergy, useHomeHistory } from '@whombat/client/home-box/react';
import { dashChargerView, dashEnergyView, homeChargerSpoken } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { type HomeChartLine, homeChartPlan } from '../../../data/homeSection';
import { useMobileT } from '../../../i18n';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Car, Plug, Sun } from '../../../ui/icons';
import { HomeDayChart, HomeLegend, homeDayOf } from '../HomeChart';
import { HomeCard, HomeCardHead, HomeHeading } from '../parts';
import { ChargerCard } from './ChargerCard';
import { useChargerPlace } from './chargerParts';
import { DashQuiet, DashSlider, DashSwitch, DashTiles, DevRow } from './parts';
import type { DashCtx } from './sections';

/* Energy and the charger --------------------------------------------------------------------------------------- */

/** A card with a title, a quiet line and what it shows (a chart): Home's Energy tab's chart cards. */
function ChartCard({ title, sub, children }: { title: string; sub?: string | null; children: ReactNode }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 10 }}>
        <View style={{ gap: 2 }}>
          <Text size={16.5} weight={700} accessibilityRole="header">
            {title}
          </Text>
          {sub ? (
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {sub}
            </Text>
          ) : null}
        </View>
        {children}
      </View>
    </HomeCard>
  );
}

/** Energy as Home's Energy tab has it: the tiles of now, today's chart of using and sun, the battery today, the plugs. */
export function EnergySection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const { t } = useMobileT();
  const w = ctx.w.energy;
  const hw = homeBoxWords(o.locale);
  const energy = useHomeEnergy(ctx.api);
  const e = energy.data;
  const day = homeDay(o);
  const flowIds = e ? [e.chart.using, e.chart.sun].filter((v): v is string => v !== null) : [];
  const flows = useHomeHistory(ctx.api, flowIds.length ? { values: flowIds, day } : null);
  const battery = useHomeHistory(ctx.api, e?.chart.battery ? { values: [e.chart.battery], day } : null);
  if (!e) return null;
  const view = dashEnergyView(e, o);
  if (view.none)
    return (
      <View style={{ gap: 10 }}>
        {title ? <HomeHeading title={title} /> : null}
        <DashQuiet text={w.none} />
      </View>
    );
  // Sun's wash under Using's line, as the Energy tab draws them.
  const flowLines: HomeChartLine[] = (flows.data?.series ?? [])
    .map(
      (s): HomeChartLine =>
        s.value === e.chart.sun
          ? { key: 'sun', name: hw.energy.legendSun, values: [...s.home], swatch: 'chart2', area: true }
          : { key: 'using', name: hw.energy.legendUsing, values: [...s.home], swatch: 'chart1' },
    )
    .sort((a, b) => (a.key === 'sun' ? -1 : b.key === 'sun' ? 1 : 0));
  const batterySeries = battery.data?.series[0];
  return (
    <View style={{ gap: 10 }}>
      {title ? <HomeHeading title={title} /> : null}
      <DashTiles tiles={view.tiles} icons={{ sun: Sun }} />
      {view.chart.using || view.chart.sun ? (
        <ChartCard title={hw.energy.chartTitle}>
          <HomeLegend
            items={[
              { key: 'using', label: hw.energy.legendUsing, swatch: 'chart1' },
              { key: 'sun', label: hw.energy.legendSun, swatch: 'chart2' },
            ]}
          />
          {flows.data && flowLines.length ? (
            <HomeDayChart
              plan={homeChartPlan(flowLines, flows.data.series[0]?.unit ?? 'W', o.locale)}
              {...homeDayOf(flows.data)}
              nowWord={hw.device.now}
              bothWord={t('home.chartBoth')}
              label={hw.energy.chartTitle}
            />
          ) : (
            <View style={{ height: 200 }} />
          )}
        </ChartCard>
      ) : null}
      {view.chart.battery ? (
        <ChartCard title={hw.energy.batteryDay} sub={view.batteryLowest}>
          {battery.data && batterySeries ? (
            <HomeDayChart
              plan={homeChartPlan(
                [
                  {
                    key: 'battery',
                    name: hw.energy.battery,
                    values: [...batterySeries.home],
                    swatch: 'chart3',
                    area: true,
                  },
                ],
                batterySeries.unit,
                o.locale,
              )}
              {...homeDayOf(battery.data)}
              nowWord={hw.device.now}
              bothWord={t('home.chartBoth')}
              label={hw.energy.batteryDay}
              height={160}
            />
          ) : (
            <View style={{ height: 160 }} />
          )}
        </ChartCard>
      ) : null}
      {view.measured.length > 0 ? (
        <HomeCard>
          <HomeCardHead icon={Plug} title={w.measured} sub={view.measuredSub} />
          {view.measured.map((p, i) => (
            <DevRow key={p.device} first={i === 0} name={p.name} line={p.room} value={p.watts} off={p.off} />
          ))}
        </HomeCard>
      ) : null}
    </View>
  );
}

/** The charger's own card where the Home box tells about it, and else its tiles and controls. */
export function ChargerSection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const place = useChargerPlace(ctx.o, ctx.canSetMode === true);
  if (!homeChargerSpoken(place.version)) return <ChargerTiles title={title} ctx={ctx} />;
  return (
    <View style={{ gap: 10 }}>
      {title ? <HomeHeading title={title} /> : null}
      <ChargerCard place={place} back={ctx.view.dashboard.name} />
    </View>
  );
}

/** A Home box that doesn't tell about the charger as a whole yet: its tiles, then Charging and its current. */
function ChargerTiles({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const w = ctx.w.charger;
  const energy = useHomeEnergy(ctx.api);
  const charger = energy.data?.charger ?? null;
  const device = useHomeDevice(ctx.api, charger?.device ?? null, charger !== null);
  if (!energy.data) return null;
  if (!charger)
    return (
      <View style={{ gap: 10 }}>
        {title ? <HomeHeading title={title} /> : null}
        <DashQuiet text={w.none} />
      </View>
    );
  const c = dashChargerView(charger, device.data?.values ?? [], ctx.o);
  const { charging, current } = c;
  const room = device.data?.device.roomName ?? null;
  return (
    <View style={{ gap: 10 }}>
      {title ? <HomeHeading title={title} /> : null}
      <DashTiles tiles={c.tiles} />
      {charging || current ? (
        <HomeCard>
          <HomeCardHead icon={Car} title={w.title} sub={[c.state, room].filter(Boolean).join(' · ')} />
          {charging ? (
            <DevRow
              first
              name={w.charging}
              line={c.carIn ? null : w.chargingSub}
              ctl={
                <DashSwitch
                  on={charging.on}
                  label={w.charging}
                  disabled={ctx.still || !c.carIn}
                  onChange={(next) =>
                    ctx.act(`charger:${charging.target.value}`, {
                      kind: 'control',
                      target: charging.target,
                      value: next,
                    })
                  }
                />
              }
            />
          ) : null}
          {current ? (
            <DevRow
              first={!charging}
              name={w.current}
              value={current.text}
              below={
                <DashSlider
                  value={current.value}
                  min={current.min}
                  max={current.max}
                  step={current.step}
                  lit={false}
                  label={w.current}
                  valueText={(v) => `${v} A`}
                  disabled={ctx.still}
                  onSet={(v) =>
                    ctx.act(`charger:${current.target.value}`, {
                      kind: 'control',
                      target: current.target,
                      value: v,
                    })
                  }
                />
              }
            />
          ) : null}
        </HomeCard>
      ) : null}
    </View>
  );
}
