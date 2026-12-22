/**
 * A dashboard's outdoor widgets on the web: the weather forecast the Home box shares, garden watering from the water
 * workflow and the alarm's status (docs/design/dashboard-widgets.md, the Outside page of the mockups). What each
 * shows and offers comes from `@whombat/client/home-box-app` (`dashOutdoor.ts`); watering and the alarm are rehearsals
 * and say so. The alarm card only reads: arming and disarming stay in the alarm's own card.
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashAlarmRow,
  type DashboardSection,
  type DashGardenZone,
  type DashOutdoorPlace,
  type DashSky,
  dashOutdoorWords,
  dashWeatherView,
} from '@whombat/client/home-box-app';
import { useDashAlarm, useDashGarden } from '@whombat/client/home-box-app/react';
import {
  ChevronRight,
  Cloud,
  CloudRain,
  CloudSnow,
  CloudSun,
  DoorOpen,
  Droplets,
  Fence,
  Info,
  LockKeyhole,
  type LucideIcon,
  ShieldCheck,
  Sprout,
  Sun,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import { useHomeMinor } from '../homeBox/householdParts';
import { useHomeBase } from '../homeBoxApp/context';
import { HomeWeatherOn } from '../homeBoxApp/HomeConnectRows';
import type { DashCtx } from './dashboardSections';
import s from './OutdoorWidgets.module.css';

type OutdoorKind = 'weather' | 'garden' | 'alarm';

/** The weather, garden and alarm widgets; any other kind draws nothing here. */
export function OutdoorWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'weather':
      return <WeatherCard widget={widget} ctx={ctx} />;
    case 'garden':
      return <GardenCard widget={widget} ctx={ctx} />;
    case 'alarm':
      return <AlarmCard widget={widget} ctx={ctx} />;
    default:
      return null;
  }
}

/* The card ------------------------------------------------------------------------------------------------------- */

function Card({
  kind,
  icon,
  title,
  side,
  children,
}: {
  kind: OutdoorKind;
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={s.card} data-dash-widget={kind} aria-label={title}>
      <div className={s.head}>
        <Icon icon={icon} size={21} />
        <h2>{title}</h2>
        {side ? <div className={s.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Foot({ icon, warn = false, children }: { icon: LucideIcon; warn?: boolean; children: ReactNode }) {
  return (
    <div className={s.bottom}>
      <div className={cx(s.foot, warn && s.footWarn)}>
        <Icon icon={icon} size={16} />
        <span>{children}</span>
      </div>
    </div>
  );
}

function titleOf(widget: DashboardSection, fallback: string): string {
  return widget.title?.trim() || fallback;
}

/** The home's clock, read again each minute so hours that are over leave the forecast. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/* Weather -------------------------------------------------------------------------------------------------------- */

const SKY_ICON: Record<DashSky, LucideIcon> = {
  clear: Sun,
  partly_cloudy: CloudSun,
  cloudy: Cloud,
  rain: CloudRain,
  snow: CloudSnow,
};

function WeatherCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const o = ctx.o;
  const w = useMemo(() => dashOutdoorWords(o.locale).weather, [o.locale]);
  const now = useMinute();
  const minor = useHomeMinor();
  const view = useMemo(
    () => dashWeatherView(ctx.view.forecast, now, o, minor),
    [ctx.view.forecast, now, o, minor],
  );
  const title = titleOf(widget, w.title);
  if (view.state !== 'shown')
    return (
      <Card kind="weather" icon={CloudSun} title={title} side={view.source}>
        <p className={s.quiet} data-dash-weather={view.state}>
          {view.text}
        </p>
        {view.state === 'none' ? <HomeWeatherOn /> : null}
      </Card>
    );
  return (
    <Card kind="weather" icon={CloudSun} title={title} side={view.source}>
      <div className={s.now}>
        <Icon icon={SKY_ICON[view.sky]} size={48} />
        <div>
          <div className={s.big}>{view.temperature}</div>
          <small className={s.small}>{view.line}</small>
        </div>
      </div>
      <ol className={s.hours}>
        {view.hours.map((h) => (
          <li key={h.key} className={s.hour} aria-label={h.spoken}>
            <small className={s.small} aria-hidden="true">
              {h.label}
            </small>
            <Icon icon={SKY_ICON[h.sky]} size={21} />
            <span aria-hidden="true">{h.temperature}</span>
            <small className={cx(s.small, s.rain)} aria-hidden="true">
              {h.rain}
            </small>
          </li>
        ))}
      </ol>
      <Foot icon={view.stale ? TriangleAlert : Droplets} warn={view.stale}>
        {view.foot}
      </Foot>
    </Card>
  );
}

/* Garden watering ------------------------------------------------------------------------------------------------ */

function GardenCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeAlarmPlace();
  const w = dashOutdoorWords(ctx.o.locale).garden;
  const title = titleOf(widget, w.title);
  if (!place)
    return (
      <Card kind="garden" icon={Sprout} title={title}>
        <p className={s.quiet}>{w.older}</p>
      </Card>
    );
  return <GardenLive place={place} title={title} ctx={ctx} />;
}

function GardenLive({ place, title, ctx }: { place: DashOutdoorPlace; title: string; ctx: DashCtx }) {
  const o: HomeViewOptions = ctx.o;
  const words = dashOutdoorWords(o.locale);
  const w = words.garden;
  const base = useHomeBase();
  const g = useDashGarden(place, o);
  const v = g.view;
  const open = (
    <Link
      to={`${base}/workflows` as never}
      search={{ kind: 'water' } as never}
      className={s.link}
      aria-label={w.openSpoken}
    >
      {w.open}
    </Link>
  );
  if (!('zones' in v))
    return (
      <Card kind="garden" icon={Sprout} title={title}>
        <p className={s.quiet} data-dash-garden={v.state}>
          {v.text}
        </p>
      </Card>
    );
  const can = g.live && ctx.canSwitch !== false && !g.sending;
  const button = (z: DashGardenZone) => {
    if (z.watering && v.stop)
      return (
        <button
          type="button"
          className={s.btn}
          disabled={!can || g.noGrant.has(v.stop.key)}
          aria-label={w.stopSpoken}
          onClick={g.stopAll}
        >
          {w.stop}
        </button>
      );
    if (!z.run) return null;
    return (
      <button
        type="button"
        className={s.btn}
        disabled={!can || g.noGrant.has(z.run.view.key)}
        aria-label={z.run.spoken}
        onClick={() => g.simulate(z)}
      >
        {w.simulate}
      </button>
    );
  };
  return (
    <Card kind="garden" icon={Sprout} title={title} side={open}>
      <div className={s.big} data-dash-garden={v.state}>
        {v.headline}
      </div>
      {v.line ? <small className={s.small}>{v.line}</small> : null}
      {v.zones.length ? (
        <div className={s.rows}>
          {v.zones.map((z) => (
            <div key={z.key} className={s.item} data-dash-garden-zone={z.key}>
              <Icon icon={Sprout} size={21} />
              <span className={s.grow}>
                <b>{z.label}</b>
                {z.detail ? <small className={s.small}>{z.detail}</small> : null}
              </span>
              {button(z)}
            </div>
          ))}
        </div>
      ) : v.state === 'shown' ? (
        <p className={cx(s.quiet, s.rows)}>{w.noZones}</p>
      ) : null}
      {!place.connected ? (
        <p className={s.notice} role="status">
          {w.offline}
        </p>
      ) : null}
      {g.notice ? (
        <p className={s.notice} role={g.notice.alert ? 'alert' : 'status'}>
          <span>{g.notice.text}</span>
          <button type="button" className={s.link} onClick={g.dismiss}>
            {w.hide}
          </button>
        </p>
      ) : null}
      <Foot icon={Info}>{v.foot}</Foot>
    </Card>
  );
}

/* Alarm ---------------------------------------------------------------------------------------------------------- */

const ROW_ICON: Record<DashAlarmRow['icon'], LucideIcon> = {
  zone: DoorOpen,
  lock: LockKeyhole,
  gate: Fence,
};

function AlarmCard({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const place = useHomeAlarmPlace();
  const w = dashOutdoorWords(ctx.o.locale).alarm;
  const title = titleOf(widget, w.title);
  if (!place)
    return (
      <Card kind="alarm" icon={ShieldCheck} title={title}>
        <p className={s.quiet}>{w.older}</p>
      </Card>
    );
  return <AlarmLive place={place} title={title} ctx={ctx} />;
}

function AlarmLive({ place, title, ctx }: { place: DashOutdoorPlace; title: string; ctx: DashCtx }) {
  const o = ctx.o;
  const words = dashOutdoorWords(o.locale);
  const w = words.alarm;
  const base = useHomeBase();
  const a = useDashAlarm(place, o);
  const v = a.view;
  const open = (
    <Link to={base as never} className={s.link} aria-label={w.openSpoken} data-dash-alarm-open="">
      {w.open}
    </Link>
  );
  if (v.state !== 'shown')
    return (
      <Card kind="alarm" icon={ShieldCheck} title={title}>
        <p className={s.quiet} data-dash-alarm={v.state}>
          {v.text}
        </p>
        {v.state === 'failed' ? (
          <div className={s.bottom}>
            <button type="button" className={s.btn} onClick={a.readAgain}>
              {w.readAgain}
            </button>
          </div>
        ) : null}
      </Card>
    );
  return (
    <Card kind="alarm" icon={ShieldCheck} title={title} side={open}>
      {v.partitions.length > 1 ? (
        <fieldset className={s.segments} aria-label={w.partition}>
          {v.partitions.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={p.id === v.partition}
              onClick={() => a.choose(p.id)}
            >
              {p.name}
            </button>
          ))}
        </fieldset>
      ) : null}
      <div className={s.big} data-dash-alarm={v.phase}>
        {v.headline}
      </div>
      <small className={s.small}>{v.line}</small>
      {v.rows.length ? (
        <div className={s.rows}>
          {v.rows.map((r) => (
            <Link key={r.key} to={base as never} className={s.item} data-dash-alarm-row={r.key}>
              <Icon icon={ROW_ICON[r.icon]} size={21} className={r.tone === 'bad' ? s.bad : s.warn} />
              <span className={s.grow}>
                <b>{r.name}</b>
              </span>
              <span className={r.tone === 'bad' ? s.bad : undefined}>{r.problem}</span>
              <Icon icon={ChevronRight} size={16} />
            </Link>
          ))}
        </div>
      ) : null}
      {v.fault ? (
        <p className={s.notice} role="status">
          <Icon icon={TriangleAlert} size={16} />
          {v.fault}
        </p>
      ) : null}
      {!v.fresh || !place.connected ? (
        <p className={s.notice} role="status">
          {place.connected ? v.checked : `${words.offline} ${v.checked}`}
        </p>
      ) : null}
      <Foot icon={Info}>{v.foot}</Foot>
    </Card>
  );
}
