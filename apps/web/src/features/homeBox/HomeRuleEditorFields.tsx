/**
 * The pieces of the web's automation and scene editors (`HomeRuleEditor.tsx`): value pickers by room, tests, values to
 * set within their range, days and numbers, each part of a rule with its kind and its moving and removing, the cards and
 * the Home box's preview. Words and checks are `@whombat/client/home-box`'s.
 */

import {
  type HomeControlValue as ControlValue,
  formatHomeStateWord,
  HOME_DO_KINDS,
  HOME_RULE_LIMITS,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfOneForm,
  type HomeRuleEditorWords,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankTest,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeEditorChoices,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormProblemText,
  homeRangeText,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeValueLabel,
  homeWeekdays,
} from '@whombat/client/home-box';
import { type HomeDraftState, useHomeScenes } from '@whombat/client/home-box-app/react';
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import styles from './HomeSection.module.css';
import { useHomeRulesHere } from './homeRulesContext';

export type EW = HomeRuleEditorWords;

/** What the editors offer: the Home box's devices by room, and its scenes. */
export function useEditorChoices(): HomeEditorChoices | null {
  const r = useHomeRulesHere();
  const scenes = useHomeScenes(r?.app ?? null, undefined, !!r);
  const devices = r?.devices;
  const rooms = r?.rooms;
  return useMemo(
    () => (devices && rooms ? homeEditorChoices(devices, rooms, scenes.data ?? []) : null),
    [devices, rooms, scenes.data],
  );
}

/* Fields --------------------------------------------------------------------------------------------------------- */

export function Problems({ problems, w }: { problems: readonly HomeFormProblem[]; w: EW }) {
  const first = problems[0];
  if (!first) return null;
  return <p className={e.problem}>{homeFormProblemText(first, w)}</p>;
}

export function IconAct({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: typeof X;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={e.iconBtn}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon icon={icon} size={16} />
    </button>
  );
}

/** A value of the Home box, chosen by room: those a test can read, or those a step may set. */
export function ValuePicker({
  value,
  onChange,
  rooms,
  choices,
  placeholder,
  label,
  w,
}: {
  value: string | null;
  onChange: (value: HomeEditorValue) => void;
  rooms: readonly HomeEditorRoom[];
  choices: HomeEditorChoices;
  placeholder: string;
  label: string;
  w: EW;
}) {
  const known = value ? choices.value(value) : null;
  const listed = rooms.some((r) => r.devices.some((d) => d.values.some((v) => v.id === value)));
  return (
    <select
      className={cx(e.select, e.wide)}
      aria-label={label}
      value={value ?? ''}
      aria-invalid={!value || undefined}
      onChange={(ev) => {
        const v = choices.value(ev.target.value);
        if (v) onChange(v);
      }}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {value && !listed ? <option value={value}>{known ? homeValueLabel(known) : value}</option> : null}
      {rooms.map((r) => (
        <optgroup key={r.id ?? '-'} label={r.name ?? w.part.noRoom}>
          {r.devices.flatMap((d) =>
            d.values.map((v) => (
              <option key={v.id} value={v.id}>
                {homeValueLabel(v)}
              </option>
            )),
          )}
        </optgroup>
      ))}
    </select>
  );
}

/** What a value must be: one list of its tests, and a number or a state where the test takes one. */
function TestFields({
  value,
  test,
  onChange,
  w,
  locale,
}: {
  value: HomeEditorValue | null;
  test: HomeTestForm | null;
  onChange: (test: HomeTestForm) => void;
  w: EW;
  locale: string | null;
}) {
  if (!value) return null;
  const options = homeTestChoices(value, w);
  const key = test ? homeTestKey(test) : '';
  const unit =
    value.range?.kind === 'number'
      ? value.range.unit
      : value.reading?.kind === 'number'
        ? value.reading.unit
        : '';
  return (
    <>
      <span className={e.word}>{w.part.is}</span>
      <select
        className={e.select}
        aria-label={w.part.is}
        value={key}
        onChange={(ev) => onChange(homeTestOfKey(ev.target.value as HomeTestKey, value, test))}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      {test && (test.is === 'above' || test.is === 'below') ? (
        <>
          <input
            type="number"
            className={cx(e.input, e.number)}
            aria-label={w.part.test[test.is]}
            value={test.than ?? ''}
            aria-invalid={test.than === null || undefined}
            onChange={(ev) =>
              onChange({ is: test.is, than: ev.target.value === '' ? null : Number(ev.target.value) })
            }
          />
          {unit ? <span className={e.unit}>{unit}</span> : null}
        </>
      ) : null}
      {test?.is === 'state' ? (
        <select
          className={e.select}
          aria-label={w.part.test.state}
          value={test.states[0] ?? ''}
          onChange={(ev) => onChange({ is: 'state', states: [ev.target.value] })}
        >
          {homeStatesOf(value).map((s) => (
            <option key={s} value={s}>
              {formatHomeStateWord(s, locale)}
            </option>
          ))}
        </select>
      ) : null}
    </>
  );
}

/** A value to set, within the value's own range: on or off, open or closed, a number, or a state. */
export function SetValue({
  value,
  set,
  onChange,
  w,
  locale,
}: {
  value: HomeEditorValue | null;
  set: ControlValue | null;
  onChange: (value: ControlValue | null) => void;
  w: EW;
  locale: string | null;
}) {
  const range = value?.range;
  if (!range) return null;
  const label = w.part.to;
  if (range.kind === 'on' || range.kind === 'open') {
    const [yes, no] =
      range.kind === 'on' ? [w.part.onWord, w.part.offWord] : [w.part.openWord, w.part.closedWord];
    return (
      <>
        <span className={e.word}>{label}</span>
        <select
          className={e.select}
          aria-label={label}
          value={set === false ? 'no' : 'yes'}
          onChange={(ev) => onChange(ev.target.value === 'yes')}
        >
          <option value="yes">{yes}</option>
          <option value="no">{no}</option>
        </select>
      </>
    );
  }
  if (range.kind === 'state')
    return (
      <>
        <span className={e.word}>{label}</span>
        <select
          className={e.select}
          aria-label={label}
          value={typeof set === 'string' ? set : ''}
          onChange={(ev) => onChange(ev.target.value)}
        >
          {range.states.map((s) => (
            <option key={s} value={s}>
              {formatHomeStateWord(s, locale)}
            </option>
          ))}
        </select>
      </>
    );
  return (
    <>
      <span className={e.word}>{label}</span>
      <input
        type="number"
        className={cx(e.input, e.number)}
        aria-label={label}
        min={range.min}
        max={range.max}
        step={range.step}
        value={typeof set === 'number' ? set : ''}
        onChange={(ev) => onChange(ev.target.value === '' ? null : Number(ev.target.value))}
      />
      {range.unit ? <span className={e.unit}>{range.unit}</span> : null}
      <span className={e.hint}>{homeRangeText(range, { locale })}</span>
    </>
  );
}

/** Which days: none pressed is every day. */
function Days({
  days,
  onChange,
  w,
  locale,
}: {
  days: HomeWeekday[];
  onChange: (days: HomeWeekday[]) => void;
  w: EW;
  locale: string | null;
}) {
  const week = homeWeekdays(locale);
  return (
    <span className={e.fields}>
      <fieldset className={e.days} aria-label={w.part.days}>
        {week.map((d) => {
          const on = days.includes(d.day);
          return (
            <button
              key={d.day}
              type="button"
              className={e.day}
              aria-pressed={on}
              aria-label={d.long}
              onClick={() => onChange(on ? days.filter((x) => x !== d.day) : [...days, d.day])}
            >
              {d.short}
            </button>
          );
        })}
      </fieldset>
      {days.length === 0 ? <span className={e.hint}>{w.part.everyDay}</span> : null}
    </span>
  );
}

function NumberField({
  value,
  onChange,
  label,
  min,
  max,
  unit,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  label: string;
  min: number;
  max: number;
  unit?: string;
}) {
  return (
    <>
      <input
        type="number"
        className={cx(e.input, e.number)}
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={value ?? ''}
        aria-invalid={value === null || undefined}
        onChange={(ev) => onChange(ev.target.value === '' ? null : Number(ev.target.value))}
      />
      {unit ? <span className={e.unit}>{unit}</span> : null}
    </>
  );
}

/** A start: its kind, then its own fields. */
export function WhenFields({
  when,
  onChange,
  choices,
  w,
  locale,
}: {
  when: HomeWhenForm;
  onChange: (when: HomeWhenForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const reads = useMemo(() => homeEditorRooms(choices, 'read'), [choices]);
  switch (when.on) {
    case 'value': {
      const v = when.value ? choices.value(when.value) : null;
      return (
        <>
          <ValuePicker
            value={when.value}
            onChange={(nv) => onChange({ ...when, value: nv.id, test: homeBlankTest(nv) })}
            rooms={reads}
            choices={choices}
            placeholder={w.part.pickValue}
            label={w.part.value}
            w={w}
          />
          <TestFields
            value={v}
            test={when.test}
            onChange={(test) => onChange({ ...when, test })}
            w={w}
            locale={locale}
          />
          {v ? (
            <>
              <span className={e.word}>{w.part.for}</span>
              <NumberField
                label={w.part.for}
                value={when.forSeconds === null ? 0 : Math.round(when.forSeconds / 60)}
                onChange={(m) => onChange({ ...when, forSeconds: m ? m * 60 : null })}
                min={0}
                max={HOME_RULE_LIMITS.forSeconds / 60}
                unit={w.part.minutes}
              />
            </>
          ) : null}
        </>
      );
    }
    case 'time':
      return (
        <>
          <span className={e.word}>{w.part.at}</span>
          <input
            type="time"
            className={cx(e.input, e.time)}
            aria-label={w.part.at}
            value={when.at}
            onChange={(ev) => onChange({ ...when, at: ev.target.value })}
          />
          <Days days={when.days} onChange={(days) => onChange({ ...when, days })} w={w} locale={locale} />
        </>
      );
    case 'sun':
      return (
        <>
          <NumberField
            label={w.part.offset}
            value={Math.abs(when.offset)}
            onChange={(m) => onChange({ ...when, offset: (when.offset < 0 ? -1 : 1) * (m ?? 0) })}
            min={0}
            max={HOME_RULE_LIMITS.sunOffset}
            unit={w.part.minutes}
          />
          <select
            className={e.select}
            aria-label={w.part.after}
            value={when.offset < 0 ? 'before' : 'after'}
            onChange={(ev) =>
              onChange({ ...when, offset: (ev.target.value === 'before' ? -1 : 1) * Math.abs(when.offset) })
            }
          >
            <option value="after">{w.part.after}</option>
            <option value="before">{w.part.before}</option>
          </select>
          <select
            className={e.select}
            aria-label={w.part.event}
            value={when.event}
            onChange={(ev) => onChange({ ...when, event: ev.target.value as 'sunrise' | 'sunset' })}
          >
            <option value="sunrise">{w.part.sunrise}</option>
            <option value="sunset">{w.part.sunset}</option>
          </select>
          <Days days={when.days} onChange={(days) => onChange({ ...when, days })} w={w} locale={locale} />
        </>
      );
    case 'every':
      return (
        <>
          <span className={e.word}>{w.part.every}</span>
          <NumberField
            label={w.part.every}
            value={when.minutes}
            onChange={(minutes) => onChange({ ...when, minutes })}
            min={1}
            max={HOME_RULE_LIMITS.everyMinutes}
            unit={w.part.minutes}
          />
        </>
      );
    case 'start':
      return <span className={e.hint}>{w.when.startNote}</span>;
  }
}

/** One condition: a value, two times, or the sun. */
export function IfOneFields({
  cond,
  onChange,
  choices,
  w,
  locale,
}: {
  cond: HomeIfOneForm;
  onChange: (cond: HomeIfOneForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const reads = useMemo(() => homeEditorRooms(choices, 'read'), [choices]);
  switch (cond.if) {
    case 'value': {
      const v = cond.value ? choices.value(cond.value) : null;
      return (
        <>
          <ValuePicker
            value={cond.value}
            onChange={(nv) => onChange({ ...cond, value: nv.id, test: homeBlankTest(nv) })}
            rooms={reads}
            choices={choices}
            placeholder={w.part.pickValue}
            label={w.part.value}
            w={w}
          />
          <TestFields
            value={v}
            test={cond.test}
            onChange={(test) => onChange({ ...cond, test })}
            w={w}
            locale={locale}
          />
        </>
      );
    }
    case 'time':
      return (
        <>
          <span className={e.word}>{w.part.from}</span>
          <input
            type="time"
            className={cx(e.input, e.time)}
            aria-label={w.part.from}
            value={cond.from}
            onChange={(ev) => onChange({ ...cond, from: ev.target.value })}
          />
          <span className={e.word}>{w.part.until}</span>
          <input
            type="time"
            className={cx(e.input, e.time)}
            aria-label={w.part.until}
            value={cond.to}
            onChange={(ev) => onChange({ ...cond, to: ev.target.value })}
          />
          <Days days={cond.days} onChange={(days) => onChange({ ...cond, days })} w={w} locale={locale} />
        </>
      );
    case 'sun':
      return (
        <select
          className={e.select}
          aria-label={w.if.sun}
          value={cond.is}
          onChange={(ev) => onChange({ ...cond, is: ev.target.value as 'up' | 'down' })}
        >
          <option value="up">{w.part.sunUp}</option>
          <option value="down">{w.part.sunDown}</option>
        </select>
      );
  }
}

/** A step: set a device's value, apply a scene, or wait. */
function DoFields({
  step,
  onChange,
  choices,
  w,
  locale,
}: {
  step: HomeDoForm;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const sets = useMemo(() => homeEditorRooms(choices, 'set'), [choices]);
  switch (step.do) {
    case 'set': {
      const id = step.device && step.control ? `${step.device}.${step.control}` : null;
      const v = id ? choices.value(id) : null;
      return (
        <>
          <ValuePicker
            value={id}
            onChange={(nv) =>
              onChange({ do: 'set', device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
            }
            rooms={sets}
            choices={choices}
            placeholder={w.part.pickDevice}
            label={w.part.device}
            w={w}
          />
          <SetValue
            value={v}
            set={step.value}
            onChange={(value) => onChange({ ...step, value })}
            w={w}
            locale={locale}
          />
        </>
      );
    }
    case 'scene':
      return choices.scenes.length ? (
        <select
          className={cx(e.select, e.wide)}
          aria-label={w.part.scene}
          value={step.scene ?? ''}
          aria-invalid={!step.scene || undefined}
          onChange={(ev) => onChange({ do: 'scene', scene: ev.target.value })}
        >
          <option value="" disabled>
            {w.part.pickScene}
          </option>
          {choices.scenes.map((s) => (
            <option key={s.scene} value={s.scene}>
              {s.name}
            </option>
          ))}
        </select>
      ) : (
        <span className={e.hint}>{w.part.noScenes}</span>
      );
    case 'wait': {
      const minutes = step.seconds !== null && step.seconds % 60 === 0;
      return (
        <>
          <NumberField
            label={w.part.wait}
            value={step.seconds === null ? null : minutes ? step.seconds / 60 : step.seconds}
            onChange={(n) => onChange({ do: 'wait', seconds: n === null ? null : minutes ? n * 60 : n })}
            min={1}
            max={minutes ? HOME_RULE_LIMITS.waitSeconds / 60 : HOME_RULE_LIMITS.waitSeconds}
          />
          <select
            className={e.select}
            aria-label={w.part.wait}
            value={minutes ? 'minutes' : 'seconds'}
            onChange={(ev) => {
              const n = step.seconds ?? 0;
              onChange({
                do: 'wait',
                seconds: ev.target.value === 'minutes' ? Math.max(1, Math.round(n / 60)) * 60 : n,
              });
            }}
          >
            <option value="seconds">{w.part.seconds}</option>
            <option value="minutes">{w.part.minutes}</option>
          </select>
        </>
      );
    }
  }
}

/** A part's row: its kind, its fields, moving and removing it, and what keeps it from being checked. */
export function PartRow<K extends string>({
  kinds,
  kind,
  kindWords,
  onKind,
  children,
  problems,
  onRemove,
  onUp,
  onDown,
  w,
}: {
  kinds: readonly K[];
  kind: K;
  kindWords: Record<K, string>;
  onKind: (kind: K) => void;
  children: ReactNode;
  problems: readonly HomeFormProblem[];
  onRemove?: () => void;
  onUp?: () => void;
  onDown?: () => void;
  w: EW;
}) {
  return (
    <div className={e.part} data-home-rule-part={kind}>
      <div className={e.partHead}>
        <select
          className={e.select}
          aria-label={w.rule.kind}
          value={kind}
          onChange={(ev) => onKind(ev.target.value as K)}
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {kindWords[k]}
            </option>
          ))}
        </select>
        <span className={e.fields}>{children}</span>
        <span className={e.acts}>
          {onUp ? <IconAct icon={ArrowUp} label={w.rule.up} onClick={onUp} /> : null}
          {onDown ? <IconAct icon={ArrowDown} label={w.rule.down} onClick={onDown} /> : null}
          {onRemove ? <IconAct icon={X} label={w.rule.remove} onClick={onRemove} /> : null}
        </span>
      </div>
      <Problems problems={problems} w={w} />
    </div>
  );
}

/** A card of the editor: its title, the line under it, its parts and its Add. */
export function PartCard({
  title,
  sub,
  children,
  add,
  addLabel,
  part,
}: {
  title: string;
  sub: string;
  children: ReactNode;
  add?: (() => void) | null;
  addLabel?: string;
  part: string;
}) {
  return (
    <section className={styles.card} data-home-rule-editor-card={part}>
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3>{title}</h3>
          <small>{sub}</small>
        </div>
      </div>
      {children}
      {add && addLabel ? (
        <div className={e.foot}>
          <button type="button" className={cx(styles.btn, styles.small, styles.ghost)} onClick={add}>
            <Icon icon={Plus} size={16} />
            {addLabel}
          </button>
        </div>
      ) : null}
    </section>
  );
}

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};
export const replace = <T,>(list: readonly T[], at: number, item: T): T[] =>
  list.map((x, i) => (i === at ? item : x));

/** The steps of Do or of Undo later. */
export function StepList({
  steps,
  onChange,
  at,
  problems,
  choices,
  w,
  locale,
}: {
  steps: HomeDoForm[];
  onChange: (steps: HomeDoForm[]) => void;
  at: string;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  return (
    <>
      {steps.map((step, i) => (
        <PartRow
          // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
          key={i}
          kinds={HOME_DO_KINDS}
          kind={step.do}
          kindWords={w.do}
          onKind={(k) => onChange(replace(steps, i, homeBlankDo(k)))}
          problems={homeFormProblemsAt(problems, `${at}.${i}`)}
          onRemove={steps.length > 1 ? () => onChange(steps.filter((_, n) => n !== i)) : undefined}
          onUp={i > 0 ? () => onChange(move(steps, i, i - 1)) : undefined}
          onDown={i < steps.length - 1 ? () => onChange(move(steps, i, i + 1)) : undefined}
          w={w}
        >
          <DoFields
            step={step}
            onChange={(s) => onChange(replace(steps, i, s))}
            choices={choices}
            w={w}
            locale={locale}
          />
        </PartRow>
      ))}
    </>
  );
}

/* The preview ---------------------------------------------------------------------------------------------------- */

export function Preview<D extends { says: string; sets: readonly unknown[] }>({
  draft,
  waiting,
  sets,
  extra,
  note,
  choices,
  w,
}: {
  draft: HomeDraftState<D>;
  /** The form still has parts to fill in. */
  waiting: boolean;
  sets: (draft: D) => string[];
  extra?: (draft: D) => ReactNode;
  note: string;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const shown = draft.state === 'ready' ? draft.draft : draft.state === 'checking' ? draft.draft : null;
  return (
    <section className={styles.card} data-home-rule-preview={draft.state} aria-live="polite">
      <div className={styles.ch}>
        <div className={styles.chText}>
          <h3>{w.preview.title}</h3>
          <small>{w.preview.sub}</small>
        </div>
      </div>
      {waiting ? (
        <p className={cx(e.says, e.saysMuted)}>{w.preview.fill}</p>
      ) : draft.state === 'refused' ? (
        <p className={e.refused} role="alert">
          <Icon icon={TriangleAlert} size={16} />
          <span>{homeDraftRefusal(draft.error, choices, w)}</span>
        </p>
      ) : shown ? (
        <>
          <p className={cx(e.says, draft.state === 'checking' && e.saysMuted)} data-home-rule-says="">
            {shown.says}
          </p>
          {sets(shown).length ? (
            <>
              <p className={e.listTitle}>{w.preview.sets}</p>
              <ul className={e.list}>
                {sets(shown).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </>
          ) : null}
          {extra?.(shown)}
          <p className={e.note}>{note}</p>
        </>
      ) : (
        <span className={e.checking}>
          <i className={c.spin} aria-hidden="true" />
          {w.preview.checking}
        </span>
      )}
    </section>
  );
}
