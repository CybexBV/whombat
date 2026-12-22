/**
 * Helpers and events from outside on the web's Automations tab (Home API 2.21, `rules.workshop`): every helper with
 * what it reads now and what it is, a switch, number, choice, line of text or timer to set by hand, Edit and Remove;
 * then the webhooks, MQTT messages and calendars the Home box's operator set up, with the automations that hear each
 * and the fields they read, which only the owner changes. Each save can be undone for a while from the line at the
 * top. Shown to owners and admins on the home network or the box's own Link; `useHomeWorkshopHelpers` makes the calls.
 *
 * On a Home box at 2.29 (`rules.helpers`) a helper may also be a counter, counted up, down, reset or set by hand, or a
 * number without a unit, and a third card says what the last Bring in did with each helper it found: those that need a
 * person first, why one wasn't made or can't be used, what keeps its automations on Home Assistant, and Change to open
 * the helper's form. While the session is away the cards stay as Home said last and nothing can be sent.
 */
import {
  fillWords,
  type HelperSetTo,
  type HomeAppApi,
  type HomeConnectionState,
  type HomeRole,
  helperCounterTo,
  helperCountTo,
  helperNumberTo,
  helperTextTo,
  helperValueChoicesOf,
  homeWorkshopHelpersShown,
  type RulesHelperSetTo,
} from '@whombat/client/home-box-app';
import { useHomeWorkshopHelpers } from '@whombat/client/home-box-app/react';
import {
  CalendarClock,
  CalendarDays,
  Camera,
  Check,
  CloudOff,
  Hash,
  Import,
  ListChecks,
  type LucideIcon,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  RadioTower,
  RotateCcw,
  Sigma,
  SlidersHorizontal,
  Square,
  Tally5,
  Timer,
  ToggleRight,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  Webhook,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { HomeEventsSetup } from '../homeBoxApp/HomeEventsSetup';
import c from './HomeControls.module.css';
import e from './HomeRuleEditor.module.css';
import { useEditorChoices } from './HomeRuleEditorFields';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import s from './HomeWorkshopHelpers.module.css';
import { HelperForm } from './HomeWorkshopHelpersForm';
import { useHomeRulesHere } from './homeRulesContext';

type OpenSession = Extract<HomeConnectionState, { phase: 'open' }>;
type View = ReturnType<typeof useHomeWorkshopHelpers>;
type HelperView = View['helpers']['rows'][number];
type SourceView = View['sources']['rows'][number];
type Imported = NonNullable<View['imported']>;
type ImportedView = Imported['rows'][number];

const KIND_ICONS: Record<HelperView['kind'], LucideIcon> = {
  toggle: ToggleRight,
  number: Hash,
  choice: ListChecks,
  text: Type,
  timer: Timer,
  schedule: CalendarClock,
  derived: Sigma,
  counter: Tally5,
};
const SOURCE_ICONS: Record<SourceView['row']['kind'], LucideIcon> = {
  camera: Camera,
  webhook: Webhook,
  mqtt: RadioTower,
  calendar: CalendarDays,
};

/**
 * Helpers and events from outside for the Home box the Automations tab is about; nothing for a member, through a
 * Whombat, or on a Home box below 2.21. Mount it on the tab inside `HomeRulesProvider`.
 */
export function HomeWorkshopHelpers() {
  const here = useHomeBoxHere();
  const r = useHomeRulesHere();
  const { language } = useWebI18n();
  const choices = useEditorChoices();
  const values = useMemo(() => helperValueChoicesOf(choices), [choices]);
  // Remembered while the session is away, so a half-filled form doesn't go with a short reconnect.
  const last = useRef<(Pick<OpenSession, 'api' | 'route'> & { box: string }) | null>(null);
  if (last.current?.box !== here?.box) last.current = null;
  if (here?.state.phase === 'open')
    last.current = { box: here.box, api: here.state.api, route: here.state.route };
  if (
    !here ||
    !r ||
    !homeWorkshopHelpersShown({ role: r.role, api: last.current?.api, route: last.current?.route })
  )
    return null;
  return (
    <HomeWorkshopHelpersPanel
      key={here.box}
      app={r.app}
      locale={language}
      role={r.role}
      values={values}
      minor={last.current?.api.major === 2 ? last.current.api.minor : null}
      offline={here.state.phase !== 'open'}
      setup={<HomeEventsSetup here={here} />}
      {...(r.o.timeZone ? { timeZone: r.o.timeZone } : {})}
    />
  );
}

/** The cards for one Home box's session; mount it keyed by the Home box. */
export function HomeWorkshopHelpersPanel({
  app,
  locale,
  role,
  values,
  timeZone,
  minor = null,
  offline = false,
  setup = null,
}: {
  app: HomeAppApi;
  /** The page's language tag, as it is (`en`, `nl`). */
  locale: string;
  role: HomeRole | null;
  values?: Parameters<typeof useHomeWorkshopHelpers>[1]['values'];
  /** The Home box's time zone, as the runs on the tab use it. */
  timeZone?: string;
  /** The minor of Home API 2 the session agreed: from 2.29 counters, numbers without a unit and Bring in's outcomes. */
  minor?: number | null;
  /** The session is away now: nothing can be sent. */
  offline?: boolean;
  /** What the owner sets up to start a routine (2.60), above who may hear it. */
  setup?: ReactNode;
}) {
  const h = useHomeWorkshopHelpers(app, {
    locale,
    role,
    minor,
    offline,
    ...(values ? { values } : {}),
    ...(timeZone ? { timeZone } : {}),
  });
  return (
    <div
      className={s.workshop}
      data-home-workshop-helpers=""
      data-home-rules-helpers={h.spoken ? '' : undefined}
    >
      {h.offline ? (
        <p className={cx(x.note, s.offline)} role="status" data-home-helpers-offline="">
          <Icon icon={CloudOff} size={15} />
          <span>{h.offline}</span>
        </p>
      ) : null}
      <Outcome h={h} />
      <Helpers h={h} />
      {h.imported ? <ImportedHelpers h={h} imported={h.imported} /> : null}
      {setup}
      <Sources h={h} />
    </div>
  );
}

/** The last save's outcome and its Undo, in a polite live region that stays put above the cards. */
/** The button that opened a form or a question gets the keyboard back when it closes, instead of the page's top. */
function useFocusBack<T extends HTMLElement>(open: boolean) {
  const back = useRef<T>(null);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) back.current?.focus();
    was.current = open;
  }, [open]);
  return back;
}

function Outcome({ h }: { h: View }) {
  const w = h.words;
  const { notice, undo } = h;
  return (
    <div className={s.outcome} role="status" aria-live="polite" data-home-workshop-outcome="">
      {notice || undo ? (
        <div className={cx(s.bar, notice?.tone === 'problem' && s.barProblem)}>
          <Icon icon={notice?.tone === 'problem' ? TriangleAlert : Check} size={16} />
          <span className={s.barText}>
            {notice ? <span data-home-workshop-notice={notice.tone}>{notice.text}</span> : null}
            {undo ? <small>{undo.until}</small> : null}
          </span>
          {undo ? (
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              onClick={() => void undo.run()}
              disabled={!!h.busy || !!h.offline}
              aria-busy={undo.busy || undefined}
              data-home-workshop-undo=""
            >
              {undo.busy ? <i className={c.spin} aria-hidden="true" /> : <Icon icon={Undo2} size={15} />}
              {w.undo.button}
            </button>
          ) : null}
          <button
            type="button"
            className={s.close}
            aria-label={w.undo.dismiss}
            onClick={() => {
              h.dismissNotice();
              undo?.dismiss();
            }}
            disabled={undo?.busy}
          >
            <Icon icon={X} size={16} />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Helpers({ h }: { h: View }) {
  const id = useId();
  const w = h.words;
  const list = h.helpers;
  const editing = h.editor;
  const newBack = useFocusBack<HTMLButtonElement>(!!editing?.isNew);
  return (
    <section className={styles.card} aria-labelledby={`${id}-title`} data-home-helpers="">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={SlidersHorizontal} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.title}</h3>
          <small>{w.intro}</small>
        </div>
        <div className={styles.chEnd}>
          <button
            ref={newBack}
            type="button"
            className={cx(styles.btn, styles.small, x.pri)}
            onClick={() => h.startNew()}
            disabled={!!h.busy || !!h.offline || list.full || !!editing?.isNew}
            data-home-helper-new=""
          >
            <Icon icon={Plus} size={15} />
            {w.add}
          </button>
        </div>
      </div>
      {list.full ? <p className={cx(s.quiet, s.pad)}>{list.fullText}</p> : null}
      {editing?.isNew ? (
        <div className={s.formWrap}>
          <HelperForm h={h} editor={editing} />
        </div>
      ) : null}
      {list.loading ? (
        <p className={cx(s.quiet, s.pad)} role="status">
          <i className={c.spin} aria-hidden="true" />
          {w.loading}
        </p>
      ) : list.error ? (
        <p className={cx(x.note, s.padNote)} role="alert">
          <Icon icon={TriangleAlert} size={15} />
          <span>{list.error}</span>
          <button type="button" className={cx(styles.btn, styles.small, styles.ghost)} onClick={list.retry}>
            {w.retry}
          </button>
        </p>
      ) : list.rows.length === 0 && !editing?.isNew ? (
        <p className={cx(s.quiet, s.pad)} data-home-helpers-empty="">
          {w.empty}
        </p>
      ) : (
        <ul className={s.rows}>
          {list.rows.map((row) => (
            <HelperItem key={row.helper} h={h} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

function HelperItem({ h, row }: { h: View; row: HelperView }) {
  const w = h.words;
  const editing = h.editor && !h.editor.isNew && h.editor.draft.helper === row.helper ? h.editor : null;
  const removing = h.removing?.helper === row.helper ? h.removing : null;
  const editBack = useFocusBack<HTMLButtonElement>(!!editing);
  const removeBack = useFocusBack<HTMLButtonElement>(!!removing);
  return (
    <li className={s.row} data-home-helper={row.helper} data-kind={row.kind}>
      <div className={s.rowMain}>
        <span className={cx(styles.ic, s.rowIc)} aria-hidden="true">
          <Icon icon={KIND_ICONS[row.kind]} size={17} />
        </span>
        <div className={styles.tx}>
          <span className={s.nameLine}>
            <b>{row.name}</b>
            {row.fromBringIn ? (
              <span className={s.tag} data-home-helper-from-bring-in="">
                {w.fromBringIn}
              </span>
            ) : null}
          </span>
          <small>
            {row.kindName} · {row.about}
          </small>
          <small className={s.used}>{row.used}</small>
        </div>
        <div className={s.now}>
          <span className={s.reading} data-home-helper-reading="">
            {row.reading}
          </span>
        </div>
      </div>
      {row.problem ? (
        <p className={cx(x.note, s.rowNote)} data-home-helper-problem-now="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{row.problem}</span>
        </p>
      ) : null}
      <div className={s.rowActs}>
        <Hand h={h} row={row} />
        <span className={s.rowEdit}>
          <button
            ref={editBack}
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
            onClick={() => h.startEdit(row.helper)}
            disabled={!!h.busy || !!h.offline || !!editing}
            aria-label={`${w.act.edit} ${row.name}`}
            data-home-helper-edit={row.helper}
          >
            <Icon icon={Pencil} size={15} />
            {w.act.edit}
          </button>
          <button
            ref={removeBack}
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
            onClick={() => h.askRemove(row.helper)}
            disabled={!!h.busy || !!h.offline || !!removing}
            aria-label={`${w.act.remove} ${row.name}`}
            data-home-helper-remove={row.helper}
          >
            <Icon icon={Trash2} size={15} />
            {w.act.remove}
          </button>
        </span>
      </div>
      {removing ? (
        <div className={s.confirm} role="alertdialog" aria-label={removing.text} data-home-helper-confirm="">
          <p>{removing.text}</p>
          <div className={s.acts}>
            {removing.used ? null : (
              <button
                type="button"
                className={cx(styles.btn, styles.small, s.danger)}
                onClick={() => void h.confirmRemove()}
                disabled={removing.busy || !!h.offline}
                aria-busy={removing.busy || undefined}
                data-home-helper-remove-yes=""
              >
                {removing.busy ? <i className={c.spin} aria-hidden="true" /> : null}
                {w.remove.yes}
              </button>
            )}
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              onClick={h.keep}
              disabled={removing.busy}
              // A question asked must have its answer in reach first.
              // biome-ignore lint/a11y/noAutofocus: the person just asked to remove it; the answer is the next step.
              autoFocus
            >
              {w.remove.no}
            </button>
          </div>
        </div>
      ) : null}
      {editing ? (
        <div className={s.formWrap}>
          <HelperForm h={h} editor={editing} />
        </div>
      ) : null}
    </li>
  );
}

/** What a person sets by hand: a switch, a number, a choice, a line of text, a timer's or a counter's buttons. */
function Hand({ h, row }: { h: View; row: HelperView }) {
  const w = h.words;
  const id = useId();
  const [typed, setTyped] = useState('');
  const [minutes, setMinutes] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const spec = row.row.spec;
  const busy = row.busy || (!!h.busy && !row.busy) || !!h.offline;
  const send = (to: HelperSetTo | RulesHelperSetTo) => void h.set(row.helper, to);
  const spinner = row.busy ? <i className={c.spin} aria-hidden="true" /> : null;
  switch (row.hand) {
    case 'toggle':
      return (
        <span className={s.hand}>
          <button
            type="button"
            role="switch"
            className={cx(c.toggle, row.busy && c.pend)}
            aria-checked={row.on === true}
            aria-label={row.name}
            aria-busy={row.busy || undefined}
            disabled={busy}
            onClick={() => send({ kind: 'toggle', on: row.on !== true })}
            data-home-helper-switch={row.helper}
          />
        </span>
      );
    case 'number': {
      if (spec.kind !== 'number') return null;
      const r = spec.range;
      const label = fillWords(w.setNumber.label, { name: row.name });
      return (
        <form
          className={s.hand}
          onSubmit={(ev) => {
            ev.preventDefault();
            const to = helperNumberTo(row.row, typed);
            if (!to) {
              setProblem(
                fillWords(w.setNumber.problem, {
                  min: String(r.min),
                  max: String(r.max),
                  step: String(r.step),
                }),
              );
              return;
            }
            setProblem(null);
            setTyped('');
            send(to);
          }}
        >
          <label className={s.srOnly} htmlFor={`${id}-n`}>
            {label}
          </label>
          <input
            id={`${id}-n`}
            className={cx(e.input, e.number, s.handInput)}
            type="text"
            inputMode="decimal"
            value={typed}
            placeholder={r.unit === null ? `${r.min}–${r.max}` : `${r.min}–${r.max} ${r.unit}`}
            disabled={busy}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-p` : undefined}
            onChange={(ev) => setTyped(ev.target.value)}
            data-home-helper-number={row.helper}
          />
          <button type="submit" className={cx(styles.btn, styles.small)} disabled={busy || !typed.trim()}>
            {spinner}
            {w.act.set}
          </button>
          {problem ? (
            <span id={`${id}-p`} className={e.problem} role="alert">
              {problem}
            </span>
          ) : null}
        </form>
      );
    }
    case 'choice': {
      if (spec.kind !== 'choice') return null;
      const now = row.row.reading?.kind === 'state' ? row.row.reading.state : '';
      return (
        <span className={s.hand}>
          <label className={s.srOnly} htmlFor={`${id}-c`}>
            {`${w.act.setChoice} ${row.name}`}
          </label>
          <select
            id={`${id}-c`}
            className={cx(e.select, s.handInput)}
            value={spec.options.includes(now) ? now : ''}
            disabled={busy}
            onChange={(ev) => {
              if (ev.target.value) send({ kind: 'choice', value: ev.target.value });
            }}
            data-home-helper-choice={row.helper}
          >
            {spec.options.includes(now) ? null : <option value="">{w.reading.unknown}</option>}
            {spec.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          {spinner}
        </span>
      );
    }
    case 'text': {
      if (spec.kind !== 'text') return null;
      return (
        <form
          className={s.hand}
          onSubmit={(ev) => {
            ev.preventDefault();
            const to = helperTextTo(typed);
            if (!to) return setProblem(w.setText.hint);
            setProblem(null);
            setTyped('');
            send(to);
          }}
        >
          <label className={s.srOnly} htmlFor={`${id}-t`}>
            {fillWords(w.setText.label, { name: row.name })}
          </label>
          <input
            id={`${id}-t`}
            className={cx(e.input, s.handText)}
            type="text"
            value={typed}
            maxLength={120}
            placeholder={w.act.typeText}
            disabled={busy}
            aria-invalid={problem ? true : undefined}
            onChange={(ev) => setTyped(ev.target.value)}
            data-home-helper-text={row.helper}
          />
          <button type="submit" className={cx(styles.btn, styles.small)} disabled={busy || !typed.trim()}>
            {spinner}
            {w.act.set}
          </button>
          {row.row.text ? (
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              disabled={busy}
              onClick={() => send({ kind: 'text', text: null })}
              data-home-helper-clear={row.helper}
            >
              {w.act.clear}
            </button>
          ) : null}
          {spec.presets.length ? (
            <fieldset className={s.presets}>
              <legend className={s.srOnly}>{w.setText.presets}</legend>
              {spec.presets.map((p) => (
                <button
                  key={p.word}
                  type="button"
                  className={cx(e.day, s.preset)}
                  aria-pressed={row.row.text === p.text}
                  disabled={busy}
                  onClick={() => send({ kind: 'text', text: p.text })}
                >
                  {p.text}
                </button>
              ))}
            </fieldset>
          ) : null}
          {problem ? (
            <span className={e.problem} role="alert">
              {problem}
            </span>
          ) : null}
        </form>
      );
    }
    case 'counter': {
      if (spec.kind !== 'counter') return null;
      const acts = row.counter;
      return (
        <form
          className={s.hand}
          onSubmit={(ev) => {
            ev.preventDefault();
            const to = helperCountTo(row.row, typed);
            if (!to) {
              setProblem(fillWords(w.setCount.problem, { min: String(spec.min), max: String(spec.max) }));
              return;
            }
            setProblem(null);
            setTyped('');
            send(to);
          }}
          data-home-helper-counter={row.helper}
        >
          <span className={s.stepper}>
            <button
              type="button"
              className={cx(styles.btn, styles.small, s.stepBtn)}
              disabled={busy || !acts.down}
              aria-label={`${w.act.down} ${row.name}`}
              onClick={() => send(helperCounterTo('decrement'))}
              data-home-helper-count="decrement"
            >
              <Icon icon={Minus} size={15} />
            </button>
            <button
              type="button"
              className={cx(styles.btn, styles.small, s.stepBtn)}
              disabled={busy || !acts.up}
              aria-label={`${w.act.up} ${row.name}`}
              onClick={() => send(helperCounterTo('increment'))}
              data-home-helper-count="increment"
            >
              <Icon icon={Plus} size={15} />
            </button>
          </span>
          <label className={s.srOnly} htmlFor={`${id}-k`}>
            {fillWords(w.setCount.label, { name: row.name })}
          </label>
          <input
            id={`${id}-k`}
            className={cx(e.input, e.number, s.handInput)}
            type="text"
            inputMode="numeric"
            value={typed}
            placeholder={`${spec.min}–${spec.max}`}
            disabled={busy}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-p` : undefined}
            onChange={(ev) => setTyped(ev.target.value)}
            data-home-helper-count-to={row.helper}
          />
          <button type="submit" className={cx(styles.btn, styles.small)} disabled={busy || !typed.trim()}>
            {spinner}
            {w.act.set}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            disabled={busy || !acts.reset}
            aria-label={`${w.act.reset} ${row.name}`}
            onClick={() => send(helperCounterTo('reset'))}
            data-home-helper-count="reset"
          >
            <Icon icon={RotateCcw} size={14} />
            {w.act.reset}
          </button>
          {problem ? (
            <span id={`${id}-p`} className={e.problem} role="alert">
              {problem}
            </span>
          ) : null}
        </form>
      );
    }
    case 'timer': {
      const icons = { start: Play, pause: Pause, resume: Play, cancel: Square } as const;
      const words = {
        start: w.act.start,
        pause: w.act.pause,
        resume: w.act.resume,
        cancel: w.act.stop,
      } as const;
      const start = row.timer.includes('start');
      return (
        <span className={s.hand}>
          {start ? (
            <>
              <label className={s.srOnly} htmlFor={`${id}-m`}>
                {w.timerFor}
              </label>
              <input
                id={`${id}-m`}
                className={cx(e.input, e.number, s.handInput)}
                type="text"
                inputMode="numeric"
                value={minutes}
                placeholder={w.timerFor}
                disabled={busy}
                onChange={(ev) => setMinutes(ev.target.value)}
                data-home-helper-minutes={row.helper}
              />
            </>
          ) : null}
          {row.timer.map((act) => (
            <button
              key={act}
              type="button"
              className={cx(styles.btn, styles.small)}
              disabled={busy}
              aria-label={`${words[act]} ${row.name}`}
              onClick={() => {
                const m = Number(minutes.replace(',', '.'));
                const seconds = Math.round(m * 60);
                const own = act === 'start' && minutes.trim() && seconds >= 1 && seconds <= 86_400;
                setMinutes('');
                send({ kind: 'timer', do: act, ...(own ? { seconds } : {}) });
              }}
              data-home-helper-timer={act}
            >
              {row.busy ? spinner : <Icon icon={icons[act]} size={14} />}
              {words[act]}
            </button>
          ))}
        </span>
      );
    }
    default:
      return null;
  }
}

/**
 * What the last Bring in did with each helper it found (2.29): the counts and how many need a person, then one row per
 * helper, those that need a person first. A row says what Bring in did, whether its automations can use it, why when
 * they can't, what keeps them on Home Assistant, the automations that use it and the drafts left behind; Change opens
 * the home's helper. Nothing here is a Home Assistant id or what a text helper holds: the Home box never sends them.
 */
function ImportedHelpers({ h, imported }: { h: View; imported: Imported }) {
  const id = useId();
  const w = h.words.imported;
  const summary = imported.summary;
  const unreadable = summary !== null && !summary.readable;
  return (
    <section className={styles.card} aria-labelledby={`${id}-title`} data-home-imported-helpers="">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Import} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.title}</h3>
          <small>{w.intro}</small>
        </div>
        {summary?.readable ? (
          <div className={styles.chEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.small, imported.attentionOnly ? x.pri : styles.ghost)}
              aria-pressed={imported.attentionOnly}
              onClick={() => imported.setAttentionOnly(!imported.attentionOnly)}
              disabled={!!h.offline}
              data-home-imported-attention-only=""
            >
              {w.onlyAttention}
            </button>
          </div>
        ) : null}
      </div>
      {summary?.readable ? (
        <div className={s.summary} data-home-imported-summary="">
          <span
            className={cx(styles.chip, summary.attention ? styles.chipWarn : styles.chipOk)}
            data-home-imported-attention={summary.attention}
          >
            <i
              className={cx(styles.st, summary.attention ? styles.stWarn : styles.stOk)}
              aria-hidden="true"
            />
            {summary.attentionText}
          </span>
          {summary.counts.map((c) => (
            <span key={c.outcome} className={s.tag} data-home-imported-count={c.outcome}>
              {c.text}
            </span>
          ))}
          {summary.at ? <small className={s.summaryAt}>{summary.at}</small> : null}
        </div>
      ) : null}
      {imported.loading ? (
        <p className={cx(s.quiet, s.pad)} role="status">
          <i className={c.spin} aria-hidden="true" />
          {w.loading}
        </p>
      ) : imported.error ? (
        <p className={cx(x.note, s.padNote)} role="alert">
          <Icon icon={TriangleAlert} size={15} />
          <span>{imported.error}</span>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={imported.retry}
          >
            {h.words.retry}
          </button>
        </p>
      ) : unreadable ? (
        <p className={cx(x.note, s.padNote)} data-home-imported-unreadable="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{w.unreadable}</span>
        </p>
      ) : imported.rows.length === 0 ? (
        <p className={cx(s.quiet, s.pad)} data-home-imported-empty="">
          {imported.attentionOnly ? w.noneNeedYou : w.empty}
        </p>
      ) : (
        <>
          <ul className={s.rows}>
            {imported.rows.map((row) => (
              <ImportedItem key={row.ref} h={h} imported={imported} row={row} />
            ))}
          </ul>
          {imported.more || imported.loadingMore ? (
            <div className={s.more}>
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={imported.loadMore}
                disabled={imported.loadingMore || !!h.offline}
                aria-busy={imported.loadingMore || undefined}
                data-home-imported-more=""
              >
                {imported.loadingMore ? <i className={c.spin} aria-hidden="true" /> : null}
                {w.more}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function ImportedItem({ h, imported, row }: { h: View; imported: Imported; row: ImportedView }) {
  const w = h.words.imported;
  const chip = row.tone === 'ok' ? styles.chipOk : row.tone === 'warn' ? styles.chipWarn : s.chipBad;
  const dot = row.tone === 'ok' ? styles.stOk : row.tone === 'warn' ? styles.stWarn : s.stBad;
  return (
    <li
      className={s.row}
      data-home-imported-helper={row.ref}
      data-outcome={row.outcome}
      data-attention={row.attention ? 'yes' : 'no'}
    >
      <div className={cx(s.rowMain, s.importedMain)}>
        <span className={cx(styles.ic, s.rowIc)} aria-hidden="true">
          <Icon icon={KIND_ICONS[row.kind]} size={17} />
        </span>
        <div className={cx(styles.tx, s.importedText)}>
          <b>{row.name}</b>
          <small>
            {h.words.kinds[row.kind]}
            {row.value ? (
              <>
                {' · '}
                <span className={styles.mono}>{row.value}</span>
              </>
            ) : null}
          </small>
          <small className={s.used}>{row.usableText}</small>
        </div>
        <span className={cx(styles.chip, chip, s.outcomeChip)} data-home-imported-outcome={row.outcome}>
          <i className={cx(styles.st, dot)} aria-hidden="true" />
          {row.outcomeText}
        </span>
      </div>
      {row.why || row.blocked || row.rules.length || row.behind || row.change ? (
        <div className={s.facts}>
          {row.why ? (
            <p className={s.why} data-home-imported-why="">
              {row.why}
            </p>
          ) : null}
          {row.blocked ? (
            <p className={cx(x.note, s.rowNote)} data-home-imported-blocked="">
              <Icon icon={TriangleAlert} size={15} />
              <span>{row.blocked}</span>
            </p>
          ) : null}
          {row.rules.length ? (
            <div>
              <span className={e.word}>{w.rules}</span>
              <ul className={s.names}>
                {row.rules.map((r) => (
                  <li key={r.rule}>{r.name}</li>
                ))}
                {row.rulesMore ? <li className={styles.muted}>{row.rulesMore}</li> : null}
              </ul>
            </div>
          ) : null}
          {row.behind ? (
            <p className={s.quiet} data-home-imported-behind="">
              {row.behind}
            </p>
          ) : null}
          {row.change ? (
            <div className={s.acts}>
              <button
                type="button"
                className={cx(styles.btn, styles.small)}
                onClick={() => imported.change(row.change as string)}
                disabled={!!h.busy || !!h.offline}
                aria-label={`${w.change} · ${row.name}`}
                data-home-imported-change={row.change}
              >
                <Icon icon={Pencil} size={15} />
                {w.change}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Sources({ h }: { h: View }) {
  const id = useId();
  const w = h.words.sources;
  const list = h.sources;
  return (
    <section className={styles.card} aria-labelledby={`${id}-title`} data-home-event-sources="">
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Webhook} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.title}</h3>
          <small>{w.intro}</small>
        </div>
      </div>
      {h.mayPermit ? null : (
        <p className={cx(s.quiet, s.pad)} data-home-sources-owner-only="">
          {w.ownerOnly}
        </p>
      )}
      {list.loading ? (
        <p className={cx(s.quiet, s.pad)} role="status">
          <i className={c.spin} aria-hidden="true" />
          {w.loading}
        </p>
      ) : list.error ? (
        <p className={cx(x.note, s.padNote)} role="alert">
          <Icon icon={TriangleAlert} size={15} />
          <span>{list.error}</span>
          <button type="button" className={cx(styles.btn, styles.small, styles.ghost)} onClick={list.retry}>
            {h.words.retry}
          </button>
        </p>
      ) : list.rows.length === 0 ? (
        <p className={cx(s.quiet, s.pad)} data-home-sources-empty="">
          {w.empty}
        </p>
      ) : (
        <ul className={s.rows}>
          {list.rows.map((row) => (
            <SourceItem key={row.source} h={h} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SourceItem({ h, row }: { h: View; row: SourceView }) {
  const w = h.words.sources;
  const editing = h.permissions?.source === row.source ? h.permissions : null;
  const editBack = useFocusBack<HTMLButtonElement>(!!editing);
  const tone =
    row.row.state === 'ready' ? styles.stOk : row.row.state === 'not_ready' ? styles.stWarn : styles.stOff;
  return (
    <li className={s.row} data-home-source={row.source}>
      <div className={s.rowMain}>
        <span className={cx(styles.ic, s.rowIc)} aria-hidden="true">
          <Icon icon={SOURCE_ICONS[row.row.kind]} size={17} />
        </span>
        <div className={styles.tx}>
          <b>{row.name}</b>
          <small>
            {row.kindName} · {row.last}
          </small>
        </div>
        <span className={s.state}>
          <i className={cx(styles.st, tone)} aria-hidden="true" />
          {row.stateName}
        </span>
      </div>
      {editing ? (
        <Permissions h={h} row={row} />
      ) : (
        <div className={s.facts}>
          <div>
            <span className={e.word}>{w.rules}</span>
            {row.rules.length ? (
              <ul className={s.names}>
                {row.rules.map((r) => (
                  <li key={r.rule}>{r.name}</li>
                ))}
              </ul>
            ) : (
              <p className={s.quiet}>{w.noRules}</p>
            )}
          </div>
          {row.row.kind === 'calendar' ? null : (
            <div>
              <span className={e.word}>{w.fields}</span>
              {row.fields.length ? (
                <ul className={s.names}>
                  {row.fields.map((f) => (
                    <li
                      key={f.field}
                      data-home-source-field={f.field}
                      data-exposed={f.exposed ? 'yes' : 'no'}
                    >
                      <span>{f.name}</span> <small className={styles.muted}>{f.about}</small>{' '}
                      <span className={cx(s.tag, f.exposed && s.tagOn)}>
                        {f.exposed ? w.readable : w.unread}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={s.quiet}>{w.noFields}</p>
              )}
            </div>
          )}
          {h.mayPermit ? (
            <div className={s.acts}>
              <button
                ref={editBack}
                type="button"
                className={cx(styles.btn, styles.small)}
                onClick={() => h.editPermissions(row.source)}
                disabled={!!h.busy || !!h.offline || !!h.permissions}
                aria-label={`${w.edit} · ${row.name}`}
                data-home-source-edit={row.source}
              >
                <Icon icon={Pencil} size={15} />
                {w.edit}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}

/** The owner's choice: which automations hear it and which declared fields they read. */
function Permissions({ h, row }: { h: View; row: SourceView }) {
  const id = useId();
  const w = h.words.sources;
  const p = h.permissions;
  const form = useRef<HTMLFormElement>(null);
  // The button that opened it is gone: the keyboard goes to the first choice.
  useEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
  }, []);
  if (!p) return null;
  return (
    <form
      ref={form}
      className={s.form}
      aria-labelledby={`${id}-title`}
      aria-busy={p.busy || undefined}
      onSubmit={(ev) => {
        ev.preventDefault();
        void h.savePermissions();
      }}
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !p.busy) {
          ev.stopPropagation();
          h.cancelPermissions();
        }
      }}
      data-home-source-permissions={row.source}
    >
      <h4 id={`${id}-title`} className={s.srOnly}>
        {`${w.edit} · ${row.name}`}
      </h4>
      <fieldset className={s.group}>
        <legend className={e.word}>{w.chooseRules}</legend>
        {p.rulesToChoose.length === 0 ? <p className={s.quiet}>{w.noAutomations}</p> : null}
        <div className={s.checks}>
          {p.rulesToChoose.map((r) => {
            const on = p.rules.includes(r.rule);
            return (
              <label key={r.rule} className={cx(e.check, s.check)}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={p.busy || (!on && p.atMost)}
                  onChange={() => h.toggleRule(r.rule)}
                  data-home-permission-rule={r.rule}
                />
                {r.name}
              </label>
            );
          })}
        </div>
        {p.atMost ? <span className={e.hint}>{p.atMostText}</span> : null}
      </fieldset>
      {row.fields.length ? (
        <fieldset className={s.group}>
          <legend className={e.word}>{w.chooseFields}</legend>
          <div className={s.checks}>
            {row.fields.map((f) => (
              <label key={f.field} className={cx(e.check, s.check)}>
                <input
                  type="checkbox"
                  checked={p.fields.includes(f.field)}
                  disabled={p.busy}
                  onChange={() => h.toggleField(f.field)}
                  data-home-permission-field={f.field}
                />
                <span>
                  {f.name} <small className={styles.muted}>{f.about}</small>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className={s.acts}>
        <button
          type="submit"
          className={cx(styles.btn, x.pri)}
          disabled={p.busy || !p.changed || !!h.offline}
          aria-busy={p.busy || undefined}
          data-home-permission-save=""
        >
          {p.busy ? <i className={c.spin} aria-hidden="true" /> : null}
          {w.save}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.ghost)}
          onClick={h.cancelPermissions}
          disabled={p.busy}
        >
          {w.cancel}
        </button>
      </div>
    </form>
  );
}
