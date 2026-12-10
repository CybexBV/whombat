/**
 * Making and changing a Home box's automations and scenes on the web, without the assistant (Home API 2.1;
 * docs/decisions/home.md HOM-185, HOM-186). An automation is edited on its own page: a name, When, Only if, Do and an
 * optional Undo later, each part in plain words with pickers by room, while the Home box reads the form as it changes
 * (`rules.draft`) and answers its sentence and what it would set, or why it can't. Save confirms that draft. A scene is
 * edited in a dialog from a room's Scenes card. Only owners and admins of a Home box at 2.1 see either.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  type HomeControlValue as ControlValue,
  formatHomeStateWord,
  HOME_DO_KINDS,
  HOME_IF_KINDS,
  HOME_IF_ONE_KINDS,
  HOME_RULE_LIMITS,
  HOME_WHEN_KINDS,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeSceneForm,
  type HomeSceneSetForm,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankIfOne,
  homeBlankTest,
  homeBlankWhen,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeDraftSetNames,
  homeEditorChoices,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormProblemText,
  homeNewRuleForm,
  homeRangeText,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeSceneFormOf,
  homeSceneInput,
  homeSceneSetsNow,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeValueLabel,
  homeWeekdays,
  type HomeSceneRow as SceneRow,
} from '@whombat/client/home-box';
import { fillWords, homeAppError } from '@whombat/client/home-box-app';
import {
  type HomeDraftState,
  useHomeDraft,
  useHomeRule,
  useHomeRuleSave,
  useHomeSceneDelete,
  useHomeSceneSave,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import { ArrowDown, ArrowUp, ChevronLeft, Plus, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/words';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import { homeRulePath, Problem, type Words } from './homeParts';
import { useHomeRulesHere } from './homeRulesContext';

type EW = HomeRuleEditorWords;

/** What the editors offer: the Home box's devices by room, and its scenes. */
function useEditorChoices(): HomeEditorChoices | null {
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

function Problems({ problems, w }: { problems: readonly HomeFormProblem[]; w: EW }) {
  const first = problems[0];
  if (!first) return null;
  return <p className={e.problem}>{homeFormProblemText(first, w)}</p>;
}

function IconAct({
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
function ValuePicker({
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
function SetValue({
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
function WhenFields({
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
function IfOneFields({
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
function PartRow<K extends string>({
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
function PartCard({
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
const replace = <T,>(list: readonly T[], at: number, item: T): T[] =>
  list.map((x, i) => (i === at ? item : x));

/** The steps of Do or of Undo later. */
function StepList({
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

function Preview<D extends { says: string; sets: readonly unknown[] }>({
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

/* The automation editor ------------------------------------------------------------------------------------------ */

/** New automation (`rule` null) or a change to one, on its own page. */
export function RuleEditorPage({
  rule,
  w: hw,
  banner,
}: {
  rule: string | null;
  w: Words;
  banner: ReactNode;
}) {
  const r = useHomeRulesHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const detail = useHomeRule(r?.app ?? null, rule, !!r && rule !== null);
  const choices = useEditorChoices();
  if (!r) return null;
  const back = rule ? homeRulePath(r.base, rule) : `${r.base}/automations`;
  const head = (title: string) => (
    <>
      <Link to={back as never} className={styles.back}>
        <Icon icon={ChevronLeft} size={16} />
        {rule && detail.data ? detail.data.name : w.rule.back}
      </Link>
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{title}</h1>
      </div>
    </>
  );
  if (!r.may)
    return (
      <>
        {head(w.rule.newTitle)}
        <div className={styles.body}>
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{w.refused.notAllowed}</span>
            </div>
          </section>
        </div>
      </>
    );
  if (rule && detail.isError)
    return (
      <>
        {head(w.rule.newTitle)}
        <div className={styles.body}>
          <Problem w={hw} text={w.refused.rule} onRetry={() => void detail.refetch()} />
        </div>
      </>
    );
  const d = rule ? detail.data : null;
  if ((rule && !d) || !choices) return head(rule ? ' ' : w.rule.newTitle);
  const form = d ? homeRuleFormOf(d) : homeNewRuleForm();
  return (
    <>
      {head(d ? fillWords(w.rule.editTitle, { name: d.name }) : w.rule.newTitle)}
      <div className={styles.body}>
        {banner}
        {form ? (
          <RuleEditor
            key={d?.changed.at ?? 'new'}
            initial={form}
            rule={rule}
            choices={choices}
            back={back}
            w={w}
          />
        ) : (
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{w.rule.program}</span>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

function RuleEditor({
  initial,
  rule,
  choices,
  back,
  w,
}: {
  initial: HomeRuleForm;
  rule: string | null;
  choices: HomeEditorChoices;
  back: string;
  w: EW;
}) {
  const r = useHomeRulesHere();
  const navigate = useNavigate();
  const toast = useToast();
  const locale = r?.o.locale ?? null;
  const [form, setForm] = useState(initial);
  const [named, setNamed] = useState(initial.name.trim().length > 0);
  const result = homeRuleInput(form, { rule, choices });
  const draft = useHomeDraft(r?.app ?? null, 'rules.draft', result.ok ? result.input : null);
  const save = useHomeRuleSave(r?.app ?? null);
  const nameId = useId();
  if (!r) return null;
  const problems = result.ok ? [] : result.problems;
  // The name asks only once the person has typed one or everything else is filled in.
  const shownProblems = named ? problems : problems.filter((p) => p.at !== 'name' || problems.length === 1);
  const set = (patch: Partial<HomeRuleForm>) => setForm((f) => ({ ...f, ...patch }));
  const ready = draft.state === 'ready' ? draft.draft : null;
  return (
    <div className={e.layout} data-home-rule-editor={rule ?? 'new'}>
      <div className={e.main}>
        <section className={styles.card}>
          <label className={e.nameField} htmlFor={nameId}>
            {w.rule.name}
            <input
              id={nameId}
              className={e.input}
              value={form.name}
              maxLength={80}
              placeholder={w.rule.namePlaceholder}
              aria-invalid={(named && !form.name.trim()) || undefined}
              onChange={(ev) => {
                setNamed(true);
                set({ name: ev.target.value });
              }}
              data-home-rule-name=""
            />
          </label>
          {named && homeFormProblemsAt(shownProblems, 'name').length ? (
            <div className={e.none}>
              <Problems problems={homeFormProblemsAt(shownProblems, 'name')} w={w} />
            </div>
          ) : null}
        </section>
        <PartCard
          part="when"
          title={w.rule.when}
          sub={w.rule.whenSub}
          add={
            form.when.length < HOME_RULE_LIMITS.when
              ? () => set({ when: [...form.when, homeBlankWhen('time')] })
              : null
          }
          addLabel={w.rule.addWhen}
        >
          {form.when.map((when, i) => (
            <PartRow
              // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own.
              key={i}
              kinds={HOME_WHEN_KINDS}
              kind={when.on}
              kindWords={w.when}
              onKind={(k) => set({ when: replace(form.when, i, homeBlankWhen(k)) })}
              problems={homeFormProblemsAt(shownProblems, `when.${i}`)}
              onRemove={
                form.when.length > 1 ? () => set({ when: form.when.filter((_, n) => n !== i) }) : undefined
              }
              w={w}
            >
              <WhenFields
                when={when}
                onChange={(next) => set({ when: replace(form.when, i, next) })}
                choices={choices}
                w={w}
                locale={locale}
              />
            </PartRow>
          ))}
        </PartCard>
        <PartCard
          part="onlyIf"
          title={w.rule.onlyIf}
          sub={w.rule.onlyIfSub}
          add={
            form.onlyIf.length < HOME_RULE_LIMITS.onlyIf
              ? () => set({ onlyIf: [...form.onlyIf, homeBlankIf('value')] })
              : null
          }
          addLabel={w.rule.addIf}
        >
          {form.onlyIf.length === 0 ? <p className={e.none}>{w.rule.onlyIfNone}</p> : null}
          {form.onlyIf.map((cond, i) => (
            <IfRow
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
              key={i}
              cond={cond}
              onChange={(next) => set({ onlyIf: replace(form.onlyIf, i, next) })}
              onRemove={() => set({ onlyIf: form.onlyIf.filter((_, n) => n !== i) })}
              problems={homeFormProblemsAt(shownProblems, `onlyIf.${i}`)}
              choices={choices}
              w={w}
              locale={locale}
            />
          ))}
        </PartCard>
        <PartCard
          part="do"
          title={w.rule.do}
          sub={w.rule.doSub}
          add={
            form.do.length < HOME_RULE_LIMITS.do ? () => set({ do: [...form.do, homeBlankDo('set')] }) : null
          }
          addLabel={w.rule.addDo}
        >
          <StepList
            steps={form.do}
            onChange={(steps) => set({ do: steps })}
            at="do"
            problems={shownProblems}
            choices={choices}
            w={w}
            locale={locale}
          />
        </PartCard>
        <PartCard
          part="until"
          title={w.rule.until}
          sub={w.rule.untilSub}
          add={
            form.until
              ? form.until.do.length < HOME_RULE_LIMITS.do
                ? () =>
                    set({
                      until: form.until && { ...form.until, do: [...form.until.do, homeBlankDo('set')] },
                    })
                : null
              : () => set({ until: { when: homeBlankWhen('value'), do: [homeBlankDo('set')] } })
          }
          addLabel={form.until ? w.rule.addDo : w.rule.addUntil}
        >
          {form.until ? (
            <>
              <PartRow
                kinds={HOME_WHEN_KINDS}
                kind={form.until.when.on}
                kindWords={w.when}
                onKind={(k) => set({ until: form.until && { ...form.until, when: homeBlankWhen(k) } })}
                problems={homeFormProblemsAt(shownProblems, 'until.when')}
                onRemove={() => set({ until: null })}
                w={w}
              >
                <WhenFields
                  when={form.until.when}
                  onChange={(next) => set({ until: form.until && { ...form.until, when: next } })}
                  choices={choices}
                  w={w}
                  locale={locale}
                />
              </PartRow>
              <StepList
                steps={form.until.do}
                onChange={(steps) => set({ until: form.until && { ...form.until, do: steps } })}
                at="until.do"
                problems={shownProblems}
                choices={choices}
                w={w}
                locale={locale}
              />
            </>
          ) : (
            <p className={e.none}>{w.rule.untilNone}</p>
          )}
        </PartCard>
      </div>
      <div className={e.side}>
        <Preview
          draft={draft}
          waiting={!result.ok}
          sets={(dr) => homeDraftSetNames(dr.sets, choices)}
          extra={(dr) =>
            dr.takesOver.length ? (
              <>
                <p className={e.listTitle}>{w.preview.takesOver}</p>
                <ul className={e.list}>
                  {dr.takesOver.map((t) => (
                    <li key={t.entity}>{t.name}</li>
                  ))}
                </ul>
              </>
            ) : null
          }
          note={rule ? w.preview.changeNote : w.preview.newNote}
          choices={choices}
          w={w}
        />
        <div className={e.saveBar}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            disabled={!ready || save.isPending}
            aria-busy={save.isPending || undefined}
            onClick={() => {
              if (!ready) return;
              save.mutate(ready.draft, {
                onSuccess: (saved) => {
                  toast.show(rule ? w.save.savedChange : w.save.savedNew);
                  void navigate({ to: homeRulePath(r.base, saved.rule) } as never);
                },
                onError: (err) =>
                  toast.show(
                    homeAppError(err) ? homeDraftRefusal(homeAppError(err), choices, w) : w.save.failed,
                  ),
              });
            }}
            data-home-rule-save=""
          >
            {save.isPending ? w.save.saving : w.save.save}
          </button>
          <Link to={back as never} className={styles.btn}>
            {w.save.cancel}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** A condition's row: one condition, or “Any of these” with its own list. */
function IfRow({
  cond,
  onChange,
  onRemove,
  problems,
  choices,
  w,
  locale,
}: {
  cond: HomeIfForm;
  onChange: (cond: HomeIfForm) => void;
  onRemove: () => void;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  return (
    <PartRow
      kinds={HOME_IF_KINDS}
      kind={cond.if}
      kindWords={w.if}
      onKind={(k) => onChange(homeBlankIf(k))}
      problems={cond.if === 'any' ? problems.filter((p) => !p.at.includes('.of.')) : problems}
      onRemove={onRemove}
      w={w}
    >
      {cond.if === 'any' ? (
        <span className={e.hint}>{w.if.anySub}</span>
      ) : (
        <IfOneFields cond={cond} onChange={onChange} choices={choices} w={w} locale={locale} />
      )}
      {cond.if === 'any' ? (
        <div className={cx(e.nested, e.wide)}>
          {cond.of.map((one, n) => {
            const own = problems.filter((p) => p.at.endsWith(`.of.${n}`));
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
              <div key={n}>
                <div className={e.nestedRow}>
                  <select
                    className={e.select}
                    aria-label={w.rule.kind}
                    value={one.if}
                    onChange={(ev) =>
                      onChange({
                        if: 'any',
                        of: replace(cond.of, n, homeBlankIfOne(ev.target.value as HomeIfOneForm['if'])),
                      })
                    }
                  >
                    {HOME_IF_ONE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {w.if[k]}
                      </option>
                    ))}
                  </select>
                  <IfOneFields
                    cond={one}
                    onChange={(next) => onChange({ if: 'any', of: replace(cond.of, n, next) })}
                    choices={choices}
                    w={w}
                    locale={locale}
                  />
                  <span className={e.acts}>
                    <IconAct
                      icon={X}
                      label={w.rule.remove}
                      disabled={cond.of.length <= 2}
                      onClick={() => onChange({ if: 'any', of: cond.of.filter((_, i) => i !== n) })}
                    />
                  </span>
                </div>
                <Problems problems={own} w={w} />
              </div>
            );
          })}
          {cond.of.length < HOME_RULE_LIMITS.anyOf ? (
            <span>
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() => onChange({ if: 'any', of: [...cond.of, homeBlankIfOne('value')] })}
              >
                <Icon icon={Plus} size={16} />
                {w.rule.addAny}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </PartRow>
  );
}

/* The scene editor ----------------------------------------------------------------------------------------------- */

/**
 * New scene or a change to one, in a dialog over the room (or Rooms, for the whole home): what it sets, each value
 * within its range, or how the room is now; the Home box's sentence as it changes; Save, and Delete for one that is.
 */
export function SceneEditorDialog({
  open,
  onClose,
  scene,
  room,
  roomName,
}: {
  open: boolean;
  onClose: () => void;
  /** The scene to change; null for a new one. */
  scene: SceneRow | null;
  room: string | null;
  roomName: string | null;
}) {
  const w = useLocaleWords(homeRuleEditorWords);
  const choices = useEditorChoices();
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} width="lg">
      {choices ? (
        <SceneEditor
          key={scene?.scene ?? 'new'}
          scene={scene}
          room={room}
          roomName={roomName}
          choices={choices}
          onClose={onClose}
          w={w}
        />
      ) : (
        <ModalTitle>{w.scene.newTitle}</ModalTitle>
      )}
    </Modal>
  );
}

function SceneEditor({
  scene,
  room,
  roomName,
  choices,
  onClose,
  w,
}: {
  scene: SceneRow | null;
  room: string | null;
  roomName: string | null;
  choices: HomeEditorChoices;
  onClose: () => void;
  w: EW;
}) {
  const r = useHomeRulesHere();
  const toast = useToast();
  const locale = r?.o.locale ?? null;
  const [form, setForm] = useState<HomeSceneForm>(() => homeSceneFormOf(scene, room));
  const [asking, setAsking] = useState(false);
  const result = homeSceneInput(form, { scene: scene?.scene ?? null, choices });
  const draft = useHomeDraft(r?.app ?? null, 'scenes.draft', result.ok ? result.input : null);
  const save = useHomeSceneSave(r?.app ?? null);
  const remove = useHomeSceneDelete(r?.app ?? null);
  const nameId = useId();
  const sets = useMemo(() => {
    const all = homeEditorRooms(choices, 'set');
    return room === null ? all : all.filter((g) => g.id === room);
  }, [choices, room]);
  const problems = result.ok ? [] : result.problems;
  const ready = draft.state === 'ready' ? draft.draft : null;
  const setAt = (i: number, next: HomeSceneSetForm) =>
    setForm((f) => ({ ...f, sets: replace(f.sets, i, next) }));
  return (
    <div className={e.dialog} data-home-scene-editor={scene?.scene ?? 'new'}>
      <div className={e.dialogHead}>
        <small>{room ? fillWords(w.scene.room, { room: roomName ?? '' }) : w.scene.home}</small>
        <ModalTitle asChild>
          <h2>{scene ? fillWords(w.scene.editTitle, { name: scene.name }) : w.scene.newTitle}</h2>
        </ModalTitle>
      </div>
      <div className={e.dialogBody}>
        <label className={e.dialogField} htmlFor={nameId}>
          {w.scene.name}
          <input
            id={nameId}
            className={e.input}
            value={form.name}
            maxLength={80}
            placeholder={w.scene.namePlaceholder}
            onChange={(ev) => setForm((f) => ({ ...f, name: ev.target.value }))}
            data-home-scene-name=""
          />
        </label>
        <section className={styles.card}>
          <div className={styles.ch}>
            <div className={styles.chText}>
              <h3>{w.scene.sets}</h3>
              <small>{w.scene.setsSub}</small>
            </div>
          </div>
          {form.sets.length === 0 ? <p className={e.none}>{w.scene.none}</p> : null}
          {form.sets.map((s, i) => {
            const id = s.device && s.control ? `${s.device}.${s.control}` : null;
            const v = id ? choices.value(id) : null;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a value set has no id until it is chosen.
              <div key={i} className={e.part}>
                <div className={e.partHead}>
                  <span className={e.fields}>
                    <ValuePicker
                      value={id}
                      onChange={(nv) =>
                        setAt(i, { device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
                      }
                      rooms={sets}
                      choices={choices}
                      placeholder={w.part.pickDevice}
                      label={w.part.device}
                      w={w}
                    />
                    <SetValue
                      value={v}
                      set={s.value}
                      onChange={(value) => setAt(i, { ...s, value })}
                      w={w}
                      locale={locale}
                    />
                  </span>
                  <span className={e.acts}>
                    <IconAct
                      icon={X}
                      label={w.rule.remove}
                      onClick={() => setForm((f) => ({ ...f, sets: f.sets.filter((_, n) => n !== i) }))}
                    />
                  </span>
                </div>
                <Problems problems={homeFormProblemsAt(problems, `sets.${i}`)} w={w} />
              </div>
            );
          })}
          <div className={e.foot}>
            {form.sets.length < HOME_RULE_LIMITS.sets ? (
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() =>
                  setForm((f) => ({ ...f, sets: [...f.sets, { device: null, control: null, value: null }] }))
                }
              >
                <Icon icon={Plus} size={16} />
                {w.scene.add}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              onClick={() => setForm((f) => ({ ...f, sets: homeSceneSetsNow(choices, room) }))}
              data-home-scene-now=""
            >
              {room ? w.scene.useNow : w.scene.useNowHome}
            </button>
          </div>
        </section>
        <div aria-live="polite">
          {!result.ok ? null : draft.state === 'refused' ? (
            <p className={e.refused} role="alert">
              <Icon icon={TriangleAlert} size={16} />
              <span>{homeDraftRefusal(draft.error, choices, w)}</span>
            </p>
          ) : ready ? (
            <p className={e.dialogSays} data-home-scene-says="">
              {ready.says} <span className={e.hint}>{w.preview.sceneNote}</span>
            </p>
          ) : (
            <span className={e.checking}>
              <i className={c.spin} aria-hidden="true" />
              {w.preview.checking}
            </span>
          )}
        </div>
      </div>
      {asking && scene ? (
        <div className={e.dialogActs} role="alertdialog" aria-label={w.scene.delete}>
          <span>
            {scene.usedBy.length
              ? w.scene.deleteAskUsed(scene.usedBy.length, { name: scene.name })
              : fillWords(w.scene.deleteAsk, { name: scene.name })}
          </span>
          <span className={e.end}>
            <button
              type="button"
              className={cx(styles.btn, x.dangerConfirm)}
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(scene.scene, {
                  onSuccess: onClose,
                  onError: () => toast.show(w.scene.deleteFailed),
                })
              }
              data-home-scene-delete-yes=""
            >
              {w.scene.deleteYes}
            </button>{' '}
            <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
              {w.save.cancel}
            </button>
          </span>
        </div>
      ) : (
        <div className={e.dialogActs}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            disabled={!ready || save.isPending}
            aria-busy={save.isPending || undefined}
            onClick={() => {
              if (!ready) return;
              save.mutate(ready.draft, {
                onSuccess: () => {
                  toast.show(w.save.savedScene);
                  onClose();
                },
                onError: (err) =>
                  toast.show(
                    homeAppError(err) ? homeDraftRefusal(homeAppError(err), choices, w) : w.save.failed,
                  ),
              });
            }}
            data-home-scene-save=""
          >
            {save.isPending ? w.save.saving : w.save.save}
          </button>
          <button type="button" className={styles.btn} onClick={onClose}>
            {w.save.cancel}
          </button>
          {scene ? (
            <button
              type="button"
              className={cx(styles.btn, x.danger, e.end)}
              onClick={() => setAsking(true)}
              data-home-scene-delete=""
            >
              {w.scene.delete}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
