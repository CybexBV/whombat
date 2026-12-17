/**
 * Making and changing a flow on the phone (Home API 2.36, `rules.flows`), without the assistant, Home Assistant or
 * YAML: its starts and conditions (the automation editor's own rows), how it takes another start, the numbers it keeps,
 * and its steps, each kind with its own rows and steps inside choices, repeats and side-by-side branches, three levels
 * at most; a script's call names each of the script's inputs. Then the Home box checks it with every script it calls,
 * the person reads what changed, what it may set and every effect Home reviewed, may try it (nothing is sent), and saves
 * it switched off; undo while Home holds it. Every row is 44 points or more and says what it is to VoiceOver and
 * TalkBack. The words and checks are `@whombat/client/home-box-app`'s.
 */
import {
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeWhenForm,
  homeBlankIf,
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
  type HomeFlowOutputsView,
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
  homeFlowProblemText,
  type ScriptParam,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import type { HomeFlowEditor } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { tint } from '../../ui/glanceColors';
import { Check, Circle, CircleDot, Play, TriangleAlert, Undo2, Workflow, X } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import {
  AddButton,
  FlowEditingProvider,
  FlowProblems,
  Inside,
  NumberRows,
  Pick,
  ProblemSummary,
  useEditing,
  useFlowEditing,
} from './HomeFlowFields';
import { Hint, IconAct, NumberRow, ValueChoice } from './HomeRuleEditorInputs';
import { DoRows, IfOneRows, IfPart, Part, PartCard, replace, WhenRows } from './HomeRuleEditorParts';
import { Tick, useSpoken } from './HomeWorkshopParts';
import { HomeDraftOperationsCard, useDraftOperationReview } from './operationReview';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import type { HomeRulesHere } from './rulesHere';

/* Guards --------------------------------------------------------------------------------------------------------- */

function GuardRows({
  guard,
  onChange,
  onRemove,
  at,
  first,
}: {
  guard: HomeFlowGuardForm;
  onChange: (g: HomeFlowGuardForm) => void;
  onRemove: (() => void) | undefined;
  at: string;
  first: boolean;
}) {
  const ed = useEditing();
  const theme = useTheme();
  const g = ed.w.guard;
  const kinds: { id: HomeFlowGuardKind; title: string }[] = [
    ...ed.kinds.ifOne.map((k) => ({ id: k as HomeFlowGuardKind, title: ed.ew.if[k] })),
    { id: 'var', title: g.var },
    { id: 'waited', title: g.waited },
  ];
  return (
    <View
      style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line, paddingVertical: 2 }}
      testID={`home-flow-guard-${homeFlowGuardKind(guard)}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Pick
            label={ed.ew.rule.kind}
            value={homeFlowGuardKind(guard)}
            items={kinds}
            onPick={(k) => onChange(homeFlowBlankGuard(k, { vars: ed.readable.map((v) => v.id) }))}
          />
        </View>
        {onRemove ? <IconAct icon={X} label={ed.ew.rule.remove} onPress={onRemove} /> : null}
      </View>
      {guard.if === 'rule' ? (
        <IfOneRows
          cond={guard.cond as HomeIfOneForm}
          onChange={(cond) => onChange({ if: 'rule', cond })}
          choices={ed.choices}
          w={ed.ew}
          locale={ed.locale}
        />
      ) : guard.if === 'var' ? (
        <>
          <Pick
            label={g.var}
            value={guard.var}
            items={ed.readable.map((v) => ({ id: v.id, title: v.name }))}
            placeholder={ed.w.number.pickVar}
            onPick={(v) => onChange({ ...guard, var: v })}
          />
          <Pick
            label={ed.ew.part.is}
            value={guard.is}
            items={(['above', 'below', 'equal'] as const).map((k) => ({ id: k, title: g.is[k] }))}
            onPick={(is) => onChange({ ...guard, is })}
          />
          <NumberRow
            label={ed.w.number.fixed}
            value={guard.than}
            onChange={(than) => onChange({ ...guard, than })}
            decimals
            signed
          />
        </>
      ) : ed.waits.length ? (
        <>
          <Pick
            label={g.waited}
            value={guard.wait}
            items={ed.waits.map((v) => ({ id: v.id, title: v.name }))}
            placeholder={g.pickWait}
            onPick={(wait) => onChange({ ...guard, wait })}
          />
          <Pick
            label={ed.ew.part.is}
            value={guard.came ? 'came' : 'timedOut'}
            items={[
              { id: 'came', title: g.came },
              { id: 'timedOut', title: g.timedOut },
            ]}
            onPick={(v) => onChange({ ...guard, came: v === 'came' })}
          />
        </>
      ) : (
        <Hint text={g.noWaits} />
      )}
      <FlowProblems at={at} />
    </View>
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
    <View>
      {guards.map((g, i) => (
        <GuardRows
          // biome-ignore lint/suspicious/noArrayIndexKey: a guard has no id; its place is what it is.
          key={i}
          first={i === 0}
          guard={g}
          at={`${at}.${i}`}
          onChange={(next) => onChange(replace(guards, i, next))}
          onRemove={guards.length > min ? () => onChange(guards.filter((_, n) => n !== i)) : undefined}
        />
      ))}
      {guards.length < 8 ? (
        <AddButton
          label={ed.w.step.addGuard}
          onPress={() => onChange([...guards, homeFlowBlankGuard('value', { vars: [] })])}
        />
      ) : null}
    </View>
  );
}

/* A script's call ------------------------------------------------------------------------------------------------ */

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

function ArgRows({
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
  const theme = useTheme();
  const w = ed.w;
  const optional = param.kind !== 'number' && !param.required;
  const label = optional ? `${param.name} (${w.common.optional})` : param.name;
  let field: ReactNode = null;
  if (param.kind === 'number')
    field = (
      <NumberRows
        value={arg.kind === 'number' ? arg.value : { kind: 'fixed', value: null }}
        onChange={(value) => onChange({ kind: 'number', value })}
        label={param.name}
      />
    );
  else if (arg.kind === 'target')
    field = (
      <ValueChoice
        label={param.name}
        placeholder={ed.ew.part.pickDevice}
        value={arg.value}
        rooms={argOptions(param, homeEditorRooms(ed.choices, 'set'))}
        choices={ed.choices}
        onPick={(v) => onChange({ kind: 'target', value: v.id })}
        w={ed.ew}
      />
    );
  else if (arg.kind === 'scene')
    field = ed.choices.scenes.length ? (
      <Pick
        label={param.name}
        value={arg.scene}
        items={ed.choices.scenes.map((sc) => ({ id: sc.scene, title: sc.name }))}
        placeholder={ed.ew.part.pickScene}
        onPick={(scene) => onChange({ kind: 'scene', scene })}
      />
    ) : (
      <Hint text={ed.ew.part.noScenes} />
    );
  else if (arg.kind === 'value' && param.kind === 'value') {
    const of = param.of;
    field =
      of.is === 'switch' ? (
        <Pick
          label={param.name}
          value={arg.value === null ? null : arg.value ? 'on' : 'off'}
          items={[
            { id: 'on', title: ed.ew.part.onWord },
            { id: 'off', title: ed.ew.part.offWord },
          ]}
          onPick={(v) => onChange({ kind: 'value', value: v === 'on' })}
        />
      ) : of.is === 'choice' ? (
        <Pick
          label={param.name}
          value={typeof arg.value === 'string' ? arg.value : null}
          items={of.options.map((o) => ({ id: o, title: o.replace(/_/g, ' ') }))}
          onPick={(v) => onChange({ kind: 'value', value: v })}
        />
      ) : (
        <NumberRow
          label={param.name}
          value={typeof arg.value === 'number' ? arg.value : null}
          onChange={(v) => onChange({ kind: 'value', value: v })}
          decimals={of.step % 1 !== 0}
          signed={of.min < 0}
          hint={`${of.min} – ${of.max}`}
        />
      );
  }
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 6 }}
      testID={`home-flow-arg-${param.param}`}
    >
      <Text size={14} weight={600} style={{ paddingHorizontal: 16 }}>
        {label}
      </Text>
      {optional ? (
        <View style={{ paddingHorizontal: 12 }}>
          <Tick
            label={w.step.leaveOut}
            checked={arg.kind === 'none'}
            disabled={ed.disabled}
            onPress={() =>
              onChange(
                arg.kind !== 'none'
                  ? { kind: 'none' }
                  : param.kind === 'target'
                    ? { kind: 'target', value: null }
                    : param.kind === 'scene'
                      ? { kind: 'scene', scene: null }
                      : { kind: 'value', value: null },
              )
            }
          />
        </View>
      ) : null}
      {arg.kind === 'none' ? null : field}
      <FlowProblems at={at} />
    </View>
  );
}

function CallRows({
  step,
  onChange,
  at,
}: {
  step: Extract<HomeFlowStepForm, { do: 'call' }>;
  onChange: (s: HomeFlowStepForm) => void;
  at: string;
}) {
  const ed = useEditing();
  const theme = useTheme();
  const w = ed.w.step;
  const script = step.script ? ed.script(step.script) : null;
  const known = ed.scripts.some((r) => r.script === step.script);
  const items = [
    ...ed.scripts.map((r) => ({ id: r.script, title: r.name })),
    ...(step.script && !known ? [{ id: step.script, title: script?.name ?? ed.w.describe.aScript }] : []),
  ];
  return (
    <>
      {items.length ? (
        <Pick
          label={w.script}
          value={step.script}
          items={items}
          placeholder={w.pickScript}
          onPick={(id) => {
            const chosen = ed.script(id);
            const row = ed.scripts.find((r) => r.script === id);
            onChange(
              chosen
                ? homeFlowCallOf(step, chosen)
                : { ...step, script: id, revision: row?.revision ?? null, args: [] },
            );
          }}
        />
      ) : (
        <Hint text={w.noScripts} />
      )}
      <Pick
        label={w.script}
        value={step.wait ? 'wait' : 'start'}
        items={[
          { id: 'wait', title: w.waitScript },
          { id: 'start', title: w.startScript },
        ]}
        onPick={(v) => onChange({ ...step, wait: v === 'wait' })}
      />
      {step.script && script === undefined ? <Hint text={w.loadingScript} /> : null}
      {script && script.revision !== step.revision ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 6 }} testID="home-flow-use-newer">
          <Text size={13} lh={1.4} color={theme.colors.warnText}>
            {fillWords(ed.w.editor.useNewerNote, { script: script.name })}
          </Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <HomeSmallButton
              label={ed.w.editor.useNewer}
              disabled={ed.disabled}
              onPress={() => onChange(homeFlowCallOf(step, script))}
            />
          </View>
        </View>
      ) : null}
      {script?.params.length ? (
        <Inside title={w.fills}>
          {homeFlowCallArgs(step, script).map(({ param, arg }) => (
            <ArgRows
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
        </Inside>
      ) : null}
    </>
  );
}

/* Steps ---------------------------------------------------------------------------------------------------------- */

/** One step's own rows, under its kind. */
function StepRows({ step, onChange }: { step: HomeFlowStepForm; onChange: (s: HomeFlowStepForm) => void }) {
  const ed = useEditing();
  const w = ed.w.step;
  switch (step.do) {
    case 'set':
    case 'scene':
    case 'wait':
      return (
        <DoRows
          step={step}
          onChange={(next) => onChange(next as HomeFlowStepForm)}
          choices={ed.choices}
          w={ed.ew}
          locale={ed.locale}
        />
      );
    case 'delay':
      return (
        <NumberRows
          value={step.seconds}
          onChange={(seconds) => onChange({ ...step, seconds })}
          label={w.seconds}
        />
      );
    case 'wait_until':
      return (
        <>
          {/* What it waits for is a value's condition, as an automation's own. */}
          <IfOneRows
            cond={{ if: 'value', value: step.value, test: step.test }}
            onChange={(c) => {
              if (c.if === 'value') onChange({ ...step, value: c.value, test: c.test });
            }}
            choices={ed.choices}
            w={ed.ew}
            locale={ed.locale}
          />
          <NumberRow
            label={w.timeout}
            value={step.timeout}
            onChange={(timeout) => onChange({ ...step, timeout })}
            unit={ed.ew.part.seconds}
            hint="1 – 3600"
          />
          <Pick
            label={w.onTimeout}
            value={step.onTimeout}
            items={[
              { id: 'go_on', title: w.goOn },
              { id: 'stop', title: w.stopRun },
            ]}
            onPick={(onTimeout) => onChange({ ...step, onTimeout })}
          />
          <View style={{ paddingHorizontal: 12 }}>
            <Tick
              label={w.already}
              checked={step.already}
              disabled={ed.disabled}
              onPress={() => onChange({ ...step, already: !step.already })}
            />
            <Tick
              label={w.remember}
              checked={step.as !== null}
              disabled={ed.disabled}
              onPress={() => onChange({ ...step, as: step.as === null ? ed.newWait() : null })}
            />
          </View>
        </>
      );
    case 'let':
      return (
        <>
          <Pick
            label={ed.w.number.var}
            value={step.var}
            items={ed.settable.map((v) => ({ id: v.id, title: v.name }))}
            placeholder={ed.w.number.pickVar}
            onPick={(v) => onChange({ ...step, var: v })}
          />
          <NumberRows value={step.to} onChange={(to) => onChange({ ...step, to })} label={w.varTo} />
        </>
      );
    case 'stop':
      return (
        <View style={{ paddingHorizontal: 12 }}>
          <Tick
            label={w.stopError}
            checked={step.error}
            disabled={ed.disabled}
            onPress={() => onChange({ ...step, error: !step.error })}
          />
        </View>
      );
    case 'repeat':
      return (
        <>
          <NumberRows value={step.times} onChange={(times) => onChange({ ...step, times })} label={w.times} />
          <Pick
            label={w.end}
            value={step.end}
            items={[
              { id: 'none', title: w.endNone },
              { id: 'while', title: w.endWhile },
              { id: 'until', title: w.endUntil },
            ]}
            onPick={(end) =>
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
      return <CallRows step={step} onChange={onChange} at={at} />;
    case 'choose':
      return (
        <>
          {step.branches.map((b, j) => {
            const set = (next: HomeFlowBranchForm) =>
              onChange({ ...step, branches: replace(step.branches, j, next) });
            const n = String(j + 1);
            return (
              <Inside
                // biome-ignore lint/suspicious/noArrayIndexKey: a branch has no id; its place is what it is.
                key={j}
                title={fillWords(w.branch, { n })}
                note={w.branchIf}
                removeLabel={fillWords(w.removeBranch, { n })}
                onRemove={
                  step.branches.length > 1
                    ? () => onChange({ ...step, branches: step.branches.filter((_, k) => k !== j) })
                    : undefined
                }
                testID={`home-flow-branch-${j}`}
              >
                <FlowProblems at={`${at}.branches.${j}`} />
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
              </Inside>
            );
          })}
          {step.branches.length < 8 ? (
            <AddButton
              label={w.addBranch}
              onPress={() =>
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
          <Inside title={w.otherwise} note={step.otherwise.length ? null : w.otherwiseNone}>
            <BlockEditor
              steps={step.otherwise}
              onChange={(otherwise) => onChange({ ...step, otherwise })}
              at={`${at}.otherwise`}
              level={inner}
              inParallel={inParallel}
              min={0}
            />
          </Inside>
        </>
      );
    case 'repeat':
      return (
        <Inside>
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
        </Inside>
      );
    case 'parallel':
      return (
        <>
          {step.branches.map((b, j) => {
            const n = String(j + 1);
            return (
              <Inside
                // biome-ignore lint/suspicious/noArrayIndexKey: a branch has no id; its place is what it is.
                key={j}
                title={fillWords(w.side, { n })}
                removeLabel={fillWords(w.removeSide, { n })}
                onRemove={
                  step.branches.length > 2
                    ? () => onChange({ ...step, branches: step.branches.filter((_, k) => k !== j) })
                    : undefined
                }
              >
                <BlockEditor
                  steps={b.steps}
                  onChange={(steps) => onChange({ ...step, branches: replace(step.branches, j, { steps }) })}
                  at={`${at}.branches.${j}.steps`}
                  level={inner}
                  inParallel
                  min={1}
                />
              </Inside>
            );
          })}
          {step.branches.length < 8 ? (
            <AddButton
              label={w.addSide}
              onPress={() =>
                onChange({
                  ...step,
                  branches: [...step.branches, { steps: [homeFlowBlankStep('set', { vars: [] })] }],
                })
              }
            />
          ) : null}
        </>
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

/** A block of steps: each with its kind, rows and what sits inside it, then Add a step. */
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
  const set = (i: number, next: HomeFlowStepForm) => onChange(replace(steps, i, next));
  return (
    <View testID={`home-flow-block-${at}`}>
      <FlowProblems at={at} />
      {steps.map((step, i) => {
        const here = `${at}.${i}`;
        const offered = kinds.includes(step.do) ? kinds : [...kinds, step.do];
        return (
          <Part
            // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
            key={i}
            first={i === 0}
            kinds={offered}
            kind={step.do}
            kindWords={words}
            onKind={(k) => set(i, homeFlowBlankStep(k, { vars: ed.readable.map((v) => v.id) }))}
            problems={[]}
            onRemove={
              steps.length > min && !ed.disabled
                ? () => {
                    ed.onRemoved?.(here);
                    onChange(steps.filter((_, n) => n !== i));
                  }
                : undefined
            }
            onUp={i > 0 && !ed.disabled ? () => onChange(move(steps, i, i - 1)) : undefined}
            onDown={i < steps.length - 1 && !ed.disabled ? () => onChange(move(steps, i, i + 1)) : undefined}
            w={ed.ew}
          >
            <StepRows step={step} onChange={(next) => set(i, next)} />
            <FlowProblems at={here} />
            {homeFlowNests(level) || step.do === 'call' ? (
              <StepInner
                step={step}
                onChange={(next) => set(i, next)}
                at={here}
                level={level}
                inParallel={inParallel}
              />
            ) : null}
          </Part>
        );
      })}
      {level >= 2 ? <Hint text={ed.w.editor.deepest} /> : null}
      {steps.length < 16 ? (
        <AddButton
          label={ed.w.editor.addStep}
          onPress={() => onChange([...steps, homeFlowBlankStep('set', { vars: [] })])}
        />
      ) : null}
    </View>
  );
}

/* How it runs, and the numbers it keeps ------------------------------------------------------------------------- */

export function RunsCard({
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
  const theme = useTheme();
  const r = w.runs;
  const max = runs.max ?? 1;
  const off = locked || disabled;
  return (
    <HomeCard>
      <HomeCardHead title={r.title} sub={locked ? r.inUse : undefined} />
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={r.title}
        testID={`home-flow-runs-${runs.mode}`}
      >
        {(['restart', 'single', 'queued', 'parallel'] as const).map((mode) => {
          const on = runs.mode === mode;
          const Mark = on ? CircleDot : Circle;
          const note = fillWords(r[`${mode}Note`], { max: String(Math.max(2, max)) });
          return (
            <Touchable
              key={mode}
              accessibilityRole="radio"
              accessibilityLabel={`${r[mode]}. ${note}`}
              accessibilityState={{ checked: on, disabled: off }}
              disabled={off}
              feedback="wash"
              ringRadius={10}
              onPress={() =>
                onChange({ mode, max: mode === 'restart' || mode === 'single' ? 1 : Math.max(2, max) })
              }
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 10,
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                opacity: off && !on ? 0.55 : 1,
              }}
            >
              <Mark size={20} strokeWidth={1.75} color={on ? theme.colors.brand : theme.colors.mut} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={15} weight={on ? 600 : 500}>
                  {r[mode]}
                </Text>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {note}
                </Text>
              </View>
            </Touchable>
          );
        })}
      </View>
      {runs.mode === 'queued' || runs.mode === 'parallel' ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <NumberRow
            label={r.max}
            value={runs.max}
            onChange={(n) => onChange({ ...runs, max: n })}
            hint="2 – 10"
          />
        </View>
      ) : null}
    </HomeCard>
  );
}

export function VarsCard({
  vars,
  onChange,
  onAdd,
}: {
  vars: HomeFlowVarForm[];
  onChange: (vars: HomeFlowVarForm[]) => void;
  onAdd: () => void;
}) {
  const ed = useEditing();
  const theme = useTheme();
  const v = ed.w.var;
  return (
    <PartCard
      title={ed.w.editor.vars}
      sub={ed.w.editor.varsSub}
      add={vars.length < 8 ? onAdd : null}
      addLabel={ed.w.editor.addVar}
    >
      {vars.length === 0 ? <Hint text={ed.w.editor.varsNone} /> : null}
      {vars.map((item, i) => {
        const set = (next: HomeFlowVarForm) => onChange(replace(vars, i, next));
        return (
          <View
            key={item.var}
            testID={`home-flow-var-${item.var}`}
            style={{ borderTopWidth: i === 0 ? 0 : 1, borderTopColor: theme.colors.line, paddingVertical: 6 }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4, paddingLeft: 16 }}>
              <View style={{ flex: 1 }}>
                <FormField
                  label={v.name}
                  value={item.name}
                  placeholder={v.namePlaceholder}
                  maxLength={80}
                  editable={!ed.disabled}
                  onChangeText={(name) => set({ ...item, name })}
                />
              </View>
              <IconAct icon={X} label={v.remove} onPress={() => onChange(vars.filter((_, n) => n !== i))} />
            </View>
            <NumberRow
              label={v.min}
              value={item.min}
              onChange={(min) => set({ ...item, min })}
              decimals
              signed
            />
            <NumberRow
              label={v.max}
              value={item.max}
              onChange={(max) => set({ ...item, max })}
              decimals
              signed
            />
            <View style={{ paddingHorizontal: 12 }}>
              <Tick
                label={v.whole}
                checked={item.whole}
                disabled={ed.disabled}
                onPress={() => set({ ...item, whole: !item.whole })}
              />
            </View>
            <NumberRows value={item.start} onChange={(start) => set({ ...item, start })} label={v.start} />
            <FlowProblems at={`vars.${i}`} />
          </View>
        );
      })}
    </PartCard>
  );
}

/* Starts and conditions ------------------------------------------------------------------------------------------ */

function StartsCard({ when, onChange }: { when: HomeWhenForm[]; onChange: (w: HomeWhenForm[]) => void }) {
  const ed = useEditing();
  const kinds = ed.kinds.when.filter((k) => k !== 'alert_answer');
  return (
    <PartCard
      title={ed.w.editor.when}
      sub={ed.w.editor.whenSub}
      add={when.length < 8 ? () => onChange([...when, homeBlankWhen('time')]) : null}
      addLabel={ed.w.editor.addStart}
    >
      {when.map((item, i) => (
        <Part
          // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own; its place is what it is.
          key={i}
          first={i === 0}
          kinds={kinds}
          kind={item.on}
          kindWords={ed.ew.when}
          onKind={(k) => onChange(replace(when, i, homeBlankWhen(k)))}
          problems={[]}
          onRemove={when.length > 1 ? () => onChange(when.filter((_, n) => n !== i)) : undefined}
          w={ed.ew}
        >
          <WhenRows
            when={item}
            onChange={(next) => onChange(replace(when, i, next))}
            choices={ed.choices}
            w={ed.ew}
            locale={ed.locale}
          />
          <FlowProblems at={`when.${i}`} />
        </Part>
      ))}
    </PartCard>
  );
}

function ConditionsCard({ onlyIf, onChange }: { onlyIf: HomeIfForm[]; onChange: (c: HomeIfForm[]) => void }) {
  const ed = useEditing();
  return (
    <PartCard
      title={ed.w.editor.onlyIf}
      sub={ed.w.editor.onlyIfSub}
      add={onlyIf.length < 8 ? () => onChange([...onlyIf, homeBlankIf('value')]) : null}
      addLabel={ed.w.editor.addCondition}
    >
      {onlyIf.length === 0 ? <Hint text={ed.w.editor.onlyIfNone} /> : null}
      {onlyIf.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own; its place is what it is.
        <View key={i}>
          <IfPart
            first={i === 0}
            cond={item}
            onChange={(next) => onChange(replace(onlyIf, i, next))}
            onRemove={() => onChange(onlyIf.filter((_, n) => n !== i))}
            problems={[]}
            choices={ed.choices}
            w={ed.ew}
            locale={ed.locale}
          />
          <FlowProblems at={`onlyIf.${i}`} />
        </View>
      ))}
    </PartCard>
  );
}

/* What changed, what it may set, and the try-out ----------------------------------------------------------------- */

export function CompareCard({ compare, w }: { compare: HomeFlowCompare; w: HomeFlowsWords }) {
  const theme = useTheme();
  const rows = compare.rows.filter((r) => r.kind !== 'same');
  return (
    <HomeCard>
      <HomeCardHead title={w.review.changes} />
      <View testID="home-flow-compare">
        {rows.length === 0 ? <Hint text={w.review.changesNone} /> : null}
        {rows.map((r) => {
          const color =
            r.kind === 'added'
              ? theme.colors.okText
              : r.kind === 'removed'
                ? theme.colors.warnText
                : theme.colors.ink2;
          const word = w.review[r.kind as 'added' | 'removed' | 'changed'];
          return (
            <View
              key={r.key}
              accessible
              accessibilityLabel={`${word}: ${r.text}${r.before ? `. ${fillWords(w.review.was, { before: r.before })}` : ''}`}
              testID={`home-flow-change-${r.kind}`}
              style={{
                paddingVertical: 9,
                paddingRight: 16,
                paddingLeft: 16 + Math.min(r.depth, 4) * 12,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                gap: 2,
              }}
            >
              <Text size={12} weight={600} tracking={0.04} color={color}>
                {word.toUpperCase()}
              </Text>
              <Text size={14.5} lh={1.4}>
                {r.text}
              </Text>
              {r.before ? (
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {fillWords(w.review.was, { before: r.before })}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </HomeCard>
  );
}

function OutputsCard({ outputs, w }: { outputs: HomeFlowOutputsView; w: HomeFlowsWords }) {
  const theme = useTheme();
  const all = [...outputs.sets, ...outputs.scenes];
  return (
    <HomeCard>
      <HomeCardHead title={w.review.sets} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 4 }} testID="home-flow-outputs">
        {all.length ? (
          all.map((name) => (
            <Text key={name} size={14.5} lh={1.4}>
              {`· ${name}`}
            </Text>
          ))
        ) : (
          <Text size={14} color={theme.colors.mut}>
            {w.review.setsNone}
          </Text>
        )}
        {outputs.added.length ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            <Text size={13.5} weight={600}>{`${w.review.newSets}: `}</Text>
            {outputs.added.join(', ')}
          </Text>
        ) : null}
        {outputs.gone.length ? (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            <Text size={13.5} weight={600}>{`${w.review.goneSets}: `}</Text>
            {outputs.gone.join(', ')}
          </Text>
        ) : null}
      </View>
    </HomeCard>
  );
}

export function DryRunCard({ view, w }: { view: HomeFlowDryRunView; w: HomeFlowsWords }) {
  const theme = useTheme();
  const ok = view.tone === 'ok';
  const Mark = ok ? Check : TriangleAlert;
  useSpoken(view.would);
  return (
    <HomeCard>
      <HomeCardHead icon={Play} title={w.dry.title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }} testID="home-flow-dry-run">
        <View
          accessible
          accessibilityLiveRegion="polite"
          style={{
            flexDirection: 'row',
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: tint(ok ? theme.colors.ok : theme.colors.warn, 0.09),
          }}
        >
          <Mark size={18} strokeWidth={1.75} color={ok ? theme.colors.okText : theme.colors.warnText} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={15} weight={600} lh={1.4}>
              {view.would}
            </Text>
            <Text size={13} color={theme.colors.mut}>
              {view.sent}
            </Text>
          </View>
        </View>
        {view.conditions.length ? (
          <View style={{ gap: 4 }}>
            <Text size={12} weight={600} tracking={0.04} color={theme.colors.mut} accessibilityRole="header">
              {w.dry.conditions.toUpperCase()}
            </Text>
            {view.conditions.map((c) => (
              <Text key={c.key} size={14} lh={1.45}>
                {`${c.text}: `}
                <Text
                  size={14}
                  weight={600}
                  color={c.tone === 'bad' ? theme.colors.warnText : theme.colors.ink}
                >
                  {c.holds}
                </Text>
              </Text>
            ))}
          </View>
        ) : null}
        <View style={{ gap: 0 }}>
          <Text size={12} weight={600} tracking={0.04} color={theme.colors.mut} accessibilityRole="header">
            {w.dry.steps.toUpperCase()}
          </Text>
          {view.rows.map((row) => {
            const quiet = row.state === 'later' || row.state === 'skip';
            const detail = [row.place, row.inScript, row.detail].filter(Boolean).join(' · ');
            return (
              <View
                key={row.key}
                accessible
                testID={`home-flow-dry-step-${row.state}`}
                style={{
                  paddingVertical: 8,
                  paddingLeft: Math.min(row.depth, 4) * 12,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.line,
                  gap: 2,
                }}
              >
                <Text size={14.5} lh={1.4} color={quiet ? theme.colors.mut : theme.colors.ink}>
                  <Text size={14.5} weight={600} color={quiet ? theme.colors.mut : theme.colors.ink}>
                    {row.stateText}
                  </Text>
                  {` · ${row.text}`}
                </Text>
                {detail ? (
                  <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                    {detail}
                  </Text>
                ) : null}
                {row.refused ? (
                  <Text size={13} lh={1.4} color={theme.colors.warnText}>
                    {row.refused}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
        {view.more ? (
          <Text size={13} color={theme.colors.mut}>
            {view.more}
          </Text>
        ) : null}
      </View>
    </HomeCard>
  );
}

/* The flow's cards ----------------------------------------------------------------------------------------------- */

export const flowClock = (iso: string | null, c: HomeFlowsContext) => {
  if (!iso) return '';
  return new Intl.DateTimeFormat(c.locale ?? undefined, {
    hour: '2-digit',
    minute: '2-digit',
    ...(c.timeZone ? { timeZone: c.timeZone } : {}),
  }).format(new Date(iso));
};

/** A quiet line under the cards. */
export function Note({ text, tone }: { text: string; tone?: 'warn' }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={tone === 'warn' ? theme.colors.warnText : theme.colors.mut}>
      {text}
    </Text>
  );
}

/** Making or changing a flow, as cards after the Flows card: the form, then the review, then what was saved. */
export function FlowEditorCards({
  rules,
  editor,
  scripts,
  choices,
  onClose,
}: {
  rules: HomeRulesHere;
  editor: HomeFlowEditor;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices;
  onClose: () => void;
}) {
  const theme = useTheme();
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
  const inReview = editor.phase === 'review' || editor.phase === 'saving';
  const done = editor.phase === 'saved' || editor.phase === 'undoing' || editor.phase === 'undone';
  const review = useDraftOperationReview(rules, inReview ? editor.draft : null);
  const { again } = review;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each refusal of a changed review reads it again.
  useEffect(() => {
    if (editor.reviewChanged) again();
  }, [editor.reviewChanged]);
  const receipt = done
    ? editor.phase === 'undone'
      ? w.saved.undone
      : editor.again
        ? w.saved.again
        : w.saved.flow
    : null;
  useSpoken(editor.error ?? receipt);
  const set = (next: Partial<HomeFlowForm>) => editor.change({ ...form, ...next });
  const title = editor.base ? fillWords(w.editor.editTitle, { name: editor.base.name }) : w.editor.newTitle;
  const nameProblem = homeFlowProblemsAt(editor.problems, 'name')[0];
  return (
    <View style={{ gap: 10 }} testID={`home-flow-editor-${editor.phase}`}>
      <HomeCard>
        <HomeCardHead
          icon={Workflow}
          title={title}
          sub={editor.phase === 'edit' ? w.editor.intro : undefined}
          right={<HomeSmallButton ghost label={w.common.close} disabled={editor.busy} onPress={onClose} />}
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }}>
          {editor.phase === 'loading' ? (
            <Text accessibilityLiveRegion="polite">{w.editor.loading}</Text>
          ) : null}
          <FormMessage text={editor.error} />
          {editor.reopen ? (
            <Button wrap variant="secondary" label={w.common.reopen} onPress={editor.reopen} />
          ) : null}
          {editor.phase === 'edit' || editor.phase === 'checking' ? (
            <>
              <ProblemSummary
                problems={editor.problems}
                steps={form.do}
                context={ctx}
                title={w.editor.problems}
              />
              <FormField
                label={w.editor.name}
                value={form.name}
                placeholder={w.editor.namePlaceholder}
                maxLength={80}
                editable={editor.editing}
                error={nameProblem ? homeFlowProblemText(nameProblem, ctx) : null}
                onChangeText={(name) => set({ name })}
                testID="home-flow-name"
              />
            </>
          ) : null}
          {inReview ? (
            <Text size={16} weight={700} accessibilityRole="header">
              {w.review.title}
            </Text>
          ) : null}
          {done && receipt ? (
            <View
              accessibilityLiveRegion="polite"
              style={{ gap: 4 }}
              testID={`home-flow-saved-${editor.phase}`}
            >
              <Text size={15} weight={600}>
                {receipt}
              </Text>
              {editor.phase !== 'undone' && editor.undoUntil ? (
                <Text size={13} color={theme.colors.mut}>
                  {fillWords(w.saved.undoUntil, { time: flowClock(editor.undoUntil, ctx) })}
                </Text>
              ) : null}
              {editor.phase !== 'undone' ? <Note text={w.card.switchNote} /> : null}
            </View>
          ) : null}
        </View>
      </HomeCard>
      {editor.phase === 'edit' || editor.phase === 'checking' ? (
        <FlowEditingProvider value={editing}>
          <StartsCard when={form.when} onChange={(when) => set({ when })} />
          <ConditionsCard onlyIf={form.onlyIf} onChange={(onlyIf) => set({ onlyIf })} />
          <RunsCard
            runs={form.runs}
            onChange={(runs) => set({ runs })}
            locked={false}
            w={w}
            disabled={!editor.editing}
          />
          <FlowProblems at="runs" />
          <VarsCard
            vars={form.vars}
            onChange={(vars) => set({ vars })}
            onAdd={() => set({ vars: [...form.vars, homeFlowNewVar(form)] })}
          />
          <PartCard title={w.editor.steps} sub={w.editor.stepsSub}>
            <BlockEditor
              steps={form.do}
              onChange={(steps) => set({ do: steps })}
              at="do"
              level={HOME_FLOW_TOP}
              inParallel={false}
              min={1}
            />
          </PartCard>
          <View style={{ gap: 8 }}>
            <Button
              wrap
              label={editor.phase === 'checking' ? w.editor.checking : w.editor.check}
              busy={editor.phase === 'checking'}
              disabled={!editor.canCheck}
              onPress={() => void editor.check()}
            />
            <Button
              wrap
              variant="secondary"
              label={w.editor.cancel}
              disabled={editor.busy}
              onPress={onClose}
            />
          </View>
        </FlowEditingProvider>
      ) : null}
      {inReview ? (
        <>
          {editor.compare ? <CompareCard compare={editor.compare} w={w} /> : null}
          {editor.outputs ? <OutputsCard outputs={editor.outputs} w={w} /> : null}
          {review.spoken ? (
            <HomeDraftOperationsCard
              rules={rules}
              state={review.review}
              again={review.again}
              locale={ctx.locale ?? null}
            />
          ) : null}
          <Note text={w.review.off} />
          {editor.expires ? (
            <Note text={fillWords(w.review.expires, { time: flowClock(editor.expires, ctx) })} />
          ) : null}
          {review.blocked ? <Note text={w.review.needsReview} /> : null}
          {editor.dryRun ? <DryRunCard view={editor.dryRun} w={w} /> : null}
          {editor.tryState.state === 'failed' ? <FormMessage text={editor.tryState.error} /> : null}
          <View style={{ gap: 8 }}>
            <Button
              wrap
              label={editor.phase === 'saving' ? w.review.saving : w.review.save}
              busy={editor.phase === 'saving'}
              disabled={!review.reviewed}
              onPress={() => void editor.save(review.reviewed)}
            />
            <Button
              wrap
              variant="secondary"
              icon={Play}
              label={w.review.tryNow}
              accessibilityHint={w.review.tryNote}
              busy={editor.tryState.state === 'trying'}
              disabled={editor.phase === 'saving'}
              onPress={editor.tryNow}
            />
            <Button
              wrap
              variant="secondary"
              label={w.editor.back}
              disabled={editor.phase === 'saving'}
              onPress={editor.back}
            />
          </View>
        </>
      ) : null}
      {done ? (
        <View style={{ gap: 8 }}>
          {editor.phase !== 'undone' ? (
            <Button
              wrap
              variant="secondary"
              icon={Undo2}
              label={w.saved.undo}
              busy={editor.busy}
              onPress={() => void editor.undo()}
            />
          ) : null}
          <Button wrap variant="secondary" label={w.common.close} disabled={editor.busy} onPress={onClose} />
        </View>
      ) : null}
      {editor.phase === 'unavailable' ? (
        <Button wrap variant="secondary" label={w.common.close} onPress={onClose} />
      ) : null}
    </View>
  );
}
