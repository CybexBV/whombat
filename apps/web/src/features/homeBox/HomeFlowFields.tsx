/**
 * Shared form state, validation messages, numeric inputs, the parts' rows and the selects that show their whole choice,
 * for flows and scripts.
 */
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
import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import f from './HomeFlows.module.css';
import e from './HomeRuleEditor.module.css';
import { type EW, IconAct, useRuleKinds, ValuePicker } from './HomeRuleEditorFields';
import { EditorChoiceWrapper } from './HomeRuleEditorInputs';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';

/* What every field reads ----------------------------------------------------------------------------------------- */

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
export function FlowEditingProvider({ value, children }: { value: FlowEditing; children: ReactNode }) {
  return (
    <Editing.Provider value={value}>
      <EditorChoiceWrapper.Provider value={WholePicker}>{children}</EditorChoiceWrapper.Provider>
    </Editing.Provider>
  );
}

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
export function PartProblems({ at }: { at: string }) {
  const ed = useEditing();
  const here = homeFlowProblemsAt(ed.problems, at);
  if (!here.length) return null;
  return (
    <>
      {here.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a problem has no id; its place in the list is what it is.
        <p key={i} className={f.problem} data-home-flow-problem={p.why}>
          {homeFlowProblemText(p, ed.context)}
        </p>
      ))}
    </>
  );
}

/** Every problem at once, at the top, each with where it is. */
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
  if (!problems.length) return null;
  return (
    <div role="alert" data-home-flow-problems="">
      <h4 className={s.sub}>{title}</h4>
      <ul className={f.problems}>
        {problems.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a problem has no id; its place in the list is what it is.
          <li key={i}>
            <b>{homeFlowPlaceText(p.at, context, steps)}:</b> {homeFlowProblemText(p, context)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A native select that shows its whole choice. A select cuts off words wider than itself, which a larger text size or a
 * step deep inside others soon makes, so the chosen words are drawn here and wrap onto more lines. The select lies over
 * them unseen, as wide and tall as they are: a tap, a click, the keyboard and a screen reader work the select itself.
 */
export function Whole({
  text,
  wide,
  ref,
  children,
}: {
  /** The words of the chosen option, as the select would show them. */
  text: string;
  /** Takes a line's room as the automation editor's wide pickers do. */
  wide?: boolean;
  ref?: Ref<HTMLSpanElement>;
  children: ReactNode;
}) {
  return (
    <span ref={ref} className={cx(f.whole, wide && f.wholeWide)} data-home-flow-whole="">
      <span className={f.wholeWords} aria-hidden="true" data-home-flow-whole-words="">
        {text}
      </span>
      {children}
      <Icon icon={ChevronDown} size={14} className={f.wholeMark} />
    </span>
  );
}

/** `Whole` around a picker of the automation editor, which draws its own select: its chosen words are read from it. */
export function WholePicker({ children, wide }: { children: ReactNode; wide: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState('');
  // After every render, as the picker may show another choice or other words; the same words render nothing more.
  useLayoutEffect(() => {
    setText(box.current?.querySelector('select')?.selectedOptions[0]?.text ?? '');
  });
  return (
    <Whole ref={box} text={text} wide={wide}>
      {children}
    </Whole>
  );
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  invalid,
}: {
  value: T | '';
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
  invalid?: boolean;
}) {
  const ed = useEditing();
  const chosen = value === '' ? undefined : options.find((o) => o.value === value);
  return (
    <Whole text={chosen?.label ?? label}>
      <select
        aria-label={label}
        value={value}
        aria-invalid={invalid || !chosen || undefined}
        disabled={ed.disabled}
        onChange={(ev) => onChange(ev.target.value as T)}
      >
        {chosen ? null : (
          <option value={value} disabled>
            {label}
          </option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Whole>
  );
}

/**
 * A start, a condition or a step: its kind, its own fields and its buttons, drawn as the automation editor's part. On a
 * phone the kind and the buttons share the first line and the fields take the whole width under them, so a step deep
 * inside others keeps room for its words.
 */
export function FlowPart<K extends string>({
  kinds,
  kind,
  kindWords,
  onKind,
  children,
  onRemove,
  onUp,
  onDown,
}: {
  kinds: readonly K[];
  kind: K;
  kindWords: Record<K, string>;
  onKind: (kind: K) => void;
  children: ReactNode;
  onRemove?: () => void;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const ed = useEditing();
  const r = ed.ew.rule;
  return (
    <div className={cx(e.part, f.part)} data-home-rule-part={kind}>
      <div className={cx(e.partHead, f.head)}>
        <Select
          value={kind}
          options={kinds.map((k) => ({ value: k, label: kindWords[k] }))}
          onChange={onKind}
          label={r.kind}
        />
        <span className={cx(e.fields, f.fields)}>{children}</span>
        <span className={e.acts}>
          {onUp ? <IconAct icon={ArrowUp} label={r.up} onClick={onUp} /> : null}
          {onDown ? <IconAct icon={ArrowDown} label={r.down} onClick={onDown} /> : null}
          {onRemove ? <IconAct icon={X} label={r.remove} onClick={onRemove} /> : null}
        </span>
      </div>
    </div>
  );
}

export function Tick({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  const ed = useEditing();
  return (
    <label className={f.check}>
      <input
        type="checkbox"
        checked={checked}
        disabled={ed.disabled}
        onChange={(ev) => onChange(ev.target.checked)}
      />
      {label}
    </label>
  );
}

export function Num({
  value,
  onChange,
  label,
  min,
  max,
  step,
}: {
  value: number | null;
  onChange: (n: number | null) => void;
  label: string;
  min?: number;
  max?: number;
  step?: number | 'any';
}) {
  const ed = useEditing();
  return (
    <input
      type="number"
      className={cx(e.input, e.number)}
      aria-label={label}
      min={min}
      max={max}
      step={step ?? 'any'}
      value={value ?? ''}
      disabled={ed.disabled}
      aria-invalid={value === null || undefined}
      onChange={(ev) => onChange(ev.target.value === '' ? null : Number(ev.target.value))}
    />
  );
}

export function AddButton({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  const ed = useEditing();
  return (
    <button
      type="button"
      className={cx(styles.btn, styles.small, styles.ghost, f.add, styles.grows)}
      onClick={onClick}
      disabled={ed.disabled || disabled}
    >
      <Icon icon={Plus} size={16} />
      {label}
    </button>
  );
}

export const reads = (choices: HomeEditorChoices) => homeEditorRooms(choices, 'read');

/* Numbers -------------------------------------------------------------------------------------------------------- */

function TermFields({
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
  const kinds = (['fixed', 'var', 'read'] as const).map((k) => ({ value: k, label: n[k] }));
  return (
    <span className={f.inline}>
      <Select
        value={term.kind}
        options={kinds}
        onChange={(k) =>
          onChange(k === 'var' ? { kind: 'var', var: ed.readable[0]?.id ?? null } : homeFlowBlankTerm(k))
        }
        label={`${label}: ${n.kind}`}
      />
      {term.kind === 'fixed' ? (
        <Num value={term.value} onChange={(value) => onChange({ kind: 'fixed', value })} label={label} />
      ) : term.kind === 'var' ? (
        <Select
          value={term.var ?? ''}
          options={ed.readable.map((v) => ({ value: v.id, label: v.name }))}
          onChange={(v) => onChange({ kind: 'var', var: v })}
          label={n.pickVar}
        />
      ) : (
        <ValuePicker
          value={term.value}
          onChange={(v) => onChange({ kind: 'read', value: v.id })}
          rooms={reads(ed.choices)}
          choices={ed.choices}
          placeholder={n.pickValue}
          label={n.pickValue}
          w={ed.ew}
        />
      )}
    </span>
  );
}

/** A number: a fixed one, a kept one, what a value reads, or one operator on two of those. */
export function NumberFields({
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
  const kinds = (['fixed', 'var', 'read', 'op'] as const).map((k) => ({ value: k, label: n[k] }));
  if (value.kind !== 'op')
    return (
      <fieldset className={cx(f.inline, f.group)} aria-label={label}>
        <Select
          value={value.kind}
          options={kinds}
          onChange={(k) =>
            onChange(
              homeFlowNumberOfKind(
                k,
                value,
                ed.readable.map((v) => v.id),
              ),
            )
          }
          label={`${label}: ${n.kind}`}
        />
        {value.kind === 'fixed' ? (
          <Num value={value.value} onChange={(v) => onChange({ kind: 'fixed', value: v })} label={label} />
        ) : value.kind === 'var' ? (
          <Select
            value={value.var ?? ''}
            options={ed.readable.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(v) => onChange({ kind: 'var', var: v })}
            label={n.pickVar}
          />
        ) : (
          <ValuePicker
            value={value.value}
            onChange={(v) => onChange({ kind: 'read', value: v.id })}
            rooms={reads(ed.choices)}
            choices={ed.choices}
            placeholder={n.pickValue}
            label={n.pickValue}
            w={ed.ew}
          />
        )}
      </fieldset>
    );
  return (
    <fieldset className={cx(f.inline, f.group)} aria-label={label}>
      <Select
        value={value.kind}
        options={kinds}
        onChange={(k) =>
          onChange(
            homeFlowNumberOfKind(
              k,
              value,
              ed.readable.map((v) => v.id),
            ),
          )
        }
        label={`${label}: ${n.kind}`}
      />
      <TermFields
        term={value.of[0]}
        onChange={(t) => onChange({ ...value, of: [t, value.of[1]] })}
        label={n.first}
      />
      <Select
        value={value.op}
        options={HOME_FLOW_OPS.map((o) => ({ value: o, label: n.ops[o] }))}
        onChange={(op) => onChange({ ...value, op })}
        label={n.op}
      />
      <TermFields
        term={value.of[1]}
        onChange={(t) => onChange({ ...value, of: [value.of[0], t] })}
        label={n.second}
      />
    </fieldset>
  );
}
