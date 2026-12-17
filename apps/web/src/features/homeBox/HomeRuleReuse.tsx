/**
 * Reusing a step automation in another room, inline on the automation's own page (Home API 2.20): the owner or admin
 * chooses the room, names the copy and chooses every sensor and control it uses there themselves (none is picked for
 * them, even when there is one), reads the whole copy with what each part became, and saves it while the Home box
 * still holds the review. After saving, the copy is read back from the Home box, which confirms what it controls in the
 * new room (or that it differs from the review); they can undo it or open the copy. The Home box does the work through
 * `useHomeRuleReuse`; this file only draws it, in the words that hook gives.
 */

import { HOME_RULE_REUSE_MINOR, type HomeAppApi } from '@whombat/client/home-box-app';
import { useHomeRuleReuse } from '@whombat/client/home-box-app/react';
import { ArrowRight, Copy, TriangleAlert, Undo2, X } from 'lucide-react';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import s from './HomeRuleReuse.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';

type Reuse = ReturnType<typeof useHomeRuleReuse>;
type Slot = Reuse['slots'][number];

/** Seconds left at which the review's countdown turns to the warning's tone and says so once. */
const REVIEW_LOW_SECONDS = 10;

/** What a screen reader hears once the room's choices are read: what to match there, or that nothing matches. */
function matchesOf(reuse: Pick<Reuse, 'room' | 'slots'>): 'some' | 'none' | null {
  if (!reuse.room || reuse.slots.length === 0) return null;
  return reuse.slots.every((slot) => slot.candidates.length === 0) ? 'none' : 'some';
}

/**
 * Whether the automation's page offers Copy to another room: an owner or admin, in a live session with a Home box
 * that copies automations, on an automation made of steps (one the app can't change here included: the copy is
 * reviewed in full before it is saved).
 */
export function homeRuleReuseShown(at: {
  may: boolean;
  minor: number;
  live: boolean;
  kind: string;
}): boolean {
  return at.may && at.live && at.minor >= HOME_RULE_REUSE_MINOR && at.kind === 'steps';
}

/** The copy's flow for the open automation; mount it keyed by the Home box and the automation. */
export function RuleReuse({
  app,
  rule,
  locale,
  onOpenRule,
}: {
  app: HomeAppApi;
  rule: string;
  /** The page's language tag, as it is (`en`, `nl`). */
  locale: string;
  /** Opens the saved copy's page. */
  onOpenRule: (rule: string) => void;
}) {
  const reuse = useHomeRuleReuse(app, rule, locale);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const { phase } = reuse;
  const open = phase !== 'closed';

  // Each step starts at its heading, so a screen reader hears where it is; a saved or undone copy starts at what
  // happened, so the outcome is the first thing heard. Closing goes back to the button.
  const was = useRef(phase);
  useEffect(() => {
    const before = was.current;
    was.current = phase;
    if (before === phase) return;
    if (phase === 'closed') trigger.current?.focus();
    else (outcome.current ?? heading.current)?.focus();
  }, [phase]);

  // Leaving the page cancels a copy that wasn't saved, as Close does.
  const latest = useRef(reuse);
  latest.current = reuse;
  useEffect(
    () => () => {
      const now = latest.current;
      if (now.phase !== 'closed') now.close();
    },
    [],
  );

  const w = reuse.words;
  const panel = `${id}-panel`;
  return (
    <div className={s.reuse} data-home-rule-reuse={phase}>
      {open ? null : (
        <button
          ref={trigger}
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
          aria-expanded={false}
          aria-controls={panel}
          onClick={reuse.open}
          data-home-rule-reuse-open=""
        >
          <Icon icon={Copy} size={15} />
          {w.copy}
        </button>
      )}
      {open ? (
        <section
          id={panel}
          className={cx(styles.card, s.panel)}
          aria-labelledby={`${id}-title`}
          aria-busy={reuse.busy || phase === 'loading' || undefined}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !reuse.busy) {
              e.stopPropagation();
              reuse.close();
            }
          }}
        >
          <div className={s.head}>
            <span className={styles.ic} aria-hidden="true">
              <Icon icon={Copy} size={18} />
            </span>
            <div className={s.headText}>
              <h3 id={`${id}-title`} ref={heading} tabIndex={-1}>
                {w.title}
              </h3>
              {reuse.source ? (
                <small>
                  {reuse.source}
                  {reuse.origin ? <> · {reuse.origin}</> : null}
                </small>
              ) : null}
            </div>
            <button
              type="button"
              className={s.close}
              aria-label={w.close}
              onClick={reuse.close}
              disabled={reuse.busy}
              data-home-rule-reuse-close=""
            >
              <Icon icon={X} size={18} />
            </button>
          </div>
          {reuse.error ? (
            // A review that ran out is said by the review's own countdown region, so it isn't heard twice.
            <p
              className={cx(x.note, s.error)}
              role={phase === 'review' && reuse.error === w.expired ? undefined : 'alert'}
              data-home-rule-reuse-error=""
            >
              <Icon icon={TriangleAlert} size={15} />
              <span>{reuse.error}</span>
            </p>
          ) : null}
          <Step reuse={reuse} id={id} onOpenRule={onOpenRule} outcome={outcome} />
        </section>
      ) : null}
    </div>
  );
}

/** What the panel shows in each phase. */
function Step({
  reuse,
  id,
  onOpenRule,
  outcome,
}: {
  reuse: Reuse;
  id: string;
  onOpenRule: (rule: string) => void;
  /** The saved or undone line, which takes the focus when it shows. */
  outcome: RefObject<HTMLParagraphElement | null>;
}) {
  const w = reuse.words;
  switch (reuse.phase) {
    case 'loading':
      return (
        <p className={s.quiet} role="status" data-home-rule-reuse-loading="">
          <i className={c.spin} aria-hidden="true" />
          {w.loading}
        </p>
      );
    case 'unavailable':
      return (
        <>
          <p className={s.quiet} role="status">
            {reuse.error ? null : w.unavailable}
          </p>
          <div className={s.acts}>
            <button
              type="button"
              className={styles.btn}
              onClick={reuse.open}
              disabled={reuse.busy}
              data-home-rule-reuse-retry=""
            >
              {w.retry}
            </button>
            <button type="button" className={cx(styles.btn, styles.ghost)} onClick={reuse.close}>
              {w.cancel}
            </button>
          </div>
        </>
      );
    case 'select':
      return <Choose reuse={reuse} id={id} />;
    case 'review':
      return <Review reuse={reuse} id={id} />;
    case 'saved':
      return (
        <>
          <p
            ref={outcome}
            tabIndex={-1}
            className={cx(s.quiet, s.done, s.outcome)}
            data-home-rule-reuse-saved=""
          >
            {w.saved}
          </p>
          {/* What the Home box holds, read back: said as it arrives, and a copy that differs as an alert. */}
          <p className={s.quiet} role="status" data-home-rule-reuse-check={reuse.check ?? ''}>
            {reuse.check === 'checking'
              ? w.checking
              : reuse.check === 'confirmed'
                ? reuse.confirmed
                : reuse.check === 'unknown'
                  ? w.unchecked
                  : ''}
          </p>
          {reuse.check === 'differs' ? (
            <p className={x.note} role="alert" data-home-rule-reuse-differs="">
              <Icon icon={TriangleAlert} size={15} />
              <span>{w.differs}</span>
            </p>
          ) : null}
          <p className={s.quiet}>{w.off}</p>
          <div className={s.acts}>
            {reuse.created ? (
              <button
                type="button"
                className={cx(styles.btn, x.pri)}
                onClick={() => {
                  if (reuse.created) onOpenRule(reuse.created);
                }}
                data-home-rule-reuse-go=""
              >
                {w.openCopy}
                <Icon icon={ArrowRight} size={16} />
              </button>
            ) : null}
            <button
              type="button"
              className={styles.btn}
              onClick={reuse.undo}
              disabled={reuse.busy}
              aria-busy={reuse.busy || undefined}
              data-home-rule-reuse-undo=""
            >
              {reuse.busy ? <i className={c.spin} aria-hidden="true" /> : <Icon icon={Undo2} size={16} />}
              {w.undo}
            </button>
            <button
              type="button"
              className={cx(styles.btn, styles.ghost)}
              onClick={reuse.close}
              disabled={reuse.busy}
            >
              {w.close}
            </button>
          </div>
        </>
      );
    case 'undone':
      return (
        <>
          <p ref={outcome} tabIndex={-1} className={cx(s.quiet, s.outcome)} data-home-rule-reuse-undone="">
            {w.undone}
          </p>
          <div className={s.acts}>
            <button type="button" className={styles.btn} onClick={reuse.close}>
              {w.close}
            </button>
          </div>
        </>
      );
    default:
      return null;
  }
}

/** Choose the room, the name and every sensor and control; nothing is chosen for the person. */
function Choose({ reuse, id }: { reuse: Reuse; id: string }) {
  const w = reuse.words;
  return (
    <div className={s.body}>
      {w.intro ? <p className={s.intro}>{w.intro}</p> : null}
      {reuse.rooms.length === 0 ? (
        <p className={s.quiet} data-home-rule-reuse-no-rooms="">
          {w.noRooms}
        </p>
      ) : (
        <div className={s.fields}>
          <label className={s.field} htmlFor={`${id}-room`}>
            <span className={s.label}>{w.room}</span>
            {/* Stays usable while a room's choices load: a field that turns off under the focus drops it, and arrow
             keys on a closed list change the room at each press. A later choice simply replaces the earlier one. */}
            <select
              id={`${id}-room`}
              className={s.select}
              value={reuse.room}
              onChange={(e) => reuse.chooseRoom(e.target.value)}
              data-home-rule-reuse-room=""
            >
              <option value="" disabled>
                {w.chooseRoom}
              </option>
              {reuse.rooms.map((room) => (
                <option key={room.room} value={room.room}>
                  {room.name}
                </option>
              ))}
            </select>
          </label>
          <label className={s.field} htmlFor={`${id}-name`}>
            <span className={s.label}>{w.name}</span>
            <input
              id={`${id}-name`}
              className={s.input}
              type="text"
              value={reuse.name}
              disabled={reuse.busy}
              autoComplete="off"
              onChange={(e) => reuse.setName(e.target.value)}
              data-home-rule-reuse-name=""
            />
          </label>
        </div>
      )}
      {/* Choosing a room reads its choices below the field: said once they are there, or that nothing matches. */}
      <p className={s.srOnly} role="status" data-home-rule-reuse-matches={matchesOf(reuse) ?? ''}>
        {matchesOf(reuse) === 'none' ? w.empty : matchesOf(reuse) === 'some' ? w.chooseTarget : ''}
      </p>
      {reuse.room && reuse.slots.length ? (
        <div className={s.slots}>
          <h4 className={s.sub}>{w.targets}</h4>
          {reuse.slots.map((slot, i) => (
            <SlotChoice key={slot.from.value} reuse={reuse} slot={slot} group={`${id}-slot-${i}`} />
          ))}
        </div>
      ) : null}
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={reuse.review}
          disabled={!reuse.canReview || reuse.busy}
          aria-busy={reuse.busy || undefined}
          data-home-rule-reuse-review=""
        >
          {reuse.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.review}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={reuse.close}>
          {w.cancel}
        </button>
      </div>
    </div>
  );
}

/** One sensor or control of the original: what it becomes in the room, chosen by hand from every candidate. */
function SlotChoice({ reuse, slot, group }: { reuse: Reuse; slot: Slot; group: string }) {
  const w = reuse.words;
  return (
    <fieldset
      className={s.slot}
      aria-describedby={`${group}-hint`}
      data-home-rule-reuse-slot={slot.from.value}
      data-chosen={slot.selected ? 'yes' : 'no'}
    >
      <legend className={s.legend}>
        <span className={s.from}>{slot.from.name}</span>
        {slot.role ? <small>{slot.role}</small> : null}
      </legend>
      <p id={`${group}-hint`} className={s.hint}>
        {slot.candidates.length ? w.chooseTarget : w.empty}
      </p>
      {slot.candidates.length ? (
        <div className={s.options}>
          {slot.candidates.map((cand) => (
            <label
              key={cand.value}
              className={cx(s.option, cand.conflict && s.conflicted)}
              data-home-rule-reuse-candidate={cand.value}
            >
              <input
                type="radio"
                name={group}
                value={cand.value}
                checked={slot.selected === cand.value}
                disabled={reuse.busy || cand.conflict}
                onChange={() => reuse.choose(slot.from.value, cand.value)}
              />
              <span className={s.optionName}>{cand.name}</span>
              {cand.conflict ? (
                <span className={s.conflict} data-home-rule-reuse-conflict="">
                  <Icon icon={TriangleAlert} size={14} />
                  {w.conflict}
                </span>
              ) : null}
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

/** The whole copy as the Home box would save it, and Save while the Home box still holds the review. */
function Review({ reuse, id }: { reuse: Reuse; id: string }) {
  const w = reuse.words;
  const room = reuse.rooms.find((r) => r.room === reuse.room)?.name ?? reuse.room;
  const expired = reuse.seconds <= 0;
  const low = !expired && reuse.seconds <= REVIEW_LOW_SECONDS;
  // The countdown is said once when it runs low and once when it has run out, never every second; the timer itself
  // stays quiet. Run out is the hook's to say: it doesn't while a save is under way.
  const [warned, setWarned] = useState<number | null>(null);
  useEffect(() => {
    if (low && warned === null) setWarned(reuse.seconds);
  }, [low, warned, reuse.seconds]);
  const ranOut = reuse.error !== null && reuse.error === w.expired;
  const said = ranOut ? w.expired : warned === null ? '' : `${w.expires} ${warned}s`;
  return (
    <div className={s.body}>
      <dl className={s.summary}>
        <div>
          <dt>{w.room}</dt>
          <dd data-home-rule-reuse-review-room="">{room}</dd>
        </div>
        <div>
          <dt>{w.name}</dt>
          <dd data-home-rule-reuse-review-name="">{reuse.name}</dd>
        </div>
      </dl>
      {reuse.slots.length ? (
        <section aria-labelledby={`${id}-map`}>
          <h4 id={`${id}-map`} className={s.sub}>
            {w.targets}
          </h4>
          <table className={s.map}>
            <thead>
              <tr>
                <th scope="col">{w.from}</th>
                <th scope="col">{w.to}</th>
              </tr>
            </thead>
            <tbody>
              {reuse.slots.map((slot) => (
                <tr key={slot.from.value} data-home-rule-reuse-map={slot.from.value}>
                  <td>{slot.from.name}</td>
                  <td>
                    <span className={s.to}>
                      <Icon icon={ArrowRight} size={15} />
                      {slot.candidates.find((cand) => cand.value === slot.selected)?.name ?? slot.selected}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      {reuse.evidence ? (
        <p className={s.evidence} data-home-rule-reuse-evidence="">
          {reuse.evidence}
        </p>
      ) : null}
      <section aria-labelledby={`${id}-steps`}>
        <h4 id={`${id}-steps`} className={s.sub}>
          {w.steps}
        </h4>
        <div className={s.lines} data-home-rule-reuse-lines="">
          {reuse.lines.map((line, i) => (
            // The lines are a fixed whole: their order and indentation are what the copy does.
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat and never move.
            <div key={i} className={s.line}>
              {line || '\u00a0'}
            </div>
          ))}
        </div>
      </section>
      <p className={s.timing}>
        {reuse.timing ? <span>{reuse.timing}</span> : null}
        <span
          id={`${id}-timer`}
          role="timer"
          className={cx(s.timer, (expired || low) && s.timerLow)}
          data-home-rule-reuse-timer=""
        >
          {`${w.expires} ${Math.max(0, reuse.seconds)}s`}
        </span>
      </p>
      <span
        className={s.srOnly}
        role="status"
        data-home-rule-reuse-expiring={ranOut ? 'expired' : warned === null ? '' : 'yes'}
      >
        {said}
      </span>
      <p className={s.quiet}>{w.off}</p>
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={reuse.save}
          disabled={!reuse.canSave || reuse.busy || expired}
          aria-busy={reuse.busy || undefined}
          aria-describedby={`${id}-timer`}
          data-home-rule-reuse-save=""
        >
          {reuse.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.save}
        </button>
        <button type="button" className={styles.btn} onClick={reuse.back} disabled={reuse.busy}>
          {w.back}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.ghost)}
          onClick={reuse.close}
          disabled={reuse.busy}
        >
          {w.cancel}
        </button>
      </div>
    </div>
  );
}
