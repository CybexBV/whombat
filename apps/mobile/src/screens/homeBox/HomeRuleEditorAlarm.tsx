/**
 * The alarm in the phone's automation editor (Home API 2.59): starting when a part of it comes into a phase, looking at
 * how it stands, and turning it on in a mode its owner opened to automations. There is no part that turns it off.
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
import { PickerRow } from '../../ui/pickerRow';
import { Choice, Hint, menu, TogglesRow } from './HomeRuleEditorInputs';

interface Common {
  choices: HomeEditorChoices;
  locale: string | null;
}

function PartitionRow({
  value,
  onPick,
  choices,
  locale,
}: Common & { value: string | null; onPick: (id: string) => void }) {
  const w = homeAlarmRuleWords(locale);
  const parts = choices.alarm ?? [];
  if (choices.alarm && !parts.length && !value) return <Hint text={w.none} />;
  const known = parts.find((p) => p.id === value);
  const shown = known?.name ?? (value ? (choices.alarm ? w.gone : value) : w.pickPart);
  return (
    <PickerRow
      label={w.part}
      value={shown}
      spoken={`${w.part}: ${shown}`}
      menu={menu([parts.map((p) => ({ id: p.id, title: p.name, checked: p.id === value }))], w.part)}
      onPick={onPick}
      last
    />
  );
}

export function AlarmWhenRows({
  when,
  onChange,
  ...common
}: Common & { when: Extract<HomeWhenForm, { on: 'alarm' }>; onChange: (when: HomeWhenForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  return (
    <>
      <PartitionRow
        {...common}
        value={when.partition}
        onPick={(partition) => onChange({ ...when, partition })}
      />
      <Choice
        label=""
        spoken={w.kindWhen}
        value={when.to}
        items={homeAlarmRulePhases('when', common.locale).map((p) => ({ id: p.phase, title: p.label }))}
        onPick={(to) => onChange({ ...when, to })}
      />
    </>
  );
}

export function AlarmIfRows({
  cond,
  onChange,
  ...common
}: Common & { cond: Extract<HomeIfOneForm, { if: 'alarm' }>; onChange: (cond: HomeIfOneForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  const phases = homeAlarmRulePhases('is', common.locale);
  return (
    <>
      <PartitionRow
        {...common}
        value={cond.partition}
        onPick={(partition) => onChange({ ...cond, partition })}
      />
      <TogglesRow
        label={w.kindIf}
        items={phases.map((p) => ({ id: p.phase, title: p.label }))}
        on={cond.is}
        onToggle={(id) =>
          onChange({
            ...cond,
            is: phases
              .map((p) => p.phase)
              .filter((p) => (p === id ? !cond.is.includes(p) : cond.is.includes(p))),
          })
        }
      />
    </>
  );
}

export function AlarmStepRows({
  step,
  onChange,
  ...common
}: Common & { step: Extract<HomeDoForm, { do: 'alarm' }>; onChange: (step: HomeDoForm) => void }) {
  const w = homeAlarmRuleWords(common.locale);
  const modesOf = (id: string | null) => common.choices.alarm?.find((p) => p.id === id)?.modes ?? [];
  const has = modesOf(step.partition);
  const modes = homeAlarmRuleModes(has.length ? has : step.arm ? [step.arm] : [], common.locale);
  const shown = modes.find((m) => m.mode === step.arm)?.label ?? w.pickMode;
  return (
    <>
      <PartitionRow
        {...common}
        value={step.partition}
        onPick={(partition) =>
          onChange({
            ...step,
            partition,
            arm: step.arm && modesOf(partition).includes(step.arm) ? step.arm : null,
          })
        }
      />
      {step.partition ? (
        <PickerRow
          label={w.mode}
          value={shown}
          spoken={`${w.mode}: ${shown}`}
          menu={menu(
            [modes.map((m) => ({ id: m.mode, title: m.label, checked: m.mode === step.arm }))],
            w.mode,
          )}
          onPick={(id) => onChange({ ...step, arm: modes.find((m) => m.mode === id)?.mode ?? null })}
          last
        />
      ) : null}
      <Hint text={`${w.armNote} ${w.neverOff}`} />
    </>
  );
}
