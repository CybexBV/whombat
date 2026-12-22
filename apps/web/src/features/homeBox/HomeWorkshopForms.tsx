/**
 * Making a template and using one, inline (Home API 2.21, `rules.workshop`). Making: the person picks, part by part,
 * which fields people choose (nothing is picked for them), names each choice and its bounds, and saves only when the
 * choices fit. Using: the person answers each typed choice, the Home box checks the automation with a dry run, and it
 * is saved switched off while the review holds, with Undo after. From 2.32 a template may offer a manual override: how
 * long the automation leaves alone what someone changed by hand, which its maker bounds and each use may choose within.
 * The hooks hold the flows; this file draws them.
 */

import { Link } from '@tanstack/react-router';
import {
  formatHomeStateWord,
  HOME_PLACE_MODES,
  type HomeEditorChoices,
  homeRuleEditorWords,
  homeWeekdays,
} from '@whombat/client/home-box';
import {
  type HomeAppApi,
  type HomeWorkshopAnswer,
  type HomeWorkshopContext,
  type HomeWorkshopHoldDraft,
  homeWorkshopHoldSeconds,
  homeWorkshopReading,
} from '@whombat/client/home-box-app';
import {
  type HomeTemplateSource,
  useHomeTemplateMaker,
  useHomeTemplateUse,
} from '@whombat/client/home-box-app/react';
import { ArrowRight, LayoutTemplate, Undo2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/localeWords';
import c from './HomeControls.module.css';
import { ButtonFields } from './HomeRuleEditorButtons';
import { useEditorChoices, ValuePicker } from './HomeRuleEditorFields';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshop.module.css';
import { DryRunBody, Spinning, WorkshopPanel } from './HomeWorkshopParts';
import { homeRulePath } from './homeParts';

type Maker = ReturnType<typeof useHomeTemplateMaker>;
type Use = ReturnType<typeof useHomeTemplateUse>;
type TemplateParam = Use['params'][number]['param'];

/* Making or changing a template ---------------------------------------------------------------------------------- */

export function TemplateMaker({
  app,
  source,
  context,
  onClose,
}: {
  app: HomeAppApi;
  source: HomeTemplateSource;
  context: HomeWorkshopContext;
  onClose: () => void;
}) {
  const choices = useEditorChoices();
  const m = useHomeTemplateMaker(app, source, { ...context, choices });
  const open = m.open;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the panel opens the flow once, when it mounts.
  useEffect(() => {
    void open();
  }, []);
  const w = m.words;
  const close = () => {
    m.close();
    onClose();
  };
  return (
    <WorkshopPanel
      icon={LayoutTemplate}
      title={m.title}
      sub={source.kind === 'rule' ? source.name : null}
      busy={m.busy}
      error={m.error}
      closeLabel={w.common.close}
      onClose={close}
      data="maker"
    >
      {m.phase === 'loading' || m.phase === 'closed' ? (
        <Spinning text={w.common.loading} />
      ) : m.phase === 'unavailable' ? (
        <div className={s.body}>
          <div className={s.acts}>
            <button type="button" className={styles.btn} onClick={() => void m.open()}>
              {w.common.retry}
            </button>
            <button type="button" className={cx(styles.btn, styles.ghost)} onClick={close}>
              {w.common.close}
            </button>
          </div>
        </div>
      ) : m.phase === 'edit' ? (
        <MakerForm m={m} locale={context.locale ?? null} onCancel={close} />
      ) : (
        <div className={s.body}>
          <p className={cx(s.quietLine, s.done)} role="status" data-home-workshop-maker-done={m.phase}>
            {m.phase === 'saved' ? w.make.saved : w.make.undone}
          </p>
          {m.phase === 'saved' && m.undoLine ? <p className={s.quietLine}>{m.undoLine}</p> : null}
          <div className={s.acts}>
            {m.phase === 'saved' ? (
              <button
                type="button"
                className={styles.btn}
                onClick={() => void m.undo()}
                disabled={m.busy}
                aria-busy={m.busy || undefined}
                data-home-workshop-maker-undo=""
              >
                {m.busy ? <i className={c.spin} aria-hidden="true" /> : <Icon icon={Undo2} size={16} />}
                {w.common.undo}
              </button>
            ) : null}
            <button type="button" className={cx(styles.btn, styles.ghost)} onClick={close} disabled={m.busy}>
              {w.common.close}
            </button>
          </div>
        </div>
      )}
    </WorkshopPanel>
  );
}

function MakerForm({ m, locale, onCancel }: { m: Maker; locale: string | null; onCancel: () => void }) {
  const id = useId();
  const w = m.words;
  return (
    <div className={s.body}>
      <p className={s.intro}>{w.make.intro}</p>
      {m.note ? (
        <p className={s.intro} data-home-workshop-maker-note="">
          {m.note}
        </p>
      ) : null}
      <div className={s.fields}>
        <label className={s.field}>
          <span className={s.label}>{w.make.name}</span>
          <input
            className={s.input}
            value={m.name}
            maxLength={80}
            autoComplete="off"
            disabled={m.busy}
            onChange={(e) => m.setName(e.target.value)}
            data-home-workshop-maker-name=""
          />
        </label>
        <label className={s.field}>
          <span className={s.label}>{w.make.about}</span>
          <input
            className={s.input}
            value={m.about}
            maxLength={280}
            autoComplete="off"
            disabled={m.busy}
            onChange={(e) => m.setAbout(e.target.value)}
            data-home-workshop-maker-about=""
          />
        </label>
      </div>
      <section aria-labelledby={`${id}-parts`}>
        <h4 id={`${id}-parts`} className={s.sub}>
          {w.make.parts}
        </h4>
        {m.slots.length === 0 ? <p className={s.quietLine}>{w.make.none}</p> : null}
        <ul className={s.slots}>
          {m.slots.map((slot) => (
            <li key={slot.key} className={s.slot} data-home-workshop-slot={slot.key} data-bound={slot.value}>
              <div className={s.slotText}>
                <b>
                  {slot.part} · {slot.field}
                </b>
                <small>{slot.element}</small>
                {slot.current ? <small className={s.mono}>{slot.current}</small> : null}
              </div>
              <select
                className={s.select}
                aria-label={`${slot.part} · ${slot.field}`}
                value={slot.value}
                disabled={m.busy}
                onChange={(e) => m.bind(slot.key, e.target.value)}
              >
                {slot.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
      </section>
      {m.drafts.length ? (
        <section aria-labelledby={`${id}-choices`}>
          <h4 id={`${id}-choices`} className={s.sub}>
            {w.make.choicesTitle}
          </h4>
          <div className={s.drafts}>
            {m.drafts.map((d) => (
              <DraftCard key={d.id} m={m} d={d} locale={locale} />
            ))}
          </div>
        </section>
      ) : null}
      {m.holdOffered ? <HoldMaker m={m} /> : null}
      {m.problems.length ? (
        <ul className={s.problems} data-home-workshop-maker-problems="">
          {m.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={() => void m.save()}
          disabled={!m.canSave}
          aria-busy={m.busy || undefined}
          data-home-workshop-maker-save=""
        >
          {m.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.make.save}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onCancel} disabled={m.busy}>
          {w.common.cancel}
        </button>
      </div>
    </div>
  );
}

function DraftCard({ m, d, locale }: { m: Maker; d: Maker['drafts'][number]; locale: string | null }) {
  const id = useId();
  const w = m.words.make;
  const minutes = (v: number | null) => (v === null ? '' : String(v / 60));
  const number = (v: string) => (v.trim() === '' ? null : Number(v));
  return (
    <fieldset
      className={s.draft}
      aria-describedby={d.problem ? `${id}-problem` : undefined}
      data-home-workshop-draft={d.kind}
    >
      <legend className={s.legend}>
        <span>{d.name.trim() || d.kindText}</span>
        <small>{d.kindText}</small>
      </legend>
      <p className={s.hint}>{d.fills}</p>
      <div className={s.fields}>
        <label className={s.field}>
          <span className={s.label}>{w.choiceName}</span>
          <input
            className={s.input}
            value={d.name}
            maxLength={80}
            autoComplete="off"
            disabled={m.busy}
            aria-invalid={d.problem ? true : undefined}
            onChange={(e) => m.setDraft(d.id, { name: e.target.value })}
            data-home-workshop-draft-name=""
          />
        </label>
        {d.kind === 'number' ? (
          <>
            <NumberField
              label={w.lowest}
              value={d.min}
              onChange={(v) => m.setDraft(d.id, { min: v })}
              m={m}
            />
            <NumberField
              label={w.highest}
              value={d.max}
              onChange={(v) => m.setDraft(d.id, { max: v })}
              m={m}
            />
            <NumberField
              label={w.step}
              value={d.step}
              onChange={(v) => m.setDraft(d.id, { step: v })}
              m={m}
            />
          </>
        ) : null}
        {d.kind === 'duration' ? (
          <>
            <label className={s.field}>
              <span className={s.label}>{w.shortest}</span>
              <input
                className={s.input}
                type="number"
                inputMode="numeric"
                min={1}
                value={minutes(d.min)}
                disabled={m.busy}
                onChange={(e) => {
                  const v = number(e.target.value);
                  m.setDraft(d.id, { min: v === null ? null : Math.round(v * 60) });
                }}
              />
            </label>
            <label className={s.field}>
              <span className={s.label}>{w.longest}</span>
              <input
                className={s.input}
                type="number"
                inputMode="numeric"
                min={1}
                value={minutes(d.max)}
                disabled={m.busy}
                onChange={(e) => {
                  const v = number(e.target.value);
                  m.setDraft(d.id, { max: v === null ? null : Math.round(v * 60) });
                }}
              />
            </label>
          </>
        ) : null}
      </div>
      {d.kind === 'choice' ? (
        <fieldset className={s.options}>
          <legend className={s.label}>{w.options}</legend>
          {d.allOptions.map((o) => (
            <label key={o} className={s.option}>
              <input
                type="checkbox"
                checked={d.options.includes(o)}
                disabled={m.busy}
                onChange={(e) =>
                  m.setDraft(d.id, {
                    options: e.target.checked ? [...d.options, o] : d.options.filter((x) => x !== o),
                  })
                }
              />
              {formatHomeStateWord(o, locale)}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className={s.check}>
        <input
          type="checkbox"
          checked={d.required}
          disabled={m.busy}
          onChange={(e) => m.setDraft(d.id, { required: e.target.checked })}
          data-home-workshop-draft-required=""
        />
        {w.required}
      </label>
      {d.problem ? (
        <p id={`${id}-problem`} className={s.problem} role="alert">
          {d.problem}
        </p>
      ) : null}
    </fieldset>
  );
}

/**
 * The template's manual override (2.32): offered with a tick box; its name, its usual, shortest and longest length in
 * one unit, and whether it leaves alone only the device someone changed or everything the automation sets. A template
 * that has one shows it as it is, and Save waits until it fits.
 */
function HoldMaker({ m }: { m: Maker }) {
  const id = useId();
  const w = m.words.hold;
  const hold = m.hold;
  const set = (patch: Partial<HomeWorkshopHoldDraft>) => hold && m.setHold({ ...hold, ...patch });
  // Lengths are in minutes, or in seconds where the template's own aren't whole minutes.
  const unit = hold ? w[hold.unit] : '';
  return (
    <section aria-labelledby={`${id}-hold`} data-home-workshop-hold="">
      <h4 id={`${id}-hold`} className={s.sub}>
        {w.namePlaceholder}
      </h4>
      <label className={s.check}>
        <input
          type="checkbox"
          checked={!!hold}
          disabled={m.busy}
          aria-describedby={`${id}-hold-note`}
          onChange={(e) => m.offerHold(e.target.checked)}
          data-home-workshop-hold-offer=""
        />
        {w.offer}
      </label>
      <p id={`${id}-hold-note`} className={s.hint}>
        {w.offerNote}
      </p>
      {hold ? (
        <fieldset
          className={s.draft}
          aria-describedby={m.holdProblem ? `${id}-hold-problem` : undefined}
          data-home-workshop-hold-draft=""
        >
          <legend className={s.legend}>
            <span>{hold.name.trim() || w.namePlaceholder}</span>
          </legend>
          <div className={s.fields}>
            <label className={s.field}>
              <span className={s.label}>{w.name}</span>
              <input
                className={s.input}
                value={hold.name}
                maxLength={80}
                autoComplete="off"
                disabled={m.busy}
                aria-invalid={hold.name.trim() ? undefined : true}
                onChange={(e) => set({ name: e.target.value })}
                data-home-workshop-hold-name=""
              />
            </label>
            <HoldNumber
              label={`${w.usual} (${unit})`}
              value={hold.seconds}
              onChange={(seconds) => set({ seconds })}
              m={m}
              data="usual"
            />
            <HoldNumber
              label={`${w.shortest} (${unit})`}
              value={hold.min}
              onChange={(min) => set({ min })}
              m={m}
              data="min"
            />
            <HoldNumber
              label={`${w.longest} (${unit})`}
              value={hold.max}
              onChange={(max) => set({ max })}
              m={m}
              data="max"
            />
            <label className={s.field}>
              <span className={s.label}>{w.scope}</span>
              <select
                className={s.select}
                value={hold.scope}
                disabled={m.busy}
                onChange={(e) => set({ scope: e.target.value as HomeWorkshopHoldDraft['scope'] })}
                data-home-workshop-hold-scope=""
              >
                <option value="device">{w.scopes.device}</option>
                <option value="rule">{w.scopes.rule}</option>
              </select>
            </label>
          </div>
          {m.holdProblem ? (
            <p id={`${id}-hold-problem`} className={s.problem} role="alert">
              {m.holdProblem}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </section>
  );
}

function HoldNumber({
  label,
  value,
  onChange,
  m,
  data,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  m: Maker;
  data: string;
}) {
  return (
    <label className={s.field}>
      <span className={s.label}>{label}</span>
      <input
        className={s.input}
        type="number"
        inputMode="decimal"
        min={0}
        value={value ?? ''}
        disabled={m.busy}
        aria-invalid={value === null || undefined}
        onChange={(e) => onChange(e.target.value.trim() === '' ? null : Number(e.target.value))}
        data-home-workshop-hold-length={data}
      />
    </label>
  );
}

function NumberField({
  label,
  value,
  onChange,
  m,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  m: Maker;
}) {
  return (
    <label className={s.field}>
      <span className={s.label}>{label}</span>
      <input
        className={s.input}
        type="number"
        inputMode="decimal"
        value={value ?? ''}
        disabled={m.busy}
        onChange={(e) => onChange(e.target.value.trim() === '' ? null : Number(e.target.value))}
      />
    </label>
  );
}

/* Using a template ----------------------------------------------------------------------------------------------- */

export function TemplateUse({
  app,
  template,
  context,
  base,
  onClose,
}: {
  app: HomeAppApi;
  template: string;
  context: HomeWorkshopContext;
  /** Where the Home box's pages start, to open the new automation. */
  base: string;
  onClose: () => void;
}) {
  const choices = useEditorChoices();
  const u = useHomeTemplateUse(app, template, { ...context, choices });
  const open = u.open;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the panel opens the flow once, when it mounts.
  useEffect(() => {
    void open();
  }, []);
  const w = u.words;
  const close = () => {
    u.close();
    onClose();
  };
  return (
    <WorkshopPanel
      icon={LayoutTemplate}
      title={u.title || w.common.loading}
      sub={u.about || null}
      busy={u.busy}
      error={u.error}
      closeLabel={w.common.close}
      onClose={close}
      data="use"
    >
      {u.phase === 'loading' || u.phase === 'closed' ? (
        <Spinning text={w.common.loading} />
      ) : u.phase === 'unavailable' ? (
        <div className={s.body}>
          <div className={s.acts}>
            <button type="button" className={styles.btn} onClick={() => void u.open()}>
              {w.common.retry}
            </button>
            <button type="button" className={cx(styles.btn, styles.ghost)} onClick={close}>
              {w.common.close}
            </button>
          </div>
        </div>
      ) : u.phase === 'fill' ? (
        <UseForm u={u} choices={choices} locale={context.locale ?? null} onCancel={close} />
      ) : u.phase === 'review' ? (
        <UseReview u={u} onCancel={close} />
      ) : (
        <div className={s.body}>
          <p className={cx(s.quietLine, s.done)} role="status" data-home-workshop-use-done={u.phase}>
            {u.phase === 'saved' ? w.use.saved : w.use.undone}
          </p>
          {u.phase === 'saved' ? <p className={s.quietLine}>{w.use.off}</p> : null}
          {u.phase === 'saved' && u.undoLine ? <p className={s.quietLine}>{u.undoLine}</p> : null}
          <div className={s.acts}>
            {u.phase === 'saved' && u.created ? (
              <Link
                to={homeRulePath(base, u.created) as never}
                className={cx(styles.btn, x.pri, s.go)}
                data-home-workshop-use-go=""
              >
                {w.use.openRule}
                <Icon icon={ArrowRight} size={16} />
              </Link>
            ) : null}
            {u.phase === 'saved' ? (
              <button
                type="button"
                className={styles.btn}
                onClick={() => void u.undo()}
                disabled={u.busy}
                aria-busy={u.busy || undefined}
                data-home-workshop-use-undo=""
              >
                {u.busy ? <i className={c.spin} aria-hidden="true" /> : <Icon icon={Undo2} size={16} />}
                {w.common.undo}
              </button>
            ) : null}
            <button type="button" className={cx(styles.btn, styles.ghost)} onClick={close} disabled={u.busy}>
              {w.common.close}
            </button>
          </div>
        </div>
      )}
    </WorkshopPanel>
  );
}

function UseForm({
  u,
  choices,
  locale,
  onCancel,
}: {
  u: Use;
  choices: HomeEditorChoices | null;
  locale: string | null;
  onCancel: () => void;
}) {
  const w = u.words;
  return (
    <div className={s.body}>
      <label className={s.field}>
        <span className={s.label}>{w.use.name}</span>
        <input
          className={s.input}
          value={u.name}
          maxLength={80}
          autoComplete="off"
          disabled={u.busy}
          onChange={(e) => u.setName(e.target.value)}
          data-home-workshop-use-name=""
        />
      </label>
      {u.params.map((p) => (
        <AnswerField key={p.param.param} u={u} p={p} choices={choices} locale={locale} />
      ))}
      {u.hold ? <HoldAnswer u={u} hold={u.hold} /> : null}
      {u.problems.length || u.missing ? (
        <ul className={s.problems} data-home-workshop-use-problems="">
          {u.missing ? <li>{u.missing}</li> : null}
          {u.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={() => void u.review()}
          disabled={!u.canReview}
          aria-busy={u.busy || undefined}
          data-home-workshop-use-review=""
        >
          {u.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.use.review}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onCancel} disabled={u.busy}>
          {w.common.cancel}
        </button>
      </div>
    </div>
  );
}

/** One choice of the template, answered with the input of its kind; an optional one may keep the template's own. */
function AnswerField({
  u,
  p,
  choices,
  locale,
}: {
  u: Use;
  p: Use['params'][number];
  choices: HomeEditorChoices | null;
  locale: string | null;
}) {
  const id = useId();
  const ew = useLocaleWords(homeRuleEditorWords);
  const w = u.words;
  const param = p.param;
  const answer = p.answer;
  const set = (a: HomeWorkshopAnswer) => u.setAnswer(param.param, a);
  const kept = !param.required && answer === null;
  return (
    <fieldset className={s.answer} aria-describedby={`${id}-hint`} data-home-workshop-answer={param.kind}>
      <legend className={s.legend}>
        <span>{param.name}</span>
        <small>
          {p.kindText}
          {param.required ? null : ` · ${w.common.optional}`}
        </small>
      </legend>
      <p id={`${id}-hint`} className={s.hint}>
        {p.bounds ?? ''}
      </p>
      {param.required ? null : (
        <label className={s.check}>
          <input
            type="checkbox"
            checked={kept}
            disabled={u.busy}
            onChange={(e) => u.setAnswer(param.param, e.target.checked ? null : p.blank)}
            data-home-workshop-answer-keep=""
          />
          {w.use.keep}
        </label>
      )}
      {kept ? null : (
        <AnswerInput
          param={param}
          answer={answer ?? p.blank}
          rooms={p.rooms}
          choices={choices}
          locale={locale}
          busy={u.busy}
          set={set}
          w={w}
          ew={ew}
        />
      )}
    </fieldset>
  );
}

/** The template's manual override (2.32): its length in its unit, within its bounds, and what it leaves alone. */
function HoldAnswer({ u, hold }: { u: Use; hold: NonNullable<Use['hold']> }) {
  const id = useId();
  const w = u.words.hold;
  // What is typed stays while it doesn't fit yet (“1.555”), and the review waits.
  const [typed, setTyped] = useState(hold.value === null ? '' : String(hold.value));
  return (
    <fieldset
      className={s.answer}
      aria-describedby={`${id}-hint ${id}-note${hold.problem ? ` ${id}-problem` : ''}`}
      data-home-workshop-use-hold=""
    >
      <legend className={s.legend}>
        <span>{hold.name}</span>
      </legend>
      <p id={`${id}-hint`} className={s.hint}>
        {hold.range}
      </p>
      <span className={s.optionRow}>
        <input
          className={cx(s.input, s.short)}
          type="number"
          inputMode="decimal"
          aria-label={`${w.length} (${hold.unitText})`}
          min={hold.min}
          max={hold.max}
          value={typed}
          disabled={u.busy}
          aria-invalid={hold.problem ? true : undefined}
          onChange={(e) => {
            setTyped(e.target.value);
            u.setHold(
              homeWorkshopHoldSeconds(
                e.target.value.trim() === '' ? null : Number(e.target.value),
                hold.unit,
              ),
            );
          }}
          data-home-workshop-use-hold-length=""
        />
        <span className={s.unit}>{hold.unitText}</span>
      </span>
      <p id={`${id}-note`} className={s.hint}>
        {hold.note}
      </p>
      {hold.problem ? (
        <p id={`${id}-problem`} className={s.problem} role="alert">
          {hold.problem}
        </p>
      ) : null}
    </fieldset>
  );
}

function AnswerInput({
  param,
  answer,
  rooms,
  choices,
  locale,
  busy,
  set,
  w,
  ew,
}: {
  param: TemplateParam;
  answer: HomeWorkshopAnswer | null;
  rooms: Use['params'][number]['rooms'];
  choices: HomeEditorChoices | null;
  locale: string | null;
  busy: boolean;
  set: (a: HomeWorkshopAnswer) => void;
  w: Use['words'];
  ew: ReturnType<typeof homeRuleEditorWords>;
}) {
  const label = param.name;
  const group = useId();
  if (!answer) return null;
  switch (answer.kind) {
    case 'target':
    case 'source':
      // The picker grows along a row, as in the editor's own rows.
      return choices ? (
        <div className={s.optionRow}>
          <ValuePicker
            value={answer.value}
            rooms={rooms}
            choices={choices}
            placeholder={w.common.pick}
            label={label}
            w={ew}
            onChange={(v) => set({ kind: answer.kind, value: v.id })}
          />
        </div>
      ) : (
        <Spinning text={w.common.loading} />
      );
    case 'button':
      return choices ? (
        <div className={s.optionRow}>
          <ButtonFields
            when={answer.when}
            choices={choices}
            w={ew}
            locale={locale}
            onChange={(when) => when.on === 'button' && set({ kind: 'button', when })}
          />
        </div>
      ) : (
        <Spinning text={w.common.loading} />
      );
    case 'number':
      return (
        <input
          className={cx(s.input, s.short)}
          type="number"
          inputMode="decimal"
          aria-label={label}
          min={param.kind === 'number' ? param.min : undefined}
          max={param.kind === 'number' ? param.max : undefined}
          step={param.kind === 'number' ? param.step : undefined}
          value={answer.value ?? ''}
          disabled={busy}
          onChange={(e) =>
            set({ kind: 'number', value: e.target.value === '' ? null : Number(e.target.value) })
          }
        />
      );
    case 'switch':
      return (
        <span className={s.optionRow}>
          {[true, false].map((on) => (
            <label key={String(on)} className={s.option}>
              <input
                type="radio"
                name={group}
                checked={answer.value === on}
                disabled={busy}
                onChange={() => set({ kind: 'switch', value: on })}
              />
              {homeWorkshopReading({ kind: 'on', on }, locale)}
            </label>
          ))}
        </span>
      );
    case 'choice':
      return (
        <select
          className={s.select}
          aria-label={label}
          value={answer.value ?? ''}
          disabled={busy}
          onChange={(e) => set({ kind: 'choice', value: e.target.value || null })}
        >
          <option value="" disabled>
            {w.common.pick}
          </option>
          {(param.kind === 'choice' ? param.options : []).map((o) => (
            <option key={o} value={o}>
              {formatHomeStateWord(o, locale)}
            </option>
          ))}
        </select>
      );
    case 'duration': {
      const inMinutes = param.kind === 'duration' && param.min % 60 === 0 && param.max % 60 === 0;
      const per = inMinutes ? 60 : 1;
      return (
        <span className={s.optionRow}>
          <input
            className={cx(s.input, s.short)}
            type="number"
            inputMode="numeric"
            aria-label={label}
            min={param.kind === 'duration' ? param.min / per : undefined}
            max={param.kind === 'duration' ? param.max / per : undefined}
            value={answer.seconds === null ? '' : answer.seconds / per}
            disabled={busy}
            onChange={(e) =>
              set({
                kind: 'duration',
                seconds: e.target.value === '' ? null : Math.round(Number(e.target.value) * per),
              })
            }
          />
          <span className={s.unit}>{inMinutes ? w.use.minutes : w.use.seconds}</span>
        </span>
      );
    }
    case 'time':
      return (
        <input
          className={cx(s.input, s.short)}
          type="time"
          aria-label={label}
          value={answer.at}
          disabled={busy}
          onChange={(e) => set({ kind: 'time', at: e.target.value })}
        />
      );
    case 'days':
      return (
        <span className={s.optionRow}>
          {homeWeekdays(locale).map((day) => (
            <label key={day.day} className={s.option} title={day.long}>
              <input
                type="checkbox"
                aria-label={day.long}
                checked={answer.days.includes(day.day)}
                disabled={busy}
                onChange={(e) =>
                  set({
                    kind: 'days',
                    days: e.target.checked
                      ? homeWeekdays(locale)
                          .map((x) => x.day)
                          .filter((x) => x === day.day || answer.days.includes(x))
                      : answer.days.filter((x) => x !== day.day),
                  })
                }
              />
              <span aria-hidden="true">{day.short}</span>
            </label>
          ))}
        </span>
      );
    case 'offset':
      return (
        <span className={s.optionRow}>
          <input
            className={cx(s.input, s.short)}
            type="number"
            inputMode="numeric"
            aria-label={label}
            min={-240}
            max={240}
            value={answer.minutes ?? ''}
            disabled={busy}
            onChange={(e) =>
              set({ kind: 'offset', minutes: e.target.value === '' ? null : Number(e.target.value) })
            }
          />
          <span className={s.unit}>{w.use.minutes}</span>
        </span>
      );
    case 'scene':
      return (
        <select
          className={s.select}
          aria-label={label}
          value={answer.scene ?? ''}
          disabled={busy}
          onChange={(e) => set({ kind: 'scene', scene: e.target.value || null })}
        >
          <option value="" disabled>
            {w.common.pick}
          </option>
          {(choices?.scenes ?? []).map((sc) => (
            <option key={sc.scene} value={sc.scene}>
              {sc.name}
            </option>
          ))}
        </select>
      );
    case 'mode':
      return (
        <select
          className={s.select}
          aria-label={label}
          value={answer.mode ?? ''}
          disabled={busy}
          onChange={(e) =>
            set({
              kind: 'mode',
              mode: (e.target.value || null) as Extract<HomeWorkshopAnswer, { kind: 'mode' }>['mode'],
            })
          }
        >
          <option value="" disabled>
            {w.common.pick}
          </option>
          {HOME_PLACE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {ew.mode[mode]}
            </option>
          ))}
        </select>
      );
    case 'recipients':
      return (
        <div className={s.recipients}>
          <span className={s.optionRow}>
            {[true, false].map((everyone) => (
              <label key={String(everyone)} className={s.option}>
                <input
                  type="radio"
                  name={group}
                  checked={answer.everyone === everyone}
                  disabled={busy}
                  onChange={() => set({ ...answer, everyone })}
                />
                {everyone ? w.use.everyone : w.use.chosen}
              </label>
            ))}
          </span>
          {answer.everyone ? null : (
            <fieldset className={cx(s.group, s.optionRow)}>
              <legend className={x.srOnly}>{w.use.chosen}</legend>
              {(choices?.people ?? []).map((person) => (
                <label key={person.person} className={s.option}>
                  <input
                    type="checkbox"
                    checked={answer.people.includes(person.person)}
                    disabled={busy}
                    onChange={(e) =>
                      set({
                        ...answer,
                        people: e.target.checked
                          ? [...answer.people, person.person]
                          : answer.people.filter((x) => x !== person.person),
                      })
                    }
                  />
                  {person.name}
                </label>
              ))}
            </fieldset>
          )}
        </div>
      );
    case 'message':
      return (
        <input
          className={s.input}
          aria-label={label}
          maxLength={param.kind === 'message' ? param.max : undefined}
          value={answer.text}
          disabled={busy}
          onChange={(e) => set({ kind: 'message', text: e.target.value })}
        />
      );
  }
}

/** The automation as the Home box made it, its dry run, and Save while the review holds. */
function UseReview({ u, onCancel }: { u: Use; onCancel: () => void }) {
  const id = useId();
  const w = u.words;
  const r = u.reviewed;
  const low = u.seconds <= 30;
  return (
    <div className={s.body}>
      {r?.says ? (
        <section aria-labelledby={`${id}-says`}>
          <h4 id={`${id}-says`} className={s.sub}>
            {w.use.says}
          </h4>
          <p className={s.says} data-home-workshop-use-says="">
            {r.says}
          </p>
          {r.rooms ? <p className={s.quietLine}>{r.rooms}</p> : null}
          {r.hold ? (
            <p className={s.quietLine} data-home-workshop-use-hold-reviewed="">
              {r.hold}
            </p>
          ) : null}
        </section>
      ) : null}
      {r?.dryRun ? <DryRunBody view={r.dryRun} words={w} /> : null}
      <p className={s.timing}>
        <span>{w.use.off}</span>
        <span role="timer" className={cx(s.timer, low && s.timerLow)} data-home-workshop-use-timer="">
          {`${w.common.expires} ${u.clock}`}
        </span>
      </p>
      <div className={s.acts}>
        <button
          type="button"
          className={cx(styles.btn, x.pri)}
          onClick={() => void u.save()}
          disabled={!u.canSave}
          aria-busy={u.busy || undefined}
          data-home-workshop-use-save=""
        >
          {u.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.use.save}
        </button>
        <button type="button" className={styles.btn} onClick={u.back} disabled={u.busy}>
          {w.use.back}
        </button>
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onCancel} disabled={u.busy}>
          {w.common.cancel}
        </button>
      </div>
    </div>
  );
}
