/**
 * The Automation activity and Temporary changes widgets of a Home dashboard on the web (Home API 2.38, the mock in
 * docs/design-handoff/home-dashboard-widgets/):
 *
 * - **Automation activity**: the automations' latest runs, newest first, each with the line the Automations tab says
 *   for it. A run opens what it did, read from the automation's own runs.
 * - **Temporary changes**: what Home holds away from its automations now (a light or blind it reports as held, and the
 *   climate, water and charging workflows' overrides, holds and pauses), with Resume and Extend only where Home allows
 *   them for this person, each beside the hold it concerns with Home's question about it. Workflows only rehearse: the
 *   card says so, or each workflow's own row does when live holds are listed with it.
 *
 * Every word and decision comes from `@whombat/client/home-box-app` (`dashRoutines.ts`, `dashRoutinesReact.ts`).
 */
import { type HomeRulesOptions, homeRulesSpoken } from '@whombat/client/home-box';
import {
  type DashboardSection,
  type DashHoldGlyph,
  type DashHoldRow,
  type DashRunGlyph,
  type DashRunRow,
  dashActivityView,
  dashRoutinesWords,
  fillWords,
} from '@whombat/client/home-box-app';
import {
  type DashRoutinesPlace,
  useDashHolds,
  useDashRunDetail,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import {
  Activity,
  BellRing,
  Blinds,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Clock,
  EvCharger,
  Fan,
  Gauge,
  House,
  Info,
  Lightbulb,
  type LucideIcon,
  Plug,
  Power,
  Repeat,
  Sprout,
  Sunrise,
  Sunset,
  Thermometer,
  Timer,
  Users,
  Zap,
} from 'lucide-react';
import { Fragment, type ReactNode, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalDescription, ModalTitle } from '../../components/Modal';
import { useHomeRulesHere } from '../homeBox/homeRulesContext';
import { useHomeBoxHere } from '../homeBoxApp/context';
import type { DashCtx } from './dashboardSections';
import r from './RoutineWidgets.module.css';

/** The Automation activity or Temporary changes widget, as its kind says. */
export function RoutineWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  if (widget.kind === 'activity') return <ActivityCard title={widget.title ?? null} ctx={ctx} />;
  if (widget.kind === 'holds') return <HoldsCard title={widget.title ?? null} ctx={ctx} />;
  return null;
}

/* The card ------------------------------------------------------------------------------------------------------ */

function Card({
  icon,
  title,
  side,
  kind,
  children,
}: {
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  kind: string;
  children: ReactNode;
}) {
  return (
    <section className={r.card} data-dash-widget={kind}>
      <div className={r.head}>
        <Icon icon={icon} size={21} className={r.headIcon} />
        <h2 className={r.title}>{title}</h2>
        {side ? <div className={r.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Quiet({ icon, text, alert = false }: { icon: LucideIcon; text: string; alert?: boolean }) {
  return (
    <div className={r.quiet} role={alert ? 'alert' : undefined}>
      <Icon icon={icon} size={16} />
      <span>{text}</span>
    </div>
  );
}

/* Automation activity ------------------------------------------------------------------------------------------- */

const RUN_ICON: Record<DashRunGlyph, LucideIcon> = {
  sunrise: Sunrise,
  sunset: Sunset,
  clock: Clock,
  repeat: Repeat,
  start: Power,
  reading: Gauge,
  mode: House,
  people: Users,
  alert: BellRing,
  button: CircleDot,
  program: Zap,
};

/** The automations, as the Automations tab reads them when it is around, else read here. */
function useActivityRules(ctx: DashCtx) {
  const here = useHomeBoxHere();
  const shared = useHomeRulesHere();
  const spoken = !!here && homeRulesSpoken(here.version);
  const own = useHomeRules(spoken && !shared ? ctx.app : null, { enabled: spoken && !shared });
  const rules = shared?.rules ?? own;
  const o: HomeRulesOptions = useMemo(
    () => ({ ...ctx.o, ...(shared ? { names: shared.o.names } : {}) }),
    [ctx.o, shared],
  );
  return { spoken: spoken || !!shared, rules, o };
}

function ActivityCard({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const w = dashRoutinesWords(ctx.o.locale).activity;
  const { spoken, rules, o } = useActivityRules(ctx);
  const [open, setOpen] = useState<DashRunRow | null>(null);
  const view = useMemo(() => (rules.data ? dashActivityView(rules.data.rules, o) : null), [rules.data, o]);
  let body: ReactNode;
  if (!spoken) body = <Quiet icon={Info} text={w.unsupported} />;
  else if (view?.rows.length)
    body = (
      <div>
        {view.rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className={r.item}
            onClick={() => setOpen(row)}
            aria-label={fillWords(w.open, { name: row.name })}
            data-dash-run={row.run}
          >
            <Icon icon={RUN_ICON[row.glyph]} size={21} className={cx(r.icon, row.warn && r.warnIcon)} />
            <span className={r.grow}>
              <b className={r.name}>{row.name}</b>
              <small className={cx(r.small, row.warn && r.warnText)}>{row.line}</small>
            </span>
            <small className={r.time}>{row.time}</small>
            <Icon icon={ChevronRight} size={16} className={r.chev} />
          </button>
        ))}
      </div>
    );
  else if (view) body = <Quiet icon={Activity} text={w.empty} />;
  else if (rules.isError) body = <Quiet icon={CircleAlert} text={w.failed} alert />;
  else body = <Quiet icon={Clock} text={w.loading} />;
  return (
    <Card icon={Activity} title={title ?? w.title} side={view?.today ? w.today : null} kind="activity">
      {body}
      <RunSheet ctx={ctx} o={o} row={open} onClose={() => setOpen(null)} />
    </Card>
  );
}

/** One run: when and how it went, what the automation does, and what this run sent. */
function RunSheet({
  ctx,
  o,
  row,
  onClose,
}: {
  ctx: DashCtx;
  o: HomeRulesOptions;
  row: DashRunRow | null;
  onClose: () => void;
}) {
  const w = dashRoutinesWords(ctx.o.locale).activity.detail;
  const detail = useDashRunDetail(ctx.app, row ? { rule: row.rule, run: row.run } : null, o);
  const v = detail.view;
  return (
    <Modal open={row !== null} onOpenChange={(next) => (next ? null : onClose())}>
      {row ? (
        <div className={r.sheet} data-dash-run-sheet={row.run}>
          <ModalTitle>{row.name}</ModalTitle>
          <ModalDescription className={cx(r.sheetHead, (v?.warn ?? row.warn) && r.warnText)}>
            {v?.head ?? `${row.time} · ${row.line}`}
          </ModalDescription>
          {v ? (
            <>
              <div>
                <div className={r.label}>{w.says}</div>
                <p>{v.says}</p>
              </div>
              <div>
                <div className={r.label}>{w.sent}</div>
                {v.sent.length ? (
                  <ul className={r.sent}>
                    {v.sent.map((s) => (
                      <li key={`${s.text}|${s.state}`}>
                        <span className={cx(s.warn && r.warnText)}>{s.text}</span>
                        <span className={r.sentState}>{s.state}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{w.nothing}</p>
                )}
              </div>
            </>
          ) : detail.failed ? (
            <Quiet icon={CircleAlert} text={w.failed} alert />
          ) : detail.gone ? (
            <p>{w.gone}</p>
          ) : (
            <p role="status">{w.loading}</p>
          )}
          <div className={r.steps}>
            <button type="button" className={cx(r.btn, r.solid)} onClick={onClose}>
              {w.done}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/* Temporary changes --------------------------------------------------------------------------------------------- */

const HOLD_ICON: Record<DashHoldGlyph, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  charging: EvCharger,
  plug: Plug,
  ventilation: Fan,
  water: Sprout,
  other: CircleDot,
};

/** The open Home box as Temporary changes reads it; null on a Whombat's own Home. */
function useRoutinesPlace(): DashRoutinesPlace | null {
  const here = useHomeBoxHere();
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version,
            role: here.role,
            route: open?.route ?? null,
            connected: open !== null,
            session,
          }
        : null,
    [here, open, session],
  );
}

function HoldsCard({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const w = dashRoutinesWords(ctx.o.locale).holds;
  const place = useRoutinesPlace();
  const holds = useDashHolds(place, ctx.o);
  const off = ctx.canSwitch === false;
  const ids = useId();
  const [first, ...rest] = holds.rows;
  // Live and rehearsed holds listed together: each rehearsed row says so itself, as one note for the card would also
  // cover the live ones.
  const mixed = holds.rehearsal && holds.rows.some((row) => !row.rehearsal);
  // Home's question shows with the hold it asks about, in place of that hold's buttons; its key is `<row>:<choice>`.
  const asks = (row: DashHoldRow) =>
    holds.ask !== null && (holds.ask.key === `${row.key}:resume` || holds.ask.key === `${row.key}:extend`);
  const noteId = (i: number) => `${ids}-rehearsal-${i}`;
  const footId = `${ids}-rehearsal`;
  const note = (i: number) =>
    mixed && holds.rows[i]?.rehearsal ? (
      <small className={r.rehearsed} id={noteId(i)}>
        <Icon icon={Info} size={14} />
        {w.rehearsal}
      </small>
    ) : null;
  const actions = (row: DashHoldRow, i: number) => {
    // A rehearsed hold's buttons also say, to a screen reader, that nothing is switched.
    const described = row.rehearsal ? (mixed ? noteId(i) : footId) : undefined;
    return (
      <>
        {row.resume ? (
          <button
            type="button"
            className={r.btn}
            disabled={off || holds.busy !== null}
            aria-busy={holds.busy === `${row.key}:resume`}
            aria-label={fillWords(w.resumeOf, { name: row.name })}
            aria-describedby={described}
            onClick={() => row.resume && holds.press(row, row.resume)}
            data-dash-hold-resume={row.key}
          >
            {w.resume}
          </button>
        ) : null}
        {row.extend ? (
          <button
            type="button"
            className={r.btn}
            disabled={off || holds.busy !== null}
            aria-busy={holds.busy === `${row.key}:extend`}
            aria-label={fillWords(w.extendOf, { name: row.name })}
            aria-describedby={described}
            onClick={() => row.extend && holds.press(row, row.extend)}
            data-dash-hold-extend={row.key}
          >
            {w.extend}
          </button>
        ) : null}
      </>
    );
  };
  const question = holds.ask ? (
    <div className={r.ask} data-dash-hold-ask={holds.ask.key}>
      <p>{holds.ask.text}</p>
      <div className={r.steps}>
        <button
          type="button"
          className={cx(r.btn, r.solid)}
          disabled={off}
          onClick={() => void holds.confirm()}
        >
          {holds.ask.confirm}
        </button>
        <button type="button" className={r.btn} onClick={holds.cancel}>
          {holds.ask.cancel}
        </button>
      </div>
    </div>
  ) : null;
  let body: ReactNode;
  if (holds.status === 'older') body = <Quiet icon={Info} text={w.unsupported} />;
  else if (first)
    body = (
      <>
        <div className={r.hold} data-dash-hold={first.key}>
          <Icon icon={HOLD_ICON[first.glyph]} size={22} className={cx(r.icon, first.lit && r.lit)} />
          <span className={r.grow}>
            <b className={r.name}>{first.name}</b>
            <small className={r.small}>{first.line}</small>
            {note(0)}
          </span>
        </div>
        <div className={r.big}>{first.until}</div>
        {first.resumes ? <small className={r.small}>{first.resumes}</small> : null}
        {asks(first) ? (
          question
        ) : first.resume || first.extend ? (
          // Alone, its buttons sit at the card's foot; above other holds, they stay with it.
          <div className={cx(r.bottom, rest.length > 0 && r.near)}>{actions(first, 0)}</div>
        ) : null}
        {rest.length ? (
          <div className={r.more}>
            {rest.map((row, i) => (
              <Fragment key={row.key}>
                <div className={r.item} data-dash-hold={row.key}>
                  <Icon icon={HOLD_ICON[row.glyph]} size={21} className={cx(r.icon, row.lit && r.lit)} />
                  <span className={r.grow}>
                    <b className={r.name}>{row.name}</b>
                    <small className={r.small}>
                      {row.line} · {row.until}
                    </small>
                    {note(i + 1)}
                  </span>
                  {!asks(row) && (row.resume || row.extend) ? (
                    <div className={r.steps}>{actions(row, i + 1)}</div>
                  ) : null}
                </div>
                {asks(row) ? question : null}
              </Fragment>
            ))}
          </div>
        ) : null}
      </>
    );
  else if (holds.status === 'failed') body = <Quiet icon={CircleAlert} text={w.failed} alert />;
  else if (holds.status === 'loading') body = <Quiet icon={Clock} text={w.loading} />;
  else
    body = (
      <div className={r.item}>
        <Icon icon={CircleCheck} size={21} className={cx(r.icon, r.ok)} />
        <span className={r.grow}>
          <b className={r.name}>{w.none}</b>
          <small className={r.small}>{w.noneLine}</small>
        </span>
      </div>
    );
  return (
    <Card icon={Timer} title={title ?? w.title} kind="holds">
      {body}
      <p className={r.status} role="status">
        {holds.notice ?? ''}
      </p>
      {holds.rehearsal && !mixed ? (
        <div className={r.footWrap}>
          <div className={r.foot} id={footId}>
            <Icon icon={Info} size={16} />
            {w.rehearsal}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
