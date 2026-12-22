/**
 * The alarm on Home on the phone (Home API 2.34, `docs/contracts/home-alarm.md`), for everyone on the Home box: that it
 * is a rehearsal and nothing is connected, what needs doing with the next step where the person can take it, each
 * partition with what keeps it from arming and its incidents, the locks and gates, and the person's own rights. The
 * buttons are exactly the ones the person's own rights, role and route allow on an answer Home gave in the last 30
 * seconds, and each request is checked once more just before it goes; nothing is sent again by itself. From 2.59 a
 * partition that counts down or goes off comes first, sensors that don't watch stand out, and codes, a passkey, panic,
 * the steps to a live alarm and what happened open from here (`HomeAlarmLive.tsx`). Everything it
 * words and decides comes from `@whombat/client/home-box-app` (`alarm.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmStatus,
  fillWords,
  type HomeAlarmArmDraft,
  type HomeAlarmNames,
  type HomeAlarmPartitionView,
  type HomeAlarmRequest,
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
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { type HomeAlarmPlace, useHomeAlarmPlace } from '../../homeBoxApp/alarmHere';
import { useHomeDevice } from '../../homeBoxApp/device';
import { Pill, Tick } from '../../homeBoxApp/HomeChoices';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  BatteryLow,
  CircleAlert,
  Clock3,
  Fence,
  LockKeyhole,
  type LucideIcon,
  RefreshCw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Unplug,
  WifiOff,
} from '../../ui/icons';
import { AlarmNow, CodePad, CodesSheet, LogSheet, PanicSheet } from './HomeAlarmLive';
import {
  announce,
  HouseholdButton,
  HouseholdCard,
  HouseholdNoticeView,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdTag,
  useShownSheet,
} from './householdParts';

/** The alarm on the open Home box's Home tab, from 2.34; `onSetup` opens Settings, where the owner sets it up. */
export function HomeAlarmHere({ o, onSetup }: { o: HomeViewOptions; onSetup?: () => void }) {
  const place = useHomeAlarmPlace(useHomeBoxScope());
  return place ? <HomeAlarm key={place.box} place={place} o={o} {...(onSetup && { onSetup })} /> : null;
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
  onSetup,
}: {
  place: HomeAlarmPlace;
  o: HomeViewOptions;
  /** Opens the owner's alarm setup; without it, no button for it. */
  onSetup?: () => void;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const alarm = useHomeAlarm(place.app, place);
  const req = useHomeAlarmRequest(place.app, { box: place.box, session: place.session });
  const [arming, setArming] = useState<string | null>(null);
  const { access, status, now } = alarm;
  const held = status?.status === 'alarm' ? status : null;
  const more = access.view === 'shown' && access.more;
  const device = useHomeDevice();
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
    platform: device?.passkeys?.platform ?? null,
    rpId: HOSTED_APP_RP_ID,
    locale: o.locale,
  });
  /** What is open over the card, besides arming. */
  const [sheet, setSheet] = useState<{ kind: 'panic'; partition: string } | { kind: 'codes' | 'log' } | null>(
    null,
  );
  // Another session: a sheet of the one before closes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the session matters here
  useEffect(() => {
    setArming(null);
    setSheet(null);
    acting.close();
  }, [place.session]);
  const outcome = outcomeText(req.state, held, o, names);
  const st = req.state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per outcome
  useEffect(() => {
    if (outcome) announce(outcome.text);
  }, [st]);
  if (access.view === 'older') return null;
  if (!status) {
    if (!alarm.error) return null;
    return (
      <HouseholdCard title={w.title}>
        <View testID="alarm-failed" accessibilityRole="alert">
          <HouseholdNoticeView
            icon={WifiOff}
            text={homeAppErrorText(alarm.error, o)}
            tone="warn"
            action={{ label: w.readAgain, icon: RefreshCw, onPress: alarm.readAgain }}
          />
        </View>
      </HouseholdCard>
    );
  }
  if (!held || !view) {
    // No alarm: only the owner hears of it, with the way to set one up where they can.
    if (access.view !== 'shown' || !access.owner) return null;
    return (
      <HouseholdCard title={w.title} right={<HouseholdTag text={w.rehearsal.tag} tone="lilac" />}>
        <View testID="alarm-none">
          <HouseholdNoticeView
            icon={Unplug}
            text={w.noneOwner}
            action={access.setup && onSetup ? { label: w.openSetup, icon: Settings, onPress: onSetup } : null}
          />
        </View>
      </HouseholdCard>
    );
  }

  const send = (request: HomeAlarmRequest) => void acting.ask(request);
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
  const small = { size: 14, lh: 1.45, color: theme.colors.ink2 } as const;
  return (
    <>
      <HouseholdCard
        title={w.title}
        right={<HouseholdTag text={view.tag.text} tone={view.tag.tone === 'bad' ? 'amber' : view.tag.tone} />}
      >
        <View testID="alarm" style={{ gap: 10 }}>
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
            <View testID="alarm-rehearsal">
              <HouseholdNoticeView icon={Unplug} text={view.rehearsal} />
            </View>
          ) : null}
          {!access.connected ? (
            <View testID="alarm-offline">
              <HouseholdNoticeView icon={WifiOff} text={w.offline} />
            </View>
          ) : !view.fresh ? (
            <View testID="alarm-old">
              <HouseholdNoticeView
                icon={RefreshCw}
                text={fillWords(w.old, { time: homeAlarmClock(held.checked, o) })}
                action={{ label: w.readAgain, onPress: alarm.readAgain }}
              />
            </View>
          ) : null}
          {view.fenced ? (
            <View testID="alarm-fenced" accessibilityRole="alert">
              <HouseholdNoticeView icon={CircleAlert} text={w.fenced} tone="warn" />
            </View>
          ) : null}
          {view.fault ? (
            <View testID="alarm-fault" accessibilityRole="alert">
              <HouseholdNoticeView icon={ShieldAlert} text={view.fault} tone="warn" />
            </View>
          ) : null}
          {acting.problem && !acting.pad ? (
            <View testID="alarm-proof" accessibilityRole="alert">
              <HouseholdNoticeView icon={CircleAlert} text={acting.problem} tone="warn" />
            </View>
          ) : null}
          {outcome && !arming && !acting.pad ? (
            <View
              testID={`alarm-outcome-${req.state.status}`}
              {...(outcome.alert && { accessibilityRole: 'alert' as const })}
            >
              <HouseholdNoticeView
                icon={outcome.alert ? CircleAlert : Unplug}
                text={outcome.text}
                detail={outcome.items.length ? outcome.items.join('\n') : null}
                tone={outcome.alert ? 'warn' : 'plain'}
              />
            </View>
          ) : null}
          {view.needs.map((n) => {
            const a = n.action;
            const action = !a
              ? null
              : a.kind === 'setup'
                ? onSetup
                  ? { label: a.label, icon: Settings, onPress: onSetup }
                  : null
                : {
                    label: a.label,
                    spoken: a.spoken,
                    onPress: () => {
                      if (
                        n.partition &&
                        (a.kind === 'acknowledge' || a.kind === 'reset' || a.kind === 'disarm')
                      )
                        send({ kind: a.kind, partition: n.partition });
                    },
                  };
            return (
              <View key={n.key} testID={`alarm-need-${n.key}`}>
                <HouseholdNoticeView icon={CircleAlert} text={n.text} action={action} />
              </View>
            );
          })}
        </View>
        {view.partitions.map((p, i) => (
          <View key={p.id} testID={`alarm-partition-${p.id}`}>
            <HouseholdRowView
              row={{ glyph: 'shield', tone: p.tone, title: p.name, detail: p.detail, to: null }}
              icon={PHASE_ICON[p.phase]}
              first={i === 0}
            />
            <View style={{ gap: 6, paddingLeft: 4, paddingBottom: 12 }}>
              {p.notes.map((t) => (
                <Text key={t} {...small}>
                  {t}
                </Text>
              ))}
              {p.phase === 'disarmed' ? (
                p.blockers.length ? (
                  <>
                    <Text size={14} weight={600} accessibilityRole="header">
                      {w.partition.blocking}
                    </Text>
                    {p.blockers.map((b) => (
                      <View
                        key={b.key}
                        testID={`alarm-blocker-${b.key}`}
                        style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
                      >
                        <Text {...small} style={{ flexShrink: 1, flexBasis: 160, flexGrow: 1 }}>
                          {b.text}
                        </Text>
                        {b.secure ? (
                          <HouseholdButton
                            label={b.secure.label}
                            spoken={b.secure.spoken}
                            icon={LockKeyhole}
                            disabled={busy}
                            onPress={() => send({ kind: 'secure', access: b.id })}
                          />
                        ) : null}
                      </View>
                    ))}
                  </>
                ) : p.ready ? (
                  <Text {...small}>{w.partition.ready}</Text>
                ) : null
              ) : null}
              {p.latches.length ? (
                <>
                  <Text size={14} weight={600} accessibilityRole="header">
                    {w.partition.incidents}
                  </Text>
                  {p.latches.map((l) => (
                    <Text key={l.id} {...small} testID={`alarm-latch-${l.id}`}>
                      {`${l.text} · ${l.state}`}
                    </Text>
                  ))}
                </>
              ) : null}
              {below(p).length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                  {below(p).map((act) => (
                    <HouseholdButton
                      key={act.kind}
                      label={act.label}
                      spoken={act.spoken}
                      kind={act.kind === 'arm' || act.kind === 'disarm' ? 'primary' : 'plain'}
                      disabled={busy}
                      onPress={() => {
                        if (act.kind === 'arm') {
                          req.dismiss();
                          setArming(p.id);
                        } else if (
                          act.kind === 'disarm' ||
                          act.kind === 'acknowledge' ||
                          act.kind === 'reset'
                        )
                          send({ kind: act.kind, partition: p.id });
                      }}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        ))}
        {sensors.length ? (
          <View testID="alarm-sensors">
            <Text size={15} weight={700} accessibilityRole="header" style={{ marginTop: 6 }}>
              {wl.sensors.title}
            </Text>
            {sensors.map((s, i) => {
              const zone = held.zones.find((z) => z.id === s.id);
              const fit = zone && s.kind !== 'battery' ? homeAlarmFitText(zone, o) : null;
              return (
                <HouseholdRowView
                  key={s.id}
                  row={{
                    glyph: 'alert',
                    tone: 'amber',
                    title: s.name,
                    detail: [s.detail, fit].filter(Boolean).join(' · '),
                    to: null,
                  }}
                  icon={s.kind === 'battery' ? BatteryLow : CircleAlert}
                  first={i === 0}
                />
              );
            })}
          </View>
        ) : null}
        {steps ? (
          <View testID="alarm-steps" style={{ paddingTop: 8 }}>
            <HouseholdNoticeView
              icon={ShieldAlert}
              {...(held.operation === 'live' && { tone: 'warn' as const })}
              text={steps}
              action={
                access.setup && onSetup ? { label: wl.steps.see, icon: Settings, onPress: onSetup } : null
              }
            />
          </View>
        ) : null}
        {view.access.length ? (
          <View testID="alarm-access">
            <Text size={15} weight={700} accessibilityRole="header" style={{ marginTop: 6 }}>
              {w.access.title}
            </Text>
            {view.access.map((d, i) => (
              <View key={d.id} testID={`alarm-access-${d.id}`}>
                <HouseholdRowView
                  row={{ glyph: 'lock', tone: d.tone, title: d.name, detail: d.detail, to: null }}
                  icon={d.kind === 'gate' ? Fence : LockKeyhole}
                  first={i === 0}
                  end={
                    d.actions.length ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {d.actions.map((act) => (
                          <HouseholdButton
                            key={act.kind}
                            label={act.label}
                            spoken={act.spoken}
                            disabled={busy}
                            onPress={() => {
                              if (act.kind === 'release' || act.kind === 'secure')
                                send({ kind: act.kind, access: d.id });
                            }}
                          />
                        ))}
                      </View>
                    ) : undefined
                  }
                />
              </View>
            ))}
          </View>
        ) : null}
        {view.gaps ? (
          <View testID="alarm-gaps" style={{ gap: 4, paddingTop: 8 }}>
            <Text size={14} weight={600} accessibilityRole="header">
              {view.gaps.title}
            </Text>
            {view.gaps.items.map((t) => (
              <Text key={t} {...small}>
                {t}
              </Text>
            ))}
          </View>
        ) : null}
        {more && held.operation !== 'off' ? (
          <View
            testID="alarm-more"
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 10 }}
          >
            {view.partitions
              .filter((p) => p.panic !== 'off')
              .map((p) => (
                <HouseholdButton
                  key={p.id}
                  icon={Siren}
                  label={wl.panic.button}
                  spoken={fillWords(wl.panic.title, { name: p.name })}
                  onPress={() => setSheet({ kind: 'panic', partition: p.id })}
                />
              ))}
            {!shared && access.connected && held.you.disarm.length ? (
              <HouseholdButton label={wl.codes.open} onPress={() => setSheet({ kind: 'codes' })} />
            ) : null}
            {access.connected && access.role !== 'member' ? (
              <HouseholdButton label={wl.log.open} onPress={() => setSheet({ kind: 'log' })} />
            ) : null}
          </View>
        ) : null}
        <View testID="alarm-rights" style={{ gap: 4, paddingTop: 8 }}>
          {held.operation === 'live' ? (
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {wl.lead.live}
            </Text>
          ) : null}
          {view.rights.map((t) => (
            <Text key={t} size={13.5} lh={1.45} color={theme.colors.mut}>
              {t}
            </Text>
          ))}
          <Text size={13.5} lh={1.45} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {req.sending ? `${view.checked} · ${w.act.sending}` : view.checked}
          </Text>
        </View>
      </HouseholdCard>
      <ArmSheet
        status={held}
        partition={partition}
        sending={busy}
        onSend={async (request) => {
          await acting.ask(request);
          setArming(null);
        }}
        onClose={() => setArming(null)}
        o={o}
      />
      {more ? (
        <>
          <CodePad place={place} acting={acting} status={held} sending={req.sending} o={o} />
          <PanicSheet
            place={place}
            p={
              sheet?.kind === 'panic'
                ? (view.partitions.find((x) => x.id === sheet.partition && x.panic !== 'off') ?? null)
                : null
            }
            onClose={() => setSheet(null)}
            o={o}
          />
          <CodesSheet place={place} open={sheet?.kind === 'codes'} onClose={() => setSheet(null)} o={o} />
          <LogSheet
            place={place}
            status={held}
            open={sheet?.kind === 'log'}
            onClose={() => setSheet(null)}
            o={o}
          />
        </>
      ) : null}
    </>
  );
}

function ArmSheet({
  status,
  partition,
  sending,
  onSend,
  onClose,
  o,
}: {
  status: AlarmStatus;
  partition: HomeAlarmPartitionView | null;
  sending: boolean;
  onSend: (request: HomeAlarmRequest) => void;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeAlarmWords(o.locale), [o.locale]);
  const shown = useShownSheet(partition);
  const [draft, setDraft] = useState<HomeAlarmArmDraft>({ mode: null, bypass: [] });
  const [tried, setTried] = useState(false);
  const id = partition?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new partition starts with nothing chosen
  useEffect(() => {
    setDraft({ mode: null, bypass: [] });
    setTried(false);
  }, [id]);
  const row = status.partitions.find((p) => p.id === shown?.id);
  const controls = shown?.controls ?? { arm: [], bypass: [] };
  const choice = shown ? homeAlarmArmChoice(status, shown.id, draft, controls) : null;
  const texts = new Map((shown?.blockers ?? []).map((b) => [b.key, b.text]));
  const zones = new Map(status.zones.map((z) => [z.id, z.name]));
  const missing = tried && choice && !choice.ok ? choice.missing : [];
  const max = row?.maxBypass ?? 0;
  const wl = homeAlarmLiveWords(o.locale);
  // From 2.59 (`mine` comes with it) a rehearsal is started, never armed.
  const rehearse = status.operation !== 'live' && status.mine !== undefined ? wl.rehearse : null;
  const look = shown ? homeAlarmUnconfirmed(status, shown.id, draft.mode, draft.bypass) : [];
  const away = shown && draft.bypass.length ? homeAlarmAwayNote(status, shown.id, o) : null;
  const problem = (text: string, testID: string) => (
    <View accessibilityRole="alert" testID={testID}>
      <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
        {text}
      </Text>
    </View>
  );
  return (
    <HouseholdSheet
      visible={partition !== null}
      icon={Shield}
      title={shown ? fillWords(rehearse?.title ?? w.arm.title, { name: shown.name }) : ''}
      sub={status.operation === 'live' ? wl.arm.note : (rehearse?.note ?? w.arm.rehearsal)}
      close={w.arm.cancel}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton label={w.arm.cancel} grow onPress={onClose} />
          <HouseholdButton
            label={sending ? w.act.sending : (rehearse?.act.arm ?? w.arm.send)}
            kind="primary"
            grow
            busy={sending}
            onPress={() => {
              setTried(true);
              if (choice?.ok) onSend(choice.request);
            }}
          />
        </>
      }
    >
      <View style={{ gap: 8 }} testID="alarm-arm">
        <Text size={14} weight={600} accessibilityRole="header">
          {w.arm.mode}
        </Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={w.arm.mode}
          style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
        >
          {controls.arm.map((m) => (
            <Pill
              key={m}
              label={w.modes[m]}
              role="radio"
              chosen={draft.mode === m}
              onPress={() => setDraft((d) => ({ ...d, mode: m }))}
              testID={`alarm-arm-mode-${m}`}
            />
          ))}
        </View>
        {missing.includes('mode') ? problem(w.arm.chooseMode, 'alarm-arm-mode-missing') : null}
        {controls.bypass.length && max > 0 ? (
          <>
            <Text size={14} weight={600} accessibilityRole="header" style={{ marginTop: 6 }}>
              {w.arm.bypass}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {fillWords(w.arm.bypassLine, { max: String(max) })}
            </Text>
            {controls.bypass.map((z) => (
              <Tick
                key={z}
                label={zones.get(z) ?? z}
                checked={draft.bypass.includes(z)}
                onChange={(on) =>
                  setDraft((d) => ({ ...d, bypass: on ? [...d.bypass, z] : d.bypass.filter((x) => x !== z) }))
                }
                testID={`alarm-arm-bypass-${z}`}
              />
            ))}
            {away ? (
              <View accessibilityLiveRegion="polite" testID="alarm-arm-away">
                <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                  {away}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
        {look.length ? (
          <View testID="alarm-arm-look">
            <Text size={14} weight={600} accessibilityRole="header" style={{ marginTop: 6 }}>
              {wl.arm.unconfirmed}
            </Text>
            {look.map((z) => (
              <Tick
                key={z.id}
                label={fillWords(wl.arm.checked, { name: z.name })}
                checked={draft.looked?.includes(z.id) ?? false}
                onChange={(on) =>
                  setDraft((d) => {
                    const rest = (d.looked ?? []).filter((x) => x !== z.id);
                    return { ...d, looked: on ? [...rest, z.id] : rest };
                  })
                }
                testID={`alarm-arm-look-${z.id}`}
              />
            ))}
          </View>
        ) : null}
        {missing.includes('look') ? problem(wl.arm.missing, 'alarm-arm-look-missing') : null}
        {missing.includes('too_many') || draft.bypass.length > max
          ? problem(fillWords(w.arm.tooMany, { max: String(max) }), 'alarm-arm-too-many')
          : null}
        {draft.mode && choice ? (
          <View style={{ gap: 4, marginTop: 6 }} testID="alarm-arm-blockers">
            <Text size={14} weight={600} accessibilityRole="header">
              {w.arm.inTheWay}
            </Text>
            {choice.blockers.length ? (
              choice.blockers.map((b) => (
                <Text key={`${b.kind}:${b.id}`} size={13.5} lh={1.45} color={theme.colors.ink2}>
                  {texts.get(`${b.kind}:${b.id}`) ?? b.id}
                </Text>
              ))
            ) : (
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {w.arm.clear}
              </Text>
            )}
          </View>
        ) : null}
      </View>
    </HouseholdSheet>
  );
}
