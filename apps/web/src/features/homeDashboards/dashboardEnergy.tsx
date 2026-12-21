/**
 * The energy and charger sections, as Home's Energy tab draws them (HOM-287): the tiles of now (sun, battery, grid,
 * using), today's chart of using and sun, the battery today and what the plugs measure; and the charger's tiles with
 * its Charging switch and its current.
 */
import { homeBoxWords, homeChartScale, homeDay, homeList } from '@whombat/client/home-box';
import { useHomeDevice, useHomeEnergy, useHomeHistory } from '@whombat/client/home-box/react';
import {
  type DashTileView,
  dashChargerView,
  dashEnergyLines,
  dashEnergyView,
  homeChargerSpoken,
} from '@whombat/client/home-box-app';
import { Car, Plug, Sun } from 'lucide-react';
import type { CSSProperties } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type ChartLine, DayChart, Legend } from '../homeBox/homeParts';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { ChargerCard } from '../homeCharger/ChargerCard';
import { useChargerPlace } from '../homeCharger/chargerParts';
import type { DashCtx } from './dashboardSections';
import { CardHead, DashSlider, DashSwitch, Heading } from './dashParts';
import s from './HomeDashboards.module.css';

/** A band of Home's tiles; the sun's has its small icon. */
function TileBand({ tiles }: { tiles: readonly DashTileView[] }) {
  return (
    <div className={s.tiles} style={{ '--n': String(tiles.length) } as CSSProperties}>
      {tiles.map((t) => (
        <div key={t.key} className={s.tile} data-dash-tile={t.key}>
          <span className={s.label}>
            {t.key === 'sun' ? <Icon icon={Sun} size={13} /> : null}
            {t.label}
          </span>
          <div className={s.v}>
            {t.figure}
            {t.unit ? <small>{t.unit}</small> : null}
          </div>
          {t.sub ? <span className={s.ts}>{t.sub}</span> : null}
        </div>
      ))}
    </div>
  );
}

export function EnergySection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const w = ctx.w.energy;
  const hw = homeBoxWords(o.locale).energy;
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
      <>
        {title ? <Heading>{title}</Heading> : null}
        <p className={s.quiet}>{w.none}</p>
      </>
    );
  const lines: ChartLine[] = dashEnergyLines(e, flows.data).map((l) => ({
    key: l.key,
    name: l.which === 'sun' ? hw.legendSun : hw.legendUsing,
    color: l.which === 'sun' ? 'var(--chart2)' : 'var(--chart1)',
    values: l.values,
    ...(l.which === 'sun' ? { area: true } : {}),
  }));
  return (
    <>
      {title ? <Heading>{title}</Heading> : null}
      <TileBand tiles={view.tiles} />
      {view.chart.using || view.chart.sun ? (
        <section className={s.card}>
          <div className={s.ch}>
            <div className={s.chText}>
              <h3>{hw.chartTitle}</h3>
            </div>
            <Legend
              items={[
                { name: hw.legendUsing, color: 'var(--chart1)' },
                { name: hw.legendSun, color: 'var(--chart2)' },
              ]}
            />
          </div>
          {flows.data && lines.length ? (
            <DayChart
              history={flows.data}
              lines={lines}
              unit="kW"
              label={`${hw.chartTitle}: ${homeList(
                lines.map((l) => l.name),
                o.locale,
              )}`}
              scale={homeChartScale(
                lines.flatMap((l) => l.values),
                0,
              )}
              o={o}
            />
          ) : null}
        </section>
      ) : null}
      {view.chart.battery || view.measured.length > 0 ? (
        <div className={cx(view.chart.battery && view.measured.length > 0 && s.two)}>
          {view.chart.battery ? (
            <section className={s.card}>
              <div className={s.ch}>
                <div className={s.chText}>
                  <h3>{hw.batteryDay}</h3>
                  {view.batteryLowest ? <small>{view.batteryLowest}</small> : null}
                </div>
              </div>
              {battery.data ? (
                <DayChart
                  history={battery.data}
                  lines={[
                    {
                      key: 'battery',
                      name: hw.battery,
                      color: 'var(--chart3)',
                      values: battery.data.series[0]?.home ?? [],
                      area: true,
                    },
                  ]}
                  unit="%"
                  label={hw.batteryDay}
                  height={160}
                  scale={{ min: 0, max: 100, ticks: [0, 50, 100] }}
                  o={o}
                />
              ) : null}
            </section>
          ) : null}
          {view.measured.length > 0 ? (
            <section className={s.card}>
              <CardHead icon={Plug} title={w.measured} sub={view.measuredSub} />
              {view.measured.map((p) => (
                <div key={p.device} className={s.lr}>
                  <span className={s.tx}>
                    <b>{p.name}</b>
                    {p.room ? <small>{p.room}</small> : null}
                  </span>
                  <span className={cx(s.val, p.off && s.off)}>{p.watts}</span>
                </div>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** The charger's own card where the Home box tells about it, and else its tiles and controls. */
export function ChargerSection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const here = useHomeBoxHere();
  const place = useChargerPlace(here, ctx.o, ctx.canSetMode === true);
  if (!homeChargerSpoken(here?.version ?? null)) return <ChargerTiles title={title} ctx={ctx} />;
  return (
    <>
      {title ? <Heading>{title}</Heading> : null}
      <ChargerCard place={place} />
    </>
  );
}

/** A Home box that doesn't tell about the charger as a whole yet: its tiles, its switch and its current. */
function ChargerTiles({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const w = ctx.w.charger;
  const energy = useHomeEnergy(ctx.api);
  const charger = energy.data?.charger ?? null;
  const device = useHomeDevice(ctx.api, charger?.device ?? null, charger !== null);
  if (!energy.data) return null;
  if (!charger)
    return (
      <>
        {title ? <Heading>{title}</Heading> : null}
        <p className={s.quiet}>{w.none}</p>
      </>
    );
  const c = dashChargerView(charger, device.data?.values ?? [], o);
  const { charging, current } = c;
  const room = device.data?.device.roomName ?? null;
  return (
    <>
      {title ? <Heading>{title}</Heading> : null}
      <TileBand tiles={c.tiles} />
      {charging || current ? (
        <section className={s.card}>
          <CardHead icon={Car} title={w.title} sub={[c.state, room].filter(Boolean).join(' · ')} />
          {charging ? (
            <div className={cx(s.lr, s.dev)}>
              <span className={s.tx}>
                <b>{w.charging}</b>
                {c.carIn ? null : <small>{w.chargingSub}</small>}
              </span>
              <DashSwitch
                on={charging.on}
                label={w.charging}
                disabled={ctx.canSwitch === false || !c.carIn}
                onChange={(next) =>
                  ctx.act(`charger:${charging.target.value}`, {
                    kind: 'control',
                    target: charging.target,
                    value: next,
                  })
                }
              />
            </div>
          ) : null}
          {current ? (
            <div className={cx(s.lr, s.dev)}>
              <span className={s.tx}>
                <b>{w.current}</b>
              </span>
              <span className={s.val}>{current.text}</span>
              <DashSlider
                value={current.value}
                disabled={ctx.canSwitch === false}
                min={current.min}
                max={current.max}
                step={current.step}
                lit={false}
                label={w.current}
                valueText={(v) => `${v} A`}
                onSet={(v) =>
                  ctx.act(`charger:${current.target.value}`, {
                    kind: 'control',
                    target: current.target,
                    value: v,
                  })
                }
              />
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
