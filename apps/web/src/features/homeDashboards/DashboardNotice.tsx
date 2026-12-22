/**
 * What needs someone, at the top of a dashboard page: control paused, someone waiting to join, devices that don't
 * respond or batteries that are low, each a row that leads to where it is dealt with. Nothing while all is well. What
 * someone hides stays hidden in this browser for this home until there are more. While the app can't reach the home the
 * frame above says so; a page whose own read failed says here from when it is.
 */

import { Link } from '@tanstack/react-router';
import type { HealthCounts, HomeViewOptions } from '@whombat/client/home-box';
import { homeHealthSpoken } from '@whombat/client/home-box';
import type { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashNoticeHidden,
  type DashNoticeId,
  type DashNoticeRow,
  dashNoticeHiddenText,
  dashNoticeHide,
  dashNoticeKept,
  dashNoticeRows,
  dashNoticeWords,
  homeDashboardWords,
  homePowers,
  readDashNoticeHidden,
} from '@whombat/client/home-box-app';
import { type useHomeDashboard, useHomeJoins } from '@whombat/client/home-box-app/react';
import {
  BatteryLow,
  ChevronRight,
  CloudOff,
  type LucideIcon,
  Pause,
  RotateCw,
  UserPlus,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeBoxHere } from '../homeBoxApp/context';
import n from './DashboardNotice.module.css';

const ICON: Record<DashNoticeId, LucideIcon> = {
  stale: CloudOff,
  paused: Pause,
  joins: UserPlus,
  devices: WifiOff,
  batteries: BatteryLow,
};

const hiddenKey = (box: string) => `whombat:home:notice:${box}`;

function keptHidden(box: string): DashNoticeHidden {
  try {
    return readDashNoticeHidden(localStorage.getItem(hiddenKey(box)));
  } catch {
    return {};
  }
}

/** What this browser keeps hidden for this home, coming down with the home's own numbers. */
function useHidden(box: string, health: HealthCounts | null) {
  const [hidden, setHidden] = useState(() => keptHidden(box));
  const keep = (next: DashNoticeHidden) => {
    setHidden(next);
    try {
      localStorage.setItem(hiddenKey(box), dashNoticeHiddenText(next));
    } catch {
      // A browser that keeps nothing hides it for this visit only.
    }
  };
  const now = health ? dashNoticeKept(hidden, health) : hidden;
  // biome-ignore lint/correctness/useExhaustiveDependencies: written once for each number that came down
  useEffect(() => {
    if (now !== hidden) keep(now);
  }, [now, hidden]);
  return { hidden: now, keep };
}

export function DashboardNotice({
  here,
  overview,
  read,
  o,
}: {
  here: HomeBoxHere;
  overview: ReturnType<typeof useHomeOverview>;
  /** The page's own read; null where the page is drawn without one. */
  read: Pick<ReturnType<typeof useHomeDashboard>, 'isError' | 'dataUpdatedAt' | 'refetch'> | null;
  o: HomeViewOptions;
}) {
  const w = dashNoticeWords(o.locale);
  const open = here.state.phase === 'open';
  // While the session is away the last role it said still tells who this is.
  const powers = homePowers(here.role ?? here.away.role ?? 'member');
  const joins = useHomeJoins(here.app, open && powers.decide);
  const data = overview.data as { health?: HealthCounts } | undefined;
  const health = homeHealthSpoken(here.version) ? (data?.health ?? null) : null;
  // A saved copy's numbers may be old: they show, but never bring down what is kept.
  const current = open && overview.dataUpdatedAt > 1 && !overview.isError;
  const { hidden, keep } = useHidden(here.box, current ? health : null);
  const rows = dashNoticeRows(
    {
      stale:
        open && read?.isError
          ? {
              why: homeDashboardWords(o.locale).page.failed,
              at: read.dataUpdatedAt > 1 ? read.dataUpdatedAt : null,
              retry: true,
            }
          : null,
      pause: overview.data?.pause,
      me: here.state.phase === 'open' ? (here.state.you?.name ?? null) : null,
      mayResume: powers.decide,
      joins: powers.decide ? (joins.data?.joins.length ?? 0) : 0,
      health,
      hidden,
    },
    o,
  );
  if (rows.length === 0) return null;
  return (
    <section className={n.card} aria-label={w.label} data-dash-notice="">
      {rows.map((row) => (
        <div key={row.id} className={n.row} data-dash-notice-row={row.id}>
          <Way row={row} base={here.base} retry={() => void read?.refetch()} />
          {row.hide ? (
            <button
              type="button"
              className={n.hide}
              aria-label={row.hide}
              onClick={() => keep(dashNoticeHide(hidden, row.id, health))}
            >
              <Icon icon={X} size={16} />
            </button>
          ) : null}
        </div>
      ))}
    </section>
  );
}

/** The row itself: the way to where it is dealt with, another try, or only what it says. */
function Way({ row, base, retry }: { row: DashNoticeRow; base: string; retry: () => void }) {
  const inside = (
    <>
      <span className={cx(n.icon, row.id === 'paused' && n.warn)} aria-hidden="true">
        <Icon icon={ICON[row.id]} size={16} />
      </span>
      <span className={n.text}>
        <b>{row.title}</b>
        {row.line ? <small>{row.line}</small> : null}
      </span>
    </>
  );
  const chevron = <Icon icon={ChevronRight} size={18} className={n.end} />;
  switch (row.to) {
    case 'control':
      return (
        <Link to={`${base}/settings` as never} search={{ section: 'control' } as never} className={n.way}>
          {inside}
          {chevron}
        </Link>
      );
    case 'people':
    case 'rooms':
      return (
        <Link to={`${base}/${row.to}` as never} className={n.way}>
          {inside}
          {chevron}
        </Link>
      );
    case 'retry':
      return (
        <button type="button" className={n.way} aria-label={row.spoken} onClick={retry}>
          {inside}
          <Icon icon={RotateCw} size={16} className={n.end} />
        </button>
      );
    default:
      return <div className={n.way}>{inside}</div>;
  }
}
