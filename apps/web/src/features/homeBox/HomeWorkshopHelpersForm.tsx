/**
 * The form of a helper on the web (Home API 2.21): a new one of any of the seven kinds, or a saved one's name and
 * settings. From 2.29 a counter too, and a number may have no unit. Nothing is sent before Save; what keeps it from
 * saving shows after the first try, beside its field. The words and the checks are `useHomeWorkshopHelpers`'s; this
 * file only draws them.
 */
import {
  fillWords,
  HELPER_DERIVED_OPS,
  HELPER_UNITS,
  HELPER_WEEK,
  type HelperDraft,
  type HelperDraftProblem,
  type HelperWeekday,
  helperChoiceWords,
  helperStateWord,
  helperWeekdayNames,
} from '@whombat/client/home-box-app';
import type { useHomeWorkshopHelpers } from '@whombat/client/home-box-app/react';
import { Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshopHelpers.module.css';

type View = ReturnType<typeof useHomeWorkshopHelpers>;
type Editor = NonNullable<View['editor']>;

/** Which problems belong under which field. */
const FIELD_OF: Record<HelperDraftProblem, string> = {
  name: 'name',
  word: 'word',
  wordTaken: 'word',
  range: 'range',
  initial: 'initial',
  options: 'options',
  presets: 'presets',
  seconds: 'length',
  blocks: 'blocks',
  inputs: 'inputs',
  input: 'inputs',
  atLeast: 'atLeast',
  stale: 'stale',
  threshold: 'threshold',
  whole: 'range',
  invalid: 'form',
};

export function HelperForm({ h, editor }: { h: View; editor: Editor }) {
  const id = useId();
  const w = h.words;
  const f = w.form;
  const d = editor.draft;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const wrong = (field: string) => editor.problems.filter((p) => FIELD_OF[p] === field);
  const invalid = (field: string) => (wrong(field).length ? true : undefined);
  const problems = (field: string) =>
    wrong(field).map((p) => (
      <span key={p} id={`${id}-${field}-problem`} className={e.problem} data-home-helper-problem={p}>
        {editor.problemText(p)}
      </span>
    ));
  const described = (field: string) => (wrong(field).length ? `${id}-${field}-problem` : undefined);
  const disabled = editor.busy;

  return (
    <form
      className={s.form}
      aria-labelledby={`${id}-title`}
      aria-busy={editor.busy || undefined}
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        void h.save();
      }}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !editor.busy) {
          ev.stopPropagation();
          h.cancelEdit();
        }
      }}
      data-home-helper-form={editor.isNew ? 'new' : d.helper}
    >
      <h4 id={`${id}-title`} ref={heading} tabIndex={-1} className={s.formTitle}>
        {editor.isNew ? f.newTitle : f.editTitle}
      </h4>
      {editor.isNew ? (
        <fieldset className={s.kinds}>
          <legend className={e.word}>{f.kind}</legend>
          <div className={s.kindGrid}>
            {editor.kinds.map((kind) => (
              <label key={kind} className={cx(s.kind, d.kind === kind && s.kindOn)}>
                <input
                  type="radio"
                  name={`${id}-kind`}
                  value={kind}
                  checked={d.kind === kind}
                  disabled={disabled}
                  onChange={() => h.change({ kind })}
                  data-home-helper-kind={kind}
                />
                <span className={s.kindName}>{w.kinds[kind]}</span>
                <small>{w.kindAbout[kind]}</small>
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className={s.formKind}>
          <b>{w.kinds[d.kind]}</b> · {w.kindAbout[d.kind]}
        </p>
      )}
      <div className={s.formRow}>
        <Field label={f.name} htmlFor={`${id}-name`} problems={problems('name')}>
          <input
            id={`${id}-name`}
            className={e.input}
            type="text"
            value={d.name}
            maxLength={80}
            autoComplete="off"
            disabled={disabled}
            aria-invalid={invalid('name')}
            aria-describedby={described('name')}
            onChange={(ev) => h.change({ name: ev.target.value })}
            data-home-helper-name=""
          />
        </Field>
        <Field
          label={f.word}
          htmlFor={`${id}-word`}
          hint={d.helper ? fillWords(f.wordHint, { word: d.helper }) : null}
          problems={problems('word')}
        >
          <input
            id={`${id}-word`}
            className={cx(e.input, styles.mono)}
            type="text"
            value={d.helper}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            readOnly={!editor.isNew}
            disabled={disabled}
            aria-invalid={invalid('word')}
            aria-describedby={described('word')}
            onChange={(ev) => h.change({ helper: ev.target.value.toLowerCase() })}
            data-home-helper-word=""
          />
        </Field>
      </div>
      <KindFields h={h} editor={editor} id={id} problems={problems} invalid={invalid} described={described} />
      {problems('form')}
      <div className={s.acts}>
        <button
          type="submit"
          className={cx(styles.btn, x.pri)}
          disabled={disabled}
          aria-busy={editor.busy || undefined}
          data-home-helper-save=""
        >
          {editor.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {f.save}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.ghost)}
          onClick={h.cancelEdit}
          disabled={disabled}
          data-home-helper-cancel=""
        >
          {f.cancel}
        </button>
      </div>
    </form>
  );
}

function Field({
  label,
  htmlFor,
  hint = null,
  problems,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string | null;
  problems?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={s.field}>
      <label className={e.word} htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint ? <span className={e.hint}>{hint}</span> : null}
      {problems}
    </div>
  );
}

type FieldHelp = {
  h: View;
  editor: Editor;
  id: string;
  problems: (field: string) => ReactNode;
  invalid: (field: string) => true | undefined;
  described: (field: string) => string | undefined;
};

function KindFields(p: FieldHelp) {
  switch (p.editor.draft.kind) {
    case 'toggle':
      return <ToggleFields {...p} />;
    case 'number':
      return <NumberFields {...p} />;
    case 'choice':
      return <ChoiceFields {...p} />;
    case 'text':
      return <TextFields {...p} />;
    case 'timer':
      return <TimerFields {...p} />;
    case 'schedule':
      return <ScheduleFields {...p} />;
    case 'derived':
      return <DerivedFields {...p} />;
    case 'counter':
      return <CounterFields {...p} />;
  }
}

function ToggleFields({ h, editor, id }: FieldHelp) {
  const f = h.words.form;
  return (
    <Field label={f.initial} htmlFor={`${id}-initial`}>
      <select
        id={`${id}-initial`}
        className={e.select}
        value={editor.draft.initial}
        disabled={editor.busy}
        onChange={(ev) => h.change({ initial: ev.target.value })}
        data-home-helper-initial=""
      >
        <option value="keep">{f.keep}</option>
        <option value="on">{f.on}</option>
        <option value="off">{f.off}</option>
      </select>
    </Field>
  );
}

function NumberFields({ h, editor, id, problems, invalid, described }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const num = (key: 'min' | 'max' | 'step', label: string) => (
    <Field label={label} htmlFor={`${id}-${key}`}>
      <input
        id={`${id}-${key}`}
        className={cx(e.input, e.number)}
        type="text"
        inputMode="decimal"
        value={d[key]}
        disabled={editor.busy}
        aria-invalid={invalid('range')}
        aria-describedby={described('range')}
        onChange={(ev) => h.change({ [key]: ev.target.value })}
        data-home-helper-field={key}
      />
    </Field>
  );
  return (
    <>
      <div className={s.formRow}>
        {num('min', f.min)}
        {num('max', f.max)}
        {num('step', f.step)}
        <Field label={f.unit} htmlFor={`${id}-unit`}>
          <select
            id={`${id}-unit`}
            className={e.select}
            value={editor.unitless && d.noUnit ? '' : d.unit}
            disabled={editor.busy}
            onChange={(ev) =>
              ev.target.value === ''
                ? h.change({ noUnit: true })
                : h.change({ noUnit: false, unit: ev.target.value as HelperDraft['unit'] })
            }
            data-home-helper-field="unit"
          >
            {editor.unitless ? <option value="">{f.noUnit}</option> : null}
            {HELPER_UNITS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {problems('range')}
      <Field label={f.initial} htmlFor={`${id}-initial`} hint={f.keep} problems={problems('initial')}>
        <input
          id={`${id}-initial`}
          className={cx(e.input, e.number)}
          type="text"
          inputMode="decimal"
          value={d.initial}
          disabled={editor.busy}
          aria-invalid={invalid('initial')}
          aria-describedby={described('initial')}
          onChange={(ev) => h.change({ initial: ev.target.value })}
          data-home-helper-field="initial"
        />
      </Field>
    </>
  );
}

/** A counter: its ends and step in whole numbers, where it starts, and whether it keeps its count across a restart. */
function CounterFields({ h, editor, id, problems, invalid, described }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const num = (key: 'min' | 'max' | 'step', label: string) => (
    <Field label={label} htmlFor={`${id}-${key}`}>
      <input
        id={`${id}-${key}`}
        className={cx(e.input, e.number)}
        type="text"
        inputMode="numeric"
        value={d[key]}
        disabled={editor.busy}
        aria-invalid={invalid('range')}
        aria-describedby={described('range')}
        onChange={(ev) => h.change({ [key]: ev.target.value })}
        data-home-helper-field={key}
      />
    </Field>
  );
  return (
    <>
      <div className={s.formRow}>
        {num('min', f.min)}
        {num('max', f.max)}
        {num('step', f.step)}
        <Field label={f.start} htmlFor={`${id}-initial`}>
          <input
            id={`${id}-initial`}
            className={cx(e.input, e.number)}
            type="text"
            inputMode="numeric"
            value={d.initial}
            disabled={editor.busy}
            aria-invalid={invalid('initial')}
            aria-describedby={described('initial')}
            onChange={(ev) => h.change({ initial: ev.target.value })}
            data-home-helper-field="initial"
          />
        </Field>
      </div>
      {problems('range')}
      {problems('initial')}
      <div className={s.field}>
        <label className={cx(e.check, s.check)}>
          <input
            type="checkbox"
            checked={d.restore}
            disabled={editor.busy}
            aria-describedby={`${id}-restore-hint`}
            onChange={(ev) => h.change({ restore: ev.target.checked })}
            data-home-helper-field="restore"
          />
          {f.restore}
        </label>
        <span id={`${id}-restore-hint`} className={e.hint}>
          {f.restoreHint}
        </span>
      </div>
    </>
  );
}

function ChoiceFields({ h, editor, id, problems, invalid, described }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const words = helperChoiceWords(d.options);
  return (
    <>
      <Field
        label={f.options}
        htmlFor={`${id}-options`}
        hint={words.length ? fillWords(f.optionsHint, { words: words.join(', ') }) : null}
        problems={problems('options')}
      >
        <input
          id={`${id}-options`}
          className={e.input}
          type="text"
          value={d.options}
          autoComplete="off"
          disabled={editor.busy}
          aria-invalid={invalid('options')}
          aria-describedby={described('options')}
          onChange={(ev) => h.change({ options: ev.target.value })}
          data-home-helper-field="options"
        />
      </Field>
      <Field label={f.initial} htmlFor={`${id}-initial`} problems={problems('initial')}>
        <select
          id={`${id}-initial`}
          className={e.select}
          value={d.initial}
          disabled={editor.busy}
          aria-invalid={invalid('initial')}
          onChange={(ev) => h.change({ initial: ev.target.value })}
          data-home-helper-field="initial"
        >
          <option value="">{f.keep}</option>
          {words.map((word) => (
            <option key={word} value={word}>
              {word}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

function TextFields({ h, editor, id, problems, invalid }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const fill = (text: string, n: number) => fillWords(text, { n: String(n) });
  return (
    <fieldset className={s.group} aria-describedby={`${id}-presets-hint`}>
      <legend className={e.word}>{f.presets}</legend>
      <span id={`${id}-presets-hint`} className={e.hint}>
        {f.presetsHint}
      </span>
      {d.presets.map((preset, i) => (
        // Lines have no id of their own until saved; their place is who they are.
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its position in the list.
        <div key={i} className={s.line}>
          <label className={s.grow}>
            <span className={s.srOnly}>{fill(f.presetText, i + 1)}</span>
            <input
              className={e.input}
              type="text"
              value={preset.text}
              maxLength={120}
              placeholder={fill(f.presetText, i + 1)}
              disabled={editor.busy}
              aria-invalid={invalid('presets')}
              onChange={(ev) =>
                h.change({
                  presets: d.presets.map((p, j) => (j === i ? { ...p, text: ev.target.value } : p)),
                })
              }
              data-home-helper-preset={i}
            />
          </label>
          <span className={cx(e.hint, styles.mono)}>
            {fillWords(f.presetWord, { word: preset.word ?? (helperStateWord(preset.text) || '—') })}
          </span>
          <button
            type="button"
            className={e.iconBtn}
            aria-label={fill(f.removePreset, i + 1)}
            disabled={editor.busy}
            onClick={() => h.change({ presets: d.presets.filter((_, j) => j !== i) })}
          >
            <Icon icon={X} size={15} />
          </button>
        </div>
      ))}
      {problems('presets')}
      {d.presets.length < 16 ? (
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost)}
          disabled={editor.busy}
          onClick={() => h.change({ presets: [...d.presets, { word: null, text: '' }] })}
          data-home-helper-add-preset=""
        >
          <Icon icon={Plus} size={15} />
          {f.addPreset}
        </button>
      ) : null}
    </fieldset>
  );
}

function TimerFields({ h, editor, id, problems, invalid, described }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  return (
    <fieldset className={s.group}>
      <legend className={e.word}>{f.length}</legend>
      <div className={s.formRow}>
        <Field label={f.minutes} htmlFor={`${id}-minutes`}>
          <input
            id={`${id}-minutes`}
            className={cx(e.input, e.number)}
            type="text"
            inputMode="numeric"
            value={d.minutes}
            disabled={editor.busy}
            aria-invalid={invalid('length')}
            aria-describedby={described('length')}
            onChange={(ev) => h.change({ minutes: ev.target.value })}
            data-home-helper-field="minutes"
          />
        </Field>
        <Field label={f.seconds} htmlFor={`${id}-seconds`}>
          <input
            id={`${id}-seconds`}
            className={cx(e.input, e.number)}
            type="text"
            inputMode="numeric"
            value={d.seconds}
            disabled={editor.busy}
            aria-invalid={invalid('length')}
            aria-describedby={described('length')}
            onChange={(ev) => h.change({ seconds: ev.target.value })}
            data-home-helper-field="seconds"
          />
        </Field>
      </div>
      {problems('length')}
      <label className={cx(e.check, s.check)}>
        <input
          type="checkbox"
          checked={d.keeps}
          disabled={editor.busy}
          onChange={(ev) => h.change({ keeps: ev.target.checked })}
          data-home-helper-field="keeps"
        />
        {f.keeps}
      </label>
    </fieldset>
  );
}

function ScheduleFields({ h, editor, problems, invalid }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const names = helperWeekdayNames(h.locale);
  const fill = (text: string, n: number) => fillWords(text, { n: String(n) });
  const put = (i: number, patch: Partial<HelperDraft['blocks'][number]>) =>
    h.change({ blocks: d.blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const flip = (days: HelperWeekday[], day: HelperWeekday) =>
    days.includes(day) ? days.filter((x) => x !== day) : [...days, day];
  return (
    <fieldset className={s.group}>
      <legend className={e.word}>{f.blocks}</legend>
      <span className={e.hint}>{f.overnight}</span>
      {d.blocks.map((block, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a block of hours is its position in the list.
        <fieldset key={i} className={s.block} data-home-helper-block={i}>
          <legend className={s.srOnly}>{fill(f.block, i + 1)}</legend>
          <fieldset className={e.days}>
            <legend className={s.srOnly}>{f.days}</legend>
            {HELPER_WEEK.map((day) => (
              <button
                key={day}
                type="button"
                className={e.day}
                aria-pressed={block.days.includes(day)}
                disabled={editor.busy}
                onClick={() => put(i, { days: flip(block.days, day) })}
                data-home-helper-day={day}
              >
                {names[day]}
              </button>
            ))}
          </fieldset>
          <div className={s.line}>
            <label className={s.inline}>
              {f.from}
              <input
                className={cx(e.input, e.time)}
                type="time"
                value={block.from}
                disabled={editor.busy}
                aria-invalid={invalid('blocks')}
                onChange={(ev) => put(i, { from: ev.target.value })}
                data-home-helper-from={i}
              />
            </label>
            <label className={s.inline}>
              {f.to}
              <input
                className={cx(e.input, e.time)}
                type="time"
                value={block.to}
                disabled={editor.busy}
                aria-invalid={invalid('blocks')}
                onChange={(ev) => put(i, { to: ev.target.value })}
                data-home-helper-to={i}
              />
            </label>
            {d.blocks.length > 1 ? (
              <button
                type="button"
                className={e.iconBtn}
                aria-label={fill(f.removeBlock, i + 1)}
                disabled={editor.busy}
                onClick={() => h.change({ blocks: d.blocks.filter((_, j) => j !== i) })}
              >
                <Icon icon={X} size={15} />
              </button>
            ) : null}
          </div>
        </fieldset>
      ))}
      {problems('blocks')}
      {d.blocks.length < 28 ? (
        <button
          type="button"
          className={cx(styles.btn, styles.small, styles.ghost)}
          disabled={editor.busy}
          onClick={() => h.change({ blocks: [...d.blocks, { days: [], from: '18:00', to: '22:00' }] })}
          data-home-helper-add-block=""
        >
          <Icon icon={Plus} size={15} />
          {f.addBlock}
        </button>
      ) : null}
    </fieldset>
  );
}

function DerivedFields({ h, editor, id, problems, invalid, described }: FieldHelp) {
  const f = h.words.form;
  const d = editor.draft;
  const fill = (text: string, n: number) => fillWords(text, { n: String(n) });
  const threshold = d.op === 'threshold';
  const numeric = d.op === 'min' || d.op === 'max' || d.op === 'mean' || d.op === 'sum';
  const chosen = new Set(d.inputs);
  return (
    <>
      <Field label={f.op} htmlFor={`${id}-op`}>
        <select
          id={`${id}-op`}
          className={e.select}
          value={d.op}
          disabled={editor.busy}
          onChange={(ev) => h.change({ op: ev.target.value as HelperDraft['op'] })}
          data-home-helper-field="op"
        >
          {HELPER_DERIVED_OPS.map((op) => (
            <option key={op} value={op}>
              {f.ops[op]}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className={s.group} aria-describedby={described('inputs')}>
        <legend className={e.word}>{f.inputs}</legend>
        {editor.candidates.length === 0 ? <span className={e.hint}>{f.noInputs}</span> : null}
        {d.inputs.map((input, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an input is its position in the list.
          <div key={i} className={s.line}>
            <label className={s.grow}>
              <span className={s.srOnly}>{fill(f.input, i + 1)}</span>
              <select
                className={e.select}
                value={input}
                disabled={editor.busy}
                aria-invalid={invalid('inputs')}
                onChange={(ev) =>
                  h.change({ inputs: d.inputs.map((v, j) => (j === i ? ev.target.value : v)) })
                }
                data-home-helper-input={i}
              >
                <option value="">{f.chooseValue}</option>
                {editor.candidates.map((v) => (
                  <option key={v.id} value={v.id} disabled={v.id !== input && chosen.has(v.id)}>
                    {v.name}
                  </option>
                ))}
                {input && !editor.candidates.some((v) => v.id === input) ? (
                  <option value={input}>{input}</option>
                ) : null}
              </select>
            </label>
            {!threshold && d.inputs.length > 2 ? (
              <button
                type="button"
                className={e.iconBtn}
                aria-label={fill(f.removeInput, i + 1)}
                disabled={editor.busy}
                onClick={() => h.change({ inputs: d.inputs.filter((_, j) => j !== i) })}
              >
                <Icon icon={X} size={15} />
              </button>
            ) : null}
          </div>
        ))}
        {problems('inputs')}
        {!threshold && d.inputs.length < 16 ? (
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            disabled={editor.busy}
            onClick={() => h.change({ inputs: [...d.inputs, ''] })}
            data-home-helper-add-input=""
          >
            <Icon icon={Plus} size={15} />
            {f.addInput}
          </button>
        ) : null}
      </fieldset>
      <div className={s.formRow}>
        {threshold ? (
          <>
            <Field label={f.above} htmlFor={`${id}-above`}>
              <input
                id={`${id}-above`}
                className={cx(e.input, e.number)}
                type="text"
                inputMode="decimal"
                value={d.above}
                disabled={editor.busy}
                aria-invalid={invalid('threshold')}
                aria-describedby={described('threshold')}
                onChange={(ev) => h.change({ above: ev.target.value })}
                data-home-helper-field="above"
              />
            </Field>
            <Field label={f.below} htmlFor={`${id}-below`}>
              <input
                id={`${id}-below`}
                className={cx(e.input, e.number)}
                type="text"
                inputMode="decimal"
                value={d.below}
                disabled={editor.busy}
                aria-invalid={invalid('threshold')}
                aria-describedby={described('threshold')}
                onChange={(ev) => h.change({ below: ev.target.value })}
                data-home-helper-field="below"
              />
            </Field>
          </>
        ) : (
          <Field label={f.atLeast} htmlFor={`${id}-atLeast`} problems={problems('atLeast')}>
            <input
              id={`${id}-atLeast`}
              className={cx(e.input, e.number)}
              type="text"
              inputMode="numeric"
              value={d.atLeast}
              disabled={editor.busy}
              aria-invalid={invalid('atLeast')}
              aria-describedby={described('atLeast')}
              onChange={(ev) => h.change({ atLeast: ev.target.value })}
              data-home-helper-field="atLeast"
            />
          </Field>
        )}
        {numeric ? (
          <Field label={f.unit} htmlFor={`${id}-unit`}>
            <select
              id={`${id}-unit`}
              className={e.select}
              value={d.unit}
              disabled={editor.busy}
              onChange={(ev) => h.change({ unit: ev.target.value as HelperDraft['unit'] })}
              data-home-helper-field="unit"
            >
              {HELPER_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label={f.staleAfter} htmlFor={`${id}-stale`} problems={problems('stale')}>
          <input
            id={`${id}-stale`}
            className={cx(e.input, e.number)}
            type="text"
            inputMode="decimal"
            value={d.staleMinutes}
            disabled={editor.busy}
            aria-invalid={invalid('stale')}
            aria-describedby={described('stale')}
            onChange={(ev) => h.change({ staleMinutes: ev.target.value })}
            data-home-helper-field="stale"
          />
        </Field>
      </div>
      {problems('threshold')}
    </>
  );
}
