/**
 * The energy and charger sections: now's four tiles with today's lines, today's use per hour with the sun's part,
 * the battery and what the plugs measure; and the charger's state, power, last charge and its Charging switch.
 */
import { useQuery } from '@tanstack/react-query';
import { homeDay } from '@whombat/client/home-box';
import { homeBoxQueryKey, useHomeDevice, useHomeEnergy } from '@whombat/client/home-box/react';
import { dashChargerView, dashEnergyHours, dashEnergyView } from '@whombat/client/home-box-app';
import { BatteryMedium, House, type LucideIcon, Plug, Sun, Zap } from 'lucide-react';
import { useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type DashCtx, useDashSparks } from './dashboardSections';
import { Aic, accentClass, DashSwitch, SectionLabel, Spark } from './dashParts';
import s from './HomeDashboards.module.css';

const TILE_ICONS: Record<'sun' | 'grid' | 'battery' | 'house', LucideIcon> = {
  sun: Sun,
  grid: Zap,
  battery: BatteryMedium,
  house: House,
};

export function EnergySection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const w = ctx.w.energy;
  const energy = useHomeEnergy(ctx.api);
  const e = energy.data;
  const view = useMemo(() => (e ? dashEnergyView(e, o) : null), [e, o]);
  const charted = useMemo(() => view?.charted ?? [], [view]);
  const sparks = useDashSparks(ctx.api, charted, o);
  const day = homeDay(o);
  const dayRead = useQuery({
    queryKey: homeBoxQueryKey('history', { values: charted, day }),
    queryFn: () => ctx.api.call('history', { values: charted, day }),
    enabled: charted.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  if (!e || !view) return null;
  if (view.none) return <p className={s.quiet}>{w.none}</p>;
  const hours = dashEnergyHours(e, dayRead.data, o);
  return (
    <>
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      <div className={s.flow}>
        {view.tiles.map((t) => {
          const line = t.spark ? sparks.get(t.spark) : undefined;
          return (
            <div key={t.key} className={cx(s.ftile, accentClass(t.accent))}>
              <div className={s.fh}>
                <Icon icon={TILE_ICONS[t.key]} size={16} />
                <span className={s.label}>{t.label}</span>
              </div>
              <div className={s.v}>
                {t.figure.figure}
                {t.figure.unit ? <small>{t.figure.unit}</small> : null}
              </div>
              <div className={s.fs}>{t.sub}</div>
              <div className={s.sp}>{line ? <Spark spark={line} color="var(--acc)" /> : null}</div>
            </div>
          );
        })}
      </div>
      {hours ? (
        <>
          <SectionLabel>{w.day}</SectionLabel>
          <div className={cx(s.card, s.daychart)}>
            <div className={s.legend}>
              <span>
                <i style={{ background: 'var(--line2)' }} />
                {w.use}
              </span>
              <span>
                <i style={{ background: 'var(--chart2)' }} />
                {w.sunPart}
              </span>
              <span>
                <i className={s.later} />
                {w.later}
              </span>
            </div>
            <div className={s.bars} aria-hidden="true">
              {hours.map((h, hour) =>
                h.later ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the hours of the day are the keys
                  <i key={hour} className={s.later} style={{ height: '100%' }} />
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the hours of the day are the keys
                  <i key={hour} style={{ height: `${h.height * 100}%` }}>
                    <b style={{ height: `${h.sun * 100}%` }} />
                  </i>
                ),
              )}
            </div>
            <div className={s.axis}>
              <span>00</span>
              <span>06</span>
              <span>12</span>
              <span>18</span>
            </div>
          </div>
        </>
      ) : null}
      <div className={s.two}>
        {view.battery ? (
          <div className={s.card}>
            <div className={s.ch}>
              <Aic icon={BatteryMedium} size="sm" accent="chart3" />
              <div>
                <h3>{w.battery}</h3>
                <small>{view.battery.sub}</small>
              </div>
            </div>
            <div className={s.pad}>
              <div className={s.batt}>
                <i style={{ width: `${view.battery.percent}%` }} />
              </div>
            </div>
          </div>
        ) : null}
        {view.measured.length > 0 ? (
          <div className={s.card}>
            <div className={s.ch}>
              <Aic icon={Plug} size="sm" off />
              <div>
                <h3>{w.measured}</h3>
              </div>
            </div>
            {view.measured.map((p) => (
              <div key={p.device} className={s.lr}>
                <Aic icon={Plug} size="sm" off />
                <span className={s.tx}>
                  <b>{p.name}</b>
                  {p.room ? <small>{p.room}</small> : null}
                </span>
                <span className={s.val}>{p.watts}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

export function ChargerSection({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const { o } = ctx;
  const w = ctx.w.charger;
  const energy = useHomeEnergy(ctx.api);
  const charger = energy.data?.charger ?? null;
  const device = useHomeDevice(ctx.api, charger?.device ?? null, charger !== null);
  if (!energy.data) return null;
  if (!charger) return <p className={s.quiet}>{w.none}</p>;
  const c = dashChargerView(charger, device.data?.values ?? [], o);
  const charging = c.charging;
  return (
    <>
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      <div className={cx(s.card, s.charger)}>
        <span className={s.label}>
          <Icon icon={Plug} size={14} />
          {c.state}
        </span>
        <div className={s.chBig}>
          {c.now.figure}
          <small>{c.now.unit}</small>
        </div>
        <div className={s.cbar}>
          <i style={{ width: `${c.bar * 100}%` }} />
        </div>
        <div className={s.stats}>
          {c.last ? (
            <div>
              <b>{c.last.kwh}</b>
              <small>{c.last.line}</small>
            </div>
          ) : null}
          {c.current ? (
            <div>
              <b>{c.current}</b>
              <small>{w.current}</small>
            </div>
          ) : null}
        </div>
      </div>
      {charging ? (
        <>
          <SectionLabel>{w.controls}</SectionLabel>
          <div className={s.card}>
            <div className={cx(s.lr, s.lrFirst)}>
              <span className={s.tx}>
                <b>{w.charging}</b>
              </span>
              <DashSwitch
                on={charging.on}
                label={w.charging}
                disabled={!c.carIn}
                onChange={(next) =>
                  ctx.act(`charger:${charging.target.value}`, {
                    kind: 'control',
                    target: charging.target,
                    value: next,
                  })
                }
              />
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
