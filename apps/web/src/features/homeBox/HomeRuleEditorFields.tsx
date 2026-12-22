/**
 * The pieces of the web's automation and scene editors (`HomeRuleEditor.tsx`): value pickers by room (and from 2.21,
 * for an automation, its helpers and events after the rooms), tests, values to set within their range, days and
 * numbers, each part of a rule with its kind and its moving and removing, the cards and the Home box's preview. From
 * 2.30 a message may be an incident alert and a start may wait for an answer to one (`RuleAlerts`). From 2.32 a time
 * window may last the whole day and hold only in some months, and a step that sets a light may fade and keep a lowest
 * level, offered only where the Home box and the light take them (`RuleLighting`); what a rule has is always shown and
 * kept. Words and checks are `@whombat/client/home-box`'s.
 */

import {
  HOME_PLACE_MODES,
  HOME_RULE_LIMITS,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeFormProblem,
  type HomeIfOneForm,
  type HomeIncidentForm,
  type HomeNoDoor,
  type HomeSetForm,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIncident,
  homeBlankTest,
  homeDefaultFadeMs,
  homeDefaultFloor,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeEditorRooms,
  homeFadeBounds,
  homeFadeMsOf,
  homeFadeOffered,
  homeFadeText,
  homeFloorOffered,
  homeFormProblemsAt,
  homeIncidentWithChange,
  homeLightingSpoken,
  homeMonths,
  homeNewAlertAnswerId,
  homeNewIncidentKey,
  homeRuleAlerts,
  homeStepKinds,
  homeValueHolds,
  homeWholeDay,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import type { HomeDraftState } from '@whombat/client/home-box-app/react';
import { ArrowDown, ArrowUp, Plus, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useContext, useId, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { AccessStepFields, NoDoorStep } from '../homeAccess/AccessStep';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import { AlarmIfFields, AlarmStepFields, AlarmWhenFields } from './HomeRuleEditorAlarm';
import { ButtonFields, RoomOffFields } from './HomeRuleEditorButtons';
import { RuleEventNote } from './HomeRuleEditorChoices';
import {
  Days,
  EditorSelect,
  type EW,
  IconAct,
  ModeSelect,
  NumberField,
  Problems,
  RuleAlerts,
  RuleLighting,
  SetValue,
  TestFields,
  useRuleKinds,
  ValuePicker,
  WhoPicker,
} from './HomeRuleEditorInputs';
import { MediaStepFields } from './HomeRuleEditorMedia';
import { PriceFields } from './HomeRuleEditorPrice';
import { SceneStepMediaHint } from './HomeSceneMedia';
import styles from './HomeSection.module.css';
import { useHomeRulesHere } from './homeRulesContext';

export {
  type EW,
  IconAct,
  Problems,
  RuleAlerts,
  RuleLighting,
  SetValue,
  useEditorChoices,
  useRuleKinds,
  ValuePicker,
} from './HomeRuleEditorInputs';

const ROLES = ['member', 'admin', 'owner'] as const satisfies readonly HomeIncidentForm['minRole'][];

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
          <EditorSelect
            aria-label={w.part.after}
            value={before ? 'before' : 'after'}
            onChange={(ev) =>
              onChange({ ...when, offset: (ev.target.value === 'before' ? -1 : 1) * Math.abs(when.offset) })
            }
          >
            <option value="after">{w.part.after}</option>
            <option value="before">{w.part.before}</option>
          </EditorSelect>
          <EditorSelect
            aria-label={w.part.event}
            value={when.event}
            onChange={(ev) => onChange({ ...when, event: ev.target.value as 'sunrise' | 'sunset' })}
          >
            <option value="sunrise">{w.part.sunrise}</option>
            <option value="sunset">{w.part.sunset}</option>
          </EditorSelect>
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
          <WhoPicker
            who={when.who}
            onChange={(who) => onChange({ ...when, who, first: undefined })}
            choices={choices}
            w={w}
          />
          {choices.places || when.place ? (
            <EditorSelect
              aria-label={w.people.place}
              value={when.place ?? 'home'}
              onChange={(ev) =>
                onChange({ ...when, place: ev.target.value === 'home' ? undefined : ev.target.value })
              }
            >
              <option value="home">{w.mode.home}</option>
              {choices.places?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {when.place && !choices.places?.some((p) => p.id === when.place) ? (
                <option value={when.place} disabled>
                  —
                </option>
              ) : null}
            </EditorSelect>
          ) : null}
          <EditorSelect
            aria-label={w.when.presence}
            value={when.first ? 'first' : when.change}
            onChange={(ev) =>
              onChange({
                ...when,
                change: ev.target.value === 'leaves' ? 'leaves' : 'arrives',
                first: ev.target.value === 'first' ? true : undefined,
              })
            }
          >
            <option value="arrives">{when.place ? w.people.namedArrival : w.people.arrives}</option>
            {(choices.places || when.first) && when.who === 'anyone' ? (
              <option value="first">{w.people.first}</option>
            ) : null}
            <option value="leaves">{w.people.leaves}</option>
          </EditorSelect>
          <span className={e.hint}>
            {when.place || when.first
              ? w.people.placeHint
              : when.who === 'everyone'
                ? when.change === 'leaves'
                  ? w.people.everyoneLeaves
                  : w.people.everyoneArrives
                : w.people.sharingNote}
          </span>
        </>
      );
    case 'alert_answer':
      return <AnswerFields when={when} onChange={onChange} w={w} />;
    case 'button':
      return <ButtonFields when={when} onChange={onChange} choices={choices} w={w} locale={locale} />;
    case 'alarm':
      return <AlarmWhenFields when={when} onChange={onChange} choices={choices} locale={locale} />;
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
      <EditorSelect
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
      </EditorSelect>
      {alert ? (
        <EditorSelect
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
        </EditorSelect>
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
          <PriceFields
            cond={cond}
            test={
              <TestFields
                value={v}
                test={cond.test}
                onChange={(test) => onChange({ ...cond, test })}
                w={w}
                locale={locale}
              />
            }
          />
          {note ? <span className={cx(e.hint, e.line)}>{note}</span> : null}
        </>
      );
    }
    case 'time':
      return <TimeIfFields cond={cond} onChange={onChange} w={w} locale={locale} />;
    case 'sun':
      return (
        <EditorSelect
          aria-label={w.if.sun}
          value={cond.is}
          onChange={(ev) => onChange({ ...cond, is: ev.target.value as 'up' | 'down' })}
        >
          <option value="up">{w.part.sunUp}</option>
          <option value="down">{w.part.sunDown}</option>
        </EditorSelect>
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
            <EditorSelect
              aria-label={w.people.guests}
              value={cond.guests === null ? 'any' : cond.guests ? 'yes' : 'no'}
              onChange={(ev) =>
                onChange({ ...cond, guests: ev.target.value === 'any' ? null : ev.target.value === 'yes' })
              }
            >
              <option value="any">{w.people.guestsAny}</option>
              <option value="yes">{w.people.guestsYes}</option>
              <option value="no">{w.people.guestsNo}</option>
            </EditorSelect>
          </span>
        </>
      );
    case 'presence':
      return (
        <>
          <WhoPicker who={cond.who} onChange={(who) => onChange({ ...cond, who })} choices={choices} w={w} />
          <EditorSelect
            aria-label={w.if.presence}
            value={cond.is}
            onChange={(ev) => onChange({ ...cond, is: ev.target.value as 'home' | 'away' })}
          >
            <option value="home">{w.people.isHome}</option>
            <option value="away">{w.people.isAway}</option>
          </EditorSelect>
        </>
      );
    case 'alarm':
      return <AlarmIfFields cond={cond} onChange={onChange} choices={choices} locale={locale} />;
  }
}

/**
 * A time window: two times, or from 2.32 the whole day; its days; and from 2.32 the months it holds in. A Home box
 * before 2.32 is offered neither, but a window that has them shows them, so nothing is hidden or lost.
 */
function TimeIfFields({
  cond,
  onChange,
  w,
  locale,
}: {
  cond: Extract<HomeIfOneForm, { if: 'time' }>;
  onChange: (cond: HomeIfOneForm) => void;
  w: EW;
  locale: string | null;
}) {
  const { minor } = useContext(RuleLighting);
  const id = useId();
  const months = cond.months ?? [];
  const wholeDay = homeWholeDay(cond);
  const offered = homeLightingSpoken(minor);
  return (
    <>
      {wholeDay ? null : (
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
        </>
      )}
      {offered || wholeDay ? (
        <label className={e.check}>
          <input
            type="checkbox"
            checked={wholeDay}
            onChange={(ev) =>
              onChange(
                ev.target.checked
                  ? { ...cond, from: '00:00', to: '24:00' }
                  : { ...cond, from: '18:00', to: '07:00' },
              )
            }
            data-home-rule-whole-day=""
          />
          <span>{w.lighting.wholeDay}</span>
        </label>
      ) : null}
      <Days days={cond.days} onChange={(days) => onChange({ ...cond, days })} w={w} locale={locale} />
      {offered || months.length ? (
        <span className={cx(e.fields, e.line)} data-home-rule-months="">
          <span className={e.word} id={`${id}-months`}>
            {w.lighting.months}
          </span>
          <fieldset className={e.days} aria-labelledby={`${id}-months`}>
            {homeMonths(locale).map((m) => {
              const on = months.includes(m.month);
              return (
                <button
                  key={m.month}
                  type="button"
                  className={e.day}
                  aria-pressed={on}
                  aria-label={m.long}
                  // Removing a month is always allowed; adding one only where the Home box takes seasons.
                  disabled={!on && !offered}
                  onClick={() =>
                    onChange({
                      ...cond,
                      months: on
                        ? months.filter((x) => x !== m.month)
                        : [...months, m.month].sort((a, b) => a - b),
                    })
                  }
                >
                  {m.short}
                </button>
              );
            })}
          </fieldset>
          {months.length === 0 ? <span className={e.hint}>{w.lighting.monthsNote}</span> : null}
        </span>
      ) : null}
      {wholeDay && months.length === 0 && cond.days.length === 0 ? (
        <span className={cx(e.hint, e.line)}>{w.lighting.wholeDayNote}</span>
      ) : null}
    </>
  );
}

/**
 * A light's fade and lowest level on a step that sets it (2.32): offered only where the Home box and that light take
 * them, each kept exactly as the rule has it, with a button to remove it. A fade is typed in seconds and kept to the
 * millisecond, never rounded.
 */
function LightOptionFields({
  step,
  onChange,
  w,
  locale,
}: {
  step: HomeSetForm;
  onChange: (step: HomeDoForm) => void;
  w: EW;
  locale: string | null;
}) {
  const { minor, lights } = useContext(RuleLighting);
  const id = step.device && step.control ? `${step.device}.${step.control}` : null;
  const row = id && lights.known ? lights.of(id) : null;
  const hasFade = step.transitionMs !== undefined;
  const hasFloor = step.minLevel !== undefined;
  const fadeOffered = homeFadeOffered(minor, lights, id, step.value);
  const floorOffered = homeFloorOffered(minor, lights, id);
  if (!hasFade && !hasFloor && !fadeOffered && !floorOffered) return null;
  const { step: stepMs, max } = homeFadeBounds(row);
  const without = (key: 'transitionMs' | 'minLevel'): HomeDoForm => {
    const { [key]: _gone, ...rest } = step;
    return rest;
  };
  return (
    <span className={cx(e.fields, e.line)} data-home-rule-light-options="">
      {hasFade ? (
        <span className={e.nestedRow} data-home-rule-fade="">
          <span className={e.word}>{w.lighting.fade}</span>
          <input
            type="number"
            className={cx(e.input, e.number)}
            aria-label={w.lighting.fade}
            min={0}
            max={max / 1000}
            step={stepMs / 1000}
            value={
              step.transitionMs === null || step.transitionMs === undefined ? '' : step.transitionMs / 1000
            }
            aria-invalid={step.transitionMs === null || undefined}
            onChange={(ev) => {
              const seconds = ev.target.value === '' ? null : Number(ev.target.value);
              // Kept as typed: a time that isn't whole milliseconds is said beside it, never rounded.
              const ms = seconds === null ? null : (homeFadeMsOf(seconds) ?? seconds * 1000);
              onChange({ ...step, transitionMs: ms });
            }}
          />
          <span className={e.unit}>{w.lighting.seconds}</span>
          {row?.transition === 'yes' ? (
            <span className={e.hint}>
              {fillWords(w.lighting.fadeHint, {
                max: homeFadeText(max, locale),
                step: homeFadeText(stepMs, locale),
              })}
            </span>
          ) : null}
          <IconAct icon={X} label={w.lighting.removeFade} onClick={() => onChange(without('transitionMs'))} />
        </span>
      ) : fadeOffered ? (
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost)}
          onClick={() => onChange({ ...step, transitionMs: homeDefaultFadeMs(row) })}
          data-home-rule-add-fade=""
        >
          <Icon icon={Plus} size={16} />
          {w.lighting.addFade}
        </button>
      ) : null}
      {hasFloor ? (
        <span className={e.nestedRow} data-home-rule-floor="">
          <span className={e.word}>{w.lighting.floor}</span>
          <input
            type="number"
            className={cx(e.input, e.number)}
            aria-label={w.lighting.floor}
            min={0}
            max={100}
            step={1}
            value={step.minLevel ?? ''}
            aria-invalid={step.minLevel === null || undefined}
            onChange={(ev) =>
              onChange({ ...step, minLevel: ev.target.value === '' ? null : Number(ev.target.value) })
            }
          />
          <span className={e.unit}>%</span>
          <span className={e.hint}>{w.lighting.floorHint}</span>
          <IconAct icon={X} label={w.lighting.removeFloor} onClick={() => onChange(without('minLevel'))} />
        </span>
      ) : floorOffered ? (
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost)}
          onClick={() => onChange({ ...step, minLevel: homeDefaultFloor(row) })}
          data-home-rule-add-floor=""
        >
          <Icon icon={Plus} size={16} />
          {w.lighting.addFloor}
        </button>
      ) : null}
    </span>
  );
}

/** A step: set a device's value, apply a scene, or wait. */
export function DoFields({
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
  const app = useHomeRulesHere()?.app ?? null;
  switch (step.do) {
    case 'set': {
      const id = step.device && step.control ? `${step.device}.${step.control}` : null;
      const v = id ? choices.value(id) : null;
      return (
        <>
          <ValuePicker
            value={id}
            onChange={(nv) =>
              // A fade or lowest level stays with the step: if the new light doesn't take it, it says so beside it.
              onChange({ ...step, device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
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
          <LightOptionFields step={step} onChange={onChange} w={w} locale={locale} />
        </>
      );
    }
    case 'scene':
      return choices.scenes.length ? (
        <>
          <EditorSelect
            wide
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
          </EditorSelect>
          {step.scene ? (
            <SceneStepMediaHint app={app} scene={step.scene} o={{ locale }} className={e.hint} />
          ) : null}
        </>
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
          <EditorSelect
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
          </EditorSelect>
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
    case 'media':
      return <MediaStepFields step={step} onChange={onChange} choices={choices} locale={locale} />;
    case 'room_off':
      return <RoomOffFields step={step} onChange={onChange} choices={choices} w={w} locale={locale} />;
    case 'access':
      return <AccessStepFields step={step} onChange={onChange} />;
    case 'alarm':
      return <AlarmStepFields step={step} onChange={onChange} choices={choices} locale={locale} />;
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
        <EditorSelect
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
        </EditorSelect>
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
              <EditorSelect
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
              </EditorSelect>
            </div>
          ) : null}
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.change}</span>
            <EditorSelect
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
            </EditorSelect>
          </div>
          <div className={e.nestedRow}>
            <span className={e.word}>{w.alert.quiet}</span>
            <EditorSelect
              aria-label={w.alert.quiet}
              value={incident.quiet}
              aria-invalid={(incident.quiet === 'break_through' && !step.urgent) || undefined}
              onChange={(ev) => set({ quiet: ev.target.value as HomeIncidentForm['quiet'] })}
            >
              <option value="respect">{w.alert.quiets.respect}</option>
              <option value="break_through" disabled={!step.urgent && incident.quiet !== 'break_through'}>
                {w.alert.quiets.break_through}
              </option>
            </EditorSelect>
            <span className={e.hint}>{w.alert.quietNote}</span>
          </div>
          {step.everyone || incident.roles ? (
            <div className={e.nestedRow}>
              <span className={e.word}>{w.alert.roles}</span>
              <EditorSelect
                aria-label={w.alert.roles}
                value={incident.roles ? 'some' : 'all'}
                onChange={(ev) => set({ roles: ev.target.value === 'some' ? [...ROLES] : null })}
              >
                <option value="all">{w.alert.rolesAll}</option>
                <option value="some">{w.alert.rolesSome}</option>
              </EditorSelect>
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
            <EditorSelect
              aria-label={w.alert.minRole}
              value={incident.minRole}
              onChange={(ev) => set({ minRole: ev.target.value as HomeIncidentForm['minRole'] })}
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {w.alert.role[role]}
                </option>
              ))}
            </EditorSelect>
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
                  <EditorSelect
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
                  </EditorSelect>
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
            <EditorSelect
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
            </EditorSelect>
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
        <EditorSelect aria-label={w.rule.kind} value={kind} onChange={(ev) => onKind(ev.target.value as K)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {kindWords[k]}
            </option>
          ))}
        </EditorSelect>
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
  noDoor = null,
  w,
  locale,
}: {
  steps: HomeDoForm[];
  onChange: (steps: HomeDoForm[]) => void;
  at: string;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  /** Why no step here may move a gate, garage door or lock; null or left out where one may. */
  noDoor?: HomeNoDoor | null;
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
          kinds={homeStepKinds(kinds.do, noDoor, step.do)}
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
      {noDoor && !steps.some((x) => x.do === 'access') ? <NoDoorStep why={noDoor} /> : null}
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
