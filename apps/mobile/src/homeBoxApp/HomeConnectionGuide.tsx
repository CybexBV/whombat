/**
 * Connecting one thing on the phone (Home API 2.60): where it is, who answers, the login, what to use of it, the check
 * and the save. The steps are `useConnectionGuide`'s; this draws the one it is at. A login is only in its own field: it
 * is emptied as it is sent, when the app leaves the front and when the form closes.
 */
import { type HomeViewOptions, homeList } from '@whombat/client/home-box';
import {
  CONNECTION_LOGINS,
  type ConnectionFamily,
  type ConnectionGuideStart,
  type ConnectionLoginProblem,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsWords,
  connectionAsksName,
  connectionChangeProblemText,
  connectionChoiceProblem,
  connectionGuideProblemText,
  connectionHasPort,
  connectionLoginHint,
  connectionLoginOf,
  connectionNeedsUnderstood,
  connectionOptionWords,
  connectionPreviewView,
  connectionRiskLines,
  connectionSecretLabel,
  connectionsWords,
  connectionWithTls,
  connectorPageWords,
  type FoundItem,
  fillWords,
  type ItemChoice,
  isCameraFamily,
  isPlayerFamily,
  STORY_STEP_OF,
  toggled,
} from '@whombat/client/home-box-app';
import {
  type ConnectionGuideHook,
  useConnectionCameras,
  useConnectionGuide,
  useConnectionsFound,
  useLoginFields,
} from '@whombat/client/home-box-app/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TextInput } from 'react-native';
import { View } from 'react-native';
import { useAppNavigation } from '../navigation/appNavigation';
import { DashSlider } from '../screens/homeBox/dashboards/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Square, SquareCheck } from '../ui/icons';
import { Button } from '../ui/primitives';
import { textWidth, useTextRoom } from '../ui/textRoom';
import { AddressInput, useAddressInput } from './AddressInput';
import { LoginSteps } from './connectorLogin';
import { EndRow, IN_CARD, QuietButton } from './connectorLook';
import { StepCard, useStageAddress, useStageBack, useStageField, useStagePage } from './connectorStage';
import {
  AccessNote,
  ChangeOutcome,
  Identities,
  localInput,
  Pick,
  Plain,
  Quiet,
  SecretInput,
  TickList,
  TickRow,
  useHidden,
  Working,
} from './HomeConnectionParts';
import { ConnectorDone, useConnectorDoors } from './HomeConnectorDone';
import type { HomeBoxHere } from './here';
import { FieldLabel, foldIcon, PlainButton } from './parts';
import { Note } from './setupNote';

/** Where a person goes on from a step to something else to set up. */
export interface ConnectionNext {
  /** The devices of a broker or an ESPHome device. */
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
  /** The person already said which one: Home looks there at once. */
  go?: boolean;
  choices: ConnectionChoices;
  next: ConnectionNext;
  o: HomeViewOptions;
  /** Saved. */
  onDone?: () => void;
  close: () => void;
}
interface Step extends Props {
  g: ConnectionGuideHook;
  w: ConnectionsWords;
  busy: boolean;
}

/**
 * One step back. From choosing that is the login: the person already said who answers, and the box still has that draft
 * and takes another login for it. Without a login to give, it is the address.
 */
function stepBack(family: ConnectionFamily, g: ConnectionGuideHook) {
  if (g.step !== 'choose' || !g.draft || CONNECTION_LOGINS[family].kind === 'none') return g.guide.back();
  // What was ticked stays by name, as the box names each thing anew after another login.
  g.guide.keepsake();
  void g.guide.accept();
}

export function HomeConnectionGuide(props: Props) {
  const { here, family, start, go = false, o } = props;
  const w = connectionsWords(o.locale);
  const page = useStagePage();
  const g = useConnectionGuide(here, family, start, o.locale);
  const step = { ...props, g, w, busy: !!g.busy || !!g.change.busy || g.access !== 'ready' };
  const problem = connectionGuideProblemText(g, family, w);
  const adding = start.kind === 'add';
  useStageAddress(g.draft?.address ?? g.where.address);
  useStageBack(() => {
    const inside = ['identity', 'signIn', 'choose', 'check'].includes(g.step);
    const first = g.step === 'choose' && !adding && !g.draft;
    if (!inside || first || g.busy || g.change.busy) return false;
    stepBack(family, g);
    return true;
  });
  // Encryption and the port are the person's to choose first, so a broker waits for its button.
  const asked = useRef(false);
  const ready = g.access === 'ready' && g.step === 'where' && !g.busy;
  const typed = !!g.where.address.trim();
  // Before the first frame, so the form doesn't flash by.
  useLayoutEffect(() => {
    if (!go || !adding || asked.current || !ready || !typed || connectionHasPort(family)) return;
    asked.current = true;
    void g.guide.begin();
  }, [go, adding, ready, typed, family, g.guide]);
  const done = g.step === 'done';
  const { onDone } = props;
  const saved = useRef(onDone);
  saved.current = onDone;
  useEffect(() => {
    if (done) saved.current?.();
  }, [done]);
  if (g.step === 'done') return <Done {...step} />;
  const login = page?.story?.login;
  const title = {
    where: family === 'home_screen' ? w.where.which : w.where.title,
    identity: w.identity.title,
    signIn: CONNECTION_LOGINS[family].kind === 'none' ? w.login.title : (login?.title ?? w.login.title),
    choose: isCameraFamily(family)
      ? w.choose.cameras
      : isPlayerFamily(family)
        ? w.choose.players
        : w.choose.title,
    check: w.check.title,
  }[g.step];
  return (
    <StepCard
      enter
      title={title}
      step={STORY_STEP_OF.connection[g.step]}
      steps={adding}
      about={g.step === 'identity' ? 'mine' : undefined}
      problem={g.problem?.is === 'problem' ? g.problem.problem : null}
      testID={`connection-${g.step}`}
    >
      <AccessNote access={g.access} w={w} />
      {problem ? (
        <Note warn live testID="guide-problem">
          {problem}
        </Note>
      ) : null}
      {g.busy ? (
        <Working>
          {g.busy === 'begin' && g.where.address
            ? fillWords(w.busy.begin, { address: g.where.address })
            : g.busy === 'load'
              ? w.access.loading
              : w.login.busy}
        </Working>
      ) : null}
      {g.step === 'where' && !g.busy ? <Where {...step} /> : null}
      {g.step === 'identity' ? <Identity {...step} /> : null}
      {g.step === 'signIn' ? <SignIn {...step} /> : null}
      {g.step === 'choose' && g.settings ? <Choose {...step} settings={g.settings} /> : null}
      {g.step === 'check' ? <CheckStep {...step} /> : null}
    </StepCard>
  );
}

function Where({ here, family, start, choices, g, w, busy }: Step) {
  const { where, problem } = g;
  const theme = useTheme();
  const page = useStagePage();
  const typed = useAddressInput(where.address);
  const room = useTextRoom();
  const input = useRef<TextInput>(null);
  useStageField(() => input.current?.focus());
  const found = useConnectionsFound(here, family, start.kind === 'add' && g.access === 'ready');
  const wrong = problem?.is === 'where' ? problem.why : null;
  const go = () => void g.guide.begin();
  const look = () => {
    const address = typed.read();
    if (!address || busy) return;
    g.guide.setWhere({ ...where, address });
    go();
  };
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
            <EndRow
              key={d.discovery}
              inset={IN_CARD}
              words={[
                { text: d.name, size: 14.5 },
                { text: d.model, size: 13 },
                { text: d.address, size: 13 },
              ]}
              endWidth={
                d.connection
                  ? textWidth(w.where.already, 13.5) * room.scale
                  : room.button(w.where.look, 13.5, 26)
              }
              end={
                d.connection ? (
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
                )
              }
            >
              <View style={{ paddingVertical: 6 }}>
                <Text size={14.5} weight={600}>
                  {d.name}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {[d.model, d.address].filter(Boolean).join(' · ')}
                </Text>
              </View>
            </EndRow>
          ))}
          <View style={{ paddingTop: 8 }}>
            <FieldLabel>{w.where.manual}</FieldLabel>
          </View>
        </View>
      ) : null}
      <AddressInput
        field={{
          ...typed,
          setText: (address) => {
            typed.setText(address);
            g.guide.setWhere({ ...where, address });
          },
        }}
        label={page?.addressLabel ?? w.where.address}
        hint={page?.story?.where ?? w.where.addressHint}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        inputRef={input}
        onGo={look}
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
        disabled={busy || !typed.text.trim()}
        onPress={look}
      />
    </>
  );
}

function Identity({ g, w, o, busy }: Step) {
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
      <Identities sides={sides} w={w} o={o} />
      <Button label={w.identity.yes} disabled={busy} onPress={() => void g.guide.accept()} />
      <Button variant="secondary" label={w.identity.no} disabled={busy} onPress={g.guide.reject} />
    </>
  );
}

function SignIn({ family, g, w, busy }: Step) {
  const login = useLoginFields();
  const how = useStagePage()?.story?.login?.steps ?? null;
  const [wrong, setWrong] = useState<ConnectionLoginProblem | null>(null);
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
  // The story says how to make it, step by step. Without one there is a line.
  const hint = [how ? null : connectionLoginHint(family, w), optional ? w.login.optional : null]
    .filter(Boolean)
    .join(' ');
  const fields = (
    <View style={{ gap: 14, alignSelf: 'stretch' }}>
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
        // The step says where it stays; without one it is said here.
        hint={how?.some((one) => one.field && one.hint) ? null : w.login.kept}
        error={wrong ? w.login[wrong] : null}
        login={login}
        w={w}
      />
    </View>
  );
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
      {how?.some((one) => one.field) ? (
        <LoginSteps steps={how} address={g.draft?.address ?? g.where.address}>
          {fields}
        </LoginSteps>
      ) : (
        fields
      )}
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
  const pw = connectorPageWords(o.locale);
  const all = g.found.flatMap((f) => (f.kind === 'devices' ? [] : [f]));
  const every = all.every((f) => chosen.has(f.item));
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
      {items && all.length > 2 ? (
        <QuietButton
          icon={every ? Square : SquareCheck}
          label={every ? pw.found.none : pw.found.every}
          disabled={busy}
          onPress={() => {
            // Nobody is left ticked, and nothing is remembered to tick again.
            if (every) g.guide.edit({ ...settings, items: [] });
            else for (const f of all) g.guide.tick(f.item, true);
          }}
        />
      ) : null}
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
        onPress={offline ? close : () => stepBack(family, g)}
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
  const room = useTextRoom();
  const hint = found.kind === 'camera' ? (found.connected ? null : w.choose.offline) : found.model;
  return (
    <View
      testID={`connection-item-${found.kind}`}
      style={{ gap: 10, borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 6 }}
    >
      <EndRow
        inset={IN_CARD}
        gap={8}
        indent={34}
        words={[
          { text: name, size: 14.5 },
          { text: hint, size: 13 },
        ]}
        // The tick and its gap are in the same line, and the button has a chevron.
        endWidth={choice ? room.button(w.page.settings, 13.5, 47) + 34 : 0}
        end={
          choice ? (
            <PlainButton
              grow={false}
              label={w.page.settings}
              after={foldIcon(open)}
              expanded={open}
              accessibilityLabel={fillWords(w.choose.options, { name })}
              onPress={() => setOpen(!open)}
            />
          ) : null
        }
      >
        <View style={{ flexDirection: 'row' }}>
          <TickRow
            bold
            label={name}
            hint={hint}
            checked={!!choice}
            onChange={(on) => {
              tick(on);
              if (!on) setOpen(false);
            }}
          />
        </View>
      </EndRow>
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

function Done({ here, family, start, g, w, o, next, close }: Step) {
  const { change } = g;
  const page = useStagePage();
  const connection = change.saved?.connection ?? null;
  const { cameras: seen } = useConnectionCameras(
    here,
    isCameraFamily(family) && !change.undone ? (connection?.connection ?? null) : null,
  );
  const name = connection?.name ?? w.family[family];
  const doors = useConnectorDoors(here, name, {
    // With more than one, the page for pictures asks which.
    camera: seen.length === 1 ? (seen[0]?.key ?? null) : null,
    devices: family === 'mqtt' || family === 'esphome' ? () => next.devices(family) : null,
  });
  const navigation = useAppNavigation();
  const { done } = connectorPageWords(o.locale);
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  const items = g.settings?.items.map((item) => item.name) ?? [];
  const names = homeList(items, o.locale);
  const cameras = isCameraFamily(family);
  const title =
    cameras && items.length && start.kind === 'add'
      ? done.camerasTitle(items.length)
      : fillWords(done.title, { name });
  const came =
    items.length && (cameras || isPlayerFamily(family))
      ? fillWords(cameras ? done.cameras : done.players, { names })
      : null;
  return (
    <ConnectorDone
      testID="connection-done"
      page={page}
      title={change.undone ? w.undone : title}
      came={change.undone ? null : came}
      line={cameras && !change.undone ? w.choose.nobody : null}
      doors={start.kind === 'add' && !change.undone ? doors : null}
      close={close}
    >
      <ChangeOutcome
        change={{ ...change, confirm: g.guide.confirm, undo: g.guide.undo }}
        problem={problem}
        saved={w.changed}
        o={o}
      />
      {isPlayerFamily(family) && !change.undone ? (
        <Button
          label={w.next.player}
          onPress={() =>
            navigation.navigate({ name: 'HomeBox', params: { box: here.box }, merge: true } as never)
          }
        />
      ) : null}
    </ConnectorDone>
  );
}
