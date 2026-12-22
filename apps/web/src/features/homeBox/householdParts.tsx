/**
 * Whombat Home on each screen, the web's shared pieces (Home API 2.13; docs/design-handoff/home-everywhere/): whether
 * the open Home box speaks the household views, what each page reads (the house's targets, Home's goals and plans, the
 * routines' decisions) and in which state that is, and the parts every page draws the way the reference does: the
 * place's title with its stamp, rows and links, notices, the polite announcer and the dialogs. Every word and every
 * view comes from `@whombat/client/home-box-app` (`household.ts`), so the web and the phone say the same.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { Link, useLocation } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type HouseholdGlyph,
  type HouseholdInput,
  type HouseholdLink,
  type HouseholdRow,
  type HouseholdTone,
  type HouseholdWords,
  homeAppError,
  homeDiscoverySpoken,
  homeHouseholdWords,
  houseCurrent,
  householdAsOf,
  householdHomeView,
  householdPause,
  householdSpoken,
  houseNextTransitionMs,
  houseSnapshotAt,
} from '@whombat/client/home-box-app';
import {
  type HouseholdHere,
  useHomePlace,
  useHomePlans,
  useHouseTargets,
  useRuleDecisions,
} from '@whombat/client/home-box-app/react';
import {
  Activity,
  Armchair,
  BatteryLow,
  Blinds,
  CalendarClock,
  Car,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Clock3,
  Fan,
  Gauge,
  History,
  House,
  Lamp,
  LockKeyhole,
  type LucideIcon,
  MoonStar,
  Plug,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Thermometer,
  Users,
  WifiOff,
  Zap,
} from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import s from './Household.module.css';

/* Whether and what ---------------------------------------------------------------------------------------------- */

/** The minor of Home API 2 the open Home box spoke in its last open session; null on a Whombat's own Home. */
export function useHomeMinor(): number | null {
  const here = useHomeBoxHere();
  return here?.version?.major === 2 ? here.version.minor : null;
}

/** Whether the open Home box has the household views (Home API 2.13): Home, Rooms, Routines, Energy and Activity. */
export function useHouseholdSpoken(): boolean {
  return householdSpoken(useHomeMinor());
}

/** The open Home box as the household views read it. */
export function useHouseholdHere(): HouseholdHere {
  const here = useHomeBoxHere();
  const app = here?.app ?? null;
  const connection = here?.connection ?? null;
  const minor = useHomeMinor();
  return useMemo(() => ({ app, connection, minor }), [app, connection, minor]);
}

/** The person's locale and the home's own time zone, when the Home box says where it is. */
export function useHouseholdOptions(): HomeViewOptions {
  const { tag } = useWebI18n();
  const here = useHomeBoxHere();
  const spoken = Boolean(here && here.state.phase === 'open' && homeDiscoverySpoken(here.state.api));
  const timeZone = useHomePlace(here?.app ?? null, spoken).data?.timeZone;
  return useMemo(() => (timeZone ? { locale: tag, timeZone } : { locale: tag }), [tag, timeZone]);
}

/** Re-renders now and then, so a saved read turns into “As of” as Home's clock moves on. */
function useTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

export type HouseholdStatus = 'loading' | 'error' | 'lost' | 'unknown' | 'ready';

export interface HouseholdRead {
  here: HouseholdHere;
  /** `ready` once every read the page needs has answered; `unknown`: the Home box doesn't answer `targets`. */
  status: HouseholdStatus;
  /** The view's input, from what Home supplied; null until the house is read. */
  input: HouseholdInput | null;
  /** The session is open and the house's read current: actions may be offered. */
  active: boolean;
  /** The page shows a saved read (the session dropped or the read went old): no actions, the time it was read. */
  cached: boolean;
  /**
   * The session is still being set up (an app start, a page refresh), or has just opened and reads the saved copy again:
   * a saved read isn't a lost connection yet.
   */
  connecting: boolean;
  /** “As of 12 Dec, 22:01”: when Home read what the page shows. */
  asOf: string | null;
  pause: 'paused' | 'restore' | null;
  /** Reads again what the page needs; true when every read answered. */
  retry: () => Promise<boolean>;
}

/**
 * What a household page reads: the house's targets always, Home's goals and plans and the routines' decisions when the
 * page needs them. Home refusing one (`not_allowed`) takes the private view away at once (`householdReact.ts`).
 */
export function useHouseholdRead(
  o: HomeViewOptions,
  needs: {
    plans?: boolean;
    decisions?: boolean;
    rules?: ReadonlyMap<string, string>;
    devices?: ReadonlyMap<string, string>;
  } = {},
): HouseholdRead {
  const here = useHouseholdHere();
  const box = useHomeBoxHere();
  const readyToFetch = box?.state.phase !== 'connecting';
  const house = useHouseTargets(here, readyToFetch);
  const plans = useHomePlans(here, (needs.plans ?? false) && readyToFetch);
  const decisions = useRuleDecisions(here, (needs.decisions ?? false) && readyToFetch);
  const homeBox = useHomeApi();
  const overview = useHomeOverview(homeBox, readyToFetch);
  const tick = useTick(10_000);
  const [boundaryTick, setBoundaryTick] = useState(0);
  // Schedule an exact re-render at the next page or target reading expiry so stale states flip immediately.
  useEffect(() => {
    void tick;
    void boundaryTick;
    const wait = houseNextTransitionMs(house.data ?? null, Date.now());
    if (wait === null) return;
    const id = setTimeout(() => setBoundaryTick((n) => n + 1), Math.min(wait, 60_000));
    return () => clearTimeout(id);
  }, [house.data, tick, boundaryTick]);
  const rooms = useMemo(
    () => new Map((overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => [r.id, r.name] as const))),
    [overview.data],
  );
  const open = box?.state.phase === 'open';
  const minor = here.minor ?? 0;
  const parts = [house, ...(needs.plans ? [plans] : []), ...(needs.decisions ? [decisions] : [])];
  const codes = parts.map((q) => (q.data === undefined && q.isError ? homeAppError(q.error)?.code : null));
  let status: HouseholdStatus = 'ready';
  if (codes.includes('not_allowed')) status = 'lost';
  else if (house.data === undefined && codes[0] === 'unknown_call') status = 'unknown';
  else if (parts.some((q) => q.data === undefined && q.isError)) status = 'error';
  else if (parts.some((q) => q.data === undefined)) status = 'loading';

  const input = useMemo((): HouseholdInput | null => {
    void tick;
    void boundaryTick;
    if (!house.data) return null;
    return {
      minor,
      house: house.data,
      plans: plans.data ?? null,
      decisions: decisions.data ?? null,
      rooms,
      ...(needs.rules ? { rules: needs.rules } : {}),
      ...(needs.devices ? { devices: needs.devices } : {}),
      localNow: Date.now(),
      o,
    };
  }, [
    house.data,
    plans.data,
    decisions.data,
    rooms,
    needs.rules,
    needs.devices,
    minor,
    o,
    tick,
    boundaryTick,
  ]);

  const liveHouse = house.dataUpdatedAt !== 1;
  const current = input && liveHouse ? houseCurrent(minor, input.house, input.localNow) : false;
  const cached = input !== null && (!open || !current);
  const snapAt = houseSnapshotAt(house.data ?? null);
  const retry = useCallback(async () => {
    const results = await Promise.all(
      [house, ...(needs.plans ? [plans] : []), ...(needs.decisions ? [decisions] : [])].map((q) =>
        q.refetch().catch(() => null),
      ),
    );
    return results.every((r) => r !== null && !r.isError);
  }, [house, plans, decisions, needs.plans, needs.decisions]);
  return {
    here,
    status,
    input,
    active: open && current,
    cached,
    connecting: box?.state.phase === 'connecting' || (open && !liveHouse && house.isFetching),
    asOf: snapAt !== null ? householdAsOf(snapAt, o) : null,
    pause: householdPause(house.data ?? null),
    retry,
  };
}

/** The place's stamp: live with Home's time, “As of” for a saved read, nothing while there's nothing to show. */
export function useStamp(read: Pick<HouseholdRead, 'input' | 'status' | 'cached' | 'asOf'>): string | null {
  const live = useMemo(
    () => (read.input && read.status === 'ready' ? householdHomeView(read.input).stamp : null),
    [read.input, read.status],
  );
  if (read.status !== 'ready') return null;
  return read.cached ? read.asOf : live;
}

/* Where a row leads ---------------------------------------------------------------------------------------------- */

/** A household link's address under the Home box's pages (`base`). A routine's row opens its own page. */
export function householdHref(base: string, to: Exclude<HouseholdLink, null>, row?: string): string {
  switch (to.kind) {
    case 'place':
      return to.place === 'home' ? base : `${base}/${to.place}`;
    case 'room':
      return `${base}/rooms/${encodeURIComponent(to.room)}`;
    default:
      return row?.startsWith('rule:')
        ? `${base}/automations/${encodeURIComponent(row.slice('rule:'.length))}`
        : `${base}/automations`;
  }
}

/* Glyphs and marks ----------------------------------------------------------------------------------------------- */

export const GLYPHS: Record<HouseholdGlyph, LucideIcon> = {
  house: House,
  armchair: Armchair,
  calendar: CalendarClock,
  zap: Zap,
  history: History,
  settings: SlidersHorizontal,
  lamp: Lamp,
  blinds: Blinds,
  thermometer: Thermometer,
  car: Car,
  battery: BatteryLow,
  gauge: Gauge,
  plug: Plug,
  clock: Clock3,
  moon: MoonStar,
  sliders: SlidersHorizontal,
  users: Users,
  shield: ShieldCheck,
  activity: Activity,
  lock: LockKeyhole,
  wifiOff: WifiOff,
  pause: CirclePause,
  help: CircleHelp,
  check: CircleCheck,
  alert: CircleAlert,
  fan: Fan,
};

const TONES: Record<Exclude<HouseholdTone, null>, string> = {
  amber: s.amber as string,
  sage: s.sage as string,
  lilac: s.lilac as string,
};

export function toneClass(tone: HouseholdTone | undefined): string | undefined {
  return tone ? TONES[tone] : undefined;
}

export function Mark({
  icon,
  tone,
  className,
}: {
  icon: LucideIcon;
  tone?: HouseholdTone;
  className?: string;
}) {
  return (
    <span className={cx(s.mark, toneClass(tone), className)} aria-hidden="true">
      <Icon icon={icon} size={20} />
    </span>
  );
}

/* Rows ----------------------------------------------------------------------------------------------------------- */

function RowWords({ title, detail }: { title: ReactNode; detail?: ReactNode }) {
  return (
    <span className={s.flex}>
      <strong className={s.strong}>{title}</strong>
      {detail ? <small className={s.small}>{detail}</small> : null}
    </span>
  );
}

/**
 * One row of a card: its mark, its words and what ends it (a button), or with a chevron a link (`href`) or a button
 * that opens something on the page (`onClick`).
 */
export function Row({
  icon,
  tone,
  title,
  detail,
  end,
  href,
  onClick,
  data,
}: {
  icon: LucideIcon;
  tone?: HouseholdTone;
  title: ReactNode;
  detail?: ReactNode;
  end?: ReactNode;
  href?: string | null;
  onClick?: () => void;
  data?: string;
}) {
  if (onClick)
    return (
      <button
        type="button"
        className={cx(s.row, s.link, s.rowButton)}
        onClick={onClick}
        data-household-row={data}
      >
        <Mark icon={icon} tone={tone} />
        <RowWords title={title} detail={detail} />
        <Icon icon={ChevronRight} size={16} className={s.chevron} />
      </button>
    );
  if (href)
    return (
      <Link to={href as never} className={cx(s.row, s.link)} data-household-row={data}>
        <Mark icon={icon} tone={tone} />
        <RowWords title={title} detail={detail} />
        <Icon icon={ChevronRight} size={16} className={s.chevron} />
      </Link>
    );
  return (
    <div className={cx(s.row, end ? s.rowEnd : undefined)} data-household-row={data}>
      <Mark icon={icon} tone={tone} />
      <RowWords title={title} detail={detail} />
      {end}
    </div>
  );
}

/** The model's rows, each a link where it leads somewhere (and `links` is on). */
export function Rows({
  rows,
  base,
  links = true,
}: {
  rows: readonly HouseholdRow[];
  base: string;
  links?: boolean;
}) {
  return (
    <>
      {rows.map((r) => (
        <Row
          key={r.id}
          icon={GLYPHS[r.glyph] ?? CircleHelp}
          tone={r.tone}
          title={r.title}
          detail={r.detail}
          href={links && r.to ? householdHref(base, r.to, r.id) : null}
          data={r.id}
        />
      ))}
    </>
  );
}

/**
 * A card a tapped message opens: with its name in the address (`#home-alarm`) the page brings it into view once it is
 * there, and puts the focus on its title, once.
 */
export function TapTarget({ id, children }: { id: string; children: ReactNode }) {
  const wanted = useLocation({ select: (l) => l.hash }) === id;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = box.current;
    if (!wanted || !at) return;
    const show = () => {
      const card = at.firstElementChild;
      if (!card) return false;
      card.scrollIntoView({ block: 'start' });
      const title = card.querySelector<HTMLElement>('h2');
      title?.setAttribute('tabindex', '-1');
      title?.focus({ preventScroll: true });
      return true;
    };
    if (show()) return;
    // The card comes once Home answered.
    const watch = new MutationObserver(() => show() && watch.disconnect());
    watch.observe(at, { childList: true });
    return () => watch.disconnect();
  }, [wanted]);
  return (
    <div ref={box} style={{ display: 'contents' }}>
      {children}
    </div>
  );
}

/** A card with its title, and what sits at the right of the title (a tag, a “more” link). */
export function Card({
  title,
  extra,
  children,
  className,
  data,
  level = 2,
}: {
  title: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  data?: string;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section className={cx(s.card, className)} data-household-card={data}>
      <div className={cx(s.cardHead, extra ? s.cardHeadExtra : undefined)}>
        <Heading className={s.cardTitle}>{title}</Heading>
        {extra}
      </div>
      {children}
    </section>
  );
}

/** “Rooms ›”: a quiet link to another place. */
export function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link to={href as never} className={s.bare}>
      <Icon icon={ChevronRight} size={16} />
      {children}
    </Link>
  );
}

/** “Choose temperature ›”: a quiet button that opens something on this page. */
export function MoreButton({
  children,
  onClick,
  buttonRef,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  disabled?: boolean;
}) {
  return (
    <button ref={buttonRef} type="button" className={s.bare} onClick={onClick} disabled={disabled}>
      <Icon icon={ChevronRight} size={16} />
      {children}
    </button>
  );
}

export function Button({
  children,
  icon,
  primary,
  label,
  onClick,
  disabled,
  className,
}: {
  children: ReactNode;
  icon?: LucideIcon;
  primary?: boolean;
  /** What a screen reader hears when the words alone are ambiguous (“Turn on · Light 2”). */
  label?: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cx(s.button, primary && s.primary, className)}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {icon ? <Icon icon={icon} size={18} /> : null}
      {children}
    </button>
  );
}

export function Tag({ children, tone }: { children: ReactNode; tone?: HouseholdTone }) {
  return <span className={cx(s.tag, toneClass(tone))}>{children}</span>;
}

/** A line that tells the person something, with what they can do about it. */
export function Notice({
  icon,
  children,
  action,
  data,
  role,
  tone,
}: {
  icon: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
  data?: string;
  role?: 'alert' | 'status';
  tone?: 'plain' | 'warn' | 'bad';
}) {
  return (
    <div className={s.notice} data-household-notice={data} data-notice-tone={tone} role={role}>
      <Icon icon={icon} size={20} />
      <span className={s.flex}>{children}</span>
      {action}
    </div>
  );
}

/* The place's frame ---------------------------------------------------------------------------------------------- */

/** The place's title and its stamp: live with Home's time, or “As of” for a saved read. */
export function PlaceHead({
  title,
  stamp,
  cached,
  titleRef,
}: {
  title: string;
  stamp: string | null;
  cached: boolean;
  titleRef?: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <header className={s.head}>
      <h1 ref={titleRef} tabIndex={-1} className={s.title}>
        {title}
      </h1>
      {stamp ? (
        <span className={cx(s.stamp, cached && s.stampOff)} data-household-stamp={cached ? 'cached' : 'live'}>
          <Icon icon={cached ? WifiOff : CircleCheck} size={16} />
          {stamp}
        </span>
      ) : null}
    </header>
  );
}

/**
 * The page's state when it has nothing to show yet, or can't: checking with Home, Home didn't reply (Try again only
 * reads), access ended, or nothing yet. Null when the page can show what it read.
 */
export function StateNotice({
  read,
  w,
  empty,
  onRetry,
}: {
  read: Pick<HouseholdRead, 'status'>;
  w: HouseholdWords;
  /** The place's own empty line, when it has nothing to show. */
  empty?: string | null;
  onRetry: () => void;
}) {
  if (read.status === 'lost')
    return (
      <Notice icon={LockKeyhole} data="lost" role="alert">
        {w.state.lost}
      </Notice>
    );
  if (read.status === 'loading')
    return (
      <Notice icon={RefreshCw} data="loading" role="status">
        {w.state.loading}
      </Notice>
    );
  if (read.status === 'error' || read.status === 'unknown')
    return (
      <Notice
        icon={WifiOff}
        data="error"
        role="alert"
        action={<Button onClick={onRetry}>{w.act.retry}</Button>}
      >
        {w.state.error}
      </Notice>
    );
  if (empty)
    return (
      <Notice icon={CircleHelp} data="empty" action={<Button onClick={onRetry}>{w.act.check}</Button>}>
        {empty}
      </Notice>
    );
  return null;
}

/**
 * Under the title: a saved read with Try again, or the pause that holds the home. While the session is still being set
 * up the frame says it is connecting, and the saved read's stamp says when it was read.
 */
export function Banner({
  read,
  w,
  onRetry,
}: {
  read: Pick<HouseholdRead, 'cached' | 'asOf' | 'pause'> & Partial<Pick<HouseholdRead, 'connecting'>>;
  w: HouseholdWords;
  onRetry: () => void;
}) {
  if (read.cached && read.asOf && !read.connecting)
    return (
      <Notice icon={WifiOff} data="offline" action={<Button onClick={onRetry}>{w.act.retry}</Button>}>
        {w.state.offline.replace('{stamp}', read.asOf)}
      </Notice>
    );
  if (read.pause)
    return (
      <Notice icon={CirclePause} data="paused">
        {read.pause === 'restore' ? w.state.restore : w.state.paused}
      </Notice>
    );
  return null;
}

/** Says each new result once, politely; the same words twice are still heard. */
export function useAnnouncer(): { said: string; say: (text: string) => void } {
  const [said, setSaid] = useState('');
  const say = useCallback((text: string) => setSaid((prev) => (prev === text ? `${text} ` : text)), []);
  return { said, say };
}

export function Announcer({ said }: { said: string }) {
  return (
    <p className={s.sr} role="status" aria-atomic="true" data-household-said="">
      {said}
    </p>
  );
}

/** The household words in the page's locale. */
export function useHouseholdWords(o: HomeViewOptions): HouseholdWords {
  return useMemo(() => homeHouseholdWords(o.locale), [o.locale]);
}

/* Dialogs -------------------------------------------------------------------------------------------------------- */

/**
 * A dialog that keeps focus inside: it opens on its title, and Cancel, Done or Escape give focus back to the button that
 * opened it (`returnTo`, else whatever had focus). A new `step` moves focus to the new title. On the wall it is dark
 * and its targets are 64px.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  actions,
  returnTo,
  step,
  wall = false,
  pinActions = false,
  data,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  returnTo?: RefObject<HTMLElement | null>;
  step?: string;
  wall?: boolean;
  pinActions?: boolean;
  data?: string;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step's title takes the focus
  useEffect(() => {
    if (open && step) titleRef.current?.focus();
  }, [step]);
  const body = (
    <>
      <Dialog.Title ref={titleRef} tabIndex={-1} className={s.sheetTitle}>
        {title}
      </Dialog.Title>
      {children}
    </>
  );
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} {...(wall ? { 'data-theme': 'dark' } : {})}>
          <Dialog.Content
            className={cx(s.sheet, wall && s.wallSheet, pinActions && s.pinnedSheet)}
            aria-describedby={undefined}
            data-household-sheet={data}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              titleRef.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = returnTo?.current?.isConnected ? returnTo.current : opener.current;
              if (target?.isConnected) target.focus();
              opener.current = null;
            }}
          >
            {pinActions ? <div className={s.sheetBody}>{body}</div> : body}
            <div className={cx(s.actions, s.sheetActions)}>{actions}</div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
