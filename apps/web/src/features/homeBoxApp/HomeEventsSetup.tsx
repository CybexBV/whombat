/**
 * What can start a routine besides Home's own devices, on the web's Automations tab (Home API 2.60): add a calendar, a
 * webhook, an MQTT message or a camera, listen for a message, and switch one off or remove it. Each change is checked
 * with the box before it is saved. A webhook's key is shown in one card, once: the card stays until the owner says they
 * saved it or leaves without it, and nothing keeps the key after that.
 *
 * Also a person's devices that say they are home (`HomePresenceSetup`), on People, with the same steps.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectionRow,
  connectionsWords,
  EVENT_AREAS,
  EVENT_AUTHS,
  EVENT_CAMERA_KINDS,
  EVENT_KINDS,
  type EventForm,
  type EventKind,
  type EventOnce,
  type EventSetupRow,
  type EventsSetupWords,
  eventAnswersView,
  eventCameraWords,
  eventChangeOf,
  eventForm,
  eventFormProblemText,
  eventHeardText,
  eventKindsRefused,
  eventNamed,
  eventNextText,
  eventProblemText,
  eventRowView,
  eventsSetupWords,
  fillWords,
  ICS_MAX_BYTES,
  icsAgainText,
  icsText,
  icsTimes,
  type PresenceForm,
  presenceChangeOf,
  presenceForm,
  presenceRowText,
  toggled,
} from '@whombat/client/home-box-app';
import {
  type EventsSetup,
  type SetupChangeHook,
  useConnections,
  useEventListen,
  useEventsSetup,
  useHomeCameras,
  useHomeDashboards,
  useHomePlace,
  useLoginFields,
} from '@whombat/client/home-box-app/react';
import {
  CalendarDays,
  Camera,
  CircleAlert,
  KeyRound,
  type LucideIcon,
  Plus,
  RadioTower,
  Webhook,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CopyButton } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import hs from '../homeBox/Household.module.css';
import { Button, Card, MoreButton, Notice, useHouseholdOptions } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import {
  AccessNotice,
  ChangeOutcome,
  Identities,
  Options,
  SecretField,
  SelectField,
  TextField,
  Ticks,
  useHidden,
} from './HomeConnectionParts';
import s from './HomeConnections.module.css';

const ICONS: Record<EventKind, LucideIcon> = {
  calendar: CalendarDays,
  webhook: Webhook,
  mqtt: RadioTower,
  camera: Camera,
};
type Change = SetupChangeHook<'events.setup'>;
interface Part {
  here: HomeBoxHere;
  setup: EventsSetup;
  w: EventsSetupWords;
  o: HomeViewOptions;
}

/** Nothing for anyone but the owner, and nothing new on a box that doesn't have it. */
export function HomeEventsSetup({ here }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const setup = useEventsSetup(here);
  const w = eventsSetupWords(o.locale);
  const [form, setForm] = useState<EventForm | null>(null);
  const [picking, setPicking] = useState(false);
  if (here.role !== 'owner' || (!setup.ready && !(setup.seen && setup.access !== 'older'))) return null;
  const c = connectionsWords(o.locale);
  const { change, list } = setup;
  const once = change.saved?.once ?? null;
  // The key arrived with the first answer only. A repeated question can't bring it.
  const webhook = change.change?.kind === 'add' && change.change.spec.kind === 'webhook';
  const lostKey = !once && !!change.saved?.again && (webhook || change.change?.kind === 'rotate');
  const held = list?.sources.some((x) => x.state === 'held') ?? false;
  const open = !!form || !!once;
  return (
    <section data-home-events-setup="">
      <Card
        title={w.title}
        extra={
          <Button
            icon={Plus}
            disabled={!setup.ready || open || picking || !!change.busy}
            onClick={() => {
              change.clear();
              setPicking(true);
            }}
          >
            {w.add}
          </Button>
        }
      >
        <div className={s.body}>
          <p className={s.hint}>{w.lead}</p>
          <AccessNotice access={setup.access} w={c} />
          {setup.failed ? (
            <Notice
              icon={CircleAlert}
              role="alert"
              action={<Button onClick={setup.refresh}>{c.access.retry}</Button>}
            >
              {c.access.failed}
            </Notice>
          ) : null}
          {held && !change.preview ? (
            <Notice
              icon={CircleAlert}
              data="events-held"
              action={
                <Button
                  primary
                  disabled={!setup.ready || !!change.busy}
                  onClick={() => change.ask({ kind: 'resume' })}
                >
                  {w.useAgain}
                </Button>
              }
            >
              {w.heldLead}
            </Notice>
          ) : null}
          {picking ? (
            <>
              <Options
                label={w.addTitle}
                value={null}
                options={EVENT_KINDS.map((kind) => ({
                  value: kind,
                  label: w[kind],
                  ...(kind === 'mqtt' ? { hint: w.buttonsFirst } : {}),
                }))}
                onChange={(kind) => {
                  setPicking(false);
                  setForm(eventForm(kind));
                }}
              />
              <div>
                <Button onClick={() => setPicking(false)}>{c.cancel}</Button>
              </div>
            </>
          ) : null}
          {form ? (
            <Form
              key={form.source ?? form.kind}
              here={here}
              setup={setup}
              w={w}
              o={o}
              form={form}
              set={setForm}
              close={() => {
                setForm(null);
                change.clear();
              }}
              saved={() => setForm(null)}
            />
          ) : (
            <Asked change={change} w={w} o={o} />
          )}
          {once ? <Once once={once} w={w} done={change.clear} /> : null}
          {lostKey && change.saved?.row ? (
            <Notice
              icon={KeyRound}
              tone="warn"
              role="status"
              data="events-lost-key"
              action={
                <Button
                  primary
                  onClick={() =>
                    change.saved?.row && change.ask({ kind: 'rotate', source: change.saved.row.source })
                  }
                >
                  {w.rotate}
                </Button>
              }
            >
              {w.lostKey}
            </Notice>
          ) : null}
          {list && !list.sources.length && !open && !picking ? <p className={s.hint}>{w.empty}</p> : null}
          {list?.sources.length ? (
            <ul className={s.items}>
              {list.sources.map((row) => (
                <Source
                  key={row.source}
                  here={here}
                  setup={setup}
                  w={w}
                  o={o}
                  row={row}
                  busy={open || !!change.busy || !setup.ready}
                  edit={() => {
                    change.clear();
                    setForm(eventForm(row.kind, row));
                  }}
                />
              ))}
            </ul>
          ) : null}
        </div>
      </Card>
    </section>
  );
}

function Source({
  here,
  setup,
  w,
  o,
  row,
  busy,
  edit,
}: Part & { row: EventSetupRow; busy: boolean; edit: () => void }) {
  const view = eventRowView(row, o);
  const { change } = setup;
  const listen = useEventListen(here, row.source);
  const { state } = listen;
  const answer = state.is === 'on' ? state.answer : null;
  return (
    <li className={s.item} data-home-event-source={row.kind}>
      <div className={s.itemHead}>
        <Icon icon={ICONS[row.kind]} size={20} />
        <span className={s.tick} style={{ cursor: 'default' }}>
          <span>
            <b>{view.name}</b>
            <small className={s.break}>{view.detail}</small>
            <small>{view.use}</small>
          </span>
        </span>
        <span className={cx(hs.tag, view.attention && s.warn)}>{view.state}</span>
      </div>
      {view.again ? <p className={cx(s.hint, view.attention && s.warn)}>{view.again}</p> : null}
      <div className={s.actions}>
        {row.kind === 'webhook' || row.kind === 'mqtt' ? (
          <Button
            label={`${w.listen} · ${row.name}`}
            disabled={busy || row.state !== 'ready' || (state.is === 'on' && !answer?.heard)}
            onClick={listen.start}
          >
            {w.listen}
          </Button>
        ) : null}
        <Button label={`${w.edit} · ${row.name}`} disabled={busy} onClick={edit}>
          {w.edit}
        </Button>
        {row.kind === 'webhook' ? (
          <Button
            label={`${w.rotate} · ${row.name}`}
            disabled={busy}
            onClick={() => change.ask({ kind: 'rotate', source: row.source })}
          >
            {w.rotate}
          </Button>
        ) : null}
        {row.state === 'held' ? null : (
          <Button
            label={`${row.state === 'off' ? w.on : w.off} · ${row.name}`}
            disabled={busy}
            onClick={() => change.ask({ kind: 'switch', source: row.source, on: row.state === 'off' })}
          >
            {row.state === 'off' ? w.on : w.off}
          </Button>
        )}
        <Button
          label={`${w.remove} · ${row.name}`}
          disabled={busy}
          onClick={() => change.ask({ kind: 'remove', source: row.source })}
        >
          {w.remove}
        </Button>
      </div>
      <p role="status" className={s.hint} data-home-event-listen={state.is}>
        {state.is === 'failed'
          ? connectionsWords(o.locale).access.failed
          : state.is === 'ended'
            ? w.listenEnd
            : state.is === 'on'
              ? answer?.heard
                ? eventHeardText(answer.heard, w, o)
                : answer?.refused
                  ? w.refused
                  : w.listening
              : null}
      </p>
    </li>
  );
}

/** A change the box has checked: what it does, then Save or Cancel. */
function Asked({ change, w, o }: { change: Change; w: EventsSetupWords; o: HomeViewOptions }) {
  const c = connectionsWords(o.locale);
  const { preview } = change;
  const asked = change.change;
  const problem = change.problem ? eventProblemText(change.problem, w, o.locale) : null;
  const yes =
    asked?.kind === 'remove'
      ? w.remove
      : asked?.kind === 'rotate'
        ? w.rotate
        : asked?.kind === 'resume'
          ? w.useAgain
          : w.save;
  return (
    <>
      {change.busy === 'preview' ? <p role="status">{c.check.busy}</p> : null}
      {preview ? (
        <div className={s.body} data-home-events-preview={asked?.kind}>
          <h3>{w.checkTitle}</h3>
          {asked?.kind === 'rotate' ? <p className={s.warn}>{w.rotateWarn}</p> : null}
          {preview.anyone ? <p className={s.warn}>{w.anyone}</p> : null}
          {preview.next.length ? (
            <p>
              {w.nextTimes}: {eventNextText(preview.next, o)}
            </p>
          ) : null}
          {(['starts', 'loses'] as const).map((effect) => {
            const rules = preview.rules.filter((r) => r.effect === effect);
            return rules.length ? (
              <p key={effect} className={effect === 'loses' ? s.warn : undefined}>
                {w[effect]}: {rules.map((r) => r.name).join(', ')}
              </p>
            ) : null;
          })}
          {asked?.kind === 'add' ? <p className={s.hint}>{w.none}</p> : null}
          <div className={s.actions}>
            <Button disabled={!!change.busy} onClick={change.clear}>
              {c.cancel}
            </Button>
            <Button primary disabled={!!change.busy} onClick={change.confirm}>
              {yes}
            </Button>
          </div>
        </div>
      ) : null}
      <ChangeOutcome
        change={change}
        problem={problem}
        saved={asked?.kind === 'remove' ? c.removed : w.savedDone}
        o={o}
      />
    </>
  );
}

/** The one time a webhook's key is on screen. Leaving the page asks first; nothing else closes it. */
function Once({ once, w, done }: { once: EventOnce; w: EventsSetupWords; done: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, []);
  const rows = [
    { name: w.address, value: once.url },
    ...(once.secret ? [{ name: w.key, value: once.secret }] : []),
  ];
  return (
    <section className={s.identity} aria-label={w.key} data-home-event-once="">
      <p>
        <b>{w.once}</b>
      </p>
      {rows.map((r) => (
        <div key={r.name} className={s.itemHead}>
          <span className={s.tick} style={{ cursor: 'default' }}>
            <span>
              <small>{r.name}</small>
              <span className={s.mono}>{r.value}</span>
            </span>
          </span>
          <CopyButton
            text={r.value}
            copied={w.copyDone}
            label={`${w.copy} · ${r.name}`}
            className={hs.button}
          >
            {w.copy}
          </CopyButton>
        </div>
      ))}
      <p className={once.auth === 'address' ? s.warn : s.hint}>
        {once.auth === 'address' ? w.auth.addressWarn : once.auth === 'key' ? w.header : w.authHint.signed}
      </p>
      <p className={s.hint}>{w.local}</p>
      {leaving ? <p className={s.warn}>{w.leaveWarn}</p> : null}
      <div className={s.actions}>
        <Button onClick={() => (leaving ? done() : setLeaving(true))}>{w.leave}</Button>
        <Button primary onClick={done}>
          {w.copied}
        </Button>
      </div>
    </section>
  );
}

function Form({
  here,
  setup,
  w,
  o,
  form,
  set,
  close,
  saved,
}: Part & { form: EventForm; set: (form: EventForm) => void; close: () => void; saved: () => void }) {
  const c = connectionsWords(o.locale);
  const { change } = setup;
  const login = useLoginFields();
  useHidden(login.hide);
  const [problem, setProblem] = useState<string | null>(null);
  const done = !!change.saved;
  // The apps can't know which kinds a camera reports. The box does, and says so at that field.
  const wrongKinds = eventKindsRefused(form, change.problem);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only once it is saved
  useEffect(() => {
    if (done) saved();
  }, [done]);
  const edit = (patch: Partial<EventForm>) => {
    setProblem(null);
    if (change.preview || change.problem || change.answers) change.clear();
    set({ ...form, ...patch });
  };
  /** `agreed`: who the owner said the login may go to. Without it the box only says who answers. */
  const submit = (event?: FormEvent, agreed: AgreedTo = null) => {
    event?.preventDefault();
    const made = eventChangeOf(form, form.calendar === 'server' ? login : null, agreed);
    if ('problem' in made) return setProblem(eventFormProblemText(made.problem, w, o.locale));
    setProblem(null);
    // It leaves its field as it goes out. Until the owner agreed it goes nowhere, so it stays in there.
    if (agreed) login.take();
    change.ask(made.change);
  };
  return (
    <form className={s.body} onSubmit={submit} autoComplete="off" data-home-event-form={form.kind}>
      <h3>{w[form.kind]}</h3>
      <TextField
        label={w.name}
        maxLength={80}
        value={form.name}
        onChange={(event) => edit(eventNamed(form, event.currentTarget.value))}
      />
      {form.source ? null : (
        <TextField
          label={w.word}
          hint={w.wordHint}
          maxLength={40}
          autoCapitalize="none"
          value={form.word}
          onChange={(event) => edit({ word: event.currentTarget.value, ownWord: true })}
        />
      )}
      {form.kind === 'calendar' ? (
        <Calendar
          here={here}
          form={form}
          edit={edit}
          login={login}
          refused={change.answers && eventAnswersView(change.answers, '', w, o.locale).login}
          w={w}
          o={o}
        />
      ) : null}
      {form.kind === 'webhook' ? (
        form.source ? null : (
          <Options
            label={w.authTitle}
            value={form.auth}
            options={EVENT_AUTHS.map((a) => ({
              value: a,
              label: w.auth[a],
              hint: a === 'address' ? `${w.authHint.address} ${w.auth.addressWarn}` : w.authHint[a],
            }))}
            onChange={(auth) => edit({ auth })}
          />
        )
      ) : null}
      {form.kind === 'mqtt' ? <Mqtt here={here} form={form} edit={edit} w={w} o={o} /> : null}
      {form.kind === 'camera' ? (
        <CameraFields here={here} form={form} edit={edit} w={w} o={o} wrong={wrongKinds} />
      ) : null}
      {problem ? (
        <p role="alert" className={s.error}>
          {problem}
        </p>
      ) : null}
      {change.answers ? (
        <Answers
          answers={change.answers}
          address={form.address.trim()}
          typed={!!login.username && !!login.secret}
          cleared={login.cleared}
          ready={setup.ready}
          w={w}
          o={o}
          agree={(identity) => submit(undefined, identity)}
          stop={change.clear}
          again={() => submit()}
        />
      ) : change.preview || change.busy || (change.problem && !wrongKinds) ? (
        <Asked change={change} w={w} o={o} />
      ) : (
        <div className={s.actions}>
          <button type="submit" hidden />
          <Button onClick={close}>{c.cancel}</Button>
          <Button primary disabled={!setup.ready} onClick={() => submit()}>
            {w.check}
          </Button>
        </div>
      )}
    </form>
  );
}

type AgreedTo = Parameters<typeof eventChangeOf>[2];

/** Who answers at the calendar's address. The login goes there only after the owner says so. */
function Answers({
  answers,
  address,
  typed,
  cleared,
  ready,
  w,
  o,
  agree,
  stop,
  again,
}: {
  answers: NonNullable<Change['answers']>;
  address: string;
  /** The login is in its field. It isn't after it was sent, or after this page was out of sight. */
  typed: boolean;
  cleared: boolean;
  ready: boolean;
  w: EventsSetupWords;
  o: HomeViewOptions;
  agree: (identity: AgreedTo) => void;
  stop: () => void;
  again: () => void;
}) {
  const c = connectionsWords(o.locale);
  const { warning, who } = eventAnswersView(answers, address, w, o.locale);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <div className={s.body} data-home-events-answers={answers.problem ?? answers.identity?.kind}>
      {who ? (
        <h3 ref={title} tabIndex={-1} className={s.title}>
          {c.identity.title}
        </h3>
      ) : null}
      {warning ? (
        <Notice icon={CircleAlert} tone="warn" role="alert" data="events-answers">
          {warning}
        </Notice>
      ) : null}
      {who ? (
        <>
          <p>{who.lead}</p>
          <Identities sides={who.sides} w={c} o={o} />
          {who.plain ? <p className={s.warn}>{who.plain}</p> : null}
          {typed ? null : (
            <p role="status" className={s.warn}>
              {cleared ? c.login.cleared : w.loginAgain}
            </p>
          )}
        </>
      ) : null}
      <div className={s.actions}>
        <Button onClick={stop}>{who ? c.identity.no : c.cancel}</Button>
        {who ? (
          <Button primary disabled={!typed || !ready} onClick={() => agree(answers.identity)}>
            {w.who.agree}
          </Button>
        ) : (
          <Button primary disabled={!ready} onClick={again}>
            {c.access.retry}
          </Button>
        )}
      </div>
    </div>
  );
}

interface Fields {
  here: HomeBoxHere;
  form: EventForm;
  edit: (patch: Partial<EventForm>) => void;
  w: EventsSetupWords;
  o: HomeViewOptions;
}

function Calendar({
  here,
  form,
  edit,
  login,
  refused,
  w,
  o,
}: Fields & {
  login: ReturnType<typeof useLoginFields>;
  /** What the server said to the login that was sent. */
  refused: string | null;
}) {
  const c = connectionsWords(o.locale);
  const online = here.state.phase === 'open';
  const dashboards =
    useHomeDashboards(here.app, online && form.calendar === 'household').data?.dashboards ?? [];
  const timeZone = useHomePlace(here.app, online).data?.timeZone;
  const [bad, setBad] = useState(false);
  return (
    <>
      <Options
        label={w.calendar}
        value={form.calendar}
        options={(['household', 'file', 'server'] as const).map((from) => ({ value: from, label: w[from] }))}
        onChange={(calendar) => edit({ calendar })}
      />
      {form.calendar === 'household' ? (
        dashboards.length ? (
          <SelectField
            label={w.household}
            value={form.dashboard}
            onChange={(event) => edit({ dashboard: event.currentTarget.value })}
          >
            <option value="">{c.choose.none}</option>
            {dashboards.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </SelectField>
        ) : (
          <p className={s.hint}>{w.noDashboard}</p>
        )
      ) : null}
      {form.calendar === 'file' ? (
        <div className={s.field}>
          <label>
            {w.pickFile}
            <input
              type="file"
              accept=".ics,text/calendar"
              onChange={async (event) => {
                const picked = event.currentTarget.files?.[0];
                setBad(false);
                if (!picked) return edit({ file: null });
                // Read here, on this device: only the times go on.
                const text = picked.size <= ICS_MAX_BYTES ? await picked.text() : '';
                const file = icsTimes(text, { timeZone: timeZone ?? 'UTC' });
                setBad(!file);
                edit({ file });
              }}
            />
          </label>
          {bad ? (
            <span role="alert" className={s.error}>
              {w.badFile}
            </span>
          ) : null}
          {form.file
            ? icsText(form.file, o).map((line) => (
                <span key={line} role="status" className={s.hint}>
                  {line}
                </span>
              ))
            : null}
          {form.file ? <span className={s.hint}>{icsAgainText(form.file, o)}</span> : null}
        </div>
      ) : null}
      {form.calendar === 'server' ? (
        <>
          <TextField
            label={c.where.address}
            inputMode="decimal"
            value={form.address}
            onChange={(event) => edit({ address: event.currentTarget.value })}
          />
          <TextField
            label={c.where.port}
            inputMode="numeric"
            value={form.port}
            onChange={(event) => edit({ port: event.currentTarget.value })}
          />
          <TextField
            label={w.path}
            hint={w.badPath}
            autoCapitalize="none"
            value={form.path}
            onChange={(event) => edit({ path: event.currentTarget.value })}
          />
          <p className={s.hint}>{form.source ? w.loginAgain : w.loginOptional}</p>
          <TextField
            label={c.login.username}
            autoCapitalize="none"
            maxLength={64}
            value={login.username}
            onChange={(event) => login.setUsername(event.currentTarget.value)}
          />
          <SecretField label={c.login.password} error={refused} login={login} w={c} />
        </>
      ) : null}
    </>
  );
}

function BrokerSelect({
  brokers,
  value,
  onChange,
  w,
  o,
}: {
  brokers: readonly ConnectionRow[];
  value: string;
  onChange: (broker: string) => void;
  w: EventsSetupWords;
  o: HomeViewOptions;
}) {
  const c = connectionsWords(o.locale);
  if (!brokers.length && value !== 'box') return <p className={s.hint}>{w.noBroker}</p>;
  return (
    <SelectField label={w.broker} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
      <option value="">{c.choose.none}</option>
      {/* Only a source that already had it: the app never offers the box's own socket. */}
      {value === 'box' ? <option value="box">{c.choose.boxBroker}</option> : null}
      {brokers.map((b) => (
        <option key={b.connection} value={b.connection}>
          {b.name}
        </option>
      ))}
    </SelectField>
  );
}
const useBrokers = (here: HomeBoxHere) =>
  useConnections(here, here.state.phase === 'open').data?.connections.filter((x) => x.family === 'mqtt') ??
  [];

function Mqtt({ here, form, edit, w, o }: Fields) {
  const brokers = useBrokers(here);
  return (
    <>
      <p className={s.hint}>{w.buttonsFirst}</p>
      <BrokerSelect
        brokers={brokers}
        value={form.broker}
        onChange={(broker) => edit({ broker })}
        w={w}
        o={o}
      />
      <TextField
        label={w.topic}
        autoCapitalize="none"
        maxLength={256}
        value={form.topic}
        onChange={(event) => edit({ topic: event.currentTarget.value })}
      />
      <TextField
        label={w.payload}
        hint={w.payloadHint}
        autoCapitalize="none"
        value={form.payload}
        onChange={(event) => edit({ payload: event.currentTarget.value })}
      />
    </>
  );
}

function CameraFields({ here, form, edit, w, o, wrong }: Fields & { wrong: boolean }) {
  const c = connectionsWords(o.locale);
  const open = here.state.phase === 'open' ? here.state : null;
  const cameras = useHomeCameras(here.app, {
    version: here.version,
    role: here.role,
    route: open?.route ?? null,
    connected: !!open,
  });
  const { kinds, areas } = eventCameraWords(o.locale);
  const rows = cameras.rows ?? [];
  const chosen = rows.find((r) => `${r.source} ${r.camera}` === form.camera);
  if (!rows.length) return <p className={s.hint}>{w.noCamera}</p>;
  return (
    <>
      <SelectField
        label={w.camera}
        value={form.camera}
        onChange={(event) => edit({ camera: event.currentTarget.value })}
      >
        <option value="">{c.choose.none}</option>
        {rows.map((r) => (
          <option key={`${r.source} ${r.camera}`} value={`${r.source} ${r.camera}`}>
            {r.name}
          </option>
        ))}
      </SelectField>
      {chosen ? (
        <Ticks
          label={w.cameraEvents}
          error={wrong ? w.cameraKinds : null}
          all={EVENT_CAMERA_KINDS}
          names={(e) => kinds[e]}
          chosen={form.events}
          onChange={(e, on) => edit({ events: toggled(form.events, e, on) })}
        />
      ) : null}
      {chosen ? (
        <Ticks
          label={w.areas}
          all={EVENT_AREAS}
          names={(a) => areas[a]}
          chosen={form.areas}
          onChange={(a, on) => edit({ areas: toggled(form.areas, a, on) })}
        />
      ) : null}
    </>
  );
}

/* Who is home ------------------------------------------------------------------------------------------------------- */

/** On People, for one person: the devices that say they are home. The owner adds one; only the person says yes to it. */
export function HomePresenceSetup({
  here,
  setup,
  person,
  name,
}: {
  here: HomeBoxHere;
  setup: EventsSetup;
  person: string;
  name: string;
}) {
  const o = useHouseholdOptions();
  const w = eventsSetupWords(o.locale);
  const c = connectionsWords(o.locale);
  const [form, setForm] = useState<PresenceForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const brokers = useBrokers(here);
  const { change, list } = setup;
  const rows = list?.presence.filter((r) => r.person === person) ?? [];
  const asked = change.change;
  const mine =
    (asked?.kind === 'presence.add' && asked.person === person) ||
    ((asked?.kind === 'remove' || asked?.kind === 'rotate') && rows.some((r) => r.input === asked.source));
  const once = mine ? (change.saved?.once ?? null) : null;
  const saved = mine && !!change.saved;
  useEffect(() => {
    if (saved) setForm(null);
  }, [saved]);
  if (!setup.ready || !list) return null;
  const edit = (patch: Partial<PresenceForm>) => {
    if (!form) return;
    setProblem(null);
    if (change.preview || change.problem) change.clear();
    setForm({ ...form, ...patch });
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!form) return;
    const made = presenceChangeOf(form, person);
    if ('problem' in made) {
      const why = made.problem;
      return setProblem(why === 'differ' || why === 'badFresh' ? w.presence[why] : w[why]);
    }
    change.ask(made.change);
  };
  return (
    <div className={s.body} data-home-presence-setup={person}>
      {rows.length ? (
        <>
          <h3>{fillWords(w.presence.title, { name })}</h3>
          <ul className={s.items}>
            {rows.map((r) => (
              <li key={r.input} className={s.item}>
                <div className={s.itemHead}>
                  <span className={s.tick} style={{ cursor: 'default' }}>
                    <span>
                      <b>{r.name}</b>
                      <small>{presenceRowText(r, w)}</small>
                    </span>
                  </span>
                  <Button
                    label={`${w.remove} · ${r.name}`}
                    disabled={!!change.busy}
                    onClick={() => change.ask({ kind: 'remove', source: r.input })}
                  >
                    {w.remove}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {form ? (
        <form className={s.body} onSubmit={submit} autoComplete="off">
          <p className={s.hint}>{fillWords(w.presence.lead, { name })}</p>
          <TextField
            label={w.name}
            maxLength={80}
            value={form.name}
            onChange={(event) => edit({ name: event.currentTarget.value })}
          />
          <Options
            label={w.presence.how}
            value={form.by}
            options={[
              { value: 'webhook', label: w.presence.webhook, hint: w.presence.webhookHint },
              { value: 'mqtt', label: w.mqtt },
            ]}
            onChange={(by) => edit({ by })}
          />
          {form.by === 'mqtt' ? (
            <>
              <BrokerSelect
                brokers={brokers}
                value={form.broker}
                onChange={(broker) => edit({ broker })}
                w={w}
                o={o}
              />
              <TextField
                label={w.topic}
                autoCapitalize="none"
                value={form.topic}
                onChange={(event) => edit({ topic: event.currentTarget.value })}
              />
              <TextField
                label={w.presence.home}
                autoCapitalize="none"
                maxLength={64}
                value={form.home}
                onChange={(event) => edit({ home: event.currentTarget.value })}
              />
              <TextField
                label={w.presence.away}
                autoCapitalize="none"
                maxLength={64}
                value={form.away}
                onChange={(event) => edit({ away: event.currentTarget.value })}
              />
            </>
          ) : null}
          <TextField
            label={w.presence.fresh}
            inputMode="numeric"
            value={form.fresh}
            onChange={(event) => edit({ fresh: event.currentTarget.value })}
          />
          {problem ? (
            <p role="alert" className={s.error}>
              {problem}
            </p>
          ) : null}
          {change.preview || change.busy || change.problem ? null : (
            <div className={s.actions}>
              <button type="submit" hidden />
              <Button
                onClick={() => {
                  setForm(null);
                  change.clear();
                }}
              >
                {c.cancel}
              </Button>
              <Button primary onClick={() => submit()}>
                {w.check}
              </Button>
            </div>
          )}
        </form>
      ) : once ? null : (
        <div>
          <MoreButton
            disabled={!!change.busy}
            onClick={() => {
              change.clear();
              setForm(presenceForm());
            }}
          >
            {fillWords(w.presence.add, { name })}
          </MoreButton>
        </div>
      )}
      {mine ? <Asked change={change} w={w} o={o} /> : null}
      {once ? <Once once={once} w={w} done={change.clear} /> : null}
    </div>
  );
}
