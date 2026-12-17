/** Shared form state, validation messages and numeric inputs for flows and scripts. */
import {
  type HomeEditorChoices,
  type HomeRuleKinds,
  homeEditorRooms,
  homeRuleEditorWords,
} from '@whombat/client/home-box';
import {
  HOME_FLOW_OPS,
  type HomeFlowForm,
  type HomeFlowNumberForm,
  type HomeFlowProblem,
  type HomeFlowStepForm,
  type HomeFlowsContext,
  type HomeFlowsWords,
  type HomeFlowTermForm,
  homeFlowBlankTerm,
  homeFlowChildBlocks,
  homeFlowFormScope,
  homeFlowNamesOf,
  homeFlowNewName,
  homeFlowNumberOfKind,
  homeFlowPlaceText,
  homeFlowProblemsAt,
  homeFlowProblemText,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Plus, TriangleAlert, X } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { type EW, IconAct, menu, NumberRow, ValueChoice } from './HomeRuleEditorInputs';
import { useRuleKinds } from './HomeRuleEditorParts';
import { useSpoken } from './HomeWorkshopParts';
import { HomeEditorButton } from './rules';

/* What every row reads ------------------------------------------------------------------------------------------- */

interface Named {
  id: string;
  name: string;
}

export interface FlowEditing {
  choices: HomeEditorChoices;
  ew: EW;
  w: HomeFlowsWords;
  locale: string | null;
  kinds: HomeRuleKinds;
  /** Numbers a number may read (kept numbers and a script's number inputs), and those a step may set. */
  readable: readonly Named[];
  settable: readonly Named[];
  /** Waits the flow remembers, for a guard on how one ended. */
  waits: readonly Named[];
  scripts: readonly ScriptRow[];
  script: (id: string) => ReturnType<NonNullable<HomeFlowsContext['scripts']>>;
  problems: readonly HomeFlowProblem[];
  context: HomeFlowsContext;
  /** A new hidden name for remembering a wait. */
  newWait: () => string;
  /** A step was taken out: a script moves the steps its inputs fill. */
  onRemoved?: (at: string) => void;
  disabled: boolean;
}

const Editing = createContext<FlowEditing | null>(null);
export function useEditing(): FlowEditing {
  const v = useContext(Editing);
  if (!v) throw new Error('flow editing');
  return v;
}
export const FlowEditingProvider = Editing.Provider;

/** The editing context of a flow's or a script's form. */
export function useFlowEditing(
  form: Pick<HomeFlowForm, 'vars' | 'do'> & { params?: { param: string; name: string; kind: string }[] },
  base: Omit<FlowEditing, 'readable' | 'settable' | 'waits' | 'newWait' | 'kinds' | 'ew'>,
): FlowEditing {
  const kinds = useRuleKinds();
  const ew = useMemo(() => homeRuleEditorWords(base.locale), [base.locale]);
  const scope = homeFlowFormScope(form as never, base.context);
  const settable = form.vars.map((v) => ({ id: v.var, name: scope.name(v.var) ?? v.var }));
  const readable = [
    ...(form.params ?? [])
      .filter((p) => p.kind === 'number')
      .map((p) => ({ id: p.param, name: scope.name(p.param) ?? p.param })),
    ...settable,
  ];
  const waits: Named[] = [];
  const visit = (steps: readonly HomeFlowStepForm[]) => {
    for (const st of steps) {
      if (st.do === 'wait_until' && st.as) waits.push({ id: st.as, name: scope.wait(st.as) ?? st.as });
      for (const b of homeFlowChildBlocks(st)) visit(b.steps);
    }
  };
  visit(form.do);
  return {
    ...base,
    kinds,
    ew,
    readable,
    settable,
    waits,
    newWait: () => homeFlowNewName('wait', homeFlowNamesOf(form as never)),
  };
}

/* Small parts ---------------------------------------------------------------------------------------------------- */

/** The problems of one part, in plain words, under it. */
export function FlowProblems({ at }: { at: string }) {
  const ed = useEditing();
  const theme = useTheme();
  const here = homeFlowProblemsAt(ed.problems, at);
  if (!here.length) return null;
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 2 }}>
      {here.map((p, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: a problem has no id; its place in the list is what it is.
          key={i}
          size={13}
          lh={1.4}
          color={theme.colors.warnText}
          testID={`home-flow-problem-${p.why}`}
        >
          {homeFlowProblemText(p, ed.context)}
        </Text>
      ))}
    </View>
  );
}

/** Every problem at once, above the form, each with where it is; said once when it appears. */
export function ProblemSummary({
  problems,
  steps,
  context,
  title,
}: {
  problems: readonly HomeFlowProblem[];
  steps: readonly HomeFlowStepForm[];
  context: HomeFlowsContext;
  title: string;
}) {
  const theme = useTheme();
  useSpoken(problems.length ? title : null);
  if (!problems.length) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      testID="home-flow-problems"
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: tint(theme.colors.warn, 0.09),
      }}
    >
      <TriangleAlert size={18} strokeWidth={1.75} color={theme.colors.warnText} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text size={14.5} weight={600}>
          {title}
        </Text>
        {problems.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a problem has no id; its place in the list is what it is.
          <Text key={i} size={13.5} lh={1.45} color={theme.colors.ink2}>
            <Text size={13.5} weight={600}>{`${homeFlowPlaceText(p.at, context, steps)}: `}</Text>
            {homeFlowProblemText(p, context)}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** A choice of a few as a row opening the app's menu, with words while nothing is chosen. */
export function Pick<K extends string>({
  label,
  value,
  items,
  placeholder,
  onPick,
}: {
  label: string;
  value: K | null;
  items: readonly { id: K; title: string }[];
  placeholder?: string;
  onPick: (id: K) => void;
}) {
  const ed = useEditing();
  const shown = items.find((i) => i.id === value)?.title ?? placeholder ?? label;
  return (
    <PickerRow
      label={label}
      value={shown}
      spoken={`${label}: ${shown}`}
      menu={menu([items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))], label)}
      enabled={!ed.disabled && items.length > 0}
      onPick={(id) => onPick(id as K)}
      last
    />
  );
}

export function AddButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <View style={{ paddingHorizontal: 6 }}>
      <HomeEditorButton label={label} icon={Plus} onPress={onPress} />
    </View>
  );
}

/** What sits inside a step, a branch or a guard: drawn in from the left under a line, with its own heading. */
export function Inside({
  title,
  note,
  onRemove,
  removeLabel,
  children,
  testID,
}: {
  title?: string;
  note?: string | null;
  onRemove?: (() => void) | undefined;
  removeLabel?: string;
  children: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{ marginLeft: 16, borderLeftWidth: 2, borderLeftColor: theme.colors.line, paddingBottom: 4 }}
    >
      {title ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingLeft: 14 }}>
          <View style={{ flex: 1, gap: 1 }}>
            <Text size={14} weight={600} accessibilityRole="header">
              {title}
            </Text>
            {note ? (
              <Text size={12.5} color={theme.colors.mut}>
                {note}
              </Text>
            ) : null}
          </View>
          {onRemove && removeLabel ? <IconAct icon={X} label={removeLabel} onPress={onRemove} /> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export const reads = (choices: HomeEditorChoices) => homeEditorRooms(choices, 'read');

/* Numbers -------------------------------------------------------------------------------------------------------- */

function TermRows({
  term,
  onChange,
  label,
}: {
  term: HomeFlowTermForm;
  onChange: (term: HomeFlowTermForm) => void;
  label: string;
}) {
  const ed = useEditing();
  const n = ed.w.number;
  return (
    <>
      <Pick
        label={label}
        value={term.kind}
        items={(['fixed', 'var', 'read'] as const).map((k) => ({ id: k, title: n[k] }))}
        onPick={(k) =>
          onChange(k === 'var' ? { kind: 'var', var: ed.readable[0]?.id ?? null } : homeFlowBlankTerm(k))
        }
      />
      <TermValue term={term} onChange={onChange} label={label} />
    </>
  );
}

function TermValue({
  term,
  onChange,
  label,
}: {
  term: HomeFlowTermForm;
  onChange: (term: HomeFlowTermForm) => void;
  label: string;
}) {
  const ed = useEditing();
  const n = ed.w.number;
  if (term.kind === 'fixed')
    return (
      <NumberRow
        label={`${label}: ${n.fixed}`}
        value={term.value}
        onChange={(value) => onChange({ kind: 'fixed', value })}
        decimals
        signed
      />
    );
  if (term.kind === 'var')
    return (
      <Pick
        label={n.var}
        value={term.var}
        items={ed.readable.map((v) => ({ id: v.id, title: v.name }))}
        placeholder={n.pickVar}
        onPick={(v) => onChange({ kind: 'var', var: v })}
      />
    );
  return (
    <ValueChoice
      label={n.read}
      placeholder={n.pickValue}
      value={term.value}
      rooms={reads(ed.choices)}
      choices={ed.choices}
      onPick={(v) => onChange({ kind: 'read', value: v.id })}
      w={ed.ew}
    />
  );
}

/** A number: a fixed one, a kept one, what a value reads, or one operator on two of those. */
export function NumberRows({
  value,
  onChange,
  label,
}: {
  value: HomeFlowNumberForm;
  onChange: (n: HomeFlowNumberForm) => void;
  label: string;
}) {
  const ed = useEditing();
  const n = ed.w.number;
  const ids = ed.readable.map((v) => v.id);
  return (
    <View accessibilityLabel={label}>
      <Pick
        label={label}
        value={value.kind}
        items={(['fixed', 'var', 'read', 'op'] as const).map((k) => ({ id: k, title: n[k] }))}
        onPick={(k) => onChange(homeFlowNumberOfKind(k, value, ids))}
      />
      {value.kind === 'op' ? (
        <Inside>
          <TermRows
            term={value.of[0]}
            onChange={(t) => onChange({ ...value, of: [t, value.of[1]] })}
            label={n.first}
          />
          <Pick
            label={n.op}
            value={value.op}
            items={HOME_FLOW_OPS.map((o) => ({ id: o, title: n.ops[o] }))}
            onPick={(op) => onChange({ ...value, op })}
          />
          <TermRows
            term={value.of[1]}
            onChange={(t) => onChange({ ...value, of: [value.of[0], t] })}
            label={n.second}
          />
        </Inside>
      ) : (
        <TermValue term={value} onChange={onChange} label={label} />
      )}
    </View>
  );
}
