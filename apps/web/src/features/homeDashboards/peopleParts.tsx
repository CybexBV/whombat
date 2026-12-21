/** The pieces of the People card, a person's details and the settings: one portrait, one row and one way home. */
import { toneFor } from '@whombat/avatars';
import { formatHomePercent, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashPeopleRow,
  fillWords,
  firstName,
  homeAlarmClock,
  PEOPLE_BATTERY_LOW,
  type PeopleCardWords,
  peopleStatus,
  peopleTripProgress,
} from '@whombat/client/home-box-app';
import type { DashPeople } from '@whombat/client/home-box-app/react';
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  BriefcaseBusiness,
  CircleHelp,
  Dumbbell,
  ExternalLink,
  GraduationCap,
  Heart,
  House,
  LocateFixed,
  type LucideIcon,
  MapPin,
  Navigation,
  ShoppingBag,
  X,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import s from './DashboardPeople.module.css';
import { PeopleMap } from './DashboardPeopleMap';
import type { DashCtx } from './dashboardSections';

export type PeopleCtx = Pick<DashCtx, 'o' | 'w' | 'app'>;
export type PeopleWords = DashCtx['w']['people'];
export interface PeopleProps {
  ctx: PeopleCtx;
  read: DashPeople;
  box: string;
}
type Point = NonNullable<DashPeople['live']>['locations'][number]['point'];
export type LiveFix = NonNullable<DashPeople['live']>['locations'][number];

export const PlaceIcons = {
  home: House,
  office: BriefcaseBusiness,
  school: GraduationCap,
  gym: Dumbbell,
  shop: ShoppingBag,
  heart: Heart,
  pin: MapPin,
};
const StatusIcons: Record<ReturnType<typeof peopleStatus>['icon'], LucideIcon> = {
  ...PlaceIcons,
  away: Navigation,
  unknown: CircleHelp,
};

export function Portrait({ row, className }: { row: DashPeopleRow; className?: string | undefined }) {
  if (row.photo) return <img alt="" src={row.photo} className={cx(s.pic, className)} />;
  return (
    <span
      className={cx(s.pic, className)}
      style={{ '--tone': toneFor(row.person) } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from(firstName(row.name))[0]?.toLocaleUpperCase()}
    </span>
  );
}

/** From the place they left to the house, with a dot from halfway on. */
export function Way({ row, now }: { row: DashPeopleRow; now: number }) {
  const progress = peopleTripProgress(row, now);
  if (progress === null) return null;
  return (
    <span
      className={s.way}
      data-dash-way=""
      style={{ '--way': `${Math.round(progress * 100)}%` } as CSSProperties}
      aria-hidden="true"
    >
      <Icon icon={row.left ? PlaceIcons[row.left.icon] : Navigation} size={15} />
      <span className={s.rail} />
      <Icon icon={House} size={15} />
    </span>
  );
}

export function StatusIcon({ row, o, size = 15 }: { row: DashPeopleRow; o: HomeViewOptions; size?: number }) {
  return <Icon icon={StatusIcons[peopleStatus(row, o).icon]} size={size} />;
}

export function batteryLow(row: DashPeopleRow): boolean {
  return row.battery !== null && row.battery < PEOPLE_BATTERY_LOW && !row.charging;
}

/** One person who is out: where, since when, and from halfway about when they're home. */
export function OutRow({
  row,
  o,
  w,
  now,
  sensors = true,
}: {
  row: DashPeopleRow;
  o: HomeViewOptions;
  w: PeopleCardWords;
  now: number;
  sensors?: boolean;
}) {
  const status = peopleStatus(row, o);
  const near = status.kind === 'arriving';
  return (
    <>
      <Portrait row={row} />
      <span className={s.who}>
        <b>
          <bdi>{firstName(row.name)}</bdi>
          {row.you ? <small> · {w.you}</small> : null}
        </b>
        <span className={s.status} data-near={near || undefined}>
          {near || status.kind === 'unknown' ? null : <StatusIcon row={row} o={o} />}
          <bdi>{status.text}</bdi>
          {sensors && batteryLow(row) ? (
            <span className={s.low}>
              <Icon icon={BatteryLow} size={16} />
              {formatHomePercent(row.battery ?? 0, o.locale)}
            </span>
          ) : null}
        </span>
      </span>
      {status.when ? (
        <span className={s.when}>
          {near ? (
            <>
              <small>{status.when.before}</small>
              <strong>{status.when.time}</strong>
            </>
          ) : (
            `${status.when.before} ${status.when.time}`
          )}
        </span>
      ) : null}
      <Way row={row} now={now} />
    </>
  );
}

export function Battery({ row, ctx }: { row: DashPeopleRow; ctx: PeopleCtx }) {
  const n = row.battery;
  if (n === null && !row.charging) return null;
  const w = ctx.w.people;
  const label = [n !== null && fillWords(w.battery, { n: String(n) }), row.charging && w.charging]
    .filter(Boolean)
    .join(' · ');
  const icon =
    row.charging || n === null
      ? BatteryCharging
      : n < PEOPLE_BATTERY_LOW
        ? BatteryLow
        : n < 75
          ? BatteryMedium
          : BatteryFull;
  return (
    <span
      className={s.battery}
      role="img"
      aria-label={label}
      title={label}
      data-low={batteryLow(row) || undefined}
    >
      <Icon icon={icon} size={19} />
      {n !== null ? formatHomePercent(n, ctx.o.locale) : w.charging}
    </span>
  );
}

export function SheetHead({
  children,
  w,
  close,
}: {
  children: ReactNode;
  w: PeopleWords;
  close: () => void;
}) {
  return (
    <div className={s.sheetHead}>
      {children}
      <button type="button" className={s.round} aria-label={w.close} onClick={close}>
        <Icon icon={X} />
      </button>
    </div>
  );
}

function MapAction({ point, w }: { point: Point; w: PeopleWords }) {
  const note = useId();
  const [error, setError] = useState(false);
  function open() {
    if (document.visibilityState !== 'visible') return;
    const { latitude, longitude } = point;
    // Keep coordinates out of the DOM and speculative link previews. The browser only gets this URL on click.
    try {
      window.open(
        `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`,
        '_blank',
        'noopener,noreferrer',
      );
    } catch {
      setError(true);
    }
  }
  return (
    <div className={s.map}>
      <p id={note}>{w.mapNote}</p>
      <Button aria-describedby={note} onClick={open} iconEnd={<Icon icon={ExternalLink} />}>
        {w.map}
      </Button>
      {error ? <p role="alert">{w.mapError}</p> : null}
    </div>
  );
}

export function LivePin({
  fix,
  ctx,
  box,
  read,
  photo,
}: PeopleProps & { fix: LiveFix; photo?: string | undefined }) {
  const w = ctx.w.people;
  return (
    <>
      <PeopleMap data={read} box={box} w={w} person={fix.person} photo={photo} />
      <div className={s.line}>
        <Icon icon={LocateFixed} size={15} />
        {fix.ageMinutes ? fillWords(w.liveAge, { n: String(fix.ageMinutes) }) : w.liveNow} ·{' '}
        {homeAlarmClock(fix.at, ctx.o)} ·{' '}
        {fillWords(w.accuracy, { n: String(Math.ceil(fix.point.accuracyM)) })}
      </div>
      <MapAction point={fix.point} w={w} />
    </>
  );
}
