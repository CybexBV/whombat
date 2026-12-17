/**
 * The alarm on Home on the phone (Home API 2.34, `docs/contracts/home-alarm.md`), for everyone on the Home box: that it
 * is a rehearsal and nothing is connected, what needs doing with the next step where the person can take it, each
 * partition with what keeps it from arming and its incidents, the locks and gates, and the person's own rights. The
 * buttons are exactly the ones the person's own rights, role and route allow on an answer Home gave in the last 30
 * seconds, and each request is checked once more just before it goes; nothing is sent again by itself. Everything it
 * words and decides comes from `@whombat/client/home-box-app` (`alarm.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmStatus,
  fillWords,
  type HomeAlarmArmDraft,
  type HomeAlarmPartitionView,
  type HomeAlarmRequest,
  homeAlarmArmChoice,
  homeAlarmClock,
  homeAlarmDoneText,
  homeAlarmRefusalText,
  homeAlarmView,
  homeAlarmWords,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import {
  type HomeAlarmRequestState,
  useHomeAlarm,
  useHomeAlarmRequest,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { type HomeAlarmPlace, useHomeAlarmPlace } from '../../homeBoxApp/alarmHere';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Pill, Tick } from '../../homeBoxApp/MigrateLedger';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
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
  Unplug,
  WifiOff,
} from '../../ui/icons';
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
): { alert: boolean; text: string; items: readonly string[] } | null {
  const w = homeAlarmWords(o.locale);
  switch (s.status) {
    case 'done':
    case 'withheld':
      return { alert: false, text: homeAlarmDoneText(s.request, status, o), items: [] };
    case 'refused': {
      const r = homeAlarmRefusalText(s.why, s.items, status, o);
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
  const view = useMemo(() => (held ? homeAlarmView(held, access, now, o) : null), [held, access, now, o]);
  // Another session: a sheet of the one before closes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the session matters here
  useEffect(() => setArming(null), [place.session]);
  const outcome = outcomeText(req.state, held, o);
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

  const send = (request: HomeAlarmRequest) => void req.send(request, { status: held, access });
  const partition = arming ? (view.partitions.find((p) => p.id === arming) ?? null) : null;
  const small = { size: 14, lh: 1.45, color: theme.colors.ink2 } as const;
  return (
    <>
      <HouseholdCard title={w.title} right={<HouseholdTag text={w.rehearsal.tag} tone="lilac" />}>
        <View testID="alarm" style={{ gap: 10 }}>
          <View testID="alarm-rehearsal">
            <HouseholdNoticeView icon={Unplug} text={view.rehearsal} />
          </View>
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
          {outcome && !arming ? (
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
                            disabled={req.sending}
                            onPress={() => send({ kind: 'secure', access: b.id })}
                          />
                        ) : null}
                      </View>
                    ))}
                  </>
                ) : (
                  <Text {...small}>{w.partition.ready}</Text>
                )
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
              {p.actions.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                  {p.actions.map((act) => (
                    <HouseholdButton
                      key={act.kind}
                      label={act.label}
                      spoken={act.spoken}
                      kind={act.kind === 'arm' || act.kind === 'disarm' ? 'primary' : 'plain'}
                      disabled={req.sending}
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
                            disabled={req.sending}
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
        <View testID="alarm-rights" style={{ gap: 4, paddingTop: 8 }}>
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
        sending={req.sending}
        onSend={async (request) => {
          const next = await req.send(request, { status: held, access });
          if (next.status !== 'idle') setArming(null);
        }}
        onClose={() => setArming(null)}
        o={o}
      />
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
      title={shown ? fillWords(w.arm.title, { name: shown.name }) : ''}
      sub={w.arm.rehearsal}
      close={w.arm.cancel}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton label={w.arm.cancel} grow onPress={onClose} />
          <HouseholdButton
            label={sending ? w.act.sending : w.arm.send}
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
          </>
        ) : null}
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
