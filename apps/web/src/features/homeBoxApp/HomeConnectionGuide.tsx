/**
 * Connecting one thing on the web (Home API 2.60): where it is, who answers, the login, what to use of it, the check and
 * the save. The steps are `useConnectionGuide`'s; this draws the one it is at. A login is only in its own field: it is
 * emptied as it is sent, when the page goes out of sight and when the form closes.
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
import { ChevronDown, ChevronUp, CircleAlert, RefreshCw } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { Button, Card, Notice, useHouseholdOptions } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import {
  AccessNotice,
  ChangeOutcome,
  SecretField,
  SelectField,
  TextField,
  Tick,
  Ticks,
  useHidden,
  useStepFocus,
} from './HomeConnectionParts';
import s from './HomeConnections.module.css';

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
  /** Home's own blinds and switches, for a screen one of them moves or powers. */
  screens: readonly { value: string; name: string; room: string | null }[];
  brokers: readonly ConnectionRow[];
}
interface Props {
  here: HomeBoxHere;
  family: ConnectionFamily;
  start: ConnectionGuideStart;
  choices: ConnectionChoices;
  next: ConnectionNext;
  close: () => void;
}
interface StepProps extends Props {
  g: ConnectionGuideHook;
  w: ConnectionsWords;
  o: HomeViewOptions;
  busy: boolean;
}

export function HomeConnectionGuide(props: Props) {
  const { here, family, start, close } = props;
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const g = useConnectionGuide(here, family, start, o.locale);
  const title = useStepFocus(g.step);
  const ready = g.access === 'ready';
  const step = { ...props, g, w, o, busy: !!g.busy || !!g.change.busy || !ready };
  const problem = connectionGuideProblemText(g, family, w);
  const name = {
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
    <section data-home-connection-guide={family} data-step={g.step}>
      <Card
        title={
          <span ref={title} tabIndex={-1} className={s.title}>
            {name}
          </span>
        }
      >
        <div className={s.body}>
          <AccessNotice access={g.access} w={w} />
          {problem ? (
            <Notice icon={CircleAlert} tone="warn" role="status" data="guide-problem">
              {problem}
            </Notice>
          ) : null}
          {g.busy ? (
            <p role="status" className={s.hint}>
              {g.busy === 'begin' && g.where.address
                ? fillWords(w.busy.begin, { address: g.where.address })
                : g.busy === 'load'
                  ? w.access.loading
                  : w.login.busy}
            </p>
          ) : null}
          {g.step === 'where' && g.busy !== 'load' ? <Where {...step} /> : null}
          {g.step === 'identity' ? <Identity {...step} /> : null}
          {g.step === 'signIn' ? <SignIn {...step} /> : null}
          {g.step === 'choose' && g.settings ? <Choose {...step} settings={g.settings} /> : null}
          {g.step === 'check' ? <Check {...step} /> : null}
          {g.step === 'done' ? <Done {...step} close={close} /> : null}
        </div>
      </Card>
    </section>
  );
}

function Where({ here, family, start, choices, g, w, busy }: StepProps) {
  const { where, problem } = g;
  const adding = start.kind === 'add';
  const found = useConnectionsFound(here, family, adding && g.access === 'ready');
  const wrong = problem?.is === 'where' ? problem.why : null;
  const go = (event?: FormEvent) => {
    event?.preventDefault();
    if (!busy) void g.guide.begin();
  };
  if (family === 'home_screen') {
    if (!choices.screens.length) return <p>{w.where.whichEmpty}</p>;
    const { screen } = where;
    return (
      <form className={s.body} onSubmit={go}>
        <SelectField
          label={w.where.which}
          hint={w.where.whichHint}
          value={screen?.value ?? ''}
          onChange={(event) => {
            const value = event.currentTarget.value;
            g.guide.setWhere({
              ...where,
              screen: value ? { value, media: screen?.media ?? 'projection_screen' } : null,
            });
          }}
        >
          <option value="">{w.choose.none}</option>
          {choices.screens.map((x) => (
            <option key={x.value} value={x.value}>
              {[x.name, x.room].filter(Boolean).join(' · ')}
            </option>
          ))}
        </SelectField>
        {screen ? (
          <SelectField
            label={w.where.kind}
            value={screen.media}
            onChange={(event) =>
              g.guide.setWhere({
                ...where,
                screen: { ...screen, media: event.currentTarget.value as typeof screen.media },
              })
            }
          >
            {(['projection_screen', 'tv', 'projector'] as const).map((m) => (
              <option key={m} value={m}>
                {w.where.kinds[m]}
              </option>
            ))}
          </SelectField>
        ) : null}
        <div className={s.actions}>
          <button type="submit" hidden />
          <Button primary disabled={busy || !screen} onClick={() => go()}>
            {w.where.look}
          </Button>
        </div>
      </form>
    );
  }
  const rows = found.data ?? [];
  return (
    <form className={s.body} onSubmit={go}>
      {rows.length ? (
        <>
          <h3>{w.where.found}</h3>
          <ul className={s.items} data-home-connection-found="">
            {rows.map((d) => (
              <li key={d.discovery} className={s.item}>
                <div className={s.itemHead}>
                  <span className={s.tick} style={{ cursor: 'default' }}>
                    <span>
                      <b>{d.name}</b>
                      <small>{[d.model, d.address].filter(Boolean).join(' · ')}</small>
                    </span>
                  </span>
                  {d.connection ? (
                    <span className={s.hint}>{w.where.already}</span>
                  ) : (
                    <Button
                      label={`${w.where.look} · ${d.name} · ${d.address}`}
                      disabled={busy}
                      onClick={() => {
                        g.guide.setWhere({ ...where, address: d.address });
                        void g.guide.begin();
                      }}
                    >
                      {w.where.look}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <h3>{w.where.manual}</h3>
        </>
      ) : null}
      <TextField
        label={w.where.address}
        hint={w.where.addressHint}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        inputMode="decimal"
        value={where.address}
        onChange={(event) => g.guide.setWhere({ ...where, address: event.currentTarget.value })}
      />
      {connectionHasPort(family) ? (
        <>
          <Tick
            label={w.where.tls}
            hint={where.tls ? null : w.where.tlsOff}
            checked={where.tls}
            onChange={(tls) => g.guide.setWhere(connectionWithTls(family, where, tls))}
            data="tls"
          />
          <TextField
            label={w.where.port}
            error={wrong === 'badPort' ? w.where.badPort : null}
            inputMode="numeric"
            value={where.port}
            onChange={(event) => g.guide.setWhere({ ...where, port: event.currentTarget.value })}
          />
        </>
      ) : null}
      <div className={s.actions}>
        <button type="submit" hidden />
        <Button primary={!rows.length} disabled={busy || !where.address.trim()} onClick={() => go()}>
          {w.where.look}
        </Button>
      </div>
    </form>
  );
}

function Identity({ g, w, o, busy }: StepProps) {
  const [shown, show] = useState(false);
  const { draft, saved } = g;
  if (!draft) return null;
  const { identity } = draft;
  const before = draft.identityChanged ? saved?.identity : null;
  const sides = [
    ...(before ? [{ key: 'old', label: w.identity.old, identity: before }] : []),
    { key: 'new', label: before ? w.identity.new : null, identity },
  ];
  const certificate = sides.some((x) => x.identity.kind === 'certificate');
  return (
    <>
      {draft.identityChanged ? <p>{w.identity.changed}</p> : null}
      {identity.kind === 'certificate' && !draft.identityChanged ? (
        <p>{fillWords(w.identity.certificate, { address: draft.address ?? '' })}</p>
      ) : null}
      <div className={s.identities}>
        {sides.map((side) => (
          <div key={side.key} className={s.identity} data-home-identity={side.key}>
            {side.label ? <span className={s.hint}>{side.label}</span> : null}
            <b>{connectionIdentityText(side.identity, w)}</b>
            {side.identity.kind === 'certificate' ? (
              <>
                <span className={s.hint}>
                  {fillWords(w.identity.until, { date: connectionDay(side.identity.until, o) })}
                </span>
                {shown ? (
                  <p className={s.fingerprint}>{fingerprintGroups(side.identity.fingerprint).join(' ')}</p>
                ) : null}
              </>
            ) : null}
          </div>
        ))}
      </div>
      {certificate ? (
        <div>
          <Button onClick={() => show(!shown)}>{shown ? w.identity.hide : w.identity.show}</Button>
          {shown ? <p className={s.hint}>{w.identity.compare}</p> : null}
        </div>
      ) : null}
      <div className={s.actions}>
        <Button disabled={busy} onClick={g.guide.reject}>
          {w.identity.no}
        </Button>
        <Button primary disabled={busy} onClick={() => void g.guide.accept()}>
          {w.identity.yes}
        </Button>
      </div>
    </>
  );
}

function SignIn({ family, g, w, busy }: StepProps) {
  const login = useLoginFields();
  const [wrong, setWrong] = useState<'both' | 'badKey' | null>(null);
  useHidden(login.hide);
  if (CONNECTION_LOGINS[family].kind === 'none')
    return (
      <div className={s.actions}>
        <Button disabled={busy} onClick={g.guide.startAgain}>
          {w.back}
        </Button>
        <Button primary disabled={busy} onClick={() => void g.guide.signIn({ kind: 'none' })}>
          {w.access.retry}
        </Button>
      </div>
    );
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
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
    // No action and no field names: a browser has nothing to send, keep or offer to remember.
    <form className={s.body} onSubmit={submit} autoComplete="off">
      {hint ? <p>{hint}</p> : null}
      {g.draft?.identity.kind === 'plain' && (family === 'mqtt' || family === 'onvif') ? (
        <p className={s.warn}>{w.login.plain}</p>
      ) : null}
      {login.cleared ? (
        <p role="status" className={s.warn}>
          {w.login.cleared}
        </p>
      ) : null}
      {connectionAsksName(family) ? (
        <TextField
          label={w.login.username}
          autoCapitalize="none"
          maxLength={64}
          value={login.username}
          onChange={(event) => login.setUsername(event.currentTarget.value)}
        />
      ) : null}
      <SecretField
        label={connectionSecretLabel(family, w)}
        hint={w.login.kept}
        error={wrong ? w.login[wrong] : null}
        login={login}
        w={w}
      />
      <div className={s.actions}>
        <Button disabled={busy} onClick={g.guide.back}>
          {w.back}
        </Button>
        <button type="submit" hidden />
        <Button primary disabled={busy} onClick={() => submit()}>
          {w.login.send}
        </Button>
      </div>
    </form>
  );
}

function Choose({
  family,
  start,
  choices,
  next,
  g,
  w,
  busy,
  settings,
  close,
  o,
}: StepProps & { settings: ConnectionSettings }) {
  const [tried, setTried] = useState(false);
  const wrong = connectionChoiceProblem(family, settings, w);
  const cameras = isCameraFamily(family);
  const items = cameras || isPlayerFamily(family);
  const chosen = new Map(settings.items.map((i) => [i.item, i]));
  const setItem = (item: ItemChoice) =>
    g.guide.edit({ ...settings, items: settings.items.map((i) => (i.item === item.item ? item : i)) });
  return (
    <div className={s.body}>
      <TextField
        label={w.choose.name}
        maxLength={80}
        value={settings.name}
        onChange={(event) => g.guide.edit({ ...settings, name: event.currentTarget.value })}
      />
      {cameras ? <p className={s.hint}>{w.choose.nobody}</p> : null}
      {items ? (
        <ul className={s.items} data-home-connection-items="">
          {g.found.map((f) =>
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
                change={setItem}
              />
            ),
          )}
        </ul>
      ) : null}
      {family === 'frigate' ? (
        <SelectField
          label={w.choose.broker}
          hint={settings.broker ? null : w.choose.noBroker}
          value={settings.broker ?? ''}
          onChange={(event) => {
            const { broker: _broker, ...rest } = settings;
            const value = event.currentTarget.value;
            g.guide.edit(value ? { ...rest, broker: value } : rest);
          }}
        >
          <option value="">{w.choose.none}</option>
          {settings.broker === 'box' ? <option value="box">{w.choose.boxBroker}</option> : null}
          {choices.brokers.map((b) => (
            <option key={b.connection} value={b.connection}>
              {b.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {family === 'frigate' && !choices.brokers.length && settings.broker !== 'box' ? (
        <div>
          <Button onClick={next.broker}>{w.choose.addBroker}</Button>
        </div>
      ) : null}
      {tried && wrong ? (
        <p role="alert" className={s.error}>
          {wrong}
        </p>
      ) : null}
      <div className={s.actions}>
        <Button disabled={busy} onClick={start.kind === 'change' && !g.draft ? close : g.guide.back}>
          {start.kind === 'change' && !g.draft ? w.cancel : w.back}
        </Button>
        {g.saved && !g.draft && family !== 'home_screen' && items ? (
          <Button icon={RefreshCw} disabled={busy} onClick={() => void g.guide.lookAgain()}>
            {w.choose.lookAgain}
          </Button>
        ) : null}
        <Button
          primary
          disabled={busy}
          onClick={() => {
            setTried(true);
            if (!wrong) g.guide.check();
          }}
        >
          {w.check.review}
        </Button>
      </div>
    </div>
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
  const [open, setOpen] = useState(false);
  const homeless = choice?.kind === 'player' && !choice.room;
  // What it still needs is in sight at once.
  useEffect(() => {
    if (homeless) setOpen(true);
  }, [homeless]);
  const about = found.kind === 'camera' ? (found.connected ? null : w.choose.offline) : found.model;
  return (
    <li className={s.item} data-home-connection-item={found.kind}>
      <div className={s.itemHead}>
        <Tick
          label={<b>{choice?.name || found.name}</b>}
          hint={about}
          checked={!!choice}
          onChange={(on) => {
            tick(on);
            if (!on) setOpen(false);
          }}
        />
        {choice ? (
          <button
            type="button"
            className={s.fold}
            aria-expanded={open}
            aria-label={fillWords(w.choose.options, { name: choice.name || found.name })}
            onClick={() => setOpen(!open)}
          >
            <Icon icon={open ? ChevronUp : ChevronDown} size={20} />
          </button>
        ) : null}
      </div>
      {choice && open ? (
        <div className={s.itemBody}>
          <TextField
            label={w.choose.name}
            maxLength={80}
            value={choice.name}
            onChange={(event) => change({ ...choice, name: event.currentTarget.value })}
          />
          {choice.kind === 'camera' && found.kind === 'camera' ? (
            <CameraOptions choice={choice} found={found} stream={stream} w={w} o={o} change={change} />
          ) : null}
          {choice.kind === 'player' && found.kind === 'player' ? (
            <PlayerOptions choice={choice} found={found} rooms={rooms} w={w} change={change} />
          ) : null}
        </div>
      ) : null}
    </li>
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
      <div className={s.wide}>
        <Ticks
          label={w.choose.events}
          all={found.events}
          names={(e) => events[e]}
          chosen={choice.events}
          onChange={(e, on) => change({ ...choice, events: toggled(choice.events, e, on) })}
        />
      </div>
      <div>
        {found.doorbell ? (
          <Tick
            label={w.choose.doorbell}
            checked={choice.doorbell}
            onChange={(doorbell) => change({ ...choice, doorbell })}
          />
        ) : null}
        {found.snapshot ? (
          <Tick
            label={w.choose.snapshot}
            checked={choice.snapshot}
            onChange={(snapshot) => change({ ...choice, snapshot })}
            data="snapshot"
          />
        ) : null}
      </div>
      <Ticks
        label={w.choose.live}
        all={found.liveView}
        names={(q) => qualities[q]}
        chosen={choice.liveView}
        onChange={(q, on) => change({ ...choice, liveView: toggled(choice.liveView, q, on) })}
      />
      <Ticks
        label={w.choose.zones}
        all={found.zones}
        names={(z) => z}
        chosen={choice.zones}
        onChange={(z, on) => change({ ...choice, zones: toggled(choice.zones, z, on) })}
      />
      {stream && found.stream.length ? (
        <div className={s.wide}>
          <Ticks
            label={w.choose.stream}
            all={found.stream}
            names={(q) => qualities[q]}
            chosen={choice.stream}
            onChange={(q, on) => change({ ...choice, stream: toggled(choice.stream, q, on) })}
          />
          <p className={choice.stream.length ? s.warn : s.hint}>{w.choose.streamWarn}</p>
        </div>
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
  return (
    <>
      <SelectField
        label={w.choose.room}
        value={choice.room}
        onChange={(event) => change({ ...choice, room: event.currentTarget.value })}
      >
        {rooms.some((r) => r.id === choice.room) ? null : (
          <option value={choice.room}>{w.choose.pickRoom}</option>
        )}
        {rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </SelectField>
      {found.can.includes('volume') ? (
        <div className={s.field}>
          <label htmlFor={`${choice.item}-volume`}>
            {w.choose.maxVolume} {choice.maxVolume}%
          </label>
          <input
            id={`${choice.item}-volume`}
            type="range"
            min={0}
            max={100}
            step={5}
            value={choice.maxVolume}
            onChange={(event) => change({ ...choice, maxVolume: Number(event.currentTarget.value) })}
          />
        </div>
      ) : null}
      <SelectField
        label={w.choose.permission}
        hint={w.choose.permissionHint}
        value={choice.permission}
        onChange={(event) =>
          change({ ...choice, permission: event.currentTarget.value as typeof choice.permission })
        }
      >
        <option value="off">{w.choose.permissions.off}</option>
        <option value="ask">{w.choose.permissions.ask}</option>
        {choice.permission === 'allowed' ? (
          <option value="allowed">{w.choose.permissions.allowed}</option>
        ) : null}
      </SelectField>
      <Tick
        label={w.choose.private}
        hint={w.choose.privateHint}
        checked={choice.private}
        onChange={(on) => change({ ...choice, private: on })}
      />
      {found.inputs.length ? (
        <fieldset className={`${s.group} ${s.wide}`}>
          <legend className={s.legend}>{w.choose.inputs}</legend>
          <div className={s.ticks}>
            {found.inputs.map((input) => {
              const own = choice.inputs.find((i) => i.item === input.item);
              return (
                <Tick
                  key={input.item}
                  label={own?.name ?? input.name}
                  checked={!!own}
                  onChange={(on) =>
                    change({
                      ...choice,
                      inputs: on
                        ? [...choice.inputs, input]
                        : choice.inputs.filter((i) => i.item !== input.item),
                    })
                  }
                />
              );
            })}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

function Check({ family, g, w, o, busy }: StepProps) {
  const { change, draft, saved } = g;
  const protection = draft?.protection ?? saved?.protection ?? null;
  const asks = !!draft && connectionNeedsUnderstood(protection);
  const view = change.preview ? connectionPreviewView(change.preview, w) : null;
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  return (
    <>
      {connectionRiskLines(family, protection, w).map((line) => (
        <p key={line} className={asks ? s.warn : undefined}>
          {line}
        </p>
      ))}
      {asks ? (
        <Tick
          label={<b>{w.check.understood}</b>}
          checked={g.understood}
          disabled={!!change.busy}
          onChange={g.guide.understand}
          data="understood"
        />
      ) : null}
      {change.busy === 'preview' ? <p role="status">{w.check.busy}</p> : null}
      {view ? <PreviewLines view={view} w={w} /> : null}
      <ChangeOutcome change={{ ...change, ...g.guide }} problem={problem} saved="" o={o} />
      <div className={s.actions}>
        <Button disabled={busy} onClick={g.guide.back}>
          {w.back}
        </Button>
        {change.problem && change.problem.is !== 'lost' ? (
          <Button primary disabled={busy} onClick={g.guide.check}>
            {w.check.review}
          </Button>
        ) : change.problem ? null : (
          <Button primary disabled={busy || !change.preview} onClick={() => void g.guide.confirm()}>
            {w.save}
          </Button>
        )}
      </div>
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
      {view.network ? <p>{view.network}</p> : null}
      {view.items ? <p className={s.hint}>{view.items}</p> : null}
      {view.uses.length ? (
        <div data-home-connection-uses="">
          <h3>{w.check.uses}</h3>
          <ul className={s.uses}>
            {view.uses.map((u) => (
              <li key={u.key}>
                <b>{u.name}</b> <span className={s.hint}>· {u.what}</span>
              </li>
            ))}
            {view.more ? <li className={s.hint}>{view.more}</li> : null}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function Done({ here, family, g, w, o, next, close }: StepProps) {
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
      {isCameraFamily(family) && !change.undone ? <p>{w.choose.nobody}</p> : null}
      {cameras.length > 1 ? (
        <SelectField
          label={w.next.camera}
          value={camera ?? ''}
          onChange={(event) => setPicked(event.currentTarget.value)}
        >
          {cameras.map((x) => (
            <option key={x.key} value={x.key}>
              {x.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      <ChangeOutcome change={{ ...change, ...g.guide }} problem={problem} saved={w.changed} o={o} />
      <div className={s.actions}>
        {goes.map((x, i) => (
          <Button key={x.label} primary={i === 0} disabled={x.wait} onClick={x.run}>
            {x.label}
          </Button>
        ))}
        <Button onClick={close}>{w.next.done}</Button>
      </div>
    </>
  );
}
