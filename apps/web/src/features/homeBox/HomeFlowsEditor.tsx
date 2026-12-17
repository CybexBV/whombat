/**
 * Making and changing a flow on the web (Home API 2.36, `rules.flows`), without the assistant, Home Assistant or YAML:
 * its starts and conditions (the automation editor's own fields), how it takes another start, the numbers it keeps, and
 * its steps, each kind with its own fields and steps inside choices, repeats and side-by-side branches, three levels at
 * most; a script's call names each of the script's inputs. Then the Home box checks it with every script it calls, the
 * person reads what changed, what it may set and every effect Home reviewed, may try it (nothing is sent), and saves it
 * switched off; undo while Home holds it. The words and checks are `@whombat/client/home-box-app`'s.
 */

import {
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeWhenForm,
  homeBlankIf,
  homeBlankIfOne,
  homeBlankTest,
  homeBlankWhen,
  homeEditorRooms,
} from '@whombat/client/home-box';
import {
  fillWords,
  HOME_FLOW_TOP,
  type HomeFlowArgForm,
  type HomeFlowBranchForm,
  type HomeFlowCompare,
  type HomeFlowDryRunView,
  type HomeFlowForm,
  type HomeFlowGuardForm,
  type HomeFlowGuardKind,
  type HomeFlowRunsForm,
  type HomeFlowStepForm,
  type HomeFlowStepKind,
  type HomeFlowsContext,
  type HomeFlowsWords,
  type HomeFlowVarForm,
  homeFlowBlankGuard,
  homeFlowBlankStep,
  homeFlowCallArgs,
  homeFlowCallOf,
  homeFlowGuardKind,
  homeFlowKindsAt,
  homeFlowNests,
  homeFlowNewVar,
  homeFlowProblemsAt,
  type ScriptParam,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import type { HomeFlowEditor } from '@whombat/client/home-box-app/react';
import { Check, Play, TriangleAlert, Undo2, Workflow, X } from 'lucide-react';
import { type ReactNode, useContext, useEffect, useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import {
  AddButton,
  FlowEditingProvider,
  FlowPart,
  Num,
  NumberFields,
  PartProblems,
  ProblemSummary,
  reads,
  Select,
  Tick,
  useEditing,
  useFlowEditing,
  WholePicker,
} from './HomeFlowFields';
import f from './HomeFlows.module.css';
import { DraftOperationsCard, useDraftOperationReview } from './HomeOperationReview';
import e from './HomeRuleEditor.module.css';
import { RuleEventNote } from './HomeRuleEditorChoices';
import { DoFields, IconAct, IfOneFields, replace, ValuePicker, WhenFields } from './HomeRuleEditorFields';
import { NumberField, TestFields } from './HomeRuleEditorInputs';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { Spinning, WorkshopPanel } from './HomeWorkshopParts';
import type { HomeRulesHere } from './homeRulesContext';

/* Guards --------------------------------------------------------------------------------------------------------- */

/** A condition's own fields: the automation editor's, but a value's picker shows its whole choice. */
function IfFields({ cond, onChange }: { cond: HomeIfOneForm; onChange: (cond: HomeIfOneForm) => void }) {
  const ed = useEditing();
  const noteOf = useContext(RuleEventNote);
  if (cond.if !== 'value')
    return <IfOneFields cond={cond} onChange={onChange} choices={ed.choices} w={ed.ew} locale={ed.locale} />;
  const v = cond.value ? ed.choices.value(cond.value) : null;
  const note = noteOf(cond.value);
  return (
    <>
      <WholePicker>
        <ValuePicker
          value={cond.value}
          onChange={(nv) => onChange({ ...cond, value: nv.id, test: homeBlankTest(nv) })}
          rooms={reads(ed.choices)}
          choices={ed.choices}
          placeholder={ed.ew.part.pickValue}
          label={ed.ew.part.value}
          w={ed.ew}
        />
      </WholePicker>
      <TestFields
        value={v}
        test={cond.test}
        onChange={(test) => onChange({ ...cond, test })}
        w={ed.ew}
        locale={ed.locale}
      />
      {note ? <span className={cx(e.hint, e.line)}>{note}</span> : null}
    </>
  );
}

function GuardRow({
  guard,
  onChange,
  onRemove,
  at,
}: {
  guard: HomeFlowGuardForm;
  onChange: (g: HomeFlowGuardForm) => void;
  onRemove: (() => void) | undefined;
  at: string;
}) {
  const ed = useEditing();
  const g = ed.w.guard;
  const kinds: { value: HomeFlowGuardKind; label: string }[] = [
    ...ed.kinds.ifOne.map((k) => ({ value: k as HomeFlowGuardKind, label: ed.ew.if[k] })),
    { value: 'var', label: g.var },
    { value: 'waited', label: g.waited },
  ];
  return (
    <div className={f.guard} data-home-flow-guard={homeFlowGuardKind(guard)}>
      <Select
        value={homeFlowGuardKind(guard)}
        options={kinds}
        onChange={(k) => onChange(homeFlowBlankGuard(k, { vars: ed.readable.map((v) => v.id) }))}
        label={ed.ew.rule.kind}
      />
      {guard.if === 'rule' ? (
        <IfFields cond={guard.cond as HomeIfOneForm} onChange={(cond) => onChange({ if: 'rule', cond })} />
      ) : guard.if === 'var' ? (
        <>
          <Select
            value={guard.var ?? ''}
            options={ed.readable.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(v) => onChange({ ...guard, var: v })}
            label={ed.w.number.pickVar}
          />
          <Select
            value={guard.is}
            options={(['above', 'below', 'equal'] as const).map((k) => ({ value: k, label: g.is[k] }))}
            onChange={(is) => onChange({ ...guard, is })}
            label={ed.ew.part.is}
          />
          <Num
            value={guard.than}
            onChange={(than) => onChange({ ...guard, than })}
            label={ed.w.number.fixed}
          />
        </>
      ) : ed.waits.length ? (
        <>
          <Select
            value={guard.wait ?? ''}
            options={ed.waits.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(wait) => onChange({ ...guard, wait })}
            label={g.pickWait}
          />
          <Select
            value={guard.came ? 'came' : 'timedOut'}
            options={[
              { value: 'came', label: g.came },
              { value: 'timedOut', label: g.timedOut },
            ]}
            onChange={(v) => onChange({ ...guard, came: v === 'came' })}
            label={g.waited}
          />
        </>
      ) : (
        <span className={e.hint}>{g.noWaits}</span>
      )}
      {onRemove ? (
        <IconAct icon={X} label={ed.ew.rule.remove} onClick={onRemove} disabled={ed.disabled} />
      ) : null}
      <PartProblems at={at} />
    </div>
  );
}

function GuardList({
  guards,
  onChange,
  at,
  min,
}: {
  guards: HomeFlowGuardForm[];
  onChange: (g: HomeFlowGuardForm[]) => void;
  at: string;
  min: number;
}) {
  const ed = useEditing();
  return (
    <div className={f.guards}>
      {guards.map((g, i) => (
        <GuardRow
          // biome-ignore lint/suspicious/noArrayIndexKey: a guard has no id; its place is what it is.
          key={i}
          guard={g}
          at={`${at}.${i}`}
          onChange={(next) => onChange(replace(guards, i, next))}
          onRemove={guards.length > min ? () => onChange(guards.filter((_, n) => n !== i)) : undefined}
        />
      ))}
      {guards.length < 8 ? (
        <AddButton
          label={ed.w.step.addGuard}
          onClick={() => onChange([...guards, homeFlowBlankGuard('value', { vars: [] })])}
        />
      ) : null}
    </div>
  );
}

/* Steps ---------------------------------------------------------------------------------------------------------- */

function argOptions(param: ScriptParam, rooms: readonly HomeEditorRoom[]): HomeEditorRoom[] {
  if (param.kind !== 'target') return [...rooms];
  const ranges = new Set<string>(param.ranges);
  return rooms
    .map((r) => ({
      ...r,
      devices: r.devices
        .map((d) => ({ ...d, values: d.values.filter((v) => !!v.range && ranges.has(v.range.kind)) }))
        .filter((d) => d.values.length),
    }))
    .filter((r) => r.devices.length);
}

function ArgFields({
  param,
  arg,
  onChange,
  at,
}: {
  param: ScriptParam;
  arg: HomeFlowArgForm;
  onChange: (arg: HomeFlowArgForm) => void;
  at: string;
}) {
  const ed = useEditing();
  const w = ed.w;
  const optional = param.kind !== 'number' && !param.required;
  const label = optional ? `${param.name} (${w.common.optional})` : param.name;
  const keep = optional ? (
    <Tick
      checked={arg.kind === 'none'}
      onChange={(on) =>
        onChange(
          on
            ? { kind: 'none' }
            : param.kind === 'target'
              ? { kind: 'target', value: null }
              : param.kind === 'scene'
                ? { kind: 'scene', scene: null }
                : { kind: 'value', value: null },
        )
      }
      label={w.step.leaveOut}
    />
  ) : null;
  let field: ReactNode = null;
  if (param.kind === 'number')
    field = (
      <NumberFields
        value={arg.kind === 'number' ? arg.value : { kind: 'fixed', value: null }}
        onChange={(value) => onChange({ kind: 'number', value })}
        label={param.name}
      />
    );
  else if (arg.kind === 'target')
    field = (
      <WholePicker>
        <ValuePicker
          value={arg.value}
          onChange={(v) => onChange({ kind: 'target', value: v.id })}
          rooms={argOptions(param, homeEditorRooms(ed.choices, 'set'))}
          choices={ed.choices}
          placeholder={ed.ew.part.pickDevice}
          label={param.name}
          w={ed.ew}
        />
      </WholePicker>
    );
  else if (arg.kind === 'scene')
    field = (
      <Select
        value={arg.scene ?? ''}
        options={ed.choices.scenes.map((sc) => ({ value: sc.scene, label: sc.name }))}
        onChange={(scene) => onChange({ kind: 'scene', scene })}
        label={param.name}
      />
    );
  else if (arg.kind === 'value' && param.kind === 'value') {
    const of = param.of;
    field =
      of.is === 'switch' ? (
        <Select
          value={arg.value === null ? '' : arg.value ? 'on' : 'off'}
          options={[
            { value: 'on', label: ed.ew.part.onWord },
            { value: 'off', label: ed.ew.part.offWord },
          ]}
          onChange={(v) => onChange({ kind: 'value', value: v === 'on' })}
          label={param.name}
        />
      ) : of.is === 'choice' ? (
        <Select
          value={typeof arg.value === 'string' ? arg.value : ''}
          options={of.options.map((o) => ({ value: o, label: o.replace(/_/g, ' ') }))}
          onChange={(v) => onChange({ kind: 'value', value: v })}
          label={param.name}
        />
      ) : (
        <Num
          value={typeof arg.value === 'number' ? arg.value : null}
          onChange={(v) => onChange({ kind: 'value', value: v })}
          label={param.name}
          min={of.min}
          max={of.max}
          step={of.step}
        />
      );
  }
  return (
    <div className={f.guard} data-home-flow-arg={param.param}>
      <span className={e.word}>{label}</span>
      {arg.kind === 'none' ? null : field}
      {keep}
      <PartProblems at={at} />
    </div>
  );
}

function CallFields({
  step,
  onChange,
  at,
}: {
  step: Extract<HomeFlowStepForm, { do: 'call' }>;
  onChange: (s: HomeFlowStepForm) => void;
  at: string;
}) {
  const ed = useEditing();
  const w = ed.w.step;
  const script = step.script ? ed.script(step.script) : null;
  const known = ed.scripts.some((r) => r.script === step.script);
  return (
    <div className={f.branch}>
      <div className={f.inline}>
        {ed.scripts.length || step.script ? (
          <Select
            value={step.script ?? ''}
            options={[
              ...ed.scripts.map((r) => ({ value: r.script, label: r.name })),
              ...(step.script && !known
                ? [{ value: step.script, label: script?.name ?? ed.w.describe.aScript }]
                : []),
            ]}
            onChange={(id) => {
              const chosen = ed.script(id);
              const row = ed.scripts.find((r) => r.script === id);
              onChange(
                chosen
                  ? homeFlowCallOf(step, chosen)
                  : { ...step, script: id, revision: row?.revision ?? null, args: [] },
              );
            }}
            label={w.script}
          />
        ) : (
          <span className={e.hint}>{w.noScripts}</span>
        )}
        <Select
          value={step.wait ? 'wait' : 'start'}
          options={[
            { value: 'wait', label: w.waitScript },
            { value: 'start', label: w.startScript },
          ]}
          onChange={(v) => onChange({ ...step, wait: v === 'wait' })}
          label={w.script}
        />
      </div>
      {step.script && script === undefined ? <Spinning text={w.loadingScript} /> : null}
      {script ? (
        <>
          {script.revision !== step.revision ? (
            <div className={f.inline}>
              <span className={f.problem}>
                {fillWords(ed.w.editor.useNewerNote, { script: script.name })}
              </span>
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.grows)}
                onClick={() => onChange(homeFlowCallOf(step, script))}
                disabled={ed.disabled}
                data-home-flow-use-newer=""
              >
                {ed.w.editor.useNewer}
              </button>
            </div>
          ) : null}
          {script.params.length ? (
            <fieldset className={cx(f.guards, f.group)} aria-label={w.fills}>
              {homeFlowCallArgs(step, script).map(({ param, arg }) => (
                <ArgFields
                  key={param.param}
                  param={param}
                  arg={arg}
                  at={`${at}.args.${Math.max(
                    0,
                    step.args.findIndex((a) => a.param === param.param),
                  )}`}
                  onChange={(next) => {
                    const args = homeFlowCallArgs(step, script).map((a) =>
                      a.param.param === param.param
                        ? { param: param.param, arg: next }
                        : { param: a.param.param, arg: a.arg },
                    );
                    onChange({ ...step, args });
                  }}
                />
              ))}
            </fieldset>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** One step's own fields, beside its kind. */
function StepFields({ step, onChange }: { step: HomeFlowStepForm; onChange: (s: HomeFlowStepForm) => void }) {
  const ed = useEditing();
  const w = ed.w.step;
  switch (step.do) {
    case 'set':
    case 'scene':
    case 'wait':
      return (
        <DoFields
          step={step}
          onChange={(next) => onChange(next as HomeFlowStepForm)}
          choices={ed.choices}
          w={ed.ew}
          locale={ed.locale}
        />
      );
    case 'delay':
      return (
        <NumberFields
          value={step.seconds}
          onChange={(seconds) => onChange({ ...step, seconds })}
          label={w.seconds}
        />
      );
    case 'wait_until': {
      const v = step.value ? ed.choices.value(step.value) : null;
      return (
        <>
          <WholePicker>
            <ValuePicker
              value={step.value}
              onChange={(nv) => onChange({ ...step, value: nv.id, test: null })}
              rooms={reads(ed.choices)}
              choices={ed.choices}
              placeholder={ed.w.number.pickValue}
              label={w.value}
              w={ed.ew}
            />
          </WholePicker>
          <TestFields
            value={v}
            test={step.test}
            onChange={(test) => onChange({ ...step, test })}
            w={ed.ew}
            locale={ed.locale}
          />
          <span className={e.word}>{w.timeout}</span>
          <NumberField
            value={step.timeout}
            onChange={(timeout) => onChange({ ...step, timeout })}
            label={w.timeout}
            min={1}
            max={3600}
            unit={ed.ew.part.seconds}
          />
          <Select
            value={step.onTimeout}
            options={[
              { value: 'go_on', label: w.goOn },
              { value: 'stop', label: w.stopRun },
            ]}
            onChange={(onTimeout) => onChange({ ...step, onTimeout })}
            label={w.onTimeout}
          />
          <Tick
            checked={step.already}
            onChange={(already) => onChange({ ...step, already })}
            label={w.already}
          />
          <Tick
            checked={step.as !== null}
            onChange={(on) => onChange({ ...step, as: on ? ed.newWait() : null })}
            label={w.remember}
          />
        </>
      );
    }
    case 'let':
      return (
        <>
          <Select
            value={step.var ?? ''}
            options={ed.settable.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(v) => onChange({ ...step, var: v })}
            label={ed.w.number.pickVar}
          />
          <span className={e.word}>{w.varTo}</span>
          <NumberFields value={step.to} onChange={(to) => onChange({ ...step, to })} label={w.varTo} />
        </>
      );
    case 'stop':
      return (
        <Tick checked={step.error} onChange={(error) => onChange({ ...step, error })} label={w.stopError} />
      );
    case 'repeat':
      return (
        <>
          <NumberFields
            value={step.times}
            onChange={(times) => onChange({ ...step, times })}
            label={w.times}
          />
          <span className={e.word}>{w.end}</span>
          <Select
            value={step.end}
            options={[
              { value: 'none', label: w.endNone },
              { value: 'while', label: w.endWhile },
              { value: 'until', label: w.endUntil },
            ]}
            onChange={(end) =>
              onChange({
                ...step,
                end,
                guards:
                  end === 'none'
                    ? []
                    : step.guards.length
                      ? step.guards
                      : [homeFlowBlankGuard('value', { vars: [] })],
              })
            }
            label={w.end}
          />
        </>
      );
    default:
      return null;
  }
}

/** What sits under a step: a choice's branches, a repeat's guards and steps, side-by-side branches, a call's inputs. */
function StepInner({
  step,
  onChange,
  at,
  level,
  inParallel,
}: {
  step: HomeFlowStepForm;
  onChange: (s: HomeFlowStepForm) => void;
  at: string;
  level: number;
  inParallel: boolean;
}) {
  const ed = useEditing();
  const w = ed.w.step;
  const inner = level + 1;
  switch (step.do) {
    case 'call':
      return (
        <div className={f.inner}>
          <CallFields step={step} onChange={onChange} at={at} />
        </div>
      );
    case 'choose':
      return (
        <div className={f.inner}>
          {step.branches.map((b, j) => {
            const set = (next: HomeFlowBranchForm) =>
              onChange({ ...step, branches: replace(step.branches, j, next) });
            return (
              <fieldset
                // biome-ignore lint/suspicious/noArrayIndexKey: a branch has no id; its place is what it is.
                key={j}
                className={cx(f.branch, f.group)}
                aria-label={fillWords(w.branch, { n: String(j + 1) })}
              >
                <div className={f.branchHead}>
                  <b>{fillWords(w.branch, { n: String(j + 1) })}</b>
                  <span className={e.hint}>{w.branchIf}</span>
                  {step.branches.length > 1 ? (
                    <IconAct
                      icon={X}
                      label={fillWords(w.removeBranch, { n: String(j + 1) })}
                      onClick={() => onChange({ ...step, branches: step.branches.filter((_, n) => n !== j) })}
                      disabled={ed.disabled}
                    />
                  ) : null}
                </div>
                <PartProblems at={`${at}.branches.${j}`} />
                <GuardList
                  guards={b.if}
                  onChange={(g) => set({ ...b, if: g })}
                  at={`${at}.branches.${j}.if`}
                  min={1}
                />
                <BlockEditor
                  steps={b.steps}
                  onChange={(steps) => set({ ...b, steps })}
                  at={`${at}.branches.${j}.steps`}
                  level={inner}
                  inParallel={inParallel}
                  min={1}
                />
              </fieldset>
            );
          })}
          {step.branches.length < 8 ? (
            <AddButton
              label={w.addBranch}
              onClick={() =>
                onChange({
                  ...step,
                  branches: [
                    ...step.branches,
                    {
                      if: [homeFlowBlankGuard('value', { vars: [] })],
                      steps: [homeFlowBlankStep('set', { vars: [] })],
                    },
                  ],
                })
              }
            />
          ) : null}
          <fieldset className={cx(f.branch, f.group)} aria-label={w.otherwise}>
            <div className={f.branchHead}>
              <b>{w.otherwise}</b>
              {step.otherwise.length ? null : <span className={e.hint}>{w.otherwiseNone}</span>}
            </div>
            <BlockEditor
              steps={step.otherwise}
              onChange={(otherwise) => onChange({ ...step, otherwise })}
              at={`${at}.otherwise`}
              level={inner}
              inParallel={inParallel}
              min={0}
            />
          </fieldset>
        </div>
      );
    case 'repeat':
      return (
        <div className={f.inner}>
          {step.end !== 'none' ? (
            <GuardList
              guards={step.guards}
              onChange={(guards) => onChange({ ...step, guards })}
              at={`${at}.guards`}
              min={1}
            />
          ) : null}
          <BlockEditor
            steps={step.steps}
            onChange={(steps) => onChange({ ...step, steps })}
            at={`${at}.steps`}
            level={inner}
            inParallel={inParallel}
            min={1}
          />
        </div>
      );
    case 'parallel':
      return (
        <div className={f.inner}>
          {step.branches.map((b, j) => (
            <fieldset
              // biome-ignore lint/suspicious/noArrayIndexKey: a branch has no id; its place is what it is.
              key={j}
              className={cx(f.branch, f.group)}
              aria-label={fillWords(w.side, { n: String(j + 1) })}
            >
              <div className={f.branchHead}>
                <b>{fillWords(w.side, { n: String(j + 1) })}</b>
                {step.branches.length > 2 ? (
                  <IconAct
                    icon={X}
                    label={fillWords(w.removeSide, { n: String(j + 1) })}
                    onClick={() => onChange({ ...step, branches: step.branches.filter((_, n) => n !== j) })}
                    disabled={ed.disabled}
                  />
                ) : null}
              </div>
              <BlockEditor
                steps={b.steps}
                onChange={(steps) => onChange({ ...step, branches: replace(step.branches, j, { steps }) })}
                at={`${at}.branches.${j}.steps`}
                level={inner}
                inParallel
                min={1}
              />
            </fieldset>
          ))}
          {step.branches.length < 8 ? (
            <AddButton
              label={w.addSide}
              onClick={() =>
                onChange({
                  ...step,
                  branches: [...step.branches, { steps: [homeFlowBlankStep('set', { vars: [] })] }],
                })
              }
            />
          ) : null}
        </div>
      );
    default:
      return null;
  }
}

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};

/** A block of steps: each with its kind, fields and what sits inside it, then Add a step. */
export function BlockEditor({
  steps,
  onChange,
  at,
  level,
  inParallel,
  min,
}: {
  steps: HomeFlowStepForm[];
  onChange: (steps: HomeFlowStepForm[]) => void;
  at: string;
  level: number;
  inParallel: boolean;
  min: 0 | 1;
}) {
  const ed = useEditing();
  const kinds = homeFlowKindsAt(level, inParallel);
  const words = ed.w.kinds as Record<HomeFlowStepKind, string>;
  return (
    <div className={f.section} data-home-flow-block={at}>
      <PartProblems at={at} />
      <div className={f.parts}>
        {steps.map((step, i) => {
          const here = `${at}.${i}`;
          const offered = kinds.includes(step.do) ? kinds : [...kinds, step.do];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
            <div key={i} className={f.step} data-home-flow-step={step.do}>
              <FlowPart
                kinds={offered}
                kind={step.do}
                kindWords={words}
                onKind={(k) =>
                  onChange(replace(steps, i, homeFlowBlankStep(k, { vars: ed.readable.map((v) => v.id) })))
                }
                onRemove={
                  steps.length > min && !ed.disabled
                    ? () => {
                        ed.onRemoved?.(here);
                        onChange(steps.filter((_, n) => n !== i));
                      }
                    : undefined
                }
                onUp={i > 0 && !ed.disabled ? () => onChange(move(steps, i, i - 1)) : undefined}
                onDown={
                  i < steps.length - 1 && !ed.disabled ? () => onChange(move(steps, i, i + 1)) : undefined
                }
              >
                <StepFields step={step} onChange={(next) => onChange(replace(steps, i, next))} />
              </FlowPart>
              <div className={f.inner} hidden={!homeFlowProblemsAt(ed.problems, here).length}>
                <PartProblems at={here} />
              </div>
              {homeFlowNests(level) || step.do === 'call' ? (
                <StepInner
                  step={step}
                  onChange={(next) => onChange(replace(steps, i, next))}
                  at={here}
                  level={level}
                  inParallel={inParallel}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {level >= 2 ? <p className={f.note}>{ed.w.editor.deepest}</p> : null}
      {steps.length < 16 ? (
        <AddButton
          label={ed.w.editor.addStep}
          onClick={() => onChange([...steps, homeFlowBlankStep('set', { vars: [] })])}
        />
      ) : null}
    </div>
  );
}

/* How it runs, and the numbers it keeps ------------------------------------------------------------------------- */

export function RunsFields({
  runs,
  onChange,
  locked,
  w,
  disabled,
}: {
  runs: HomeFlowRunsForm;
  onChange: (runs: HomeFlowRunsForm) => void;
  locked: boolean;
  w: HomeFlowsWords;
  disabled: boolean;
}) {
  const name = useId();
  const r = w.runs;
  const max = runs.max ?? 1;
  return (
    <fieldset className={f.modes} data-home-flow-runs={runs.mode}>
      <legend>{r.title}</legend>
      {locked ? <p className={f.note}>{r.inUse}</p> : null}
      {(['restart', 'single', 'queued', 'parallel'] as const).map((mode) => (
        <label key={mode} className={f.mode}>
          <input
            type="radio"
            name={name}
            checked={runs.mode === mode}
            disabled={locked || disabled}
            onChange={() =>
              onChange({ mode, max: mode === 'restart' || mode === 'single' ? 1 : Math.max(2, max) })
            }
          />
          <span>{r[mode]}</span>
          <small>{fillWords(r[`${mode}Note`], { max: String(Math.max(2, max)) })}</small>
        </label>
      ))}
      {runs.mode === 'queued' || runs.mode === 'parallel' ? (
        <span className={f.inline}>
          <span className={e.word}>{r.max}</span>
          <input
            type="number"
            className={cx(e.input, e.number)}
            aria-label={r.max}
            min={1}
            max={10}
            step={1}
            value={runs.max ?? ''}
            disabled={locked || disabled}
            aria-invalid={runs.max === null || undefined}
            onChange={(ev) =>
              onChange({ ...runs, max: ev.target.value === '' ? null : Number(ev.target.value) })
            }
          />
        </span>
      ) : null}
    </fieldset>
  );
}

export function VarsFields({
  vars,
  onChange,
  onAdd,
}: {
  vars: HomeFlowVarForm[];
  onChange: (vars: HomeFlowVarForm[]) => void;
  onAdd: () => void;
}) {
  const ed = useEditing();
  const v = ed.w.var;
  return (
    <div className={f.section} data-home-flow-vars="">
      <div className={f.sectionHead}>
        <h4>{ed.w.editor.vars}</h4>
        <small>{ed.w.editor.varsSub}</small>
      </div>
      {vars.length === 0 ? <p className={f.note}>{ed.w.editor.varsNone}</p> : null}
      <div className={f.parts}>
        {vars.map((item, i) => {
          const set = (next: HomeFlowVarForm) => onChange(replace(vars, i, next));
          return (
            <div key={item.var} className={cx(e.part, f.step)} data-home-flow-var={item.var}>
              <div className={e.partHead}>
                <span className={e.fields}>
                  <input
                    className={cx(e.input, e.wide)}
                    aria-label={v.name}
                    placeholder={v.namePlaceholder}
                    value={item.name}
                    maxLength={80}
                    disabled={ed.disabled}
                    onChange={(ev) => set({ ...item, name: ev.target.value })}
                  />
                  <span className={e.word}>{v.min}</span>
                  <Num value={item.min} onChange={(min) => set({ ...item, min })} label={v.min} />
                  <span className={e.word}>{v.max}</span>
                  <Num value={item.max} onChange={(max) => set({ ...item, max })} label={v.max} />
                  <Tick checked={item.whole} onChange={(whole) => set({ ...item, whole })} label={v.whole} />
                  <span className={e.word}>{v.start}</span>
                  <NumberFields
                    value={item.start}
                    onChange={(start) => set({ ...item, start })}
                    label={v.start}
                  />
                </span>
                <span className={e.acts}>
                  <IconAct
                    icon={X}
                    label={v.remove}
                    onClick={() => onChange(vars.filter((_, n) => n !== i))}
                    disabled={ed.disabled}
                  />
                </span>
              </div>
              <PartProblems at={`vars.${i}`} />
            </div>
          );
        })}
      </div>
      {vars.length < 8 ? <AddButton label={ed.w.editor.addVar} onClick={onAdd} /> : null}
    </div>
  );
}

/* Starts and conditions ------------------------------------------------------------------------------------------ */

function StartsFields({ when, onChange }: { when: HomeWhenForm[]; onChange: (w: HomeWhenForm[]) => void }) {
  const ed = useEditing();
  const kinds = ed.kinds.when.filter((k) => k !== 'alert_answer');
  return (
    <div className={f.section} data-home-flow-when="">
      <div className={f.sectionHead}>
        <h4>{ed.w.editor.when}</h4>
        <small>{ed.w.editor.whenSub}</small>
      </div>
      <div className={f.parts}>
        {when.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own; its place is what it is.
          <div key={i} className={f.step}>
            <FlowPart
              kinds={kinds}
              kind={item.on}
              kindWords={ed.ew.when}
              onKind={(k) => onChange(replace(when, i, homeBlankWhen(k)))}
              onRemove={
                when.length > 1 && !ed.disabled ? () => onChange(when.filter((_, n) => n !== i)) : undefined
              }
            >
              <WhenFields
                when={item}
                onChange={(next) => onChange(replace(when, i, next))}
                choices={ed.choices}
                w={ed.ew}
                locale={ed.locale}
              />
            </FlowPart>
            <div className={f.inner} hidden={!homeFlowProblemsAt(ed.problems, `when.${i}`).length}>
              <PartProblems at={`when.${i}`} />
            </div>
          </div>
        ))}
      </div>
      {when.length < 8 ? (
        <AddButton label={ed.w.editor.addStart} onClick={() => onChange([...when, homeBlankWhen('time')])} />
      ) : null}
    </div>
  );
}

function ConditionsFields({
  onlyIf,
  onChange,
}: {
  onlyIf: HomeIfForm[];
  onChange: (c: HomeIfForm[]) => void;
}) {
  const ed = useEditing();
  return (
    <div className={f.section} data-home-flow-only-if="">
      <div className={f.sectionHead}>
        <h4>{ed.w.editor.onlyIf}</h4>
        <small>{ed.w.editor.onlyIfSub}</small>
      </div>
      {onlyIf.length === 0 ? <p className={f.note}>{ed.w.editor.onlyIfNone}</p> : null}
      <div className={f.parts}>
        {onlyIf.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own; its place is what it is.
          <div key={i} className={f.step}>
            <FlowPart
              kinds={ed.kinds.if}
              kind={item.if}
              kindWords={ed.ew.if}
              onKind={(k) => onChange(replace(onlyIf, i, homeBlankIf(k)))}
              onRemove={!ed.disabled ? () => onChange(onlyIf.filter((_, n) => n !== i)) : undefined}
            >
              {item.if === 'any' ? (
                <span className={e.hint}>{ed.ew.if.anySub}</span>
              ) : (
                <IfFields cond={item} onChange={(next) => onChange(replace(onlyIf, i, next))} />
              )}
            </FlowPart>
            {item.if === 'any' ? (
              <div className={f.inner}>
                {item.of.map((one, k) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
                  <div key={k} className={f.guard}>
                    <IfFields
                      cond={one}
                      onChange={(next) =>
                        onChange(replace(onlyIf, i, { if: 'any', of: replace(item.of, k, next) }))
                      }
                    />
                    {item.of.length > 2 ? (
                      <IconAct
                        icon={X}
                        label={ed.ew.rule.remove}
                        onClick={() =>
                          onChange(replace(onlyIf, i, { if: 'any', of: item.of.filter((_, n) => n !== k) }))
                        }
                        disabled={ed.disabled}
                      />
                    ) : null}
                  </div>
                ))}
                {item.of.length < 8 ? (
                  <AddButton
                    label={ed.w.editor.addCondition}
                    onClick={() =>
                      onChange(replace(onlyIf, i, { if: 'any', of: [...item.of, homeBlankIfOne('value')] }))
                    }
                  />
                ) : null}
              </div>
            ) : null}
            <div className={f.inner} hidden={!homeFlowProblemsAt(ed.problems, `onlyIf.${i}`).length}>
              <PartProblems at={`onlyIf.${i}`} />
            </div>
          </div>
        ))}
      </div>
      {onlyIf.length < 8 ? (
        <AddButton
          label={ed.w.editor.addCondition}
          onClick={() => onChange([...onlyIf, homeBlankIf('value')])}
        />
      ) : null}
    </div>
  );
}

/* What changed, and the try-out ---------------------------------------------------------------------------------- */

export function CompareList({ compare, w }: { compare: HomeFlowCompare; w: HomeFlowsWords }) {
  const rows = compare.rows.filter((r) => r.kind !== 'same');
  return (
    <div className={f.section} data-home-flow-compare="">
      <h4 className={s.sub}>{w.review.changes}</h4>
      {rows.length === 0 ? (
        <p className={f.note}>{w.review.changesNone}</p>
      ) : (
        <ul className={f.diff}>
          {rows.map((r) => (
            <li
              key={r.key}
              className={cx(
                f.diffRow,
                r.kind === 'added' ? f.added : r.kind === 'removed' ? f.removed : f.changed,
              )}
              data-home-flow-change={r.kind}
              style={{ paddingInlineStart: `${10 + r.depth * 12}px` }}
            >
              <span className={f.diffWord}>{w.review[r.kind as 'added' | 'removed' | 'changed']}</span>
              <span>
                {r.text}
                {r.before ? <small>{fillWords(w.review.was, { before: r.before })}</small> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DryRunList({ view, w }: { view: HomeFlowDryRunView; w: HomeFlowsWords }) {
  return (
    <div className={f.section} data-home-flow-dry-run="">
      <h4 className={s.sub}>{w.dry.title}</h4>
      <p className={cx(s.verdict, view.tone === 'ok' ? s.verdictOk : s.verdictNo)} role="status">
        <Icon icon={view.tone === 'ok' ? Check : TriangleAlert} size={16} />
        <span>
          {view.would} <small>{view.sent}</small>
        </span>
      </p>
      {view.conditions.length ? (
        <ul className={f.lines} aria-label={w.dry.conditions}>
          {view.conditions.map((cond) => (
            <li key={cond.key}>
              {cond.text}: <b className={cond.tone === 'bad' ? f.refused : undefined}>{cond.holds}</b>
            </li>
          ))}
        </ul>
      ) : null}
      <ol className={f.parts} aria-label={w.dry.steps}>
        {view.rows.map((row) => (
          <li
            key={row.key}
            className={cx(f.dryRow, row.state === 'later' || row.state === 'skip' ? f.later : undefined)}
            style={{ paddingInlineStart: `${10 + row.depth * 12}px` }}
            data-home-flow-dry-step={row.state}
          >
            <span>
              <span className={f.dryState}>{row.stateText}</span> · {row.text}
            </span>
            <small>{[row.place, row.inScript, row.detail].filter(Boolean).join(' · ')}</small>
            {row.refused ? <small className={f.refused}>{row.refused}</small> : null}
          </li>
        ))}
      </ol>
      {view.more ? <p className={f.note}>{view.more}</p> : null}
    </div>
  );
}

/* The flow's panel ----------------------------------------------------------------------------------------------- */

const clock = (iso: string | null, c: HomeFlowsContext) => {
  if (!iso) return '';
  return new Intl.DateTimeFormat(c.locale ?? undefined, {
    hour: '2-digit',
    minute: '2-digit',
    ...(c.timeZone ? { timeZone: c.timeZone } : {}),
  }).format(new Date(iso));
};

/** Making or changing a flow, inline under its row or at the top of the Flows card. */
export function FlowEditorPanel({
  r,
  editor,
  scripts,
  choices,
  onClose,
}: {
  r: HomeRulesHere;
  editor: HomeFlowEditor;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices;
  onClose: () => void;
}) {
  const w = editor.words;
  const form = editor.form;
  const ctx = editor.context;
  const editing = useFlowEditing(form, {
    choices,
    w,
    locale: ctx.locale ?? null,
    scripts,
    script: editor.scripts,
    problems: editor.problems,
    context: ctx,
    disabled: !editor.editing,
  });
  const review = useDraftOperationReview(
    r,
    editor.phase === 'review' || editor.phase === 'saving' ? editor.draft : null,
  );
  const { again } = review;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each refusal of a changed review reads it again.
  useEffect(() => {
    if (editor.reviewChanged) again();
  }, [editor.reviewChanged]);
  const set = (next: Partial<HomeFlowForm>) => editor.change({ ...form, ...next });
  const title = editor.base ? fillWords(w.editor.editTitle, { name: editor.base.name }) : w.editor.newTitle;
  const inReview = editor.phase === 'review' || editor.phase === 'saving';
  const done = editor.phase === 'saved' || editor.phase === 'undoing' || editor.phase === 'undone';
  return (
    <WorkshopPanel
      icon={Workflow}
      title={title}
      sub={editor.phase === 'edit' ? w.editor.intro : null}
      busy={editor.busy}
      error={editor.error}
      closeLabel={w.common.close}
      onClose={onClose}
      data="flow"
    >
      <div className={s.body} data-home-flow-phase={editor.phase}>
        {editor.phase === 'loading' ? <Spinning text={w.editor.loading} /> : null}
        {editor.phase === 'unavailable' ? (
          <div className={s.acts}>
            <button type="button" className={cx(styles.btn, styles.small, styles.grows)} onClick={onClose}>
              {w.common.close}
            </button>
          </div>
        ) : null}
        {editor.reopen ? (
          <div className={s.acts}>
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.grows)}
              onClick={editor.reopen}
              data-home-flow-reopen=""
            >
              {w.common.reopen}
            </button>
          </div>
        ) : null}
        {editor.phase === 'edit' || editor.phase === 'checking' ? (
          <FlowEditingProvider value={editing}>
            <ProblemSummary
              problems={editor.problems}
              steps={form.do}
              context={ctx}
              title={w.editor.problems}
            />
            <label className={e.nameField}>
              <span className={s.sub}>{w.editor.name}</span>
              <input
                className={e.input}
                value={form.name}
                placeholder={w.editor.namePlaceholder}
                maxLength={80}
                disabled={!editor.editing}
                aria-invalid={homeFlowProblemsAt(editor.problems, 'name').length > 0 || undefined}
                onChange={(ev) => set({ name: ev.target.value })}
                data-home-flow-name=""
              />
            </label>
            <PartProblems at="name" />
            <StartsFields when={form.when} onChange={(when) => set({ when })} />
            <ConditionsFields onlyIf={form.onlyIf} onChange={(onlyIf) => set({ onlyIf })} />
            <RunsFields
              runs={form.runs}
              onChange={(runs) => set({ runs })}
              locked={false}
              w={w}
              disabled={!editor.editing}
            />
            <PartProblems at="runs" />
            <VarsFields
              vars={form.vars}
              onChange={(vars) => set({ vars })}
              onAdd={() => set({ vars: [...form.vars, homeFlowNewVar(form)] })}
            />
            <div className={f.section}>
              <div className={f.sectionHead}>
                <h4>{w.editor.steps}</h4>
                <small>{w.editor.stepsSub}</small>
              </div>
              <BlockEditor
                steps={form.do}
                onChange={(steps) => set({ do: steps })}
                at="do"
                level={HOME_FLOW_TOP}
                inParallel={false}
                min={1}
              />
            </div>
            <div className={s.acts}>
              <button
                type="button"
                className={cx(styles.btn, x.pri, styles.grows)}
                onClick={() => void editor.check()}
                disabled={!editor.canCheck || editor.busy}
                aria-busy={editor.phase === 'checking' || undefined}
                data-home-flow-check=""
              >
                {editor.phase === 'checking' ? <i className={c.spin} aria-hidden="true" /> : null}
                {editor.phase === 'checking' ? w.editor.checking : w.editor.check}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.ghost, styles.grows)}
                onClick={onClose}
                disabled={editor.busy}
              >
                {w.editor.cancel}
              </button>
            </div>
          </FlowEditingProvider>
        ) : null}
        {inReview ? (
          <>
            <h4 className={s.sub}>{w.review.title}</h4>
            {editor.compare ? <CompareList compare={editor.compare} w={w} /> : null}
            {editor.outputs ? (
              <div className={f.section} data-home-flow-outputs="">
                <h4 className={s.sub}>{w.review.sets}</h4>
                {editor.outputs.sets.length ? (
                  <ul className={f.lines}>
                    {editor.outputs.sets.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                    {editor.outputs.scenes.map((name) => (
                      <li key={`scene:${name}`}>{name}</li>
                    ))}
                  </ul>
                ) : (
                  <p className={f.note}>{w.review.setsNone}</p>
                )}
                {editor.outputs.added.length ? (
                  <p className={f.note}>
                    <b>{w.review.newSets}:</b> {editor.outputs.added.join(', ')}
                  </p>
                ) : null}
                {editor.outputs.gone.length ? (
                  <p className={f.note}>
                    <b>{w.review.goneSets}:</b> {editor.outputs.gone.join(', ')}
                  </p>
                ) : null}
              </div>
            ) : null}
            {review.spoken ? <DraftOperationsCard r={r} state={review.review} again={review.again} /> : null}
            <p className={s.quietLine}>{w.review.off}</p>
            {editor.expires ? (
              <p className={f.note}>{fillWords(w.review.expires, { time: clock(editor.expires, ctx) })}</p>
            ) : null}
            {review.blocked ? <p className={f.note}>{w.review.needsReview}</p> : null}
            {editor.dryRun ? <DryRunList view={editor.dryRun} w={w} /> : null}
            {editor.tryState.state === 'failed' ? (
              <p className={f.problem} role="alert">
                {editor.tryState.error}
              </p>
            ) : null}
            <div className={s.acts}>
              <button
                type="button"
                className={cx(styles.btn, x.pri, styles.grows)}
                onClick={() => void editor.save(review.reviewed)}
                disabled={!review.reviewed || editor.phase === 'saving'}
                aria-busy={editor.phase === 'saving' || undefined}
                data-home-flow-save=""
              >
                {editor.phase === 'saving' ? <i className={c.spin} aria-hidden="true" /> : null}
                {editor.phase === 'saving' ? w.review.saving : w.review.save}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.grows)}
                onClick={editor.tryNow}
                disabled={editor.tryState.state === 'trying' || editor.phase === 'saving'}
                aria-busy={editor.tryState.state === 'trying' || undefined}
                data-home-flow-try=""
              >
                {editor.tryState.state === 'trying' ? (
                  <i className={c.spin} aria-hidden="true" />
                ) : (
                  <Icon icon={Play} size={15} />
                )}
                {w.review.tryNow}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.ghost, styles.grows)}
                onClick={editor.back}
                disabled={editor.phase === 'saving'}
              >
                {w.editor.back}
              </button>
            </div>
          </>
        ) : null}
        {done ? (
          <div className={s.receipt} data-home-flow-saved={editor.phase}>
            <p role="status" className={s.receiptText}>
              <Icon icon={Check} size={15} />
              <span>
                {editor.phase === 'undone' ? w.saved.undone : editor.again ? w.saved.again : w.saved.flow}
                {editor.phase !== 'undone' && editor.undoUntil ? (
                  <small> {fillWords(w.saved.undoUntil, { time: clock(editor.undoUntil, ctx) })}</small>
                ) : null}
              </span>
            </p>
            {editor.phase !== 'undone' ? <p className={f.note}>{w.card.switchNote}</p> : null}
            <span className={s.acts}>
              {editor.phase !== 'undone' ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.grows)}
                  onClick={() => void editor.undo()}
                  disabled={editor.busy}
                  aria-busy={editor.busy || undefined}
                  data-home-flow-undo=""
                >
                  {editor.busy ? (
                    <i className={c.spin} aria-hidden="true" />
                  ) : (
                    <Icon icon={Undo2} size={15} />
                  )}
                  {w.saved.undo}
                </button>
              ) : null}
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost, styles.grows)}
                onClick={onClose}
                disabled={editor.busy}
              >
                {w.common.close}
              </button>
            </span>
          </div>
        ) : null}
      </div>
    </WorkshopPanel>
  );
}
