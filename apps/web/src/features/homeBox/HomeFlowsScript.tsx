/**
 * Making and changing a reusable script on the web (Home API 2.36, `script.save`): its name and the line about it, how
 * it takes another start (kept while saved flows use it), its inputs with the steps each fills, the numbers it keeps
 * and its steps. A script sends nothing by itself: the flows that call it are reviewed when they take its new version,
 * and keep the version they were checked with until then.
 */

import type { HomeEditorChoices } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_SCRIPT_TARGET_RANGES,
  HOME_SCRIPT_TOP,
  type HomeAppApi,
  type HomeFlowsContext,
  type HomeScriptForm,
  type HomeScriptParamForm,
  type HomeScriptParamKind,
  homeFlowNewVar,
  homeFlowPlaceText,
  homeFlowProblemsAt,
  homeFlowWalkForm,
  homeScriptNewParam,
  homeScriptPlaces,
  homeScriptPlacesAfterRemove,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import { type HomeScriptEditor, useHomeFlowScriptsRead } from '@whombat/client/home-box-app/react';
import { Check, Plus, Puzzle, Undo2, X } from 'lucide-react';
import { useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './HomeControls.module.css';
import { FlowEditingProvider, PartProblems, ProblemSummary, useFlowEditing, Whole } from './HomeFlowFields';
import f from './HomeFlows.module.css';
import { BlockEditor, CompareList, RunsFields, VarsFields } from './HomeFlowsEditor';
import e from './HomeRuleEditor.module.css';
import { IconAct, replace } from './HomeRuleEditorFields';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { Spinning, WorkshopPanel } from './HomeWorkshopParts';

type Words = HomeScriptEditor['words'];

function ParamRow({
  param,
  form,
  onChange,
  onRemove,
  at,
  w,
  disabled,
  locale,
}: {
  param: HomeScriptParamForm;
  form: HomeScriptForm;
  onChange: (p: HomeScriptParamForm) => void;
  onRemove: () => void;
  at: string;
  w: Words;
  disabled: boolean;
  locale: string | null;
}) {
  const p = w.param;
  const kinds: HomeScriptParamKind[] = ['number', 'target', 'value', 'scene'];
  const places = homeScriptPlaces(form, param.kind);
  const num = (value: number | null, label: string, set: (n: number | null) => void) => (
    <input
      type="number"
      className={cx(e.input, e.number)}
      aria-label={label}
      value={value ?? ''}
      step="any"
      disabled={disabled}
      aria-invalid={value === null || undefined}
      onChange={(ev) => set(ev.target.value === '' ? null : Number(ev.target.value))}
    />
  );
  return (
    <div className={cx(e.part, f.part, f.step)} data-home-flow-param={param.kind}>
      <div className={cx(e.partHead, f.head)}>
        <Whole text={p.kinds[param.kind]}>
          <select
            aria-label={w.editor.kind}
            value={param.kind}
            disabled={disabled}
            onChange={(ev) => {
              const next = homeScriptNewParam(form, ev.target.value as HomeScriptParamKind);
              onChange({ ...next, param: param.param, name: param.name } as HomeScriptParamForm);
            }}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {p.kinds[k]}
              </option>
            ))}
          </select>
        </Whole>
        <span className={cx(e.fields, f.fields)}>
          <input
            className={cx(e.input, e.wide)}
            aria-label={p.name}
            placeholder={p.namePlaceholder}
            value={param.name}
            maxLength={80}
            disabled={disabled}
            onChange={(ev) => onChange({ ...param, name: ev.target.value })}
          />
          {param.kind === 'number' ? (
            <>
              <span className={e.word}>{w.var.min}</span>
              {num(param.min, w.var.min, (min) => onChange({ ...param, min }))}
              <span className={e.word}>{w.var.max}</span>
              {num(param.max, w.var.max, (max) => onChange({ ...param, max }))}
              <label className={f.check}>
                <input
                  type="checkbox"
                  checked={param.whole}
                  disabled={disabled}
                  onChange={(ev) => onChange({ ...param, whole: ev.target.checked })}
                />
                {w.var.whole}
              </label>
            </>
          ) : (
            <label className={f.check}>
              <input
                type="checkbox"
                checked={param.required}
                disabled={disabled}
                onChange={(ev) => onChange({ ...param, required: ev.target.checked })}
              />
              {p.required}
            </label>
          )}
        </span>
        <span className={e.acts}>
          <IconAct icon={X} label={p.remove} onClick={onRemove} disabled={disabled} />
        </span>
      </div>
      {param.kind !== 'number' ? (
        <fieldset className={cx(f.guards, f.group)} aria-label={p.places}>
          <span className={e.word}>{p.places}</span>
          {places.length === 0 ? <span className={e.hint}>{p.placesNone}</span> : null}
          {places.map((place) => (
            <label key={place.at} className={f.check}>
              <input
                type="checkbox"
                checked={param.at.includes(place.at)}
                disabled={disabled}
                onChange={(ev) =>
                  onChange({
                    ...param,
                    at: ev.target.checked ? [...param.at, place.at] : param.at.filter((a) => a !== place.at),
                  })
                }
              />
              {homeFlowPlaceText(place.at, { locale }, form.do)}
            </label>
          ))}
        </fieldset>
      ) : null}
      {param.kind === 'target' ? (
        <fieldset className={cx(f.guards, f.group)} aria-label={p.ranges}>
          <span className={e.word}>{p.ranges}</span>
          <span className={f.inline}>
            {HOME_SCRIPT_TARGET_RANGES.map((range) => (
              <label key={range} className={f.check}>
                <input
                  type="checkbox"
                  checked={param.ranges.includes(range)}
                  disabled={disabled}
                  onChange={(ev) =>
                    onChange({
                      ...param,
                      ranges: ev.target.checked
                        ? [...param.ranges, range]
                        : param.ranges.filter((r) => r !== range),
                    })
                  }
                />
                {p.range[range]}
              </label>
            ))}
          </span>
        </fieldset>
      ) : null}
      {param.kind === 'value' ? (
        <div className={f.inline}>
          <span className={e.word}>{p.of}</span>
          <Whole text={p.ofKinds[param.of.is]}>
            <select
              aria-label={p.of}
              value={param.of.is}
              disabled={disabled}
              onChange={(ev) => {
                const is = ev.target.value as 'number' | 'switch' | 'choice';
                onChange({
                  ...param,
                  of:
                    is === 'number'
                      ? { is, min: 0, max: 100, step: 1 }
                      : is === 'choice'
                        ? { is, options: '' }
                        : { is: 'switch' },
                });
              }}
            >
              {(['switch', 'number', 'choice'] as const).map((k) => (
                <option key={k} value={k}>
                  {p.ofKinds[k]}
                </option>
              ))}
            </select>
          </Whole>
          {param.of.is === 'number' ? (
            <>
              <span className={e.word}>{w.var.min}</span>
              {num(param.of.min, w.var.min, (min) =>
                onChange({
                  ...param,
                  of: { ...(param.of as Extract<typeof param.of, { is: 'number' }>), min },
                }),
              )}
              <span className={e.word}>{w.var.max}</span>
              {num(param.of.max, w.var.max, (max) =>
                onChange({
                  ...param,
                  of: { ...(param.of as Extract<typeof param.of, { is: 'number' }>), max },
                }),
              )}
              <span className={e.word}>{p.step}</span>
              {num(param.of.step, p.step, (step) =>
                onChange({
                  ...param,
                  of: { ...(param.of as Extract<typeof param.of, { is: 'number' }>), step },
                }),
              )}
            </>
          ) : param.of.is === 'choice' ? (
            <input
              className={cx(e.input, e.wide)}
              aria-label={p.options}
              placeholder={p.optionsPlaceholder}
              value={param.of.options}
              disabled={disabled}
              onChange={(ev) => onChange({ ...param, of: { is: 'choice', options: ev.target.value } })}
            />
          ) : null}
        </div>
      ) : null}
      <PartProblems at={at} />
    </div>
  );
}

/** Making or changing a script, inline under its row or at the top of the Scripts card. */
export function ScriptEditorPanel({
  app,
  editor,
  scripts,
  choices,
  context,
  onClose,
}: {
  app: HomeAppApi;
  editor: HomeScriptEditor;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices;
  context: HomeFlowsContext;
  onClose: () => void;
}) {
  const w = editor.words;
  const form = editor.form;
  const locale = context.locale ?? null;
  const calls = useMemo(
    () => [...homeFlowWalkForm(form.do)].flatMap((st) => (st.do === 'call' && st.script ? [st.script] : [])),
    [form.do],
  );
  const read = useHomeFlowScriptsRead(app, calls);
  const set = (next: Partial<HomeScriptForm>) => editor.change({ ...form, ...next });
  const editing = useFlowEditing(form, {
    choices,
    w,
    locale,
    // A script may call another; never itself.
    scripts: scripts.filter((r) => r.script !== editor.base?.script.script),
    script: read.lookup,
    problems: editor.problems,
    context: { ...context, scripts: read.lookup },
    disabled: !editor.editing,
    onRemoved: (at) =>
      set({
        params: form.params.map((p) =>
          p.kind === 'number' ? p : { ...p, at: homeScriptPlacesAfterRemove(p.at, at) },
        ),
      }),
  });
  const title = editor.base
    ? fillWords(w.script.editTitle, { name: editor.base.script.name })
    : w.script.newTitle;
  const done = editor.phase === 'saved' || editor.phase === 'undoing' || editor.phase === 'undone';
  return (
    <WorkshopPanel
      icon={Puzzle}
      title={title}
      sub={editor.phase === 'edit' ? w.script.intro : null}
      busy={editor.busy}
      error={editor.error}
      closeLabel={w.common.close}
      onClose={onClose}
      data="script"
    >
      <div className={s.body} data-home-script-phase={editor.phase}>
        {editor.phase === 'loading' ? <Spinning text={w.editor.loading} /> : null}
        {editor.reopen ? (
          <div className={s.acts}>
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.grows)}
              onClick={editor.reopen}
            >
              {w.common.reopen}
            </button>
          </div>
        ) : null}
        {editor.phase === 'edit' || editor.phase === 'saving' ? (
          <FlowEditingProvider value={editing}>
            <ProblemSummary
              problems={editor.problems}
              steps={form.do}
              context={context}
              title={w.editor.problems}
            />
            <label className={e.nameField}>
              <span className={s.sub}>{w.script.name}</span>
              <input
                className={e.input}
                value={form.name}
                placeholder={w.script.namePlaceholder}
                maxLength={80}
                disabled={!editor.editing}
                aria-invalid={homeFlowProblemsAt(editor.problems, 'name').length > 0 || undefined}
                onChange={(ev) => set({ name: ev.target.value })}
                data-home-script-name=""
              />
            </label>
            <PartProblems at="name" />
            <label className={e.nameField}>
              <span className={s.sub}>{w.script.about}</span>
              <input
                className={e.input}
                value={form.about}
                placeholder={w.script.aboutPlaceholder}
                maxLength={280}
                disabled={!editor.editing}
                aria-invalid={homeFlowProblemsAt(editor.problems, 'about').length > 0 || undefined}
                onChange={(ev) => set({ about: ev.target.value })}
              />
            </label>
            <PartProblems at="about" />
            <RunsFields
              runs={form.runs}
              onChange={(runs) => set({ runs })}
              locked={editor.runsLocked}
              w={w}
              disabled={!editor.editing}
            />
            <PartProblems at="runs" />
            <div className={f.section} data-home-script-params="">
              <div className={f.sectionHead}>
                <h4>{w.param.title}</h4>
                <small>{w.param.sub}</small>
              </div>
              {form.params.length === 0 ? <p className={f.note}>{w.param.none}</p> : null}
              <div className={f.parts}>
                {form.params.map((param, i) => (
                  <ParamRow
                    key={param.param}
                    param={param}
                    form={form}
                    at={`params.${i}`}
                    onChange={(next) => set({ params: replace(form.params, i, next) })}
                    onRemove={() => set({ params: form.params.filter((_, n) => n !== i) })}
                    w={w}
                    disabled={!editor.editing}
                    locale={locale}
                  />
                ))}
              </div>
              {form.params.length < 8 ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.ghost, f.add, styles.grows)}
                  onClick={() => set({ params: [...form.params, homeScriptNewParam(form, 'number')] })}
                  disabled={!editor.editing}
                  data-home-script-add-param=""
                >
                  <Icon icon={Plus} size={16} />
                  {w.param.add}
                </button>
              ) : null}
            </div>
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
                level={HOME_SCRIPT_TOP}
                inParallel={false}
                min={1}
              />
            </div>
            {editor.usedBy.length ? (
              <div className={f.section} data-home-script-used-by="">
                <h4 className={s.sub}>{w.script.usedBy}</h4>
                <ul className={f.lines}>
                  {editor.usedBy.map((u) => (
                    <li key={u.rule}>
                      {u.name}
                      {u.behind ? <small> · {w.script.behind}</small> : null}
                    </li>
                  ))}
                  {editor.usedByMore ? <li>{w.script.usedByMore(editor.usedByMore)}</li> : null}
                </ul>
                <p className={f.note}>{w.script.keepsCopy}</p>
              </div>
            ) : null}
            {editor.compare ? <CompareList compare={editor.compare} w={w} /> : null}
            <div className={s.acts}>
              <button
                type="button"
                className={cx(styles.btn, x.pri, styles.grows)}
                onClick={() => void editor.save()}
                disabled={!editor.editing}
                aria-busy={editor.phase === 'saving' || undefined}
                data-home-script-save=""
              >
                {editor.phase === 'saving' ? <i className={c.spin} aria-hidden="true" /> : null}
                {editor.phase === 'saving' ? w.script.saving : w.script.save}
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
        {done ? (
          <div className={s.receipt} data-home-script-saved={editor.phase}>
            <p role="status" className={s.receiptText}>
              <Icon icon={Check} size={15} />
              <span>{editor.phase === 'undone' ? w.script.undone : w.script.saved}</span>
            </p>
            {editor.phase !== 'undone' ? <p className={f.note}>{w.script.keepsCopy}</p> : null}
            <span className={s.acts}>
              {editor.phase !== 'undone' ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.grows)}
                  onClick={() => void editor.undo()}
                  disabled={editor.busy}
                  data-home-script-undo=""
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
