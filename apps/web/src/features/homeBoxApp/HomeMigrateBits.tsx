/**
 * Small parts the move from Home Assistant's page and its Shadow and Take over screens share: the Home Assistant mark,
 * a state chip, and what every step is given.
 */
import { BrandMark } from '@whombat/brand/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeMigrateFlowStep,
  type HomeMigrateSplit,
  type HomeMigrateWords,
  homeMigratePrevStep,
  homeMigrateProblemText,
  homeMigrateStepsView,
  homeMoveInWords,
  type MigrationStep,
} from '@whombat/client/home-box-app';
import { useHomeMigrationSet, type useHomeMoveRestart } from '@whombat/client/home-box-app/react';
import { Check, ChevronLeft, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import type { HomeBoxHere } from './context';
import m from './HomeMigrate.module.css';

/** The Home Assistant mark, in its maker's blue. */
export function HaMark({ size }: { size: number }) {
  return <BrandMark mark="homeassistant" size={size} />;
}

/** A state, as the reference draws it: works, a warning, or plain. */
export function Chip({
  tone,
  children,
  busy = false,
}: {
  tone: 'ok' | 'warn' | 'plain';
  children: ReactNode;
  busy?: boolean;
}) {
  return (
    <span
      className={cx(
        m.chip,
        tone === 'ok' && m.chipOk,
        tone === 'warn' && m.chipWarn,
        tone === 'plain' && m.chipPlain,
      )}
    >
      {busy ? <span className={m.spin} aria-hidden="true" /> : null}
      {tone === 'ok' ? <span className={cx(m.st, m.stOk)} aria-hidden="true" /> : null}
      {tone === 'warn' ? <Icon icon={TriangleAlert} size={14} /> : null}
      {children}
    </span>
  );
}

/** What every step and screen of the move is given. */
export interface Ctx {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  w: HomeMigrateWords;
  later: () => void;
  /** The AI move is a step of the move here (owners and admins, Home API 2.14): five steps, Sort it out third. */
  sort?: boolean;
  /** The move is past Sort it out's place (Shadow, or choosing): it shows without the stepper and leads back. */
  after?: boolean;
}

/** A step's head: the kicker, its title, the line under it, and the stepper (on a phone, “Step 2 of 4” over bars). */
export function StepsHead({
  ctx,
  step,
  title,
  lead,
  sub,
  titleClass,
}: {
  ctx: Ctx;
  step: HomeMigrateFlowStep;
  title: string;
  lead?: string | null;
  sub?: string | null;
  titleClass?: string;
}) {
  const v = homeMigrateStepsView(step, ctx.o, !!ctx.sort);
  return (
    <>
      <p className={m.kick}>
        <HaMark size={14} />
        {v.kick}
      </p>
      <div className={m.top}>
        <h1 className={cx(m.title, titleClass)}>{title}</h1>
      </div>
      {lead ? <p className={m.lead}>{lead}</p> : null}
      {sub ? <p className={m.sub}>{sub}</p> : null}
      {ctx.after ? null : <Stepper ctx={ctx} v={v} />}
    </>
  );
}

function Stepper({ ctx, v }: { ctx: Ctx; v: ReturnType<typeof homeMigrateStepsView> }) {
  return (
    <>
      <ol className={cx(m.stepper, ctx.sort && m.stepper5)} aria-label={v.kick}>
        {v.steps.map((s) => (
          <li
            key={s.step}
            className={cx(s.state === 'done' && m.stepDone)}
            aria-current={s.state === 'now' ? 'step' : undefined}
          >
            <i aria-hidden="true">{s.state === 'done' ? <Icon icon={Check} size={14} /> : s.n}</i>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
      <div className={m.pstep}>
        <small>
          {v.stepOf} · <b>{v.now}</b>
        </small>
        <div className={m.bars} aria-hidden="true">
          {v.steps.map((s) => (
            <i key={s.step} className={cx(s.state === 'done' && m.barDone, s.state === 'now' && m.barNow)} />
          ))}
        </div>
      </div>
    </>
  );
}

/** The foot of a step: Back, a note, Later and the step's own button; on a phone the button first. */
export function WizFoot({
  ctx,
  step,
  primary,
  note,
  busy = false,
  disabled = false,
  onBack,
}: {
  ctx: Ctx;
  step: MigrationStep;
  primary: { label: string; onClick: () => void } | null;
  note?: string | null;
  busy?: boolean;
  disabled?: boolean;
  /** Back goes elsewhere than the Home box's step before: Rooms and devices back to Sort it out. */
  onBack?: () => void;
}) {
  const set = useHomeMigrationSet(ctx.here.app);
  const toast = useToast();
  const prev = homeMigratePrevStep(step);
  const back = onBack
    ? onBack
    : prev
      ? () =>
          set.mutate(
            { do: 'step', step: prev },
            { onError: (e) => toast.show(homeMigrateProblemText(e, ctx.o)) },
          )
      : null;
  const backBtn = (wide: boolean) =>
    back ? (
      <button
        type="button"
        className={cx(m.btn, wide ? m.lg : m.ghost)}
        onClick={back}
        disabled={set.isPending}
        data-home-migrate-back=""
      >
        <Icon icon={ChevronLeft} size={16} />
        {ctx.w.back}
      </button>
    ) : null;
  const laterBtn = (wide: boolean) => (
    <button
      type="button"
      className={cx(m.btn, m.ghost, wide && m.lg)}
      onClick={ctx.later}
      title={ctx.w.laterNote}
      data-home-migrate-later=""
    >
      {ctx.w.later}
    </button>
  );
  return (
    <div className={m.foot}>
      <span className={m.footWide}>{backBtn(true)}</span>
      {note ? <span className={m.footNote}>{note}</span> : null}
      <span className={cx(m.spacer, m.footWide)} />
      <span className={m.footWide}>{laterBtn(true)}</span>
      {primary ? (
        <button
          type="button"
          className={cx(m.btn, m.lg, m.pri)}
          onClick={primary.onClick}
          disabled={busy || disabled}
          aria-busy={busy || undefined}
          data-home-migrate-continue=""
        >
          {primary.label}
        </button>
      ) : null}
      <div className={m.frow}>
        {backBtn(false)}
        <span className={m.spacer} />
        {laterBtn(false)}
      </div>
    </div>
  );
}

export function Frame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={m.scroll}>
      <div className={cx(m.page, wide && m.wide)} data-home-migrate-page="">
        {children}
      </div>
    </div>
  );
}

export function RestartConfirm({
  ctx,
  flow,
  cancel,
}: {
  ctx: Ctx;
  flow: ReturnType<typeof useHomeMoveRestart>;
  cancel: () => void;
}) {
  const words = homeMoveInWords(ctx.o.locale).restart;
  return (
    <div data-home-migrate-restart-confirm="">
      <p className={m.kick}>
        <HaMark size={14} />
        {ctx.w.kick}
      </p>
      <h1 className={m.title}>{words.title}</h1>
      <p className={m.lead}>{words.body}</p>
      <div className={m.body}>
        <section className={cx(m.card, m.notice)}>
          <strong>{flow.canPick ? words.pick : words.locked}</strong>
          <p className={m.sub}>{words.note}</p>
        </section>
        <div className={m.acts}>
          <button
            type="button"
            className={cx(m.btn, m.lg)}
            disabled={flow.pending}
            onClick={cancel}
            data-home-restart-cancel=""
          >
            {words.cancel}
          </button>
          <button
            type="button"
            className={cx(m.btn, m.lg, m.pri)}
            disabled={flow.pending}
            onClick={flow.begin}
            data-home-restart-begin=""
          >
            {words.confirm}
          </button>
        </div>
      </div>
    </div>
  );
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

/** `KNX 1/3/2`, `Shelly Plug S · 10.100.20.64`: where a device is, as Devices says it. */
export function homeWhere(maker: string, where: string): string {
  const name = maker === 'knx' ? 'KNX' : maker.charAt(0).toUpperCase() + maker.slice(1);
  if (where.toLowerCase().startsWith(name.toLowerCase())) return where;
  return `${name} ${where}`;
}

export function splitEntity(text: string, entity: string): HomeMigrateSplit {
  const at = text.indexOf('{entity}');
  if (at < 0) return { before: text, hole: '', after: '' };
  return { before: text.slice(0, at), hole: entity, after: text.slice(at + 8) };
}
