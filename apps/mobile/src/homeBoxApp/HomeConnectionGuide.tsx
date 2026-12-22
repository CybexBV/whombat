/**
 * Connecting one thing on the phone (Home API 2.60): where it is, who answers, the login, what to use of it, the check
 * and the save. The steps are `useConnectionGuide`'s; this draws the one it is at. A login is only in its own field: it
 * is emptied as it is sent, when the app leaves the front and when the form closes.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  CONNECTION_LOGINS,
  type ConnectionFamily,
  type ConnectionGuideStart,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsWords,
  connectionAsksName,
  connectionChangeProblemText,
  connectionChoiceProblem,
  connectionDay,
  connectionGuideProblemText,
  connectionHasPort,
  connectionIdentityText,
  connectionLoginHint,
  connectionLoginOf,
  connectionNeedsUnderstood,
  connectionOptionWords,
  connectionPreviewView,
  connectionRiskLines,
  connectionSecretLabel,
  connectionsWords,
  connectionWithTls,
  type FoundItem,
  fillWords,
  fingerprintGroups,
  type ItemChoice,
  isCameraFamily,
  isPlayerFamily,
  toggled,
} from '@whombat/client/home-box-app';
import {
  type ConnectionGuideHook,
  useConnectionCameras,
  useConnectionGuide,
  useConnectionsFound,
  useLoginFields,
} from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, View } from 'react-native';
import { DashSlider } from '../screens/homeBox/dashboards/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import {
  AccessNote,
  ChangeOutcome,
  localInput,
  Pick,
  Plain,
  Quiet,
  SecretInput,
  SetupCard,
  TickList,
  TickRow,
  useHidden,
} from './HomeConnectionParts';
import type { HomeBoxHere } from './here';
import { FieldLabel, foldIcon, PlainButton } from './parts';
import { Note } from './setupNote';

/** Where a person goes on after connecting something. */
export interface ConnectionNext {
  /** `camera`: the one to fill in, as camera access names it. */
  access(camera: string | null): void;
  routine(): void;
  player(): void;
  devices(family: 'mqtt' | 'esphome'): void;
  /** Frigate needs a broker first. */
  broker(): void;
}
export interface ConnectionChoices {
  rooms: readonly { id: string; name: string }[];
  screens: readonly { value: string; name: string; room: string | null }[];
  brokers: readonly ConnectionRow[];
}
interface Props {
  here: HomeBoxHere;
  family: ConnectionFamily;
  start: ConnectionGuideStart;
  choices: ConnectionChoices;
  next: ConnectionNext;
  o: HomeViewOptions;
  close: () => void;
}
interface Step extends Props {
  g: ConnectionGuideHook;
  w: ConnectionsWords;
  busy: boolean;
}

/** A screen reader starts a step at its title, never at a button that saves. */
function useStepFocus(step: string) {
  const start = useRef<View>(null);
  const before = useRef(step);
  useEffect(() => {
    if (before.current === step) return;
    before.current = step;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      const node = on && start.current ? findNodeHandle(start.current) : null;
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
  }, [step]);
  return start;
}

export function HomeConnectionGuide(props: Props) {
  const { here, family, start, o } = props;
  const w = connectionsWords(o.locale);
  const g = useConnectionGuide(here, family, start, o.locale);
  const head = useStepFocus(g.step);
  const step = { ...props, g, w, busy: !!g.busy || !!g.change.busy || g.access !== 'ready' };
  const problem = connectionGuideProblemText(g, family, w);
  const title = {
    where: family === 'home_screen' ? w.where.which : w.where.title,
    identity: w.identity.title,
    signIn: w.login.title,
    choose: isCameraFamily(family)
      ? w.choose.cameras
      : isPlayerFamily(family)
        ? w.choose.players
        : w.choose.title,
    check: w.check.title,
    done: g.change.undone
      ? w.undone
      : fillWords(w.saved, { name: g.change.saved?.connection?.name ?? w.family[family] }),
  }[g.step];
  return (
    <View ref={head} accessibilityLabel={title}>
      <SetupCard title={title} testID={`connection-${g.step}`}>
        <AccessNote access={g.access} w={w} />
        {problem ? (
          <Note warn live testID="guide-problem">
            {problem}
          </Note>
        ) : null}
        {g.busy ? (
          <Quiet live>
            {g.busy === 'begin' && g.where.address
              ? fillWords(w.busy.begin, { address: g.where.address })
              : g.busy === 'load'
                ? w.access.loading
                : w.login.busy}
          </Quiet>
        ) : null}
        {g.step === 'where' && g.busy !== 'load' ? <Where {...step} /> : null}
        {g.step === 'identity' ? <Identity {...step} /> : null}
        {g.step === 'signIn' ? <SignIn {...step} /> : null}
        {g.step === 'choose' && g.settings ? <Choose {...step} settings={g.settings} /> : null}
        {g.step === 'check' ? <CheckStep {...step} /> : null}
        {g.step === 'done' ? <Done {...step} /> : null}
      </SetupCard>
    </View>
  );
}

function Where({ here, family, start, choices, g, w, busy }: Step) {
  const { where, problem } = g;
  const theme = useTheme();
  const found = useConnectionsFound(here, family, start.kind === 'add' && g.access === 'ready');
  const wrong = problem?.is === 'where' ? problem.why : null;
  const go = () => void g.guide.begin();
  if (family === 'home_screen') {
    if (!choices.screens.length) return <Plain>{w.where.whichEmpty}</Plain>;
    const { screen } = where;
    return (
      <>
        <Pick
          label={w.where.which}
          hint={w.where.whichHint}
          value={screen?.value ?? ''}
          options={[
            { value: '', label: w.choose.none },
            ...choices.screens.map((x) => ({
              value: x.value,
              label: [x.name, x.room].filter(Boolean).join(' · '),
            })),
          ]}
          onChange={(value) =>
            g.guide.setWhere({
              ...where,
              screen: value ? { value, media: screen?.media ?? 'projection_screen' } : null,
            })
          }
        />
        {screen ? (
          <Pick
            label={w.where.kind}
            value={screen.media}
            options={(['projection_screen', 'tv', 'projector'] as const).map((m) => ({
              value: m,
              label: w.where.kinds[m],
            }))}
            onChange={(media) => g.guide.setWhere({ ...where, screen: { ...screen, media } })}
          />
        ) : null}
        <Button label={w.where.look} disabled={busy || !screen} onPress={go} />
      </>
    );
  }
  const rows = found.data ?? [];
  return (
    <>
      {rows.length ? (
        <View style={{ gap: 4 }}>
          <FieldLabel>{w.where.found}</FieldLabel>
          {rows.map((d) => (
            <View
              key={d.discovery}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={14.5} weight={600}>
                  {d.name}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {[d.model, d.address].filter(Boolean).join(' · ')}
                </Text>
              </View>
              {d.connection ? (
                <Quiet>{w.where.already}</Quiet>
              ) : (
                <PlainButton
                  grow={false}
                  label={w.where.look}
                  accessibilityLabel={`${w.where.look} · ${d.name} · ${d.address}`}
                  disabled={busy}
                  onPress={() => {
                    g.guide.setWhere({ ...where, address: d.address });
                    go();
                  }}
                />
              )}
            </View>
          ))}
          <View style={{ paddingTop: 8 }}>
            <FieldLabel>{w.where.manual}</FieldLabel>
          </View>
        </View>
      ) : null}
      <FormField
        {...localInput}
        label={w.where.address}
        hint={w.where.addressHint}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        keyboardType="numbers-and-punctuation"
        value={where.address}
        onChangeText={(address) => g.guide.setWhere({ ...where, address })}
      />
      {connectionHasPort(family) ? (
        <>
          <TickRow
            label={w.where.tls}
            hint={where.tls ? null : w.where.tlsOff}
            checked={where.tls}
            onChange={(tls) => g.guide.setWhere(connectionWithTls(family, where, tls))}
            testID="connection-tls"
          />
          <FormField
            {...localInput}
            label={w.where.port}
            error={wrong === 'badPort' ? w.where.badPort : null}
            keyboardType="number-pad"
            value={where.port}
            onChangeText={(port) => g.guide.setWhere({ ...where, port })}
          />
        </>
      ) : null}
      <Button
        label={w.where.look}
        variant={rows.length ? 'secondary' : 'primary'}
        disabled={busy || !where.address.trim()}
        onPress={go}
      />
    </>
  );
}

function Identity({ g, w, o, busy }: Step) {
  const theme = useTheme();
  const [shown, show] = useState(false);
  const { draft, saved } = g;
  if (!draft) return null;
  const { identity } = draft;
  const before = draft.identityChanged ? saved?.identity : null;
  const sides = [
    ...(before ? [{ key: 'old', label: w.identity.old, identity: before }] : []),
    { key: 'new', label: before ? w.identity.new : null, identity },
  ];
  return (
    <>
      {draft.identityChanged ? <Plain>{w.identity.changed}</Plain> : null}
      {identity.kind === 'certificate' && !draft.identityChanged ? (
        <Plain>{fillWords(w.identity.certificate, { address: draft.address ?? '' })}</Plain>
      ) : null}
      {sides.map((side) => (
        <View
          key={side.key}
          style={{ gap: 4, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2 }}
        >
          {side.label ? <Quiet>{side.label}</Quiet> : null}
          <Plain bold>{connectionIdentityText(side.identity, w)}</Plain>
          {side.identity.kind === 'certificate' ? (
            <>
              <Quiet>{fillWords(w.identity.until, { date: connectionDay(side.identity.until, o) })}</Quiet>
              {shown ? (
                <Text size={12.5} lh={1.7} mono selectable>
                  {fingerprintGroups(side.identity.fingerprint).join(' ')}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ))}
      {sides.some((x) => x.identity.kind === 'certificate') ? (
        <>
          <Button
            variant="secondary"
            label={shown ? w.identity.hide : w.identity.show}
            onPress={() => show(!shown)}
          />
          {shown ? <Quiet>{w.identity.compare}</Quiet> : null}
        </>
      ) : null}
      <Button label={w.identity.yes} disabled={busy} onPress={() => void g.guide.accept()} />
      <Button variant="secondary" label={w.identity.no} disabled={busy} onPress={g.guide.reject} />
    </>
  );
}

function SignIn({ family, g, w, busy }: Step) {
  const login = useLoginFields();
  const [wrong, setWrong] = useState<'both' | 'badKey' | null>(null);
  useHidden(login.hide);
  if (CONNECTION_LOGINS[family].kind === 'none')
    return (
      <>
        <Button
          label={w.access.retry}
          disabled={busy}
          onPress={() => void g.guide.signIn({ kind: 'none' })}
        />
        <Button variant="secondary" label={w.back} disabled={busy} onPress={g.guide.startAgain} />
      </>
    );
  const submit = () => {
    if (busy) return;
    const made = connectionLoginOf(family, login);
    if ('problem' in made) return setWrong(made.problem);
    setWrong(null);
    login.take();
    void g.guide.signIn(made.login);
  };
  const { optional } = CONNECTION_LOGINS[family];
  const hint = [connectionLoginHint(family, w), optional ? w.login.optional : null].filter(Boolean).join(' ');
  return (
    <>
      {hint ? <Plain>{hint}</Plain> : null}
      {g.draft?.identity.kind === 'plain' && (family === 'mqtt' || family === 'onvif') ? (
        <Quiet warn>{w.login.plain}</Quiet>
      ) : null}
      {login.cleared ? (
        <Quiet warn live>
          {w.login.cleared}
        </Quiet>
      ) : null}
      {connectionAsksName(family) ? (
        <FormField
          {...localInput}
          label={w.login.username}
          maxLength={64}
          value={login.username}
          onChangeText={login.setUsername}
        />
      ) : null}
      <SecretInput
        label={connectionSecretLabel(family, w)}
        hint={w.login.kept}
        error={wrong ? w.login[wrong] : null}
        login={login}
        w={w}
      />
      <Button label={w.login.send} disabled={busy} onPress={submit} />
      <Button variant="secondary" label={w.back} disabled={busy} onPress={g.guide.back} />
    </>
  );
}

function Choose({
  family,
  start,
  choices,
  next,
  g,
  w,
  o,
  busy,
  settings,
  close,
}: Step & { settings: ConnectionSettings }) {
  const [tried, setTried] = useState(false);
  const wrong = connectionChoiceProblem(family, settings, w);
  const cameras = isCameraFamily(family);
  const items = cameras || isPlayerFamily(family);
  const chosen = new Map(settings.items.map((i) => [i.item, i]));
  const offline = start.kind === 'change' && !g.draft;
  return (
    <>
      <FormField
        {...localInput}
        autoCapitalize="sentences"
        label={w.choose.name}
        maxLength={80}
        value={settings.name}
        onChangeText={(name) => g.guide.edit({ ...settings, name })}
      />
      {cameras ? <Quiet>{w.choose.nobody}</Quiet> : null}
      {items
        ? g.found.map((f) =>
            f.kind === 'devices' ? null : (
              <Item
                key={f.item}
                found={f}
                choice={chosen.get(f.item) ?? null}
                rooms={choices.rooms}
                stream={family === 'unifi_protect'}
                w={w}
                o={o}
                tick={(on) => g.guide.tick(f.item, on)}
                change={(item) =>
                  g.guide.edit({
                    ...settings,
                    items: settings.items.map((i) => (i.item === item.item ? item : i)),
                  })
                }
              />
            ),
          )
        : null}
      {family === 'frigate' ? (
        <Pick
          label={w.choose.broker}
          hint={settings.broker ? null : w.choose.noBroker}
          value={settings.broker ?? ''}
          options={[
            { value: '', label: w.choose.none },
            ...(settings.broker === 'box' ? [{ value: 'box', label: w.choose.boxBroker }] : []),
            ...choices.brokers.map((b) => ({ value: b.connection, label: b.name })),
          ]}
          onChange={(value) => {
            const { broker: _broker, ...rest } = settings;
            g.guide.edit(value ? { ...rest, broker: value } : rest);
          }}
        />
      ) : null}
      {family === 'frigate' && !choices.brokers.length && settings.broker !== 'box' ? (
        <Button variant="secondary" label={w.choose.addBroker} onPress={next.broker} />
      ) : null}
      {tried && wrong ? (
        <Quiet warn live>
          {wrong}
        </Quiet>
      ) : null}
      <Button
        label={w.check.review}
        disabled={busy}
        onPress={() => {
          setTried(true);
          if (!wrong) g.guide.check();
        }}
      />
      {g.saved && !g.draft && family !== 'home_screen' && items ? (
        <Button
          variant="secondary"
          label={w.choose.lookAgain}
          disabled={busy}
          onPress={() => void g.guide.lookAgain()}
        />
      ) : null}
      <Button
        variant="secondary"
        label={offline ? w.cancel : w.back}
        disabled={busy}
        onPress={offline ? close : g.guide.back}
      />
    </>
  );
}

type Found = Exclude<FoundItem, { kind: 'devices' }>;

function Item({
  found,
  choice,
  rooms,
  stream,
  w,
  o,
  tick,
  change,
}: {
  found: Found;
  choice: ItemChoice | null;
  rooms: ConnectionChoices['rooms'];
  stream: boolean;
  w: ConnectionsWords;
  o: HomeViewOptions;
  tick: (on: boolean) => void;
  change: (item: ItemChoice) => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const homeless = choice?.kind === 'player' && !choice.room;
  // What it still needs is in sight at once.
  useEffect(() => {
    if (homeless) setOpen(true);
  }, [homeless]);
  const name = choice?.name || found.name;
  return (
    <View
      testID={`connection-item-${found.kind}`}
      style={{ gap: 10, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 6 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <TickRow
          bold
          label={name}
          hint={found.kind === 'camera' ? (found.connected ? null : w.choose.offline) : found.model}
          checked={!!choice}
          onChange={(on) => {
            tick(on);
            if (!on) setOpen(false);
          }}
        />
        {choice ? (
          <PlainButton
            grow={false}
            label={w.page.settings}
            after={foldIcon(open)}
            expanded={open}
            accessibilityLabel={fillWords(w.choose.options, { name })}
            onPress={() => setOpen(!open)}
          />
        ) : null}
      </View>
      {choice && open ? (
        <View style={{ gap: 14, paddingBottom: 10 }}>
          <FormField
            {...localInput}
            autoCapitalize="sentences"
            label={w.choose.name}
            maxLength={80}
            value={choice.name}
            onChangeText={(next) => change({ ...choice, name: next })}
          />
          {choice.kind === 'camera' && found.kind === 'camera' ? (
            <CameraOptions choice={choice} found={found} stream={stream} w={w} o={o} change={change} />
          ) : null}
          {choice.kind === 'player' && found.kind === 'player' ? (
            <PlayerOptions choice={choice} found={found} rooms={rooms} w={w} change={change} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function CameraOptions({
  choice,
  found,
  stream,
  w,
  o,
  change,
}: {
  choice: Extract<ItemChoice, { kind: 'camera' }>;
  found: Extract<Found, { kind: 'camera' }>;
  stream: boolean;
  w: ConnectionsWords;
  o: HomeViewOptions;
  change: (item: ItemChoice) => void;
}) {
  const { events, qualities } = connectionOptionWords(o.locale);
  return (
    <>
      <TickList
        label={w.choose.events}
        all={found.events}
        names={(e) => events[e]}
        chosen={choice.events}
        onChange={(e, on) => change({ ...choice, events: toggled(choice.events, e, on) })}
      />
      {found.doorbell ? (
        <TickRow
          label={w.choose.doorbell}
          checked={choice.doorbell}
          onChange={(doorbell) => change({ ...choice, doorbell })}
        />
      ) : null}
      {found.snapshot ? (
        <TickRow
          label={w.choose.snapshot}
          checked={choice.snapshot}
          onChange={(snapshot) => change({ ...choice, snapshot })}
        />
      ) : null}
      <TickList
        label={w.choose.live}
        all={found.liveView}
        names={(q) => qualities[q]}
        chosen={choice.liveView}
        onChange={(q, on) => change({ ...choice, liveView: toggled(choice.liveView, q, on) })}
      />
      <TickList
        label={w.choose.zones}
        all={found.zones}
        names={(z) => z}
        chosen={choice.zones}
        onChange={(z, on) => change({ ...choice, zones: toggled(choice.zones, z, on) })}
      />
      {stream && found.stream.length ? (
        <>
          <TickList
            label={w.choose.stream}
            all={found.stream}
            names={(q) => qualities[q]}
            chosen={choice.stream}
            onChange={(q, on) => change({ ...choice, stream: toggled(choice.stream, q, on) })}
          />
          <Quiet warn={!!choice.stream.length}>{w.choose.streamWarn}</Quiet>
        </>
      ) : null}
    </>
  );
}

function PlayerOptions({
  choice,
  found,
  rooms,
  w,
  change,
}: {
  choice: Extract<ItemChoice, { kind: 'player' }>;
  found: Extract<Found, { kind: 'player' }>;
  rooms: ConnectionChoices['rooms'];
  w: ConnectionsWords;
  change: (item: ItemChoice) => void;
}) {
  const known = rooms.some((r) => r.id === choice.room);
  return (
    <>
      <Pick
        label={w.choose.room}
        value={choice.room}
        options={[
          ...(known ? [] : [{ value: choice.room, label: w.choose.pickRoom }]),
          ...rooms.map((r) => ({ value: r.id, label: r.name })),
        ]}
        onChange={(room) => change({ ...choice, room })}
      />
      {found.can.includes('volume') ? (
        <View style={{ gap: 4 }}>
          <FieldLabel>{`${w.choose.maxVolume} ${choice.maxVolume}%`}</FieldLabel>
          <DashSlider
            label={w.choose.maxVolume}
            value={choice.maxVolume}
            step={5}
            valueText={(v) => `${v}%`}
            onSet={(maxVolume) => change({ ...choice, maxVolume })}
          />
        </View>
      ) : null}
      <Pick
        label={w.choose.permission}
        hint={w.choose.permissionHint}
        value={choice.permission}
        options={(
          ['off', 'ask', ...(choice.permission === 'allowed' ? (['allowed'] as const) : [])] as const
        ).map((p) => ({ value: p, label: w.choose.permissions[p] }))}
        onChange={(permission) => change({ ...choice, permission })}
      />
      <TickRow
        label={w.choose.private}
        hint={w.choose.privateHint}
        checked={choice.private}
        onChange={(on) => change({ ...choice, private: on })}
      />
      <TickList
        label={w.choose.inputs}
        all={found.inputs.map((i) => i.item)}
        names={(item) => [...choice.inputs, ...found.inputs].find((i) => i.item === item)?.name ?? ''}
        chosen={choice.inputs.map((i) => i.item)}
        onChange={(item, on) =>
          change({
            ...choice,
            inputs: on
              ? [...choice.inputs, ...found.inputs.filter((i) => i.item === item)]
              : choice.inputs.filter((i) => i.item !== item),
          })
        }
      />
    </>
  );
}

function CheckStep({ family, g, w, o, busy }: Step) {
  const { change, draft, saved } = g;
  const protection = draft?.protection ?? saved?.protection ?? null;
  const asks = !!draft && connectionNeedsUnderstood(protection);
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  return (
    <>
      {connectionRiskLines(family, protection, w).map((line) =>
        asks ? (
          <Note key={line} warn>
            {line}
          </Note>
        ) : (
          <Plain key={line}>{line}</Plain>
        ),
      )}
      {asks ? (
        <TickRow
          bold
          label={w.check.understood}
          checked={g.understood}
          disabled={!!change.busy}
          onChange={g.guide.understand}
          testID="connection-understood"
        />
      ) : null}
      {change.busy === 'preview' ? <Quiet live>{w.check.busy}</Quiet> : null}
      {change.preview ? <PreviewLines view={connectionPreviewView(change.preview, w)} w={w} /> : null}
      <ChangeOutcome
        change={{ ...change, confirm: g.guide.confirm, undo: g.guide.undo }}
        problem={problem}
        saved=""
        o={o}
      />
      {change.problem?.is === 'lost' ? null : change.problem ? (
        <Button label={w.check.review} disabled={busy} onPress={g.guide.check} />
      ) : (
        <Button label={w.save} disabled={busy || !change.preview} onPress={() => void g.guide.confirm()} />
      )}
      <Button variant="secondary" label={w.back} disabled={busy} onPress={g.guide.back} />
    </>
  );
}

/** What the change does, as the box said it: the address it opens or closes, and what stops working. */
export function PreviewLines({
  view,
  w,
}: {
  view: ReturnType<typeof connectionPreviewView>;
  w: ConnectionsWords;
}) {
  return (
    <>
      {view.network ? <Plain>{view.network}</Plain> : null}
      {view.items ? <Quiet>{view.items}</Quiet> : null}
      {view.uses.length ? (
        <View style={{ gap: 4 }} testID="connection-uses">
          <FieldLabel>{w.check.uses}</FieldLabel>
          {view.uses.map((u) => (
            <Plain key={u.key}>{`${u.name} · ${u.what}`}</Plain>
          ))}
          {view.more ? <Quiet>{view.more}</Quiet> : null}
        </View>
      ) : null}
    </>
  );
}

function Done({ here, family, g, w, o, next, close }: Step) {
  const { change } = g;
  const { cameras, reading } = useConnectionCameras(
    here,
    isCameraFamily(family) && !change.undone ? (change.saved?.connection?.connection ?? null) : null,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const camera = picked ?? cameras[0]?.key ?? null;
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  const goes = change.undone
    ? []
    : isCameraFamily(family)
      ? [
          { label: w.next.access, run: () => next.access(camera), wait: reading },
          { label: w.next.routine, run: next.routine, wait: false },
        ]
      : isPlayerFamily(family)
        ? [{ label: w.next.player, run: next.player, wait: false }]
        : [
            {
              label: w.next.devices,
              run: () => next.devices(family === 'mqtt' ? 'mqtt' : 'esphome'),
              wait: false,
            },
          ];
  return (
    <>
      {isCameraFamily(family) && !change.undone ? <Plain>{w.choose.nobody}</Plain> : null}
      {cameras.length > 1 && camera ? (
        <Pick
          label={w.next.camera}
          value={camera}
          options={cameras.map((x) => ({ value: x.key, label: x.name }))}
          onChange={setPicked}
        />
      ) : null}
      <ChangeOutcome
        change={{ ...change, confirm: g.guide.confirm, undo: g.guide.undo }}
        problem={problem}
        saved={w.changed}
        o={o}
      />
      {goes.map((x, i) => (
        <Button
          key={x.label}
          label={x.label}
          variant={i === 0 ? 'primary' : 'secondary'}
          disabled={x.wait}
          onPress={x.run}
        />
      ))}
      <Button variant="secondary" label={w.next.done} onPress={close} />
    </>
  );
}
