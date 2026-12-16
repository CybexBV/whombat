/**
 * A project's goal: the outcome it works toward, how the person will know it is done, and an optional day, in the
 * person's time zone. On the project's page it is set, changed, marked achieved, reopened and cleared; on its card on
 * All projects it shows as one line. The assistant plans toward it; it grants no permission to start anything.
 *
 * The goal shares the board's revision with the roadmap, the queue and the notes, which change often. A save made on an
 * older board goes through when the goal itself didn't change meanwhile; when it did, the person's words stay in the
 * form and the next save uses them.
 */
import { useManageProject } from '@whombat/client/react';
import type { ProjectBoard, ProjectGoal } from '@whombat/core';
import { Check, Target } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { useToast } from '../../components/Toast';
import { dayLabel, goalDue, isConflict } from './boardModel';
import s from './Goal.module.css';
import { type PlaceWords, pressFailed } from './parts';

/** The contract's longest outcome and success words. */
const OUTCOME_MAX = 240;
const SUCCESS_MAX = 600;

const sameGoal = (a: ProjectGoal | null | undefined, b: ProjectGoal | null | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Where the date stands, in words: days left, today, or how long ago it passed. */
function dueWords(goal: ProjectGoal, today: string, { t, tp, locale }: PlaceWords) {
  const due = goalDue(goal.due, today);
  if (!goal.due || due.kind === 'none') return null;
  const date = dayLabel(goal.due, today, locale);
  if (goal.achieved) return { text: t('cp.goal.due.was', { date }), late: false };
  if (due.kind === 'today') return { text: t('cp.goal.due.today'), late: true };
  if (due.kind === 'ahead')
    return { text: tp('cp.goal.due.ahead', due.days, { date, n: due.days }), late: false };
  return { text: tp('cp.goal.due.past', due.days, { date, n: due.days }), late: true };
}

export function GoalCard({
  burrow,
  codeProjectId,
  board,
  today,
  timeZone,
  words,
}: {
  burrow: string;
  codeProjectId: string;
  board: Pick<ProjectBoard, 'goal' | 'revision'>;
  /** The project's calendar day (`2026-12-16`), in the person's time zone. */
  today: string;
  timeZone: string;
  words: PlaceWords;
}) {
  const { t } = words;
  const toast = useToast();
  const manage = useManageProject(burrow, codeProjectId);
  const [editing, setEditing] = useState(false);
  const goal = board.goal ?? null;

  const save = async (next: ProjectGoal | null, done: string): Promise<boolean> => {
    try {
      await manage.mutateAsync({ revision: board.revision, action: 'goal', goal: next });
      toast.show(done);
      return true;
    } catch (err) {
      toast.show(isConflict(err) ? t('cp.road.conflict') : pressFailed(err, t('cp.failed')));
      return false;
    }
  };

  if (editing) {
    return (
      <section className={cx(s.goal, s.editing)} aria-labelledby="cp-goal" data-goal="editing">
        <h2 className={s.label} id="cp-goal">
          {t('cp.goal.title')}
        </h2>
        <GoalForm
          burrow={burrow}
          codeProjectId={codeProjectId}
          board={board}
          timeZone={timeZone}
          words={words}
          onDone={() => setEditing(false)}
        />
      </section>
    );
  }

  if (!goal) {
    return (
      <section className={cx(s.goal, s.empty)} aria-labelledby="cp-goal" data-goal="none">
        <span className={s.icon} aria-hidden="true">
          <Icon icon={Target} size={18} />
        </span>
        <div className={s.emptyText}>
          <h2 className={s.label} id="cp-goal">
            {t('cp.goal.title')}
          </h2>
          <p className={s.emptyLine}>{t('cp.goal.empty')}</p>
        </div>
        <Button size="sm" onClick={() => setEditing(true)}>
          {t('cp.goal.set')}
        </Button>
      </section>
    );
  }

  const due = dueWords(goal, today, words);
  const pending = manage.isPending;
  return (
    <section
      className={cx(s.goal, goal.achieved && s.achieved)}
      aria-labelledby="cp-goal"
      data-goal={goal.achieved ? 'achieved' : 'open'}
    >
      <div className={s.top}>
        <h2 className={s.label} id="cp-goal">
          {t('cp.goal.title')}
        </h2>
        {goal.achieved ? (
          <span className={s.tag}>
            <Icon icon={Check} size={13} />
            {t('cp.goal.achievedTag')}
          </span>
        ) : null}
        {due ? <span className={cx(s.due, due.late && s.late)}>{due.text}</span> : null}
      </div>
      <p className={s.outcome}>{goal.outcome}</p>
      {goal.success.trim() ? (
        <p className={s.success}>
          <span className={s.successLabel}>{t('cp.goal.doneWhen')}</span> {goal.success}
        </p>
      ) : null}
      <div className={s.acts}>
        {goal.achieved ? (
          <>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => void save({ ...goal, achieved: false }, t('cp.goal.reopened'))}
            >
              {t('cp.goal.reopen')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => void save(null, t('cp.goal.cleared'))}
            >
              {t('cp.goal.clear')}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" aria-label={t('cp.goal.editSpoken')} onClick={() => setEditing(true)}>
              {t('cp.goal.edit')}
            </Button>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => void save({ ...goal, achieved: true }, t('cp.goal.achieved'))}
            >
              {t('cp.goal.achieve')}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

function GoalForm({
  burrow,
  codeProjectId,
  board,
  timeZone,
  words,
  onDone,
}: {
  burrow: string;
  codeProjectId: string;
  board: Pick<ProjectBoard, 'goal' | 'revision'>;
  timeZone: string;
  words: PlaceWords;
  onDone: () => void;
}) {
  const { t } = words;
  const toast = useToast();
  const ids = useId();
  const manage = useManageProject(burrow, codeProjectId);
  // The goal the person started from: when the saved one differs at save time, someone changed it meanwhile.
  const [base, setBase] = useState<ProjectGoal | null>(board.goal ?? null);
  const [outcome, setOutcome] = useState(base?.outcome ?? '');
  const [success, setSuccess] = useState(base?.success ?? '');
  const [due, setDue] = useState(base?.due ?? '');
  const [note, setNote] = useState<string | null>(null);
  const ready = outcome.trim().length > 0;

  const send = async (goal: ProjectGoal | null, done: string) => {
    const saved = board.goal ?? null;
    if (!sameGoal(saved, base)) {
      // Someone changed it meanwhile: keep the person's words, say so, and let the next save use them.
      setBase(saved);
      setNote(t('cp.goal.changed'));
      return;
    }
    try {
      await manage.mutateAsync({ revision: board.revision, action: 'goal', goal });
      toast.show(done);
      onDone();
    } catch (err) {
      if (isConflict(err)) setNote(t('cp.goal.changed'));
      else toast.show(pressFailed(err, t('cp.failed')));
    }
  };

  return (
    <form
      className={s.form}
      data-goal-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        void send(
          {
            outcome: outcome.trim(),
            success: success.trim(),
            due: due || null,
            // Only an open goal is edited: a changed goal is one to work toward again.
            achieved: false,
          },
          t('cp.goal.saved'),
        );
      }}
    >
      {note ? (
        <p className={s.note} role="status">
          {note}
        </p>
      ) : null}
      <fieldset disabled={manage.isPending}>
        <div className={s.field}>
          <label htmlFor={`${ids}-outcome`} className={s.fieldLabel}>
            {t('cp.goal.form.outcome')}
          </label>
          <Input
            id={`${ids}-outcome`}
            className={s.input}
            value={outcome}
            maxLength={OUTCOME_MAX}
            required
            placeholder={t('cp.goal.form.outcomeHint')}
            onChange={(e) => setOutcome(e.target.value)}
          />
        </div>
        <div className={s.field}>
          <label htmlFor={`${ids}-success`} className={s.fieldLabel}>
            {t('cp.goal.form.success')}
          </label>
          <textarea
            id={`${ids}-success`}
            className={s.textarea}
            value={success}
            maxLength={SUCCESS_MAX}
            rows={2}
            placeholder={t('cp.goal.form.successHint')}
            onChange={(e) => setSuccess(e.target.value)}
          />
        </div>
        <div className={s.field}>
          <label htmlFor={`${ids}-due`} className={s.fieldLabel}>
            {t('cp.goal.form.due')}
          </label>
          <div className={s.dateRow}>
            <input
              id={`${ids}-due`}
              type="date"
              className={s.date}
              value={due}
              aria-describedby={`${ids}-due-hint`}
              onChange={(e) => setDue(e.target.value)}
            />
            {due ? (
              <button type="button" className={s.linkButton} onClick={() => setDue('')}>
                {t('cp.goal.form.noDue')}
              </button>
            ) : null}
          </div>
          <p className={s.hint} id={`${ids}-due-hint`}>
            {t('cp.goal.form.dueHint', { timeZone })}
          </p>
        </div>
      </fieldset>
      <div className={s.formActs}>
        <Button size="sm" variant="primary" type="submit" disabled={!ready || manage.isPending}>
          {t('cp.goal.form.save')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('cp.goal.form.cancel')}
        </Button>
        {board.goal ? (
          <Button
            size="sm"
            variant="ghost"
            className={s.remove}
            disabled={manage.isPending}
            onClick={() => void send(null, t('cp.goal.cleared'))}
          >
            {t('cp.goal.form.remove')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The goal on a project's card: its outcome, then its day, or that it was achieved. */
export function GoalLine({ goal, today, words }: { goal: ProjectGoal; today: string; words: PlaceWords }) {
  const { t, locale } = words;
  const due = goalDue(goal.due, today);
  const date = goal.due ? dayLabel(goal.due, today, locale) : null;
  const when = goal.achieved
    ? t('cp.card.goalAchieved')
    : date
      ? due.kind === 'past'
        ? t('cp.card.goalPast', { date })
        : t('cp.card.goalBy', { date })
      : null;
  return (
    <p
      className={cx(
        s.line,
        goal.achieved && s.lineAchieved,
        !goal.achieved && due.kind === 'past' && s.lineLate,
      )}
      data-goal-line={goal.achieved ? 'achieved' : due.kind}
    >
      <Icon icon={goal.achieved ? Check : Target} size={14} className={s.lineIcon} />
      <span className={s.lineText}>
        {t('cp.card.goal', { outcome: goal.outcome })}
        {when ? <span className={s.lineWhen}>{when}</span> : null}
      </span>
    </p>
  );
}
