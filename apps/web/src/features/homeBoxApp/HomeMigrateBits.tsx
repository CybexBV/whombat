/**
 * Small parts Migrate from Home Assistant's pages share (docs/design-handoff/home-migrate/): the Home Assistant mark,
 * the head with its stepper, the foot with Back and Later beside the step's one button, cards of rows, chips, notes
 * and the dialog. The dashboards' pages use the mark too.
 */
import { BrandMark } from '@whombat/brand/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type {
  HomeMigrateSplit,
  HomeMoveHead,
  HomeMoveIcon,
  HomeMoveWords,
  Migration,
} from '@whombat/client/home-box-app';
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import {
  Cable,
  Check,
  ChevronLeft,
  CircleHelp,
  CircleMinus,
  Eye,
  GitMerge,
  Home as HomeIcon,
  Layers,
  Lightbulb,
  Lock,
  type LucideIcon,
  Sparkles,
  Star,
  Thermometer,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeBoxHere } from './context';
import m from './HomeMigrate.module.css';

/** Where the move is in the URL: a step opened by hand, What still needs Home Assistant, the address and token. */
export interface MoveSearch {
  step?: 'connect' | 'bring_in' | 'brought_in';
  status?: true;
  manual?: true;
}

/** What every page of the move has to hand. */
export interface MoveCtx {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  w: HomeMoveWords;
  m: Migration;
  /** The owner's name, for an admin's lines. */
  owner: string | null;
  role: 'owner' | 'admin';
  go: (search: MoveSearch, replace?: boolean) => void;
  later: () => void;
  fail: (error: unknown) => void;
}

/** How often a page asks the app to keep its sessions with the person's Whombats open while it reads through them. */
const HOLD_WHOMBATS_MS = 20_000;

/** The person's Whombats that answer the move's own calls, kept open while a page needs them. */
export function useMoveWhombats(
  here: HomeBoxHere,
  enabled = true,
): { whombats: readonly HomeMigrateWhombat[]; looking: boolean } {
  const hub = here.hub;
  const whombats = useSyncExternalStore(hub.subscribe, hub.haWhombats, hub.haWhombats);
  const looking = useSyncExternalStore(hub.subscribe, hub.haLooking, hub.haLooking);
  useEffect(() => {
    if (!enabled) return;
    hub.holdWhombats();
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub, enabled]);
  return { whombats, looking };
}

/** The Home Assistant mark, in its maker's blue. */
export function HaMark({ size }: { size: number }) {
  return <BrandMark mark="homeassistant" size={size} />;
}

const ICONS: Record<Exclude<HomeMoveIcon, 'ha'>, LucideIcon> = {
  home: HomeIcon,
  cable: Cable,
  help: CircleHelp,
  alert: TriangleAlert,
  zap: Zap,
  sparkles: Sparkles,
  dash: CircleMinus,
  star: Star,
  eye: Eye,
  check: Check,
  bulb: Lightbulb,
  merge: GitMerge,
  layers: Layers,
  thermo: Thermometer,
};

/** One of the move's glyphs, or the Home Assistant mark. */
export function MoveIcon({ icon, size }: { icon: HomeMoveIcon; size: number }) {
  if (icon === 'ha') return <HaMark size={size} />;
  return <Icon icon={ICONS[icon]} size={size} />;
}

/** A sentence with one part set apart in mono (an address). */
export function Split({ s }: { s: HomeMigrateSplit }) {
  return (
    <>
      {s.before}
      {s.hole ? <span className={m.mono}>{s.hole}</span> : null}
      {s.after}
    </>
  );
}

/** The move's page in the Home box's frame: a 960px column. */
export function Frame({ children, page }: { children: ReactNode; page: string }) {
  return (
    <div className={m.scroll}>
      <div className={cx(m.page, m.tokens)} data-home-migrate-page={page}>
        {children}
      </div>
    </div>
  );
}

export function Kick({ text }: { text: string }) {
  return (
    <p className={m.kick}>
      <HaMark size={14} />
      {text}
    </p>
  );
}

/** A page's head: the kicker, its title, the lines under it, and on a step the stepper (on a phone, bars). */
export function Head({
  head,
  kick,
  title,
  sub,
  lead,
}: {
  head?: HomeMoveHead | null;
  kick: string;
  title: string;
  sub?: ReactNode;
  lead?: ReactNode;
}) {
  return (
    <>
      <Kick text={kick} />
      <div className={m.ptop}>
        <h1>{title}</h1>
      </div>
      {sub ? <p className={m.sub}>{sub}</p> : null}
      {lead ? <p className={m.lead}>{lead}</p> : null}
      {head ? (
        <>
          <ol className={m.stepper} aria-label={kick}>
            {head.steps.map((s) => (
              <li
                key={s.n}
                className={cx(s.state === 'done' && m.done)}
                aria-current={s.state === 'current' ? 'step' : undefined}
              >
                <i>{s.state === 'done' ? <Icon icon={Check} size={14} /> : s.n}</i>
                <span>{s.label}</span>
              </li>
            ))}
          </ol>
          <div className={m.pstep}>
            <small>
              {head.stepOf} · <b>{head.stepName}</b>
            </small>
            <div className={m.bars} aria-hidden="true">
              {head.steps.map((s) => (
                <i key={s.n} className={cx(s.state === 'done' && m.done, s.state === 'current' && m.cur)} />
              ))}
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * The foot: Back, a note, Later and the step's one button (or, for an admin, the line that only the owner can). On a
 * phone the button comes first, with Back and Later in a row under it.
 */
export function Foot({
  ctx,
  back,
  later = true,
  note,
  primary,
}: {
  ctx: Pick<MoveCtx, 'w' | 'later'>;
  back?: (() => void) | null;
  later?: boolean;
  note?: ReactNode;
  primary?: ReactNode;
}) {
  const { w } = ctx;
  return (
    <div className={m.foot} data-home-migrate-foot="">
      {note ? <span className={m.note}>{note}</span> : null}
      {primary ? <span className={m.primary}>{primary}</span> : null}
      {back || later ? (
        <div className={m.frow}>
          {back ? (
            <button type="button" className={cx(m.btn, m.back)} onClick={back} data-home-migrate-back="">
              <Icon icon={ChevronLeft} size={16} />
              {w.back}
            </button>
          ) : null}
          <span className={m.sp} />
          {later ? (
            <button
              type="button"
              className={cx(m.btn, m.lg, m.ghost, m.later)}
              onClick={ctx.later}
              data-home-migrate-later=""
            >
              {w.later}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** In place of the step's button, for an admin: only the owner takes control over. */
export function OwnerOnly({ text }: { text: string }) {
  return (
    <span className={cx(m.note, m.owner)} data-home-migrate-owner-only="">
      <Icon icon={Lock} size={16} />
      {text}
    </span>
  );
}

/** The step's one button, dark; with a spinner while it goes. */
export function Primary({
  children,
  busy = false,
  disabled = false,
  onClick,
  testid,
}: {
  children: ReactNode;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
  testid?: string;
}) {
  return (
    <button
      type="button"
      className={cx(m.btn, m.lg, m.pri, busy && m.busy)}
      disabled={busy || disabled}
      aria-busy={busy || undefined}
      onClick={onClick}
      data-home-migrate-primary={testid ?? ''}
    >
      {busy ? <Spin /> : null}
      {children}
    </button>
  );
}

export function Spin() {
  return <span className={m.spin} aria-hidden="true" />;
}

/** A card with its head: an icon in a tile, the title and the line under it. */
export function Card({
  icon,
  tone,
  title,
  sub,
  children,
  end = true,
  label,
  className,
  testid,
}: {
  icon: ReactNode;
  tone?: 'ok' | 'warn' | 'ai' | null;
  title: string;
  sub?: ReactNode;
  children?: ReactNode;
  end?: boolean;
  label?: string;
  className?: string;
  testid?: string;
}) {
  return (
    <section
      className={cx(m.card, className)}
      aria-label={label ?? title}
      data-home-migrate-card={testid ?? ''}
    >
      <div className={m.ch}>
        <span className={cx(m.ic, tone === 'ok' && m.ok, tone === 'warn' && m.warn, tone === 'ai' && m.ai)}>
          {icon}
        </span>
        <div>
          <h3>{title}</h3>
          {sub ? <small>{sub}</small> : null}
        </div>
      </div>
      {children}
      {end ? <div className={m.cardEnd} /> : null}
    </section>
  );
}

/** A row of a card: an optional glyph in a tile, its words, and a count at the right. */
export function Row({
  icon,
  tone,
  title,
  line,
  count,
  first = false,
  quiet = false,
  testid,
}: {
  icon?: HomeMoveIcon | null;
  tone?: 'ok' | 'warn' | null;
  title: ReactNode;
  line?: ReactNode;
  count?: string | null;
  first?: boolean;
  quiet?: boolean;
  testid?: string;
}) {
  return (
    <div className={cx(m.lr, first && m.first, quiet && m.sub2)} data-home-migrate-row={testid ?? ''}>
      {icon ? (
        <span className={cx(m.gl, tone === 'ok' && m.ok, tone === 'warn' && m.warn)}>
          <MoveIcon icon={icon} size={16} />
        </span>
      ) : null}
      <div className={m.tx}>
        <b>{title}</b>
        {line ? <small>{line}</small> : null}
      </div>
      {count ? <span className={m.n}>{count}</span> : null}
    </div>
  );
}

/** A state, as the reference draws it: works, a warning, or plain. */
export function Chip({
  tone,
  children,
  icon,
}: {
  tone: 'ok' | 'warn' | 'plain';
  children: ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <span
      className={cx(m.chipSt, tone === 'ok' && m.ok, tone === 'warn' && m.warn, tone === 'plain' && m.plain)}
    >
      {tone === 'ok' && !icon ? <span className={m.st} aria-hidden="true" /> : null}
      {tone === 'warn' && !icon ? <Icon icon={TriangleAlert} size={14} /> : null}
      {icon ? <Icon icon={icon} size={14} /> : null}
      {children}
    </span>
  );
}

/** A note in a tinted box: amber for what needs a look. */
export function Note({
  warn = false,
  icon,
  children,
}: {
  warn?: boolean;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <p className={cx(m.rnote, warn && m.warn)} role={warn ? 'alert' : undefined}>
      <Icon icon={icon} size={15} />
      <span>{children}</span>
    </p>
  );
}

/** A quiet line with its glyph. */
export function Quiet({ icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className={m.quiet}>
      <Icon icon={icon} size={18} />
      <span>{children}</span>
    </p>
  );
}

/** A dialog over the page that asks once; Escape and the scrim close it. On a phone it is a sheet from the bottom. */
export function Dialog({
  title,
  children,
  onClose,
  testid,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  testid: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button, input')?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the scrim closes the dialog; Escape does the same
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it, as the effect above listens
    <div
      className={cx(m.scrim, m.tokens)}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className={m.dlg}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        data-home-migrate-dialog={testid}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
