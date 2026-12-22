/**
 * The alarm in the web's automation editor (Home API 2.59): starting when a part of it comes into a phase, looking at how
 * it stands, and turning it on in a mode its owner opened to automations. There is no part that turns it off.
 */
import {
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeIfOneForm,
  type HomeWhenForm,
  homeAlarmRuleModes,
  homeAlarmRulePhases,
  homeAlarmRuleWords,
} from '@whombat/client/home-box';
import { cx } from '../../components/cx';
import e from './HomeRuleEditor.module.css';
import { EditorSelect } from './HomeRuleEditorInputs';

interface Common {
  choices: HomeEditorChoices;
  locale: string | null;
}

function PartitionSelect({
  value,
  onPick,
  choices,
  locale,
}: Common & { value: string | null; onPick: (id: string) => void }) {
  const w = homeAlarmRuleWords(locale);
  const parts = choices.alarm ?? [];
  const known = parts.some((p) => p.id === value);
  if (choices.alarm && !parts.length && !value) return <span className={e.hint}>{w.none}</span>;
  return (
    <EditorSelect
      aria-label={w.part}
      value={value ?? ''}
      aria-invalid={!value || (!!choices.alarm && !known) || undefined}
      onChange={(ev) => onPick(ev.target.value)}
      data-home-rule-alarm=""
    >
      <option value="" disabled>
        {w.pickPart}
      </option>
      {value && !known ? <option value={value}>{choices.alarm ? w.gone : value}</option> : null}
      {parts.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </EditorSelect>
  );
}

export function AlarmWhenFields({
  when,
  onChange,
  ...common
}: Common & { when: Extract<HomeWhenForm, { on: 'alarm' }>; onChange: (when: HomeWhenForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  return (
    <>
      <PartitionSelect
        {...common}
        value={when.partition}
        onPick={(partition) => onChange({ ...when, partition })}
      />
      <EditorSelect
        aria-label={w.kindWhen}
        value={when.to}
        onChange={(ev) => onChange({ ...when, to: ev.target.value as typeof when.to })}
      >
        {homeAlarmRulePhases('when', common.locale).map((p) => (
          <option key={p.phase} value={p.phase}>
            {p.label}
          </option>
        ))}
      </EditorSelect>
    </>
  );
}

export function AlarmIfFields({
  cond,
  onChange,
  ...common
}: Common & { cond: Extract<HomeIfOneForm, { if: 'alarm' }>; onChange: (cond: HomeIfOneForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  return (
    <>
      <PartitionSelect
        {...common}
        value={cond.partition}
        onPick={(partition) => onChange({ ...cond, partition })}
      />
      <fieldset className={e.days} aria-label={w.kindIf} aria-invalid={!cond.is.length || undefined}>
        {homeAlarmRulePhases('is', common.locale).map(({ phase, label }) => {
          const on = cond.is.includes(phase);
          return (
            <button
              key={phase}
              type="button"
              className={e.day}
              aria-pressed={on}
              onClick={() =>
                onChange({ ...cond, is: on ? cond.is.filter((x) => x !== phase) : [...cond.is, phase] })
              }
            >
              {label}
            </button>
          );
        })}
      </fieldset>
    </>
  );
}

export function AlarmStepFields({
  step,
  onChange,
  ...common
}: Common & { step: Extract<HomeDoForm, { do: 'alarm' }>; onChange: (step: HomeDoForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  const modes =
    common.choices.alarm?.find((p) => p.id === step.partition)?.modes ?? (step.arm ? [step.arm] : []);
  return (
    <>
      <PartitionSelect
        {...common}
        value={step.partition}
        onPick={(partition) => {
          const has = common.choices.alarm?.find((p) => p.id === partition)?.modes ?? [];
          onChange({ ...step, partition, arm: step.arm && has.includes(step.arm) ? step.arm : null });
        }}
      />
      {step.partition ? (
        <EditorSelect
          aria-label={w.mode}
          value={step.arm ?? ''}
          aria-invalid={!step.arm || undefined}
          onChange={(ev) => onChange({ ...step, arm: ev.target.value as NonNullable<typeof step.arm> })}
        >
          <option value="" disabled>
            {w.pickMode}
          </option>
          {homeAlarmRuleModes(modes, common.locale).map((m) => (
            <option key={m.mode} value={m.mode}>
              {m.label}
            </option>
          ))}
        </EditorSelect>
      ) : null}
      <span className={cx(e.hint, e.line)}>{`${w.armNote} ${w.neverOff}`}</span>
    </>
  );
}
