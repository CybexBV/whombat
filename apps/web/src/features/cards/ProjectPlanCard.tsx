import { type ProjectPlan, planFocus, planFrame, projectPlanCard, projectPlanWords } from '@whombat/client';
import { type PlanStep, stepGoesAhead } from '@whombat/core/domain';
import { Check } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { currentLocale } from '../../i18n/provider';
import { goAheadText } from '../plans/planModel';
import styles from './Card.module.css';
import { FrameButton, frameStyles as f } from './CardFrame';
import { useCardStill } from './cardLook';
import s from './ProjectPlanCard.module.css';
import { CardLink, type NavigateHandler } from './parts';

/**
 * A software project's plan in the chat (Whombat docs/decisions/projects.md): the project's start and end, never a
 * second live status (the strip on top of the thread says what is being done now). What it is, where and what for, who
 * builds and reviews it, and one way to the whole project. Before the Go ahead it lists the roadmap's steps for the
 * person to read, with Go ahead on the step that waits for their word, as on any plan; once it ended, how it ended.
 */
export function ProjectPlanCard({
  plan,
  onNavigate,
  planHref,
  onGoAhead,
  goingAhead,
}: {
  plan: ProjectPlan;
  onNavigate?: NavigateHandler | undefined;
  /** “Open project”: the project's pane over this conversation (`?plan=<id>`); hidden when null. */
  planHref?: string | null | undefined;
  /** Go ahead on a step waiting for the person's word: the roadmap's approval, or a step's design. */
  onGoAhead?: ((step: PlanStep) => void) | undefined;
  goingAhead?: string | null | undefined;
}) {
  const locale = currentLocale();
  const words = projectPlanWords(locale);
  const still = useCardStill();
  const view = projectPlanCard(plan, locale);
  const focus = planFocus(plan, locale);
  const gate = !still && focus?.kind === 'gate' && onGoAhead && stepGoesAhead(focus.step) ? focus.step : null;
  const busy = !!gate && goingAhead === gate.id;
  const open = planHref && !still ? planHref : null;
  // A step waiting for the person's word while the work runs (a design to approve): what Go ahead says yes to.
  const gateLine = gate && !view.roadmap ? planFrame(plan, '', locale).sentence : null;
  return (
    <section
      className={cx(styles.card, s.card)}
      aria-label={view.title}
      data-card="plan"
      data-project-plan={plan.project.state}
      data-still={still || undefined}
    >
      <div className={s.kindRow}>
        <SectionLabel className={s.kind}>{view.kind}</SectionLabel>
        {view.roadmap && (
          <span className={s.state} data-tone={view.tone}>
            {view.state}
          </span>
        )}
      </div>
      <h3 className={s.title}>{view.title}</h3>
      {view.goal && <p className={s.goal}>{view.goal}</p>}
      {view.roadmap && view.roadmap.length > 0 && (
        <ol className={s.roadmap} data-project-roadmap="">
          {view.roadmap.map((r) => (
            <li key={r.n} className={s.step}>
              <span className={s.n} aria-hidden="true">
                {r.n}
              </span>
              <span className={s.stepText}>
                <span className={s.stepTitle}>{r.title}</span>
                {r.who && <span className={s.who}>{r.who}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {view.outcome && (
        <p className={s.outcome} data-project-outcome={plan.project.state}>
          {plan.project.state === 'finished' && <Icon icon={Check} size={14} className={s.tick} />}
          {view.outcome}
        </p>
      )}
      {gateLine && (
        <p className={s.gate} data-project-gate="">
          {gateLine}
        </p>
      )}
      <div className={s.row}>
        <span className={s.meta}>{view.meta}</span>
        {(gate || open) && (
          <span className={s.actions}>
            {gate && (
              <FrameButton
                main
                className={s.button}
                disabled={busy}
                aria-label={`${goAheadText()}: ${gate.title}`}
                onClick={() => onGoAhead?.(gate)}
              >
                {busy ? `${goAheadText()}…` : goAheadText()}
              </FrameButton>
            )}
            {open && (
              <CardLink
                href={open}
                onNavigate={onNavigate}
                className={cx(f.button, gate ? f.other : f.main, s.button)}
                data-plan-open=""
              >
                {words.open}
              </CardLink>
            )}
          </span>
        )}
      </div>
    </section>
  );
}
