/**
 * The owner's equipment review on Energy (Home API 2.37, `equipment.review`, `docs/contracts/home-equipment.md`): where
 * the Victron GX, the car charger and the ventilation stand, and for one whose writes wait for a pin, the review that
 * stores it. A new Home box, a restore, or a source switched off and on leaves such a device without writes until the
 * owner reviews it here.
 *
 * Only the owner sees it, on the home network, on a Home box from 2.37; for anyone else, by any other route or on an
 * older Home box it isn't there and nothing is asked. The owner chooses one of the built-in profiles the Home box
 * offers, types the model, serial and firmware exactly as the unit shows them (or says it shows none, where the profile
 * allows), and decides each write. Nothing is defaulted and no register, address or limit is ever entered. The preview
 * shows exactly what would be stored, the serial only as its last two characters and length, with every write's bounds
 * and whether Home reads it back on its own; the owner ticks each part before Confirm is offered. Nothing is sent again
 * by itself: after any answer, or none, the list is read again and shown as it is.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import { homeList } from '@whombat/client/home-box';
import {
  type EquipmentEntry,
  type EquipmentReviewDevice,
  fillWords,
  type HomeEquipmentCheckKey,
  type HomeEquipmentForm,
  type HomeEquipmentFormCheck,
  type HomeEquipmentReviewWords,
  homeEquipmentChoiceView,
  homeEquipmentChoose,
  homeEquipmentDeviceName,
  homeEquipmentEntryView,
  homeEquipmentErrorText,
  homeEquipmentFixFirstText,
  homeEquipmentForm,
  homeEquipmentFormCheck,
  homeEquipmentPreviewView,
  homeEquipmentRefusalText,
  homeEquipmentReviewWords,
  homeEquipmentSavedText,
  homeEquipmentToTickText,
  homeEquipmentWriteLabel,
} from '@whombat/client/home-box-app';
import {
  type HomeEquipmentStep,
  useHomeEquipmentReview,
  useHomeEquipmentSteps,
} from '@whombat/client/home-box-app/react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { type FormEvent, Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type HomeBoxHere, useHomeBoxHere } from '../homeBoxApp/context';
import e from './HomeEquipmentReview.module.css';
import styles from './HomeSection.module.css';

type Route = Extract<HomeBoxHere['state'], { phase: 'open' }>['route'];
type Missing = Extract<EquipmentEntry, { status: 'missing' }>;
type Steps = ReturnType<typeof useHomeEquipmentSteps>;

/** The review on Energy for the Home box open now; nothing on a Whombat's own Home. */
export function EquipmentReviewCard({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  if (!here) return null;
  return <EquipmentReview key={here.box} here={here} o={o} />;
}

/** What the last answer said, once: stored, refused and why, or what to do now. */
function saidOf(
  step: HomeEquipmentStep,
  w: HomeEquipmentReviewWords,
  o: HomeViewOptions,
): { tone: 'ok' | 'warn'; text: string } | null {
  switch (step.status) {
    case 'saved':
      return { tone: 'ok', text: homeEquipmentSavedText(step.entry, o) };
    case 'refused':
      return { tone: 'warn', text: homeEquipmentRefusalText(step.why, o) };
    case 'changed':
      return { tone: 'warn', text: step.why === 'offline' ? w.preview.offline : w.preview.changed };
    case 'expired':
      return { tone: 'warn', text: w.preview.expired };
    case 'unmatched':
      return { tone: 'warn', text: w.done.unmatched };
    case 'lost':
      return { tone: 'warn', text: step.at === 'confirm' ? w.done.lost : w.done.lostPreview };
    case 'failed':
      return { tone: 'warn', text: homeEquipmentErrorText(step.error, o) };
    default:
      return null;
  }
}

function Said({ said, status }: { said: { tone: 'ok' | 'warn'; text: string }; status: string }) {
  return (
    <p
      className={cx(e.notice, said.tone === 'ok' ? e.ok : e.warn)}
      role={said.tone === 'ok' ? 'status' : 'alert'}
      tabIndex={-1}
      data-home-equipment-said={status}
    >
      {said.text}
    </p>
  );
}

/** The review for one Home box: to its owner on the home network from 2.37, else nothing. */
export function EquipmentReview({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const w = useMemo(() => homeEquipmentReviewWords(o.locale), [o.locale]);
  const id = useId();
  const connected = here.state.phase === 'open';
  // The route of the last session that opened, kept through a short drop: the owner reads on and sends nothing.
  const last = useRef<Route | null>(null);
  if (here.state.phase === 'open') last.current = here.state.route;
  const review = useHomeEquipmentReview(here.app, {
    version: here.version,
    role: here.role,
    route: last.current,
    connected,
    live: here.connection,
  });
  const shown = review.access.view === 'shown';
  const steps = useHomeEquipmentSteps(here.app, {
    box: here.box,
    shown,
    connected,
    revision: review.revision,
    reading: review.reading,
  });
  const [open, setOpen] = useState<EquipmentReviewDevice | null>(null);
  const [form, setForm] = useState<HomeEquipmentForm | null>(null);
  const [tried, setTried] = useState(false);
  const [returnTo, setReturnTo] = useState<EquipmentReviewDevice | null>(null);
  const card = useRef<HTMLElement>(null);

  const entry = open ? (review.list?.devices.find((d) => d.device === open) ?? null) : null;
  const missing: Missing | null = entry?.status === 'missing' ? entry : null;
  // What the owner typed lives only here, and goes when the panel closes or the person is no longer offered it.
  const listed = review.list !== null;
  useEffect(() => {
    if (!shown) {
      setOpen(null);
      setForm(null);
      setTried(false);
    } else if (open && listed && !missing && steps.step.status !== 'confirming') {
      // Stored, or changed elsewhere: the device no longer waits for a pin, and its row says where it stands.
      setReturnTo(open);
      setOpen(null);
      setForm(null);
      setTried(false);
    }
  }, [shown, open, listed, missing, steps.step.status]);
  // The keyboard goes back to the device's Review button when its panel closes, or to what was said.
  useEffect(() => {
    if (open !== null || returnTo === null) return;
    const root = card.current;
    const back =
      root?.querySelector<HTMLElement>(`[data-home-equipment-review="${returnTo}"]`) ??
      root?.querySelector<HTMLElement>('[data-home-equipment-said]');
    back?.focus();
    setReturnTo(null);
  }, [open, returnTo]);

  if (!shown) return null;
  const list = review.list;
  if (list && list.devices.length === 0) return null;
  const said = saidOf(steps.step, w, o);
  const blocked = !connected || review.reading || steps.busy;

  const start = (device: EquipmentReviewDevice) => {
    steps.reset();
    setOpen(device);
    setForm(homeEquipmentForm(device));
    setTried(false);
  };
  const close = () => {
    steps.reset();
    setReturnTo(open);
    setOpen(null);
    setForm(null);
    setTried(false);
  };

  return (
    <section
      ref={card}
      className={styles.card}
      aria-labelledby={`${id}-title`}
      data-home-equipment={list ? 'list' : !connected ? 'offline' : review.error ? 'failed' : 'loading'}
      data-home-equipment-revision={review.revision ?? ''}
    >
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={ShieldCheck} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.title}</h3>
          <small>{w.sub}</small>
        </div>
        <div className={styles.chEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.grows)}
            onClick={review.readAgain}
            disabled={!connected || review.reading || steps.busy}
            aria-busy={review.reading || undefined}
            data-home-equipment-read-again=""
          >
            <Icon icon={RefreshCw} size={14} />
            {w.readAgain}
          </button>
        </div>
      </div>
      {!connected ? (
        <p className={cx(e.notice, e.warn)} role="status" data-home-equipment-offline="">
          {w.offline}
        </p>
      ) : null}
      {review.refused ? (
        <p className={cx(e.notice, e.warn)} role="alert" data-home-equipment-refused={review.refused}>
          {homeEquipmentRefusalText(review.refused, o)}
        </p>
      ) : null}
      {!list && connected && review.error ? (
        <p className={cx(e.notice, e.warn)} role="alert" data-home-equipment-error="">
          {homeEquipmentErrorText(review.error, o)}
        </p>
      ) : null}
      {!list && connected && !review.error && !review.refused ? (
        <p className={e.notice} role="status">
          {w.loading}
        </p>
      ) : null}
      {said && !open ? <Said said={said} status={steps.step.status} /> : null}
      {list?.devices.map((d, i) => {
        const v = homeEquipmentEntryView(d, o);
        const reviewing = open === d.device && d.status === 'missing' && form;
        return (
          <Fragment key={d.device}>
            <div
              className={cx(styles.lr, e.row, i === 0 && styles.first)}
              data-home-equipment-device={d.device}
              data-home-equipment-status={d.status}
            >
              <div className={styles.tx}>
                <b>{v.name}</b>
                <div className={e.lines}>
                  {v.lines.map((line) => (
                    <small key={line}>{line}</small>
                  ))}
                  {v.help ? <small className={e.help}>{v.help}</small> : null}
                </div>
              </div>
              <div className={e.rowEnd}>
                <span
                  className={cx(
                    styles.chip,
                    styles.grows,
                    v.tone === 'ok' && styles.chipOk,
                    v.tone === 'warn' && styles.chipWarn,
                    v.tone === 'plain' && styles.chipPlain,
                  )}
                >
                  {v.chip}
                </span>
                {v.reviewable && open !== d.device ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small, styles.grows)}
                    onClick={() => start(d.device)}
                    disabled={blocked}
                    aria-label={fillWords(w.act.reviewOf, { device: v.name })}
                    data-home-equipment-review={d.device}
                  >
                    {w.act.review}
                  </button>
                ) : null}
              </div>
            </div>
            {reviewing && d.status === 'missing' ? (
              steps.preview && steps.preview.device === d.device ? (
                <PreviewPanel steps={steps} o={o} w={w} said={said} onClose={close} connected={connected} />
              ) : (
                <FormPanel
                  entry={d}
                  form={form}
                  setForm={setForm}
                  check={
                    review.revision !== null ? homeEquipmentFormCheck(form, d, review.revision, o) : null
                  }
                  tried={tried}
                  blocked={blocked}
                  previewing={steps.step.status === 'previewing'}
                  said={said ? <Said said={said} status={steps.step.status} /> : null}
                  onPreview={(check) => {
                    setTried(true);
                    if (check?.request && !blocked) void steps.askPreview(check.request);
                  }}
                  onClose={close}
                  o={o}
                  w={w}
                />
              )
            ) : null}
          </Fragment>
        );
      })}
    </section>
  );
}

/* The form ------------------------------------------------------------------------------------------------------- */

function FormPanel({
  entry,
  form,
  setForm,
  check,
  tried,
  blocked,
  previewing,
  said,
  onPreview,
  onClose,
  o,
  w,
}: {
  entry: Missing;
  form: HomeEquipmentForm;
  setForm: (form: HomeEquipmentForm) => void;
  check: HomeEquipmentFormCheck | null;
  tried: boolean;
  blocked: boolean;
  previewing: boolean;
  said: ReactNode;
  onPreview: (check: HomeEquipmentFormCheck | null) => void;
  onClose: () => void;
  o: HomeViewOptions;
  w: HomeEquipmentReviewWords;
}) {
  const pid = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLFormElement>(null);
  useEffect(() => head.current?.focus(), []);
  const name = homeEquipmentDeviceName(entry.device, o);
  const issues = tried && check ? check.issues : {};
  const choice = check?.choice ?? null;
  const fixFirst = tried && check ? homeEquipmentFixFirstText(check, o) : null;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    onPreview(check);
    if (!check?.request)
      // The first thing to fix gets the keyboard.
      requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  };
  const err = (field: string, text: string | undefined) =>
    text ? (
      <p className={e.error} id={`${pid}-${field}-error`}>
        {text}
      </p>
    ) : null;
  return (
    <section
      className={e.panel}
      aria-labelledby={`${pid}-title`}
      data-home-equipment-panel="form"
      data-home-equipment-for={entry.device}
    >
      <h4 id={`${pid}-title`} ref={head} tabIndex={-1}>
        {fillWords(w.form.title, { device: name })}
      </h4>
      <p className={e.lead}>{w.form.lead}</p>
      <p className={e.lead}>{w.form.noRaw}</p>
      {said}
      <form ref={body} onSubmit={submit} noValidate>
        <fieldset
          className={e.fieldset}
          aria-describedby={issues.profile ? `${pid}-profile-error` : undefined}
        >
          <legend className={e.legend}>{w.form.profile}</legend>
          <div className={e.choices}>
            {entry.choices.map((c) => {
              const cv = homeEquipmentChoiceView(c, o);
              return (
                <label key={c.profile} className={e.choice} data-home-equipment-profile={c.profile}>
                  <input
                    type="radio"
                    name={`${pid}-profile`}
                    value={c.profile}
                    checked={form.profile === c.profile}
                    onChange={() => setForm(homeEquipmentChoose(form, c.profile))}
                    aria-invalid={issues.profile ? true : undefined}
                    aria-describedby={`${pid}-${c.profile}-takes ${pid}-${c.profile}-offers`}
                  />
                  <span className={e.choiceText}>
                    <b>{cv.name}</b>
                    <small id={`${pid}-${c.profile}-takes`}>{cv.takes}</small>
                    <small id={`${pid}-${c.profile}-offers`}>{cv.offers}</small>
                  </span>
                </label>
              );
            })}
          </div>
          {err('profile', issues.profile)}
        </fieldset>
        {choice ? (
          <>
            <fieldset className={e.fieldset}>
              <legend className={e.legend}>{w.form.identity}</legend>
              <p className={e.lead}>{w.form.identityLead}</p>
              <IdentityField
                pid={pid}
                field="model"
                label={w.form.model}
                hint={w.form.modelHint}
                value={form.model}
                onValue={(model) => setForm({ ...form, model })}
                issue={issues.model}
                w={w}
              />
              <IdentityField
                pid={pid}
                field="serial"
                label={w.form.serial}
                hint={check?.needs.serial ? w.form.required : null}
                value={form.serial}
                onValue={(serial) => setForm({ ...form, serial })}
                none={check?.needs.serial ? undefined : form.serialNone}
                onNone={(serialNone) =>
                  setForm({ ...form, serialNone, serial: serialNone ? '' : form.serial })
                }
                issue={issues.serial}
                w={w}
              />
              <IdentityField
                pid={pid}
                field="firmware"
                label={w.form.firmware}
                hint={check?.needs.firmware ? w.form.required : null}
                value={form.firmware}
                onValue={(firmware) => setForm({ ...form, firmware })}
                none={check?.needs.firmware ? undefined : form.firmwareNone}
                onNone={(firmwareNone) =>
                  setForm({ ...form, firmwareNone, firmware: firmwareNone ? '' : form.firmware })
                }
                issue={issues.firmware}
                w={w}
              />
            </fieldset>
            <fieldset
              className={e.fieldset}
              aria-describedby={issues.writes ? `${pid}-writes-error` : undefined}
            >
              <legend className={e.legend}>{w.form.writes}</legend>
              {choice.writes.length ? (
                <>
                  <p className={e.lead}>{w.form.writesLead}</p>
                  <div className={e.writes}>
                    {choice.writes.map((word) => {
                      const label = homeEquipmentWriteLabel(word, o);
                      const mark = form.writes[word];
                      const invalid = !!issues.writes && (mark === undefined || !check?.undecided.length);
                      const set = (to: 'allow' | 'off') =>
                        setForm({ ...form, writes: { ...form.writes, [word]: to } });
                      return (
                        <fieldset key={word} className={e.write} data-home-equipment-write={word}>
                          <legend>{label}</legend>
                          <div className={e.radios}>
                            <label className={e.radio}>
                              <input
                                type="radio"
                                name={`${pid}-write-${word}`}
                                checked={mark === 'allow'}
                                onChange={() => set('allow')}
                                aria-invalid={invalid || undefined}
                                data-home-equipment-mark="allow"
                              />
                              {w.form.allow}
                            </label>
                            <label className={e.radio}>
                              <input
                                type="radio"
                                name={`${pid}-write-${word}`}
                                checked={mark === 'off'}
                                onChange={() => set('off')}
                                aria-invalid={invalid || undefined}
                                data-home-equipment-mark="off"
                              />
                              {w.form.keepOff}
                            </label>
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>
                </>
              ) : (
                <p className={e.lead}>{w.form.offersNone}</p>
              )}
              {err('writes', issues.writes)}
            </fieldset>
          </>
        ) : (
          <p className={e.small}>{w.form.chooseFirst}</p>
        )}
        {fixFirst ? (
          <p className={cx(e.notice, e.warn, e.fix)} role="alert" data-home-equipment-fix="">
            {fixFirst}
          </p>
        ) : null}
        <div className={e.actions}>
          <button
            type="submit"
            className={cx(styles.btn, styles.grows, e.pri)}
            disabled={blocked || check === null}
            aria-busy={previewing || undefined}
            data-home-equipment-preview=""
          >
            {previewing ? w.act.previewing : w.act.preview}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.grows)}
            onClick={onClose}
            disabled={previewing}
          >
            {w.act.cancel}
          </button>
        </div>
      </form>
    </section>
  );
}

function IdentityField({
  pid,
  field,
  label,
  hint,
  value,
  onValue,
  none,
  onNone,
  issue,
  w,
}: {
  pid: string;
  field: 'model' | 'serial' | 'firmware';
  label: string;
  hint: string | null;
  value: string;
  onValue: (value: string) => void;
  /** Whether the owner said the unit shows none; undefined where the profile needs it. */
  none?: boolean;
  onNone?: (none: boolean) => void;
  issue: string | undefined;
  w: HomeEquipmentReviewWords;
}) {
  const input = `${pid}-${field}`;
  const described = [hint ? `${input}-hint` : null, issue ? `${input}-error` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className={e.field} data-home-equipment-field={field}>
      <label htmlFor={input}>{label}</label>
      {hint ? (
        <span className={e.hint} id={`${input}-hint`}>
          {hint}
        </span>
      ) : null}
      <input
        id={input}
        className={e.input}
        value={value}
        onChange={(ev) => onValue(ev.target.value)}
        disabled={none === true}
        aria-invalid={issue ? true : undefined}
        aria-describedby={described || undefined}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={64}
      />
      {none !== undefined && onNone ? (
        <label className={e.none}>
          <input
            type="checkbox"
            checked={none}
            onChange={(ev) => onNone(ev.target.checked)}
            aria-label={fillWords(w.form.shownNoneOf, { field: label.toLocaleLowerCase() })}
            data-home-equipment-none={field}
          />
          <span aria-hidden="true">{w.form.shownNone}</span>
        </label>
      ) : null}
      {issue ? (
        <span className={e.error} id={`${input}-error`}>
          {issue}
        </span>
      ) : null}
    </div>
  );
}

/* The preview ---------------------------------------------------------------------------------------------------- */

function PreviewPanel({
  steps,
  o,
  w,
  said,
  onClose,
  connected,
}: {
  steps: Steps;
  o: HomeViewOptions;
  w: HomeEquipmentReviewWords;
  said: { tone: 'ok' | 'warn'; text: string } | null;
  onClose: () => void;
  connected: boolean;
}) {
  const pid = useId();
  const head = useRef<HTMLHeadingElement>(null);
  const preview = steps.preview;
  const token = preview?.confirm;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new preview, by its token, takes the keyboard
  useEffect(() => head.current?.focus(), [token]);
  if (!preview) return null;
  const v = homeEquipmentPreviewView(preview, o);
  const confirming = steps.step.status === 'confirming';
  const toTick = homeEquipmentToTickText(steps.left, o);
  const tick = (key: HomeEquipmentCheckKey, label: string) => (
    <label className={e.tick}>
      <input
        type="checkbox"
        checked={steps.ticked.has(key)}
        onChange={(ev) => steps.tick(key, ev.target.checked)}
        disabled={confirming}
        data-home-equipment-tick={key}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <section
      className={e.panel}
      aria-labelledby={`${pid}-title`}
      data-home-equipment-panel="preview"
      data-home-equipment-for={preview.device}
    >
      <h4 id={`${pid}-title`} ref={head} tabIndex={-1}>
        {w.preview.title}
      </h4>
      <p className={e.lead}>{w.preview.lead}</p>
      {said ? <Said said={said} status={steps.step.status} /> : null}
      <dl className={e.facts}>
        <dt>{w.preview.profile}</dt>
        <dd data-home-equipment-identity="profile">{v.profile}</dd>
        {v.identity.map((row) => (
          <Fragment key={row.key}>
            <dt>{row.label}</dt>
            <dd data-home-equipment-identity={row.key}>{row.value}</dd>
          </Fragment>
        ))}
      </dl>
      <h5 className={e.subhead}>{w.preview.allowed}</h5>
      <ul className={e.checks}>
        {v.noWrites ? (
          <li className={e.checkItem} data-home-equipment-allowed="">
            <p>{v.noWrites}</p>
            {tick('no-writes', w.preview.checkedNone)}
          </li>
        ) : (
          v.writes.map((x) => (
            <li key={x.word} className={e.checkItem} data-home-equipment-allowed={x.word}>
              <b>{x.label}</b>
              <p className={e.bounds}>{x.bounds}</p>
              <p data-home-equipment-readback={x.independent ? 'independent' : 'not-independent'}>
                {x.readback}
              </p>
              {tick(`write:${x.word}`, x.check)}
            </li>
          ))
        )}
      </ul>
      <h5 className={e.subhead}>{w.preview.keptOff}</h5>
      {v.keptOff.length ? (
        <ul className={e.checks}>
          <li className={e.checkItem} data-home-equipment-kept-off="">
            <b>
              {homeList(
                v.keptOff.map((x) => x.label),
                o.locale,
              )}
            </b>
            {tick('kept-off', w.preview.checkedOff)}
          </li>
        </ul>
      ) : (
        <p className={e.small}>{v.keptOffNone}</p>
      )}
      <p className={e.small} data-home-equipment-holds="">
        {v.holds}
      </p>
      {toTick ? (
        <p className={e.small} id={`${pid}-left`} data-home-equipment-left={steps.left}>
          {toTick}
        </p>
      ) : null}
      <div className={e.actions}>
        <button
          type="button"
          className={cx(styles.btn, styles.grows, e.pri)}
          onClick={() => void steps.confirm()}
          disabled={!steps.mayConfirm || confirming || !connected}
          aria-busy={confirming || undefined}
          aria-describedby={toTick ? `${pid}-left` : undefined}
          data-home-equipment-confirm=""
        >
          {confirming ? w.act.confirming : w.act.confirm}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.grows)}
          onClick={steps.reset}
          disabled={confirming}
          data-home-equipment-change=""
        >
          {w.act.change}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.grows)}
          onClick={onClose}
          disabled={confirming}
        >
          {w.act.cancel}
        </button>
      </div>
    </section>
  );
}
