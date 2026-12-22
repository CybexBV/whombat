/**
 * The alarm on Home on the web (Home API 2.34, `docs/contracts/home-alarm.md`), for everyone on the Home box: that it is
 * a rehearsal and nothing is connected, what needs doing with the next step where the person can take it, each
 * partition with what keeps it from arming and its incidents, the locks and gates, and the person's own rights. The
 * buttons are exactly the ones the person's own rights, role and route allow on an answer Home gave in the last 30
 * seconds, and each request is checked once more just before it goes; nothing is sent again by itself. From 2.59 a
 * partition that counts down or goes off comes first, sensors that don't watch stand out, and codes, a passkey, panic,
 * the steps to a live alarm and what happened open from here (`HomeAlarmLive.tsx`). Everything it
 * words and decides comes from `@whombat/client/home-box-app` (`alarm.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmMode,
  type AlarmStatus,
  fillWords,
  type HomeAlarmArmDraft,
  type HomeAlarmNames,
  type HomeAlarmPartitionView,
  type HomeAlarmRequest,
  type HomeApiVersion,
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  homeAlarmArmChoice,
  homeAlarmAwayNote,
  homeAlarmClock,
  homeAlarmDoneText,
  homeAlarmFitText,
  homeAlarmLiveWords,
  homeAlarmRefusalText,
  homeAlarmSensors,
  homeAlarmStepsNote,
  homeAlarmUnconfirmed,
  homeAlarmView,
  homeAlarmWords,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  type HomeAlarmRequestState,
  useHomeAccess,
  useHomeAlarm,
  useHomeAlarmActing,
  useHomeAlarmRequest,
} from '@whombat/client/home-box-app/react';
import {
  BatteryLow,
  CircleAlert,
  Clock3,
  Fence,
  LockKeyhole,
  type LucideIcon,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Unplug,
  WifiOff,
} from 'lucide-react';
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { PASSKEYS } from '../../managed/passkeyEnv';
import { useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { pageHomePasskeyRpId } from '../homeBoxApp/passkey';
import a from './HomeAlarm.module.css';
import { AlarmNow, CodePad, CodesSheet, LogSheet, PanicSheet } from './HomeAlarmLive';
import {
  Announcer,
  Button,
  Card,
  More,
  Notice,
  Row,
  Sheet,
  Tag,
  TapTarget,
  useAnnouncer,
} from './householdParts';

/** Who asks, how and in which session: what the alarm needs of the open Home box. */
export interface HomeAlarmPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  /** The open session's own role, else the role last known. */
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person; null while none is open. */
  person: string | null;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The open Home box as the alarm reads it; null on a Whombat's own Home. */
export function useHomeAlarmPlace(): HomeAlarmPlace | null {
  const here = useHomeBoxHere();
  const state = here?.state;
  const open = state?.phase === 'open' ? state : null;
  const role = open?.you.role ?? here?.role ?? null;
  const person = open?.you.person ?? null;
  const session = open ? `${open.you.person}|${open.you.role}|${open.route}` : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            box: here.box,
            version: open?.api ?? here.version,
            role,
            route: open?.route ?? null,
            connected: open !== null,
            person,
            session,
          }
        : null,
    [here, open, role, person, session],
  );
}

/** The alarm on the open Home box's Home page, from 2.34. */
export function HomeAlarmHere({ o }: { o: HomeViewOptions }) {
  const place = useHomeAlarmPlace();
  const base = useHomeBase();
  return place ? (
    <TapTarget id="home-alarm">
      <HomeAlarm place={place} o={o} setupHref={`${base}/settings?section=security`} />
    </TapTarget>
  ) : null;
}

const PHASE_ICON: Record<HomeAlarmPartitionView['phase'], LucideIcon> = {
  disarmed: Shield,
  exit: Clock3,
  armed: ShieldCheck,
  entry: Clock3,
  triggered: ShieldAlert,
  fault: ShieldAlert,
};

/** What an outcome says, once, and whether it is an alert. */
function outcomeText(
  s: HomeAlarmRequestState,
  status: AlarmStatus | null,
  o: HomeViewOptions,
  names: HomeAlarmNames,
): { alert: boolean; text: string; items: readonly string[] } | null {
  const w = homeAlarmWords(o.locale);
  switch (s.status) {
    case 'done':
    case 'withheld':
      return { alert: false, text: homeAlarmDoneText(s.request, status, o), items: [] };
    case 'refused': {
      const r = homeAlarmRefusalText(s.why, s.items, status, o, names);
      return { alert: true, text: r.text, items: r.items };
    }
    case 'not_offered':
      return { alert: true, text: w.refused.stale, items: [] };
    case 'lost':
      return { alert: true, text: w.lost, items: [] };
    case 'failed':
      return { alert: true, text: homeAppErrorText(s.error, o), items: [] };
    default:
      return null;
  }
}

export function HomeAlarm({
  place,
  o,
  setupHref,
}: {
  place: HomeAlarmPlace;
  o: HomeViewOptions;
  /** Where the owner's alarm setup is; without it, no link to it. */
  setupHref?: string;
}) {
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const alarm = useHomeAlarm(place.app, place);
  const req = useHomeAlarmRequest(place.app, { box: place.box, session: place.session });
  const { said, say } = useAnnouncer();
  const [arming, setArming] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const { access, status, now } = alarm;
  const held = status?.status === 'alarm' ? status : null;
  const more = access.view === 'shown' && access.more;
  // The home's own locks and gates go by the names access has for them, asked only when one is in the way.
  const doors = useHomeAccess(
    { app: place.app, connected: place.connected, spoken: more },
    more && !!held?.partitions.some((p) => p.blocking.some((b) => b.kind === 'door')),
  );
  const points = doors.data?.points;
  const names = useMemo(
    (): HomeAlarmNames => ({ door: (id) => points?.find((p) => p.device === id)?.name }),
    [points],
  );
  const view = useMemo(
    () => (held ? homeAlarmView(held, access, now, o, names) : null),
    [held, access, now, o, names],
  );
  const acting = useHomeAlarmActing({
    api: place.app,
    status: held,
    send: (request, proof, revision) => req.send(request, { status: held, access }, proof, revision),
    platform: PASSKEYS,
    rpId: pageHomePasskeyRpId(),
    locale: o.locale,
  });
  /** What is open over the card, besides arming. */
  const [sheet, setSheet] = useState<{ kind: 'panic'; partition: string } | { kind: 'codes' | 'log' } | null>(
    null,
  );
  // Another Home box or session: a sheet of the one before closes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box and session matter here
  useEffect(() => {
    setArming(null);
    setSheet(null);
    acting.close();
  }, [place.box, place.session]);
  const outcome = outcomeText(req.state, held, o, names);
  // A request that went through is said once to a screen reader too; a refusal is an alert of its own.
  const st = req.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per outcome
  useEffect(() => {
    if (outcome && !outcome.alert) say(outcome.text);
  }, [st]);
  if (access.view === 'older') return null;
  if (!status) {
    if (!alarm.error) return null;
    return (
      <Card title={w.title} data="alarm">
        <Notice
          icon={WifiOff}
          role="alert"
          data="alarm-failed"
          action={<Button onClick={alarm.readAgain}>{w.readAgain}</Button>}
        >
          {homeAppErrorText(alarm.error, o)}
        </Notice>
      </Card>
    );
  }
  if (!held || !view) {
    // No alarm: only the owner hears of it, with the way to set one up where they can.
    if (access.view !== 'shown' || !access.owner) return null;
    return (
      <Card title={w.title} data="alarm" extra={<Tag tone="lilac">{w.rehearsal.tag}</Tag>}>
        <Notice
          icon={Unplug}
          data="alarm-none"
          action={access.setup && setupHref ? <More href={setupHref}>{w.openSetup}</More> : undefined}
        >
          {w.noneOwner}
        </Notice>
      </Card>
    );
  }

  const remember = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    req.dismiss();
  };
  const send = (request: HomeAlarmRequest) => {
    remember();
    void acting.ask(request);
  };
  const openArm = (partition: string) => {
    remember();
    setArming(partition);
  };
  const openSheet = (next: NonNullable<typeof sheet>) => {
    remember();
    setSheet(next);
  };
  /** What a partition's own row offers: turning it off stands above, while it counts down or goes off. */
  const below = (p: HomeAlarmPartitionView) =>
    more && ['exit', 'entry', 'triggered'].includes(p.phase)
      ? p.actions.filter((x) => x.kind !== 'disarm')
      : p.actions;
  const wl = homeAlarmLiveWords(o.locale);
  const busy = req.sending || acting.touching;
  const sensors = more ? homeAlarmSensors(held, o) : [];
  const shared = held.mine?.shared === true;
  const steps = homeAlarmStepsNote(held, access, o);
  const partition = arming ? (view.partitions.find((p) => p.id === arming) ?? null) : null;
  return (
    <>
      <Card
        title={w.title}
        data="alarm"
        extra={<Tag tone={view.tag.tone === 'bad' ? 'amber' : view.tag.tone}>{view.tag.text}</Tag>}
      >
        {/* What counts down or goes off, before anything a person would have to read first. */}
        {more
          ? view.partitions.map((p) => (
              <AlarmNow
                key={p.id}
                status={held}
                p={p}
                readAt={alarm.readAt}
                now={now}
                busy={busy}
                onDisarm={() => send({ kind: 'disarm', partition: p.id })}
                o={o}
              />
            ))
          : null}
        {view.rehearsal ? (
          <Notice icon={Unplug} data="alarm-rehearsal">
            {view.rehearsal}
          </Notice>
        ) : null}
        {!access.connected ? (
          <Notice icon={WifiOff} role="status" data="alarm-offline">
            {w.offline}
          </Notice>
        ) : !view.fresh ? (
          <Notice
            icon={RefreshCw}
            data="alarm-old"
            action={<Button onClick={alarm.readAgain}>{w.readAgain}</Button>}
          >
            {fillWords(w.old, { time: homeAlarmClock(held.checked, o) })}
          </Notice>
        ) : null}
        {view.fenced ? (
          <Notice icon={CircleAlert} role="alert" data="alarm-fenced">
            {w.fenced}
          </Notice>
        ) : null}
        {view.fault ? (
          <Notice icon={ShieldAlert} role="alert" data="alarm-fault">
            {view.fault}
          </Notice>
        ) : null}
        {acting.problem && !acting.pad ? (
          <Notice icon={CircleAlert} role="alert" tone="warn" data="alarm-proof">
            {acting.problem}
          </Notice>
        ) : null}
        {outcome && !arming && !acting.pad ? (
          <div role={outcome.alert ? 'alert' : undefined} data-alarm-outcome={req.state.status}>
            <Notice icon={outcome.alert ? CircleAlert : Unplug}>
              {outcome.text}
              {outcome.items.length ? (
                <ul className={a.list}>
                  {outcome.items.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              ) : null}
            </Notice>
          </div>
        ) : null}
        {view.needs.map((n) => (
          <Notice
            key={n.key}
            icon={CircleAlert}
            data={`alarm-need:${n.key}`}
            action={
              !n.action ? undefined : n.action.kind === 'setup' ? (
                setupHref ? (
                  <More href={setupHref}>{n.action.label}</More>
                ) : undefined
              ) : (
                <Button
                  label={n.action.spoken}
                  disabled={busy}
                  onClick={() => {
                    const kind = n.action?.kind;
                    if (n.partition && (kind === 'acknowledge' || kind === 'reset' || kind === 'disarm'))
                      send({ kind, partition: n.partition });
                  }}
                >
                  {n.action.label}
                </Button>
              )
            }
          >
            {n.text}
          </Notice>
        ))}
        {view.partitions.map((p) => (
          <div key={p.id} className={a.part} data-alarm-partition={p.id}>
            <Row
              icon={PHASE_ICON[p.phase]}
              tone={p.tone}
              title={p.name}
              detail={p.detail}
              data={`alarm-partition:${p.id}`}
            />
            <div className={a.under}>
              {p.notes.map((t) => (
                <p key={t} className={a.note}>
                  {t}
                </p>
              ))}
              {p.phase === 'disarmed' ? (
                p.blockers.length ? (
                  <>
                    <h3 className={a.label}>{w.partition.blocking}</h3>
                    <ul className={a.list}>
                      {p.blockers.map((b) => (
                        <li key={b.key} className={a.item} data-alarm-blocker={b.key}>
                          <span>{b.text}</span>
                          {b.secure ? (
                            <Button
                              icon={LockKeyhole}
                              label={b.secure.spoken}
                              disabled={busy}
                              onClick={() => send({ kind: 'secure', access: b.id })}
                            >
                              {b.secure.label}
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : p.ready ? (
                  <p className={a.note}>{w.partition.ready}</p>
                ) : null
              ) : null}
              {p.latches.length ? (
                <>
                  <h3 className={a.label}>{w.partition.incidents}</h3>
                  <ul className={a.list}>
                    {p.latches.map((l) => (
                      <li key={l.id} data-alarm-latch={l.id}>
                        <span className={a.note}>{l.text}</span>
                        <span className={`${a.note} ${a.muted}`}> · {l.state}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {below(p).length ? (
                <div className={a.actions}>
                  {below(p).map((act) => (
                    <Button
                      key={act.kind}
                      primary={act.kind === 'arm' || act.kind === 'disarm'}
                      label={act.spoken}
                      disabled={busy}
                      onClick={() =>
                        act.kind === 'arm'
                          ? openArm(p.id)
                          : act.kind === 'disarm' || act.kind === 'acknowledge' || act.kind === 'reset'
                            ? send({ kind: act.kind, partition: p.id })
                            : undefined
                      }
                    >
                      {act.label}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {sensors.length ? (
          <>
            <h3 className={a.sub}>{wl.sensors.title}</h3>
            {sensors.map((s) => {
              const zone = held.zones.find((z) => z.id === s.id);
              const fit = zone && s.kind !== 'battery' ? homeAlarmFitText(zone, o) : null;
              return (
                <Row
                  key={s.id}
                  icon={s.kind === 'battery' ? BatteryLow : CircleAlert}
                  tone="amber"
                  title={s.name}
                  detail={[s.detail, fit].filter(Boolean).join(' · ')}
                  data={`alarm-sensor:${s.id}`}
                />
              );
            })}
          </>
        ) : null}
        {steps ? (
          <Notice
            icon={ShieldAlert}
            data="alarm-steps"
            tone={held.operation === 'live' ? 'warn' : 'plain'}
            action={access.setup && setupHref ? <More href={setupHref}>{wl.steps.see}</More> : undefined}
          >
            {steps}
          </Notice>
        ) : null}
        {view.access.length ? (
          <>
            <h3 className={a.sub}>{w.access.title}</h3>
            {view.access.map((d) => (
              <Row
                key={d.id}
                icon={d.kind === 'gate' ? Fence : LockKeyhole}
                tone={d.tone}
                title={d.name}
                detail={d.detail}
                data={`alarm-access:${d.id}`}
                end={
                  d.actions.length ? (
                    <span className={a.actions}>
                      {d.actions.map((act) => (
                        <Button
                          key={act.kind}
                          label={act.spoken}
                          disabled={busy}
                          onClick={() =>
                            act.kind === 'release' || act.kind === 'secure'
                              ? send({ kind: act.kind, access: d.id })
                              : undefined
                          }
                        >
                          {act.label}
                        </Button>
                      ))}
                    </span>
                  ) : undefined
                }
              />
            ))}
          </>
        ) : null}
        {view.gaps ? (
          <div data-alarm-gaps="">
            <h3 className={a.label}>{view.gaps.title}</h3>
            <ul className={a.list}>
              {view.gaps.items.map((t) => (
                <li key={t} className={a.note}>
                  {t}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <ul className={`${a.list} ${a.checked}`} data-alarm-rights="">
          {view.rights.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
        {more && held.operation !== 'off' ? (
          <div className={a.actions} data-alarm-more="">
            {view.partitions
              .filter((p) => p.panic !== 'off')
              .map((p) => (
                <Button
                  key={p.id}
                  icon={Siren}
                  label={fillWords(wl.panic.title, { name: p.name })}
                  onClick={() => openSheet({ kind: 'panic', partition: p.id })}
                >
                  {wl.panic.button}
                </Button>
              ))}
            {!shared && access.connected && held.you.disarm.length ? (
              <Button onClick={() => openSheet({ kind: 'codes' })}>{wl.codes.open}</Button>
            ) : null}
            {access.connected && access.role !== 'member' ? (
              <Button onClick={() => openSheet({ kind: 'log' })}>{wl.log.open}</Button>
            ) : null}
          </div>
        ) : null}
        {held.operation === 'live' ? <p className={a.checked}>{wl.lead.live}</p> : null}
        <p className={a.checked}>
          {view.checked}
          {req.sending ? ` · ${w.act.sending}` : ''}
        </p>
      </Card>
      <ArmSheet
        status={held}
        partition={partition}
        sending={busy}
        returnTo={opener}
        onSend={async (request) => {
          await acting.ask(request);
          setArming(null);
        }}
        onClose={() => setArming(null)}
        o={o}
      />
      {more ? (
        <>
          <CodePad
            place={place}
            acting={acting}
            status={held}
            sending={req.sending}
            returnTo={opener}
            o={o}
          />
          <PanicSheet
            place={place}
            p={
              sheet?.kind === 'panic'
                ? (view.partitions.find((x) => x.id === sheet.partition && x.panic !== 'off') ?? null)
                : null
            }
            returnTo={opener}
            onClose={() => setSheet(null)}
            o={o}
          />
          <CodesSheet
            place={place}
            open={sheet?.kind === 'codes'}
            returnTo={opener}
            onClose={() => setSheet(null)}
            o={o}
          />
          <LogSheet
            place={place}
            status={held}
            open={sheet?.kind === 'log'}
            returnTo={opener}
            onClose={() => setSheet(null)}
            o={o}
          />
        </>
      ) : null}
      <Announcer said={said} />
    </>
  );
}

function ArmSheet({
  status,
  partition,
  sending,
  returnTo,
  onSend,
  onClose,
  o,
}: {
  status: AlarmStatus;
  partition: HomeAlarmPartitionView | null;
  sending: boolean;
  returnTo: RefObject<HTMLElement | null>;
  onSend: (request: HomeAlarmRequest) => void;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const [draft, setDraft] = useState<HomeAlarmArmDraft>({ mode: null, bypass: [] });
  const [tried, setTried] = useState(false);
  const legend = useId();
  const bypassLegend = useId();
  const id = partition?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new partition starts with nothing chosen
  useEffect(() => {
    setDraft({ mode: null, bypass: [] });
    setTried(false);
  }, [id]);
  const row = status.partitions.find((p) => p.id === id);
  const controls = partition?.controls ?? { arm: [], bypass: [] };
  const choice = partition ? homeAlarmArmChoice(status, partition.id, draft, controls) : null;
  const texts = new Map((partition?.blockers ?? []).map((b) => [b.key, b.text]));
  const zones = new Map(status.zones.map((z) => [z.id, z.name]));
  const missing = tried && choice && !choice.ok ? choice.missing : [];
  const max = row?.maxBypass ?? 0;
  const wl = homeAlarmLiveWords(o.locale);
  // From 2.59 (`mine` comes with it) a rehearsal is started, never armed.
  const rehearse = status.operation !== 'live' && status.mine !== undefined ? wl.rehearse : null;
  const look = partition ? homeAlarmUnconfirmed(status, partition.id, draft.mode, draft.bypass) : [];
  const away = partition && draft.bypass.length ? homeAlarmAwayNote(status, partition.id, o) : null;
  return (
    <Sheet
      open={partition !== null}
      onClose={onClose}
      title={partition ? fillWords(rehearse?.title ?? w.arm.title, { name: partition.name }) : ''}
      returnTo={returnTo}
      data="alarm-arm"
      actions={
        <>
          <Button onClick={onClose}>{w.arm.cancel}</Button>
          <Button
            primary
            disabled={sending}
            onClick={() => {
              setTried(true);
              if (choice?.ok) onSend(choice.request);
            }}
          >
            {sending ? w.act.sending : (rehearse?.act.arm ?? w.arm.send)}
          </Button>
        </>
      }
    >
      <p className={a.note}>
        {status.operation === 'live' ? wl.arm.note : (rehearse?.note ?? w.arm.rehearsal)}
      </p>
      <fieldset className={a.fields} aria-labelledby={legend}>
        <legend id={legend} className={a.legend}>
          {w.arm.mode}
        </legend>
        {controls.arm.map((m: AlarmMode) => (
          <label key={m} className={a.option}>
            <input
              type="radio"
              name={`${legend}-mode`}
              checked={draft.mode === m}
              onChange={() => setDraft((d) => ({ ...d, mode: m }))}
            />
            {w.modes[m]}
          </label>
        ))}
      </fieldset>
      {missing.includes('mode') ? (
        <p className={a.problem} role="alert">
          {w.arm.chooseMode}
        </p>
      ) : null}
      {controls.bypass.length && max > 0 ? (
        <fieldset className={a.fields} aria-labelledby={bypassLegend}>
          <legend id={bypassLegend} className={a.legend}>
            {w.arm.bypass}
          </legend>
          <p className={a.note}>{fillWords(w.arm.bypassLine, { max: String(max) })}</p>
          {controls.bypass.map((z) => (
            <label key={z} className={a.option}>
              <input
                type="checkbox"
                checked={draft.bypass.includes(z)}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setDraft((d) => ({
                    ...d,
                    bypass: on ? [...d.bypass, z] : d.bypass.filter((x) => x !== z),
                  }));
                }}
              />
              {zones.get(z) ?? z}
            </label>
          ))}
          {away ? (
            <p className={a.note} role="status" data-alarm-away="">
              {away}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      {look.length ? (
        <fieldset className={a.fields} data-alarm-look="">
          <legend className={a.legend}>{wl.arm.unconfirmed}</legend>
          {look.map((z) => (
            <label key={z.id} className={a.option}>
              <input
                type="checkbox"
                checked={draft.looked?.includes(z.id) ?? false}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setDraft((d) => {
                    const rest = (d.looked ?? []).filter((x) => x !== z.id);
                    return { ...d, looked: on ? [...rest, z.id] : rest };
                  });
                }}
              />
              <span>
                {fillWords(wl.arm.checked, { name: z.name })}
                <span
                  className={`${a.note} ${a.muted}`}
                >{` · ${fillWords(wl.unconfirmed, { name: z.name })}`}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {missing.includes('look') ? (
        <p className={a.problem} role="alert">
          {wl.arm.missing}
        </p>
      ) : null}
      {missing.includes('too_many') || (choice && draft.bypass.length > max) ? (
        <p className={a.problem} role="alert">
          {fillWords(w.arm.tooMany, { max: String(max) })}
        </p>
      ) : null}
      {draft.mode && choice ? (
        <>
          <h3 className={a.label}>{w.arm.inTheWay}</h3>
          {choice.blockers.length ? (
            <ul className={a.list} data-alarm-arm-blockers="">
              {choice.blockers.map((b) => (
                <li key={`${b.kind}:${b.id}`}>{texts.get(`${b.kind}:${b.id}`) ?? b.id}</li>
              ))}
            </ul>
          ) : (
            <p className={a.note}>{w.arm.clear}</p>
          )}
        </>
      ) : null}
    </Sheet>
  );
}
