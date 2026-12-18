/**
 * A rule's burst on the web (Home API 2.37, `RuleRow.burst`; the words and what they say in
 * `@whombat/client/home-box`'s `homeRuleBurstView`): one run of a part of the rule could send more commands at once
 * than routines may, so the Home box refuses that run before its first command and won't switch the rule on. Under the
 * rule's row a note in the rule's amber says which part, how many, the limit and its window, what it means now and what
 * to do, with Edit to fix for those who can; on the rule's page a card says the same with the repair's steps. The
 * switch can't go on meanwhile; it says why and still goes off. Nothing here paces, changes or switches anything by
 * itself: the person edits, reviews and saves the repair as any change.
 */
import { Link } from '@tanstack/react-router';
import { type HomeRuleBurstView, homeRuleBurstWords } from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/localeWords';
import b from './HomeRuleBurst.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';

/** The ids the switch and the note share: the switch is described by why it won't go on. */
export function useRuleBurstIds() {
  const id = useId();
  return { note: `home-rule-burst-${id}`, why: `home-rule-burst-why-${id}` };
}

/** Why the switch won't go on, read with the switch and drawn nowhere else. */
export function RuleBurstWhy({ id, view }: { id: string; view: HomeRuleBurstView }) {
  if (!view.blocked) return null;
  return (
    <span id={id} className={b.hidden}>
      {view.blocked}
    </span>
  );
}

/**
 * The note under a rule's row: the heading, what is over, what it means now and what to do, and Edit to fix where the
 * reader can change this rule here (`editTo`).
 */
export function RuleBurstNote({
  id,
  view,
  name,
  editTo,
}: {
  id: string;
  view: HomeRuleBurstView;
  name: string;
  editTo: string | null;
}) {
  const w = useLocaleWords(homeRuleBurstWords);
  return (
    <div
      id={id}
      className={cx(x.note, b.note)}
      data-home-rule-burst={view.part}
      data-home-rule-burst-device={view.perDevice ? '' : undefined}
    >
      <Icon icon={TriangleAlert} size={15} />
      <div className={b.text}>
        <b className={b.title}>{view.title}</b>
        <span>{[view.over, view.effect, view.repairLine, view.offStill].filter(Boolean).join(' ')}</span>
        {editTo && view.repair === 'edit' ? (
          <Link
            to={editTo as never}
            className={cx(styles.btn, styles.small, styles.grows, b.fix)}
            aria-label={fillWords(w.editSpoken, { name })}
            data-home-rule-burst-edit=""
          >
            {w.edit}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The card on a rule's page, first under its state: what is over and what it means now, then the repair's steps and
 * Edit to fix for those who can make it here, or the one thing they can do instead.
 */
export function RuleBurstCard({
  id,
  view,
  name,
  editTo,
}: {
  id: string;
  view: HomeRuleBurstView;
  name: string;
  editTo: string | null;
}) {
  const w = useLocaleWords(homeRuleBurstWords);
  const title = `${id}-title`;
  return (
    <section
      id={id}
      className={cx(styles.card, b.card)}
      aria-labelledby={title}
      data-home-rule-burst-card={view.part}
      data-home-rule-burst-device={view.perDevice ? '' : undefined}
    >
      <div className={styles.ch}>
        <span className={cx(styles.ic, x.icWarn)} aria-hidden="true">
          <Icon icon={TriangleAlert} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={title}>{view.title}</h3>
          <small className={b.part}>“{view.partName}”</small>
        </div>
      </div>
      <div className={b.body}>
        <p>{view.over}</p>
        <p data-home-rule-burst-effect={view.blocked ? 'off' : 'on'}>
          {view.offStill ? `${view.effect} ${view.offStill}` : view.effect}
        </p>
        {view.repairSteps.length ? (
          <ul className={b.steps} data-home-rule-burst-steps="">
            {view.repairSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        ) : (
          <p data-home-rule-burst-repair={view.repair}>{view.repairLine}</p>
        )}
        {view.repair === 'edit' ? <p className={b.quiet}>{view.repairNote}</p> : null}
        {editTo && view.repair === 'edit' ? (
          <div className={b.acts}>
            <Link
              to={editTo as never}
              className={cx(styles.btn, styles.grows, x.pri)}
              aria-label={fillWords(w.editSpoken, { name })}
              data-home-rule-burst-edit=""
            >
              {w.edit}
            </Link>
          </div>
        ) : null}
      </div>
    </section>
  );
}
