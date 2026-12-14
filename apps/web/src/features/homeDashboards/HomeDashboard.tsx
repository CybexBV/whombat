/**
 * A dashboard on the web (Home API 2.14; docs/design-handoff/home-dashboards/, decisions 1–3): Home opens on the
 * person's start dashboard when they have one, with “Rooms and devices” one tap away; any dashboard they may see opens
 * at `dashboards/<id>`. The top line has the dashboard's name with its menu, at desktop width the bar's pages as a pill
 * row, Rooms and devices and the pencil; on a phone the same pages float as a bar at the bottom. Every page but the
 * first has Back to the first, named after it.
 */
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import type { DashboardView } from '@whombat/client/home-box-app';
import {
  dashBar,
  dashHead,
  dashMayChange,
  dashPage,
  dashSections,
  homeDashboardsSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { useHomeDashboard, useHomeDashboardAct, useHomeDashboards } from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronLeft, Layers, LayoutDashboard, Lightbulb, Pencil } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { type HomeBoxHere, useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import { type DashCtx, DashSections } from './dashboardSections';
import { Aic, accentClass, DASH_ICONS } from './dashParts';
import s from './HomeDashboards.module.css';

/** The open Home box when it speaks 2.14, else null: below it nothing here shows. */
export function useDashboardsHere(): HomeBoxHere | null {
  const here = useHomeBoxHere();
  if (!here) return null;
  const api = here.state.phase === 'open' ? here.state.api : here.version;
  return homeDashboardsSpoken(api) ? here : null;
}

/**
 * Home's start (`/homebox/<key>`): the person's start dashboard, or `fallback` (Home as it was) when they have none,
 * the Home box doesn't speak 2.14 or the list can't be read.
 */
export function HomeDashboardStart({ o, fallback }: { o: HomeViewOptions; fallback: ReactNode }) {
  const here = useDashboardsHere();
  const list = useHomeDashboards(here?.app ?? null, here !== null);
  const search = useSearch({ strict: false }) as { page?: string };
  const start = here && !list.isError ? list.data?.start : null;
  if (here && start)
    return (
      <HomeDashboardPage
        here={here}
        id={start}
        pageKey={search.page ?? null}
        o={o}
        asStart
        fallback={fallback}
      />
    );
  // Wait for the list once: a flash of Rooms before the dashboard would be worse than a moment of nothing. Home as it
  // was is drawn hidden meanwhile, in the same place it stays in, so its reads start at once and it never mounts again:
  // what it read is there should the Home box go out of reach before the list comes.
  const waiting = here !== null && !list.isError && !list.data;
  return <div style={{ display: waiting ? 'none' : 'contents' }}>{fallback}</div>;
}

/** One dashboard, on the page `pageKey` (its first without one). */
export function HomeDashboardPage({
  here,
  id,
  pageKey,
  o,
  asStart = false,
  fallback,
}: {
  here: HomeBoxHere;
  id: string;
  pageKey: string | null;
  o: HomeViewOptions;
  /** Shown as the Home box's start: its pages are at the start's own address. */
  asStart?: boolean;
  /** What the start shows when its dashboard went away. */
  fallback?: ReactNode;
}) {
  const w = homeDashboardWords(o.locale);
  const read = useHomeDashboard(here.app, id);
  const view = read.data;
  if (!view)
    return (
      <div className={s.root}>
        <div className={s.dash}>
          {read.isError ? (
            fallback && asStart ? (
              fallback
            ) : (
              <div className={s.state}>
                <p>{w.page.failed}</p>
                <button type="button" className={s.btn} onClick={() => void read.refetch()}>
                  {w.page.retry}
                </button>
              </div>
            )
          ) : (
            <p className={s.state} aria-busy="true">
              {w.page.loading}
            </p>
          )}
        </div>
      </div>
    );
  return <Dashboard here={here} view={view} pageKey={pageKey} o={o} asStart={asStart} />;
}

function Dashboard({
  here,
  view,
  pageKey,
  o,
  asStart,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  pageKey: string | null;
  o: HomeViewOptions;
  asStart: boolean;
}) {
  const w = homeDashboardWords(o.locale);
  const api = useHomeApi();
  const overview = useHomeOverview(api);
  const toast = useToast();
  const { press, act } = useHomeDashboardAct(here.app);
  const lightsOn = overview.data?.tiles.lights.on;
  const lightsOf = overview.data?.tiles.lights.of;
  const homeLights = useMemo(
    () => (lightsOn !== undefined && lightsOf !== undefined ? { on: lightsOn, of: lightsOf } : null),
    [lightsOn, lightsOf],
  );
  const page = dashPage(view, pageKey);
  const first = view.dashboard.pages[0];
  const at = asStart ? here.base : `${here.base}/dashboards/${view.dashboard.id}`;
  const link = (key: string) => ({ to: at, search: key === first?.key ? {} : { page: key } });
  const ctx: DashCtx = { view, o, w, app: here.app, api, act, press, link, homeLights };
  const sections = useMemo(
    () => (page ? dashSections({ view, page, homeLights, o }) : []),
    [view, page, homeLights, o],
  );

  // A tap that didn't go says so once.
  const told = useRef<typeof press>(null);
  useEffect(() => {
    if (!press || press === told.current) return;
    told.current = press;
    if (press.state === 'paused') toast.show(w.page.paused);
    else if (press.state === 'failed') toast.show(w.page.failedAct);
  }, [press, toast, w]);

  const current = page?.key ?? '';
  const bar = dashBar(view, current, homeLights);
  const head =
    page && !dashHead(view, page, homeLights, o).first ? dashHead(view, page, homeLights, o) : null;
  const hasGreeting = page?.sections.some((x) => x.kind === 'greeting') ?? false;
  return (
    <div className={s.root} data-dash={view.dashboard.id} data-dash-page={current}>
      <div className={cx(s.dash, page && accentClass(dashHead(view, page, homeLights, o).accent))}>
        <TopLine here={here} view={view} current={current} bar={bar} link={link} o={o} />
        {head ? (
          <>
            <Link to={at as never} className={s.back}>
              <Icon icon={ChevronLeft} size={16} />
              {head.back}
            </Link>
            <div className={s.head}>
              <div>
                <h1>{head.title}</h1>
                {head.line ? <p>{head.line}</p> : null}
              </div>
              <Aic icon={DASH_ICONS[head.icon]} accent={head.accent} size="lg" dot={head.lit} />
            </div>
          </>
        ) : !hasGreeting ? (
          <h1 className={s.sr}>{page?.title ?? view.dashboard.name}</h1>
        ) : null}
        {!page ? (
          <div className={s.state}>
            <p>{w.page.noPage}</p>
            <Link to={at as never} className={s.btn}>
              {first?.title ?? w.top.back}
            </Link>
          </div>
        ) : sections.length === 0 ? (
          <p className={s.quiet}>{w.page.empty}</p>
        ) : (
          <DashSections sections={sections} ctx={ctx} />
        )}
        {bar.length > 1 ? (
          <nav className={s.fbar} aria-label={w.top.pagesLabel}>
            {bar.map((b) => (
              <Link
                key={b.key}
                to={link(b.key).to as never}
                search={link(b.key).search as never}
                className={accentClass(b.accent)}
                aria-current={b.current ? 'page' : undefined}
              >
                <Icon icon={DASH_ICONS[b.icon]} size={20} />
                <span>{b.title}</span>
                {b.count !== null ? <span className={s.n}>{b.count}</span> : null}
              </Link>
            ))}
          </nav>
        ) : null}
      </div>
    </div>
  );
}

/** The top line: which dashboard (a menu of the others and Manage), the bar's pages, Rooms and devices, Edit. */
function TopLine({
  here,
  view,
  current,
  bar,
  link,
  o,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  current: string;
  bar: ReturnType<typeof dashBar>;
  link: (key: string) => { to: string; search: { page?: string } };
  o: HomeViewOptions;
}) {
  const w = homeDashboardWords(o.locale).top;
  const list = useHomeDashboards(here.app);
  const menu = useRowMenu();
  const ref = useRef<HTMLButtonElement>(null);
  const may = dashMayChange({ shared: view.dashboard.shared, mine: view.mine }, here.role);
  const navigate = useNavigate();
  const go = (to: string) => void navigate({ to: to as never });
  const others = (list.data?.dashboards ?? []).filter((d) => d.id !== view.dashboard.id);
  return (
    <div className={s.top}>
      <button
        ref={ref}
        type="button"
        className={s.switch}
        aria-haspopup="menu"
        aria-label={`${view.dashboard.name}. ${w.menuLabel}`}
        onClick={() =>
          ref.current &&
          menu.openFrom(ref.current, 'dashboards', w.menuLabel, [
            ...others.map((d) => ({
              label: d.name,
              onSelect: () => go(d.id === list.data?.start ? here.base : `${here.base}/dashboards/${d.id}`),
            })),
            { label: w.manage, onSelect: () => go(`${here.base}/dashboards`), separated: others.length > 0 },
          ])
        }
      >
        <Icon icon={LayoutDashboard} size={16} />
        <span>{view.dashboard.name}</span>
        <Icon icon={ChevronDown} size={15} />
      </button>
      {bar.length > 1 ? (
        <nav className={s.tabs} aria-label={w.pagesLabel}>
          {bar.map((b) => (
            <Link
              key={b.key}
              to={link(b.key).to as never}
              search={link(b.key).search as never}
              className={accentClass(b.accent)}
              aria-current={b.key === current ? 'page' : undefined}
            >
              <Icon icon={b.count !== null ? Lightbulb : DASH_ICONS[b.icon]} size={16} />
              {b.title}
              {b.count !== null ? <span className={s.n}>{b.count}</span> : null}
            </Link>
          ))}
        </nav>
      ) : (
        <span className={s.spacer} />
      )}
      <RoomsAndDevices here={here} label={w.roomsDevices} />
      {may ? (
        <Link
          to={`${here.base}/dashboards/${view.dashboard.id}/edit` as never}
          search={(current && current !== view.dashboard.pages[0]?.key ? { page: current } : {}) as never}
          className={cx(s.btn, s.btnSm, s.btnIcon)}
          aria-label={w.edit}
          data-dash-edit=""
        >
          <Icon icon={Pencil} size={16} />
        </Link>
      ) : null}
      {menu.element}
    </div>
  );
}

/** “Rooms and devices”: Home's tabs as they were, words at desktop width and the icon alone on a phone. */
function RoomsAndDevices({ here, label }: { here: HomeBoxHere; label: string }) {
  return (
    <Link
      to={`${here.base}/rooms` as never}
      className={cx(s.btn, s.btnSm, s.rd)}
      aria-label={label}
      data-dash-rooms=""
    >
      <Icon icon={Layers} size={16} />
      <span className={s.rdLabel}>{label}</span>
    </Link>
  );
}
