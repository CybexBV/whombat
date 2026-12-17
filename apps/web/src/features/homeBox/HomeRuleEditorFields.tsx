/**
 * The pieces of the web's automation and scene editors (`HomeRuleEditor.tsx`): value pickers by room (and from 2.21,
 * for an automation, its helpers and events after the rooms), tests, values to set within their range, days and
 * numbers, each part of a rule with its kind and its moving and removing, the cards and the Home box's preview. From
 * 2.30 a message may be an incident alert and a start may wait for an answer to one (`RuleAlerts`). Words and checks
 * are `@whombat/client/home-box`'s.
 */

import {
  type HomeControlValue as ControlValue,
  HOME_PLACE_MODES,
  HOME_RULE_LIMITS,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfOneForm,
  type HomeIncidentForm,
  type HomePlaceMode,
  type HomePresenceWho,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeRuleKinds,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIncident,
  homeBlankTest,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeEditorChoices,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormProblemText,
  homeIncidentWithChange,
  homeNewAlertAnswerId,
  homeNewIncidentKey,
  homeRangeText,
  homeRuleAlerts,
  homeRuleKinds,
  homeRulesPeopleSpoken,
  homeStateLabel,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeTestUnit,
  homeValueHolds,
  homeValueLabel,
  homeValueLabelOf,
  homeWeekdays,
} from '@whombat/client/home-box';
import { type HomeDraftState, useHomePeople, useHomeScenes } from '@whombat/client/home-box-app/react';
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react';
import { createContext, type ReactNode, useContext, useId, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import { RuleEventNote } from './HomeRuleEditorChoices';
import styles from './HomeSection.module.css';
import { useHomeRulesHere } from './homeRulesContext';

export type EW = HomeRuleEditorWords;

/**
 * The automation being edited, for the parts that read the rest of it (2.30): a message's alert picks another of the
 * rule's alerts and makes keys and answers that are once in the rule, and a start on an answer picks one the rule
 * offers. `offered` is false where the Home box doesn't take alerts, and then a message offers none.
 */
export const RuleAlerts = createContext<{ offered: boolean; form: HomeRuleForm | null }>({
  offered: false,
  form: null,
});

const ROLES = ['member', 'admin', 'owner'] as const satisfies readonly HomeIncidentForm['minRole'][];

/** What the editors offer: the Home box's devices by room, its scenes, and from 2.8 its people. */
export function useEditorChoices(): HomeEditorChoices | null {
  const r = useHomeRulesHere();
  const scenes = useHomeScenes(r?.app ?? null, undefined, !!r);
  const people = useHomePeople(r?.app ?? null, !!r && homeRulesPeopleSpoken(r.minor));
  const devices = r?.devices;
  const rooms = r?.rooms;
  return useMemo(
    () =>
      devices && rooms
        ? homeEditorChoices(devices, rooms, scenes.data ?? [], people.data?.people ?? [])
        : null,
    [devices, rooms, scenes.data, people.data],
  );
}

/** The kinds each part offers on this Home box: 2.1's, and from 2.8 its mode, presence and messages. */
export function useRuleKinds(): HomeRuleKinds {
  const minor = useHomeRulesHere()?.minor ?? 1;
  return useMemo(() => homeRuleKinds(minor), [minor]);
}

/** Whom presence watches: anyone, everyone sharing, or one person. */
function WhoPicker({
  who,
  onChange,
  choices,
  w,
}: {
  who: HomePresenceWho;
  onChange: (who: HomePresenceWho) => void;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const known = who === 'anyone' || who === 'everyone' || !!choices.person(who);
  return (
    <select
      className={e.select}
      aria-label={w.people.who}
      value={who}
      aria-invalid={!known || undefined}
      onChange={(ev) => onChange(ev.target.value)}
    >
      <option value="anyone">{w.people.anyone}</option>
      <option value="everyone">{w.people.everyone}</option>
      {!known ? <option value={who}>{w.people.pickPerson}</option> : null}
      {choices.people.map((p) => (
        <option key={p.person} value={p.person}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

function ModeSelect({
  value,
  onChange,
  label,
  w,
}: {
  value: HomePlaceMode;
  onChange: (mode: HomePlaceMode) => void;
  label: string;
  w: EW;
}) {
  return (
    <select
      className={e.select}
      aria-label={label}
      value={value}
      onChange={(ev) => onChange(ev.target.value as HomePlaceMode)}
    >
      {HOME_PLACE_MODES.map((m) => (
        <option key={m} value={m}>
          {w.mode[m]}
        </option>
      ))}
    </select>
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
      {value && !listed ? (
        <option value={value}>{homeValueLabelOf(value, choices, w) ?? value}</option>
      ) : null}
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
  const unit = homeTestUnit(value);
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
              {homeStateLabel(value, s, locale)}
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
  // A colour is set on the device's own page, not here.
  if (!range || range.kind === 'colour') return null;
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
              {homeStateLabel(value, s, locale)}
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
  const reads = useMemo(() => homeEditorRooms(choices, 'when'), [choices]);
  const noteOf = useContext(RuleEventNote);
  switch (when.on) {
    case 'value': {
      const v = when.value ? choices.value(when.value) : null;
      const note = noteOf(when.value);
      return (
        <>
          <ValuePicker
            value={when.value}
            onChange={(nv) =>
              onChange({
                ...when,
                value: nv.id,
                test: homeBlankTest(nv),
                // An event lasts only a moment: a start on one never waits for it to last.
                forSeconds: homeValueHolds(nv.id) ? when.forSeconds : null,
              })
            }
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
          {note ? <span className={cx(e.hint, e.line)}>{note}</span> : null}
          {/* An event's start shows its minutes only to take a wait made elsewhere away. */}
          {v && (homeValueHolds(when.value) || when.forSeconds) ? (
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
    case 'sun': {
      const before = when.offset < 0 || Object.is(when.offset, -0);
      return (
        <>
          <NumberField
            label={w.part.offset}
            value={Math.abs(when.offset)}
            onChange={(m) => onChange({ ...when, offset: (before ? -1 : 1) * (m ?? 0) })}
            min={0}
            max={HOME_RULE_LIMITS.sunOffset}
            unit={w.part.minutes}
          />
          <select
            className={e.select}
            aria-label={w.part.after}
            value={before ? 'before' : 'after'}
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
    }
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
    case 'mode':
      return (
        <>
          <span className={e.word}>{w.people.modeTo}</span>
          <ModeSelect
            value={when.to}
            onChange={(to) => onChange({ ...when, to })}
            label={w.people.modeTo}
            w={w}
          />
        </>
      );
    case 'presence':
      return (
        <>
          <WhoPicker who={when.who} onChange={(who) => onChange({ ...when, who })} choices={choices} w={w} />
          <select
            className={e.select}
            aria-label={w.when.presence}
            value={when.change}
            onChange={(ev) => onChange({ ...when, change: ev.target.value as 'arrives' | 'leaves' })}
          >
            <option value="arrives">{w.people.arrives}</option>
            <option value="leaves">{w.people.leaves}</option>
          </select>
          <span className={e.hint}>
            {when.who === 'everyone'
              ? when.change === 'leaves'
                ? w.people.everyoneLeaves
                : w.people.everyoneArrives
              : w.people.sharingNote}
          </span>
        </>
      );
    case 'alert_answer':
      return <AnswerFields when={when} onChange={onChange} w={w} />;
  }
}

/** A start on an answer to one of the rule's own alerts: which alert, and which of the answers it offers. */
function AnswerFields({
  when,
  onChange,
  w,
}: {
  when: Extract<HomeWhenForm, { on: 'alert_answer' }>;
  onChange: (when: HomeWhenForm) => void;
  w: EW;
}) {
  const { form } = useContext(RuleAlerts);
  const alerts = useMemo(() => (form ? homeRuleAlerts(form).filter((a) => a.answerable) : []), [form]);
  if (!alerts.length) return <span className={e.hint}>{w.alert.noAlerts}</span>;
  const alert = alerts.find((a) => a.key === when.incident) ?? null;
  const answer = alert?.answers.find((a) => a.id === when.action) ?? null;
  return (
    <>
      <select
        className={e.select}
        aria-label={w.alert.which}
        value={alert?.key ?? ''}
        aria-invalid={!alert || undefined}
        onChange={(ev) => onChange({ ...when, incident: ev.target.value, action: 'acknowledge' })}
        data-home-rule-answer-alert=""
      >
        {alert ? null : (
          <option value="" disabled>
            {w.alert.pickAlert}
          </option>
        )}
        {alerts.map((a) => (
          <option key={a.key} value={a.key}>
            {a.title || w.alert.untitled}
          </option>
        ))}
      </select>
      {alert ? (
        <select
          className={e.select}
          aria-label={w.alert.answer}
          value={answer?.id ?? ''}
          aria-invalid={!answer || undefined}
          onChange={(ev) => onChange({ ...when, action: ev.target.value })}
          data-home-rule-answer-action=""
        >
          {answer ? null : (
            <option value="" disabled>
              {w.alert.pickAnswer}
            </option>
          )}
          {alert.answers.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label === null ? w.alert.acknowledge : a.label || w.alert.answer}
            </option>
          ))}
        </select>
      ) : null}
      <span className={cx(e.hint, e.line)}>{w.alert.answerNote}</span>
    </>
  );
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
  const noteOf = useContext(RuleEventNote);
  switch (cond.if) {
    case 'value': {
      const v = cond.value ? choices.value(cond.value) : null;
      const note = noteOf(cond.value);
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
          {note ? <span className={cx(e.hint, e.line)}>{note}</span> : null}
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
    case 'mode':
      return (
        <>
          <fieldset className={e.days} aria-label={w.if.mode} aria-invalid={!cond.is.length || undefined}>
            {HOME_PLACE_MODES.map((m) => {
              const on = cond.is.includes(m);
              return (
                <button
                  key={m}
                  type="button"
                  className={e.day}
                  aria-pressed={on}
                  onClick={() =>
                    onChange({ ...cond, is: on ? cond.is.filter((x) => x !== m) : [...cond.is, m] })
                  }
                >
                  {w.mode[m]}
                </button>
              );
            })}
          </fieldset>
          <span className={e.nestedRow}>
            <span className={e.word}>{w.people.guests}</span>
            <select
              className={e.select}
              aria-label={w.people.guests}
              value={cond.guests === null ? 'any' : cond.guests ? 'yes' : 'no'}
              onChange={(ev) =>
                onChange({ ...cond, guests: ev.target.value === 'any' ? null : ev.target.value === 'yes' })
              }
            >
              <option value="any">{w.people.guestsAny}</option>
              <option value="yes">{w.people.guestsYes}</option>
              <option value="no">{w.people.guestsNo}</option>
            </select>
          </span>
        </>
      );
    case 'presence':
      return (
        <>
          <WhoPicker who={cond.who} onChange={(who) => onChange({ ...cond, who })} choices={choices} w={w} />
          <select
            className={e.select}
            aria-label={w.if.presence}
            value={cond.is}
            onChange={(ev) => onChange({ ...cond, is: ev.target.value as 'home' | 'away' })}
          >
            <option value="home">{w.people.isHome}</option>
            <option value="away">{w.people.isAway}</option>
          </select>
        </>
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
    case 'mode':
      return (
        <>
          <span className={e.word}>{w.people.modeTo}</span>
          <ModeSelect value={step.to} onChange={(to) => onChange({ ...step, to })} label={w.do.mode} w={w} />
        </>
      );
    case 'notify':
      return <NotifyFields step={step} onChange={onChange} choices={choices} w={w} />;
  }
}

/** A phone message: to everyone or the people picked, its title and words, and whether it is urgent. */
function NotifyFields({
  step,
  onChange,
  choices,
  w,
}: {
  step: Extract<HomeDoForm, { do: 'notify' }>;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const id = useId();
  return (
    <div className={cx(e.notify, e.wide)}>
      <div className={e.nestedRow}>
        <span className={e.word}>{w.people.to}</span>
        <select
          className={e.select}
          aria-label={w.people.to}
          value={step.everyone ? 'everyone' : 'chosen'}
          onChange={(ev) => {
            const everyone = ev.target.value === 'everyone';
            // Roles narrow only a message to everyone: chosen people are already exact.
            const incident = step.incident && !everyone ? { ...step.incident, roles: null } : step.incident;
            onChange({ ...step, everyone, ...(incident ? { incident } : {}) });
          }}
        >
          <option value="everyone">{w.people.toEveryone}</option>
          <option value="chosen">{w.people.toChosen}</option>
        </select>
      </div>
      {step.everyone ? null : choices.people.length ? (
        <fieldset className={e.days} aria-label={w.people.toChosen}>
          {choices.people.map((p) => {
            const on = step.people.includes(p.person);
            return (
              <button
                key={p.person}
                type="button"
                className={e.day}
                aria-pressed={on}
                disabled={!on && step.people.length >= HOME_RULE_LIMITS.notifyPeople}
                onClick={() =>
                  onChange({
                    ...step,
                    people: on ? step.people.filter((x) => x !== p.person) : [...step.people, p.person],
                  })
                }
              >
                {p.name}
              </button>
            );
          })}
        </fieldset>
      ) : (
        <span className={e.hint}>{w.people.none}</span>
      )}
      <label className={e.notifyField} htmlFor={`${id}-title`}>
        {w.people.title}
        <input
          id={`${id}-title`}
          className={e.input}
          value={step.title}
          maxLength={HOME_RULE_LIMITS.notifyTitle}
          placeholder={w.people.titlePlaceholder}
          onChange={(ev) => onChange({ ...step, title: ev.target.value })}
        />
      </label>
      <label className={e.notifyField} htmlFor={`${id}-says`}>
        {w.people.says}
        <textarea
          id={`${id}-says`}
          className={cx(e.input, e.textarea)}
          value={step.says}
          rows={2}
          maxLength={HOME_RULE_LIMITS.notifySays}
          placeholder={w.people.saysPlaceholder}
          onChange={(ev) => onChange({ ...step, says: ev.target.value })}
        />
      </label>
      <label className={e.check}>
        <input
          type="checkbox"
          checked={step.urgent}
          onChange={(ev) => onChange({ ...step, urgent: ev.target.checked })}
        />
        <span>{w.people.urgent}</span>
        <span className={e.hint}>{w.people.urgentNote}</span>
      </label>
      <AlertPart step={step} onChange={onChange} w={w} />
    </div>
  );
}

/**
 * From 2.30: whether a message is an incident alert, and its parts. Each part shows what it is, so what is kept is what
 * the person saw. Where the Home box takes no alerts it shows nothing, unless the message is one already.
 */
function AlertPart({
  step,
  onChange,
  w,
}: {
  step: Extract<HomeDoForm, { do: 'notify' }>;
  onChange: (step: HomeDoForm) => void;
  w: EW;
}) {
  const { offered, form } = useContext(RuleAlerts);
  const id = useId();
  const incident = step.incident ?? null;
  if (!offered && !incident) return null;
  const set = (patch: Partial<HomeIncidentForm>) =>
    incident && onChange({ ...step, incident: { ...incident, ...patch } });
  const alerts = form ? homeRuleAlerts(form) : [];
  const others = alerts.filter((a) => a.key !== incident?.key);
  // The alert is named by its first message's title, which may be another message's.
  const own = alerts.find((a) => a.key === incident?.key)?.title || step.title.trim() || w.alert.untitled;
  const hours = incident?.expiresInS != null && incident.expiresInS % 3600 === 0;
  return (
    <>
      <label className={e.check}>
        <input
          type="checkbox"
          checked={!!incident}
          onChange={(ev) =>
            onChange({
              ...step,
              incident: ev.target.checked
                ? homeBlankIncident(form ?? { do: [], until: null }, step.title)
                : null,
            })
          }
          data-home-rule-alert=""
        />
        <span>{w.alert.make}</span>
        <span className={e.hint}>{w.alert.makeNote}</span>
      </label>
      {incident ? (
        <div className={e.nested} data-home-rule-alert-part="">
          {others.length ? (
            <div className={e.nestedRow}>
              <span className={e.word}>{w.alert.which}</span>
              <select
                className={e.select}
                aria-label={w.alert.which}
                value={incident.key}
                onChange={(ev) =>
                  set({
                    key:
                      ev.target.value === '' && form ? homeNewIncidentKey(form, step.title) : ev.target.value,
                  })
                }
              >
                <option value={incident.key}>{own}</option>
                {others.map((a) => (
                  <option key={a.key} value={a.key}>
                    {a.title || w.alert.untitled}
                  </option>
                ))}
                <option value="">{w.alert.newAlert}</option>
              </select>
            </div>
          ) : null}
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.change}</span>
            <select
              className={e.select}
              aria-label={w.alert.change}
              value={incident.change}
              onChange={(ev) =>
                onChange({
                  ...step,
                  incident: homeIncidentWithChange(incident, ev.target.value as HomeIncidentForm['change']),
                })
              }
            >
              <option value="open">{w.alert.changes.open}</option>
              <option value="update">{w.alert.changes.update}</option>
              <option value="resolved">{w.alert.changes.resolved}</option>
            </select>
          </div>
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.quiet}</span>
            <select
              className={e.select}
              aria-label={w.alert.quiet}
              value={incident.quiet}
              aria-invalid={(incident.quiet === 'break_through' && !step.urgent) || undefined}
              onChange={(ev) => set({ quiet: ev.target.value as HomeIncidentForm['quiet'] })}
            >
              <option value="respect">{w.alert.quiets.respect}</option>
              <option value="break_through" disabled={!step.urgent && incident.quiet !== 'break_through'}>
                {w.alert.quiets.break_through}
              </option>
            </select>
            <span className={e.hint}>{w.alert.quietNote}</span>
          </div>
          {step.everyone || incident.roles ? (
            <div className={e.nestedRow}>
              <span className={e.word}>{w.alert.roles}</span>
              <select
                className={e.select}
                aria-label={w.alert.roles}
                value={incident.roles ? 'some' : 'all'}
                onChange={(ev) => set({ roles: ev.target.value === 'some' ? [...ROLES] : null })}
              >
                <option value="all">{w.alert.rolesAll}</option>
                <option value="some">{w.alert.rolesSome}</option>
              </select>
              {incident.roles ? (
                <fieldset className={e.days} aria-label={w.alert.rolesSome}>
                  {ROLES.map((role) => {
                    const on = incident.roles?.includes(role) ?? false;
                    return (
                      <button
                        key={role}
                        type="button"
                        className={e.day}
                        aria-pressed={on}
                        onClick={() =>
                          set({
                            roles: on
                              ? (incident.roles ?? []).filter((r) => r !== role)
                              : [...(incident.roles ?? []), role],
                          })
                        }
                      >
                        {w.alert.role[role]}
                      </button>
                    );
                  })}
                </fieldset>
              ) : null}
              {step.everyone ? null : <span className={cx(e.hint, e.line)}>{w.alert.rolesNamed}</span>}
            </div>
          ) : null}
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.minRole}</span>
            <select
              className={e.select}
              aria-label={w.alert.minRole}
              value={incident.minRole}
              onChange={(ev) => set({ minRole: ev.target.value as HomeIncidentForm['minRole'] })}
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {w.alert.role[role]}
                </option>
              ))}
            </select>
            <span className={e.hint}>{w.alert.minRoleNote}</span>
          </div>
          {incident.change === 'resolved' && !incident.actions.length ? (
            <span className={e.hint}>{w.alert.answersResolved}</span>
          ) : (
            <fieldset className={e.notify} aria-label={w.alert.answers} data-home-rule-alert-answers="">
              <span className={e.word}>{w.alert.answers}</span>
              <span className={e.hint}>{w.alert.answersNote}</span>
              {incident.actions.map((a, n) => (
                <div className={e.nestedRow} key={a.id}>
                  <input
                    className={e.input}
                    id={`${id}-answer-${a.id}`}
                    aria-label={w.alert.answerLabel}
                    value={a.label}
                    maxLength={HOME_RULE_LIMITS.alertActionLabel}
                    placeholder={w.alert.answerPlaceholder}
                    aria-invalid={!a.label.trim() || undefined}
                    onChange={(ev) =>
                      set({ actions: replace(incident.actions, n, { ...a, label: ev.target.value }) })
                    }
                  />
                  <select
                    className={e.select}
                    aria-label={w.alert.answerWho}
                    value={a.minRole ?? ''}
                    onChange={(ev) =>
                      set({
                        actions: replace(incident.actions, n, {
                          ...a,
                          minRole: (ev.target.value || null) as HomeIncidentForm['minRole'] | null,
                        }),
                      })
                    }
                  >
                    <option value="">{w.alert.answerAnyone}</option>
                    {ROLES.map((role) => (
                      <option key={role} value={role}>
                        {w.alert.role[role]}
                      </option>
                    ))}
                  </select>
                  <IconAct
                    icon={X}
                    label={w.alert.removeAnswer}
                    onClick={() => set({ actions: incident.actions.filter((_, i) => i !== n) })}
                  />
                </div>
              ))}
              {incident.change !== 'resolved' && incident.actions.length < HOME_RULE_LIMITS.alertActions ? (
                <div>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small, styles.ghost)}
                    onClick={() =>
                      set({
                        actions: [
                          ...incident.actions,
                          {
                            id: homeNewAlertAnswerId(form ?? { do: [step], until: null }),
                            label: '',
                            minRole: null,
                          },
                        ],
                      })
                    }
                    data-home-rule-alert-add-answer=""
                  >
                    <Icon icon={Plus} size={16} />
                    {w.alert.addAnswer}
                  </button>
                </div>
              ) : null}
            </fieldset>
          )}
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.expires}</span>
            <NumberField
              label={w.alert.expires}
              value={
                incident.expiresInS === null
                  ? null
                  : hours
                    ? incident.expiresInS / 3600
                    : incident.expiresInS / 60
              }
              onChange={(n) => set({ expiresInS: n === null ? null : n * (hours ? 3600 : 60) })}
              min={1}
              max={hours ? HOME_RULE_LIMITS.alertExpiryMax / 3600 : HOME_RULE_LIMITS.alertExpiryMax / 60}
            />
            <select
              className={e.select}
              aria-label={w.alert.expires}
              value={hours ? 'hours' : 'minutes'}
              onChange={(ev) => {
                const minutes = Math.max(1, Math.round((incident.expiresInS ?? 3600) / 60));
                set({
                  expiresInS:
                    ev.target.value === 'hours'
                      ? Math.min(24, Math.max(1, Math.round(minutes / 60))) * 3600
                      : minutes * 60,
                });
              }}
            >
              <option value="minutes">{w.part.minutes}</option>
              <option value="hours">{w.alert.hours}</option>
            </select>
            <span className={cx(e.hint, e.line)}>{w.alert.expiresNote}</span>
          </div>
        </div>
      ) : null}
    </>
  );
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
  const kinds = useRuleKinds();
  return (
    <>
      {steps.map((step, i) => (
        <PartRow
          // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
          key={i}
          kinds={kinds.do}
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
