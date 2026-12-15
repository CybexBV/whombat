/**
 * Small parts the move from Home Assistant's page and its Shadow and Take over screens share: the Home Assistant mark,
 * a state chip, and what every step is given.
 */
import { BrandMark } from '@whombat/brand/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeMigrateFlowStep,
  type HomeMigrateWords,
  homeMigrateStepsView,
} from '@whombat/client/home-box-app';
import { Check, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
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
