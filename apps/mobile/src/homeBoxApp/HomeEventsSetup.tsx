/**
 * What can start a routine besides Home's own devices, on the phone's Automations tab (Home API 2.60): add a calendar,
 * a webhook, an MQTT message or a camera, listen for a message, and switch one off or remove it. Each change is checked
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
  icsAgainText,
  icsText,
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
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import {
  AccessNote,
  ChangeOutcome,
  Identities,
  localInput,
  Options,
  Pick,
  Plain,
  Quiet,
  SecretInput,
  SetupCard,
  TickList,
  useHidden,
} from './HomeConnectionParts';
import type { HomeBoxHere } from './here';
import { FieldLabel, PlainButton } from './parts';
import { Note } from './setupNote';

type Change = SetupChangeHook<'events.setup'>;
interface Part {
  here: HomeBoxHere;
  setup: EventsSetup;
  w: EventsSetupWords;
  o: HomeViewOptions;
}

/** Nothing for anyone but the owner, and nothing new on a box that doesn't have it. */
export function HomeEventsSetup({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const setup = useEventsSetup(here);
  const w = eventsSetupWords(o.locale);
  const c = connectionsWords(o.locale);
  const [form, setForm] = useState<EventForm | null>(null);
  const [picking, setPicking] = useState(false);
  if (here.role !== 'owner' || (!setup.ready && !(setup.seen && setup.access !== 'older'))) return null;
  const { change, list } = setup;
  const once = change.saved?.once ?? null;
  // The key arrived with the first answer only. A repeated question can't bring it.
  const webhook = change.change?.kind === 'add' && change.change.spec.kind === 'webhook';
  const lost = !once && !!change.saved?.again && (webhook || change.change?.kind === 'rotate');
  const row = change.saved?.row ?? null;
  const held = list?.sources.some((x) => x.state === 'held') ?? false;
  const open = !!form || !!once;
  return (
    <SetupCard title={w.title} sub={w.lead} testID="events-setup">
      <AccessNote access={setup.access} w={c} />
      {setup.failed ? (
        <>
          <Note warn live>
            {c.access.failed}
          </Note>
          <Button variant="secondary" label={c.access.retry} onPress={setup.refresh} />
        </>
      ) : null}
      {held && !change.preview ? (
        <>
          <Note warn testID="events-held">
            {w.heldLead}
          </Note>
          <Button
            label={w.useAgain}
            disabled={!setup.ready || !!change.busy}
            onPress={() => change.ask({ kind: 'resume' })}
          />
        </>
      ) : null}
      {picking ? (
        <>
          <Options
            label={w.addTitle}
            value={null}
            options={EVENT_KINDS.map((kind) => ({
              value: kind,
              label: w[kind],
              hint: kind === 'mqtt' ? w.buttonsFirst : null,
            }))}
            onChange={(kind) => {
              setPicking(false);
              setForm(eventForm(kind));
            }}
          />
          <Button variant="secondary" label={c.cancel} onPress={() => setPicking(false)} />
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
      {once ? <Once once={once} w={w} o={o} done={change.clear} /> : null}
      {lost && row ? (
        <>
          <Note warn live testID="events-lost-key">
            {w.lostKey}
          </Note>
          <Button label={w.rotate} onPress={() => change.ask({ kind: 'rotate', source: row.source })} />
        </>
      ) : null}
      {list && !list.sources.length && !open && !picking ? <Quiet>{w.empty}</Quiet> : null}
      {list?.sources.map((x) => (
        <Source
          key={x.source}
          here={here}
          setup={setup}
          w={w}
          o={o}
          row={x}
          busy={open || !!change.busy || !setup.ready}
          edit={() => {
            change.clear();
            setForm(eventForm(x.kind, x));
          }}
        />
      ))}
      {open || picking ? null : (
        <Button
          label={w.add}
          variant={list?.sources.length ? 'secondary' : 'primary'}
          disabled={!setup.ready || !!change.busy}
          onPress={() => {
            change.clear();
            setPicking(true);
          }}
        />
      )}
    </SetupCard>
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
  const theme = useTheme();
  const view = eventRowView(row, o);
  const { change } = setup;
  const listen = useEventListen(here, row.source);
  const { state } = listen;
  const answer = state.is === 'on' ? state.answer : null;
  const said =
    state.is === 'failed'
      ? connectionsWords(o.locale).access.failed
      : state.is === 'ended'
        ? w.listenEnd
        : state.is === 'on'
          ? answer?.heard
            ? eventHeardText(answer.heard, w, o)
            : answer?.refused
              ? w.refused
              : w.listening
          : null;
  const [more, setMore] = useState(false);
  return (
    <View
      testID={`event-source-${row.kind}`}
      style={{ gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}
    >
      <View style={{ gap: 1 }}>
        <Plain bold>{view.name}</Plain>
        <Quiet>{view.detail}</Quiet>
        <Quiet warn={view.attention}>{`${view.state} · ${view.use}`}</Quiet>
        {view.again ? <Quiet warn={view.attention}>{view.again}</Quiet> : null}
      </View>
      {said ? <Quiet live>{said}</Quiet> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {row.kind === 'webhook' || row.kind === 'mqtt' ? (
          <PlainButton
            label={w.listen}
            accessibilityLabel={`${w.listen} · ${row.name}`}
            disabled={busy || row.state !== 'ready' || (state.is === 'on' && !answer?.heard)}
            onPress={listen.start}
          />
        ) : null}
        <PlainButton
          label={w.edit}
          accessibilityLabel={`${w.edit} · ${row.name}`}
          expanded={more}
          onPress={() => setMore(!more)}
        />
      </View>
      {more ? (
        <View style={{ gap: 8 }}>
          <PlainRow label={w.edit} name={row.name} disabled={busy} run={edit} />
          {row.kind === 'webhook' ? (
            <PlainRow
              label={w.rotate}
              name={row.name}
              disabled={busy}
              run={() => change.ask({ kind: 'rotate', source: row.source })}
            />
          ) : null}
          {row.state === 'held' ? null : (
            <PlainRow
              label={row.state === 'off' ? w.on : w.off}
              name={row.name}
              disabled={busy}
              run={() => change.ask({ kind: 'switch', source: row.source, on: row.state === 'off' })}
            />
          )}
          <PlainRow
            danger
            label={w.remove}
            name={row.name}
            disabled={busy}
            run={() => change.ask({ kind: 'remove', source: row.source })}
          />
        </View>
      ) : null}
    </View>
  );
}

function PlainRow({
  label,
  name,
  disabled,
  danger = false,
  run,
}: {
  label: string;
  name: string;
  disabled: boolean;
  danger?: boolean;
  run: () => void;
}) {
  return (
    <View style={{ flexDirection: 'row' }}>
      <PlainButton
        label={label}
        accessibilityLabel={`${label}: ${name}`}
        danger={danger}
        disabled={disabled}
        onPress={run}
      />
    </View>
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
      {change.busy === 'preview' ? <Quiet live>{c.check.busy}</Quiet> : null}
      {preview ? (
        <View style={{ gap: 12 }} testID={`events-preview-${asked?.kind}`}>
          <FieldLabel>{w.checkTitle}</FieldLabel>
          {asked?.kind === 'rotate' ? <Quiet warn>{w.rotateWarn}</Quiet> : null}
          {preview.anyone ? <Note warn>{w.anyone}</Note> : null}
          {preview.next.length ? <Plain>{`${w.nextTimes}: ${eventNextText(preview.next, o)}`}</Plain> : null}
          {(['starts', 'loses'] as const).map((effect) => {
            const rules = preview.rules.filter((r) => r.effect === effect);
            return rules.length ? (
              <Quiet key={effect} warn={effect === 'loses'}>
                {`${w[effect]}: ${rules.map((r) => r.name).join(', ')}`}
              </Quiet>
            ) : null;
          })}
          {asked?.kind === 'add' ? <Quiet>{w.none}</Quiet> : null}
          <Button label={yes} busy={change.busy === 'confirm'} onPress={change.confirm} />
          <Button variant="secondary" label={c.cancel} disabled={!!change.busy} onPress={change.clear} />
        </View>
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

/** The one time a webhook's key is on screen. */
function Once({
  once,
  w,
  o,
  done,
}: {
  once: EventOnce;
  w: EventsSetupWords;
  o: HomeViewOptions;
  done: () => void;
}) {
  const theme = useTheme();
  const [leaving, setLeaving] = useState(false);
  const rows = [
    { name: w.address, value: once.url },
    ...(once.secret ? [{ name: w.key, value: once.secret }] : []),
  ];
  return (
    <View
      testID="event-once"
      style={{ gap: 12, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2 }}
    >
      <Plain bold>{w.once}</Plain>
      {rows.map((r) => (
        <View key={r.name} style={{ gap: 6 }}>
          <Quiet>{r.name}</Quiet>
          <Text size={13} lh={1.5} mono>
            {r.value}
          </Text>
          <Button
            variant="secondary"
            label={w.copy}
            accessibilityLabel={`${w.copy} · ${r.name}`}
            onPress={() => void copyToClipboard(r.value, w.copyDone, o.locale)}
          />
        </View>
      ))}
      <Quiet warn={once.auth === 'address'}>
        {once.auth === 'address' ? w.auth.addressWarn : once.auth === 'key' ? w.header : w.authHint.signed}
      </Quiet>
      <Quiet>{w.local}</Quiet>
      {leaving ? (
        <Quiet warn live>
          {w.leaveWarn}
        </Quiet>
      ) : null}
      <Button label={w.copied} onPress={done} />
      <Button variant="secondary" label={w.leave} onPress={() => (leaving ? done() : setLeaving(true))} />
    </View>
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
  const submit = (agreed: AgreedTo = null) => {
    const made = eventChangeOf(form, form.calendar === 'server' ? login : null, agreed);
    if ('problem' in made) return setProblem(eventFormProblemText(made.problem, w, o.locale));
    setProblem(null);
    // It leaves its field as it goes out. Until the owner agreed it goes nowhere, so it stays in there.
    if (agreed) login.take();
    change.ask(made.change);
  };
  return (
    <View style={{ gap: 14 }} testID={`event-form-${form.kind}`}>
      <Plain bold>{w[form.kind]}</Plain>
      <FormField
        {...localInput}
        autoCapitalize="sentences"
        label={w.name}
        maxLength={80}
        value={form.name}
        onChangeText={(name) => edit(eventNamed(form, name))}
      />
      {form.source ? null : (
        <FormField
          {...localInput}
          label={w.word}
          hint={w.wordHint}
          maxLength={40}
          value={form.word}
          onChangeText={(word) => edit({ word, ownWord: true })}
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
      {form.kind === 'webhook' && !form.source ? (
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
      ) : null}
      {form.kind === 'mqtt' ? <Mqtt here={here} form={form} edit={edit} w={w} o={o} /> : null}
      {form.kind === 'camera' ? (
        <CameraFields here={here} form={form} edit={edit} w={w} o={o} wrong={wrongKinds} />
      ) : null}
      {problem ? (
        <Quiet warn live>
          {problem}
        </Quiet>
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
          agree={submit}
          stop={change.clear}
          again={() => submit()}
        />
      ) : change.preview || change.busy || (change.problem && !wrongKinds) ? (
        <Asked change={change} w={w} o={o} />
      ) : (
        <>
          <Button label={w.check} disabled={!setup.ready} onPress={() => submit()} />
          <Button variant="secondary" label={c.cancel} onPress={close} />
        </>
      )}
    </View>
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
  /** The login is in its field. It isn't after it was sent, or after the app left the front. */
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
  return (
    <View style={{ gap: 14 }} testID="events-answers">
      {warning ? (
        <Note warn live>
          {warning}
        </Note>
      ) : null}
      {who ? (
        <>
          <View accessibilityLiveRegion="polite" style={{ gap: 6 }}>
            <Plain bold>{c.identity.title}</Plain>
            <Plain>{who.lead}</Plain>
          </View>
          <Identities sides={who.sides} w={c} o={o} />
          {who.plain ? <Note warn>{who.plain}</Note> : null}
          {typed ? null : (
            <Quiet warn live>
              {cleared ? c.login.cleared : w.loginAgain}
            </Quiet>
          )}
          <Button label={w.who.agree} disabled={!typed || !ready} onPress={() => agree(answers.identity)} />
        </>
      ) : (
        <Button label={c.access.retry} disabled={!ready} onPress={again} />
      )}
      <Button variant="secondary" label={who ? c.identity.no : c.cancel} onPress={stop} />
    </View>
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
          <Pick
            label={w.household}
            value={form.dashboard}
            options={[
              { value: '', label: c.choose.none },
              ...dashboards.map((d) => ({ value: d.id as string, label: d.name })),
            ]}
            onChange={(dashboard) => edit({ dashboard })}
          />
        ) : (
          <Quiet>{w.noDashboard}</Quiet>
        )
      ) : null}
      {form.calendar === 'file' ? (
        <View style={{ gap: 8 }}>
          <Button
            variant="secondary"
            label={w.pickFile}
            onPress={async () => {
              // The picker loads with the press: most people never open this form.
              const { chooseCalendarFile } = await import('./HomeEventsSetupFile');
              const read = await chooseCalendarFile(timeZone ?? 'UTC');
              if (read === null) return;
              setBad(read === 'bad');
              edit({ file: read === 'bad' ? null : read });
            }}
          />
          {bad ? (
            <Quiet warn live>
              {w.badFile}
            </Quiet>
          ) : null}
          {form.file ? (
            <>
              {icsText(form.file, o).map((line) => (
                <Quiet key={line} live>
                  {line}
                </Quiet>
              ))}
              <Quiet>{icsAgainText(form.file, o)}</Quiet>
            </>
          ) : null}
        </View>
      ) : null}
      {form.calendar === 'server' ? (
        <>
          <FormField
            {...localInput}
            label={c.where.address}
            keyboardType="numbers-and-punctuation"
            value={form.address}
            onChangeText={(address) => edit({ address })}
          />
          <FormField
            {...localInput}
            label={c.where.port}
            keyboardType="number-pad"
            value={form.port}
            onChangeText={(port) => edit({ port })}
          />
          <FormField
            {...localInput}
            label={w.path}
            hint={w.badPath}
            value={form.path}
            onChangeText={(path) => edit({ path })}
          />
          <Quiet>{form.source ? w.loginAgain : w.loginOptional}</Quiet>
          <FormField
            {...localInput}
            label={c.login.username}
            maxLength={64}
            value={login.username}
            onChangeText={login.setUsername}
          />
          <SecretInput label={c.login.password} error={refused} login={login} w={c} />
        </>
      ) : null}
    </>
  );
}

function BrokerPick({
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
  if (!brokers.length && value !== 'box') return <Quiet>{w.noBroker}</Quiet>;
  return (
    <Pick
      label={w.broker}
      value={value}
      options={[
        { value: '', label: c.choose.none },
        // Only a source that already had it: the app never offers the box's own socket.
        ...(value === 'box' ? [{ value: 'box', label: c.choose.boxBroker }] : []),
        ...brokers.map((b) => ({ value: b.connection as string, label: b.name })),
      ]}
      onChange={onChange}
    />
  );
}
const useBrokers = (here: HomeBoxHere) =>
  useConnections(here, here.state.phase === 'open').data?.connections.filter((x) => x.family === 'mqtt') ??
  [];

function Mqtt({ here, form, edit, w, o }: Fields) {
  const brokers = useBrokers(here);
  return (
    <>
      <Quiet>{w.buttonsFirst}</Quiet>
      <BrokerPick brokers={brokers} value={form.broker} onChange={(broker) => edit({ broker })} w={w} o={o} />
      <FormField
        {...localInput}
        label={w.topic}
        maxLength={256}
        value={form.topic}
        onChangeText={(topic) => edit({ topic })}
      />
      <FormField
        {...localInput}
        label={w.payload}
        hint={w.payloadHint}
        value={form.payload}
        onChangeText={(payload) => edit({ payload })}
      />
    </>
  );
}

function CameraFields({ here, form, edit, w, o, wrong }: Fields & { wrong: boolean }) {
  const c = connectionsWords(o.locale);
  const open = here.state.phase === 'open' ? here.state : null;
  const cameras = useHomeCameras(here.app, {
    version: open?.api ?? here.version ?? null,
    role: here.role,
    route: open?.route ?? null,
    connected: !!open,
  });
  const { kinds, areas } = eventCameraWords(o.locale);
  const rows = cameras.rows ?? [];
  if (!rows.length) return <Quiet>{w.noCamera}</Quiet>;
  return (
    <>
      <Pick
        label={w.camera}
        value={form.camera}
        options={[
          { value: '', label: c.choose.none },
          ...rows.map((r) => ({ value: `${r.source} ${r.camera}`, label: r.name })),
        ]}
        onChange={(camera) => edit({ camera })}
      />
      {form.camera ? (
        <>
          <TickList
            label={w.cameraEvents}
            error={wrong ? w.cameraKinds : null}
            all={EVENT_CAMERA_KINDS}
            names={(e) => kinds[e]}
            chosen={form.events}
            onChange={(e, on) => edit({ events: toggled(form.events, e, on) })}
          />
          <TickList
            label={w.areas}
            all={EVENT_AREAS}
            names={(a) => areas[a]}
            chosen={form.areas}
            onChange={(a, on) => edit({ areas: toggled(form.areas, a, on) })}
          />
        </>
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
  o,
}: {
  here: HomeBoxHere;
  setup: EventsSetup;
  person: string;
  name: string;
  o: HomeViewOptions;
}) {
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
    (asked?.kind === 'remove' && rows.some((r) => r.input === asked.source));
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
  const submit = () => {
    if (!form) return;
    const made = presenceChangeOf(form, person);
    if ('problem' in made) {
      const why = made.problem;
      return setProblem(why === 'differ' || why === 'badFresh' ? w.presence[why] : w[why]);
    }
    change.ask(made.change);
  };
  return (
    <View style={{ gap: 12 }} testID={`presence-setup-${person}`}>
      {rows.length ? <FieldLabel>{fillWords(w.presence.title, { name })}</FieldLabel> : null}
      {rows.map((r) => (
        <View key={r.input} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Plain bold>{r.name}</Plain>
            <Quiet>{presenceRowText(r, w)}</Quiet>
          </View>
          <PlainButton
            grow={false}
            label={w.remove}
            accessibilityLabel={`${w.remove} · ${r.name}`}
            disabled={!!change.busy}
            onPress={() => change.ask({ kind: 'remove', source: r.input })}
          />
        </View>
      ))}
      {form ? (
        <>
          <Quiet>{fillWords(w.presence.lead, { name })}</Quiet>
          <FormField
            {...localInput}
            autoCapitalize="sentences"
            label={w.name}
            maxLength={80}
            value={form.name}
            onChangeText={(next) => edit({ name: next })}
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
              <BrokerPick
                brokers={brokers}
                value={form.broker}
                onChange={(broker) => edit({ broker })}
                w={w}
                o={o}
              />
              <FormField
                {...localInput}
                label={w.topic}
                value={form.topic}
                onChangeText={(topic) => edit({ topic })}
              />
              <FormField
                {...localInput}
                label={w.presence.home}
                maxLength={64}
                value={form.home}
                onChangeText={(home) => edit({ home })}
              />
              <FormField
                {...localInput}
                label={w.presence.away}
                maxLength={64}
                value={form.away}
                onChangeText={(away) => edit({ away })}
              />
            </>
          ) : null}
          <FormField
            {...localInput}
            label={w.presence.fresh}
            keyboardType="number-pad"
            value={form.fresh}
            onChangeText={(fresh) => edit({ fresh })}
          />
          {problem ? (
            <Quiet warn live>
              {problem}
            </Quiet>
          ) : null}
          {change.preview || change.busy || change.problem ? null : (
            <>
              <Button label={w.check} onPress={submit} />
              <Button
                variant="secondary"
                label={c.cancel}
                onPress={() => {
                  setForm(null);
                  change.clear();
                }}
              />
            </>
          )}
        </>
      ) : once ? null : (
        <Button
          variant="quiet"
          wrap
          label={fillWords(w.presence.add, { name })}
          disabled={!!change.busy}
          onPress={() => {
            change.clear();
            setForm(presenceForm());
          }}
        />
      )}
      {mine ? <Asked change={change} w={w} o={o} /> : null}
      {once ? <Once once={once} w={w} o={o} done={change.clear} /> : null}
    </View>
  );
}
