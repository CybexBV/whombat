/**
 * The local alarm in the apps, rehearsed (Home API 2.34, `docs/contracts/home-alarm.md`): who sees what on which route,
 * each partition, lock and gate as the cards draw them with what keeps a partition from arming and what needs doing, the
 * person's own requests as the contract allows them now, and the owner's setup: a draft changed here, its review by
 * Home, a save that is always switched off, undo and rehearsing in shadow. Pure and shared by the web and the phone;
 * `alarmReact.ts` reads and asks.
 *
 * While the alarm rehearses its outputs are disconnected: every view says so, and nothing here claims a siren, lock or
 * gate moved. From 2.59 it may be live, behind the steps and the release of `alarmLive.ts`; only then the rehearsal goes.
 * A request is offered only when the contract's own `alarmControls` offers it for the answer held now, and it is checked
 * again just before it is sent (`homeAlarmRequestOffered`): the answer's age, the person's role and route, and their
 * own rights. Home still decides. Nothing here keeps a code, a credential or another person's rights.
 */

import { formatLocaleOf } from '@whombat/core/i18n';
import {
  ALARM_ACCESS_MAX,
  ALARM_DELAY_MAX_SECONDS,
  ALARM_FEEDBACK_MAX_AGE_SECONDS,
  ALARM_MODES,
  ALARM_PARTITIONS_MAX,
  ALARM_SIREN_MAX_SECONDS,
  ALARM_SIREN_MIN_SECONDS,
  ALARM_SIRENS_MAX,
  ALARM_STATUS_FRESH_SECONDS,
  ALARM_SUPERVISION_MAX_SECONDS,
  ALARM_SUPERVISION_MIN_SECONDS,
  ALARM_SWINGER_MAX,
  ALARM_TRANSFER_GAPS,
  ALARM_ZONES_MAX,
  type AlarmAccessControls,
  type AlarmAccessRow,
  type AlarmBlocker,
  type AlarmGrantChange,
  type AlarmGrantSet,
  type AlarmMode,
  type AlarmOperationRefusal,
  type AlarmPartitionControls,
  type AlarmPartitionSetup,
  type AlarmPersonGrant,
  type AlarmPhase,
  type AlarmProof,
  type AlarmRefusal,
  type AlarmRefusalItem,
  type AlarmRuns,
  type AlarmSaveRefusal,
  type AlarmSensorRow,
  AlarmSetup,
  type AlarmSetupPreview,
  type AlarmStatus,
  type AlarmStatusOutput,
  type AlarmZoneSense,
  type AlarmZoneType,
  alarmArmBlockers,
  alarmControls,
  alarmView,
  type DeviceRow,
  HOME_ALARM_MINOR,
  type HomeApiVersion,
  type HomeCallInput,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ALARM_WORDS } from '../i18n/messages/homeAlarm';
import {
  type HomeAlarmNames,
  type HomeAlarmTag,
  homeAlarmAwayNote,
  homeAlarmCauseText,
  homeAlarmLiveSpoken,
  homeAlarmLiveWords,
  homeAlarmTag,
  homeAlarmTriggeredText,
  homeAlarmUnconfirmed,
} from './alarmLive';
import { homeAlarmMoreWithout, homeAlarmPartitionMoreText } from './alarmSetupMore';
import {
  HOME_ALARM_COMMAND_CHOICES,
  HOME_ALARM_ROLES,
  type HomeAlarmDraft,
  homeAlarmCommandKey,
  homeAlarmCommandText,
  homeAlarmDraftOf,
  homeAlarmFeedbackText,
  homeAlarmIds,
  homeAlarmNewId,
  homeAlarmRolesBelow,
  homeAlarmTaken,
} from './alarmSetupParts';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  AlarmAccessRow,
  AlarmMode,
  AlarmOperation,
  AlarmOperationRefusal,
  AlarmPartitionRow,
  AlarmPersonGrant,
  AlarmPhase,
  AlarmRefusal,
  AlarmSaveRefusal,
  AlarmSetup,
  AlarmSetupPreview,
  AlarmStatus,
  AlarmStatusOutput,
  AlarmZoneSense,
  AlarmZoneType,
} from '@whombat/home-api/v2';
export {
  ALARM_MODES,
  ALARM_PARTITIONS_MAX,
  ALARM_SETUP_CONFIRM_SECONDS,
  ALARM_STATUS_FRESH_SECONDS,
  ALARM_ZONE_TYPES,
  HOME_ALARM_MINOR,
} from '@whombat/home-api/v2';
// A zone's, partition's, siren's, lock's and gate's own changes, and a lock or gate from scratch.
export * from './alarmSetupMore';
export * from './alarmSetupParts';

export function homeAlarmWords(locale?: string | null) {
  return clientTree(locale, HOME_ALARM_WORDS);
}
export type HomeAlarmWords = ReturnType<typeof homeAlarmWords>;

/* Who sees what ------------------------------------------------------------------------------------------------- */

/** Whether the Home box speaks the alarm: Home API 2.34 or later. */
export function homeAlarmSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_ALARM_MINOR;
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeAlarmAsker {
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
}

export type HomeAlarmAccess =
  /** Below 2.34: no alarm anywhere. */
  | { view: 'older' }
  | {
      view: 'shown';
      /** The owner may read and change the setup now: connected on the home network or the box's own Link. */
      setup: boolean;
      owner: boolean;
      connected: boolean;
      role: HomeRole;
      route: HomeRoute;
      /** From 2.59: codes, passkeys, panic, countdowns and the steps to a live alarm. */
      more: boolean;
    };

/**
 * What a page offers about the alarm now, as the contract's `alarmView` decides: a role the app doesn't know yet counts
 * as a member, and a session that isn't open as a Whombat's route, so nothing is offered that Home would refuse.
 */
export function homeAlarmAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  asker: HomeAlarmAsker,
): HomeAlarmAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.connected && asker.route ? asker.route : 'whombat';
  const seen = alarmView(minor, { role, route });
  if (seen.view === 'older') return { view: 'older' };
  return {
    view: 'shown',
    setup: seen.setup && asker.connected,
    owner: role === 'owner',
    connected: asker.connected,
    role,
    route,
    more: homeAlarmLiveSpoken(api),
  };
}

/** Whether an `alarm` answer is current enough to offer a person's controls: Home's own check time, not in the future. */
export function homeAlarmFresh(s: Pick<AlarmStatus, 'checked'>, now: number): boolean {
  const checked = Date.parse(s.checked);
  return Number.isFinite(checked) && checked <= now && now - checked <= ALARM_STATUS_FRESH_SECONDS * 1000;
}

const NO_CONTROLS = { partitions: [], access: [] } as const;

/**
 * What the person may ask now, from the answer held: nothing while offline or below 2.34, and otherwise exactly what
 * the contract's `alarmControls` offers for their role and route at `now`.
 */
export function homeAlarmControls(
  s: AlarmStatusOutput | null | undefined,
  access: HomeAlarmAccess,
  now: number,
): {
  readonly partitions: readonly AlarmPartitionControls[];
  readonly access: readonly AlarmAccessControls[];
} {
  if (!s || access.view !== 'shown' || !access.connected) return NO_CONTROLS;
  const offered = alarmControls(s, { role: access.role, route: access.route }, now);
  if (!access.more || s.status !== 'alarm' || s.operation === 'off' || s.fenced) return offered;
  const partitions = s.partitions.map((p): AlarmPartitionControls => {
    const c = offered.partitions.find((x) => x.partition === p.id) ?? {
      partition: p.id,
      arm: [],
      bypass: [],
      disarm: false,
      acknowledge: false,
      reset: false,
    };
    return c.disarm || !mayAskDisarm(s, p, access.route, now) ? c : { ...c, disarm: true };
  });
  return { partitions, access: offered.access };
}

/**
 * Two ways a disarm is offered that the plain rule leaves out (2.59). Someone at a door with a live alarm counting down
 * or sounding isn't kept waiting for a fresh answer: Home decides, and never calls it stale. And on a device more people
 * use, the code says who it is, so the device's own person needs no right to it.
 */
function mayAskDisarm(
  s: AlarmStatus,
  p: AlarmStatus['partitions'][number],
  route: HomeRoute,
  now: number,
): boolean {
  if (p.phase === 'disarmed' || p.phase === 'fault') return false;
  if (p.lockedUntil !== null && Date.parse(p.lockedUntil) > now) return false;
  if (route !== 'home_network' && !p.remoteDisarm) return false;
  if (p.proof !== 'code' && !s.you.disarm.includes(p.id)) return false;
  return (
    (s.operation === 'live' && (p.phase === 'entry' || p.phase === 'triggered')) || homeAlarmFresh(s, now)
  );
}

/* A person's requests ------------------------------------------------------------------------------------------- */

export type HomeAlarmRequest =
  | {
      kind: 'arm';
      partition: string;
      mode: AlarmMode;
      bypass: readonly string[];
      /** From 2.59: zones not heard since Home restarted that the person looked at themselves. */
      unconfirmed?: readonly string[];
    }
  | { kind: 'disarm'; partition: string }
  | { kind: 'acknowledge'; partition: string }
  | { kind: 'reset'; partition: string }
  | { kind: 'release'; access: string }
  | { kind: 'secure'; access: string };

/**
 * Whether `request` is still offered by the answer held at `now`, checked just before it is sent: fresh, the alarm on
 * and not fenced, the person's own rights, their role and route, and for arming a mode the partition has with only
 * zones they may leave out, no more than it allows.
 */
export function homeAlarmRequestOffered(
  s: AlarmStatusOutput | null | undefined,
  access: HomeAlarmAccess,
  now: number,
  request: HomeAlarmRequest,
): boolean {
  if (s?.status !== 'alarm') return false;
  const c = homeAlarmControls(s, access, now);
  if (request.kind === 'release' || request.kind === 'secure') {
    const a = c.access.find((x) => x.access === request.access);
    return !!a && (request.kind === 'release' ? a.release : a.secure);
  }
  const p = c.partitions.find((x) => x.partition === request.partition);
  if (!p) return false;
  if (request.kind !== 'arm') return p[request.kind];
  const row = s.partitions.find((x) => x.id === request.partition);
  return (
    !!row &&
    p.arm.includes(request.mode) &&
    new Set(request.bypass).size === request.bypass.length &&
    request.bypass.every((z) => p.bypass.includes(z)) &&
    request.bypass.length <= row.maxBypass
  );
}

type RequestCall =
  | { call: 'alarm.arm'; input: HomeCallInput<'alarm.arm'> }
  | { call: 'alarm.disarm'; input: HomeCallInput<'alarm.disarm'> }
  | { call: 'alarm.acknowledge' | 'alarm.reset'; input: HomeCallInput<'alarm.reset'> }
  | { call: 'alarm.access.release' | 'alarm.access.secure'; input: HomeCallInput<'alarm.access.release'> };

/**
 * The call a request makes, naming the revision `alarm` answered. `proof` (a code or a passkey's touch) goes only into
 * the call: a request is kept while its outcome shows, and a code never is.
 */
export function homeAlarmRequestCall(
  request: HomeAlarmRequest,
  revision: number,
  proof?: AlarmProof,
): RequestCall {
  switch (request.kind) {
    case 'arm':
      return {
        call: 'alarm.arm',
        input: {
          revision,
          partition: request.partition,
          mode: request.mode,
          bypass: [...request.bypass],
          ...(request.unconfirmed?.length && { unconfirmed: [...request.unconfirmed] }),
          ...(proof && { proof }),
        },
      };
    case 'disarm':
      return {
        call: 'alarm.disarm',
        input: { revision, partition: request.partition, ...(proof && { proof }) },
      };
    case 'release':
      return {
        call: 'alarm.access.release',
        input: { revision, access: request.access, ...(proof && { proof }) },
      };
    case 'secure':
      return { call: 'alarm.access.secure', input: { revision, access: request.access } };
    default:
      return {
        call: `alarm.${request.kind}`,
        input: { revision, partition: request.partition, ...(proof && { proof }) },
      };
  }
}

/** What the person chose so far in the arm sheet; nothing is chosen for them. */
export interface HomeAlarmArmDraft {
  mode: AlarmMode | null;
  bypass: readonly string[];
  /** From 2.59: zones not heard since a restart that the person says they looked at. */
  looked?: readonly string[];
}

export type HomeAlarmArmMissing = 'mode' | 'too_many' | 'look';

/**
 * The arm request from the sheet, or what is missing, and what keeps the partition from arming in that mode with those
 * zones left out now (as the contract judges it from the answer held; Home judges again when asked).
 */
export function homeAlarmArmChoice(
  s: AlarmStatus,
  partition: string,
  draft: HomeAlarmArmDraft,
  controls: Pick<AlarmPartitionControls, 'arm' | 'bypass'>,
):
  | { ok: true; request: Extract<HomeAlarmRequest, { kind: 'arm' }>; blockers: readonly AlarmBlocker[] }
  | { ok: false; missing: readonly HomeAlarmArmMissing[]; blockers: readonly AlarmBlocker[] } {
  const row = s.partitions.find((p) => p.id === partition);
  const bypass = draft.bypass.filter((z) => controls.bypass.includes(z));
  // A zone the person looked at after a restart no longer stands in the way for being quiet.
  const looked = new Set(
    homeAlarmUnconfirmed(s, partition, draft.mode, bypass)
      .map((z) => z.id)
      .filter((z) => draft.looked?.includes(z)),
  );
  const blockers = (draft.mode ? alarmArmBlockers(s, partition, draft.mode, bypass) : []).filter(
    (b) => !(b.kind === 'zone' && b.problem === 'stale' && looked.has(b.id)),
  );
  const missing: HomeAlarmArmMissing[] = [];
  if (!draft.mode || !controls.arm.includes(draft.mode)) missing.push('mode');
  if (!row || bypass.length > row.maxBypass) missing.push('too_many');
  const unconfirmed = homeAlarmUnconfirmed(s, partition, draft.mode, bypass).map((z) => z.id);
  if (draft.mode && unconfirmed.some((z) => !draft.looked?.includes(z))) missing.push('look');
  if (missing.length || !draft.mode) return { ok: false, missing, blockers };
  return {
    ok: true,
    request: {
      kind: 'arm',
      partition,
      mode: draft.mode,
      bypass,
      ...(unconfirmed.length && { unconfirmed }),
    },
    blockers,
  };
}

/* Words for the status ------------------------------------------------------------------------------------------ */

export type HomeAlarmTone = 'amber' | 'sage' | 'lilac' | null;

const PHASE_TONE: Record<AlarmPhase, HomeAlarmTone> = {
  disarmed: null,
  exit: 'lilac',
  armed: 'sage',
  entry: 'amber',
  triggered: 'amber',
  fault: 'amber',
};

export interface HomeAlarmAction {
  kind: HomeAlarmRequest['kind'];
  label: string;
  /** What a screen reader hears: the action and what it acts on. */
  spoken: string;
}

export interface HomeAlarmBlockerView {
  key: string;
  kind: AlarmBlocker['kind'];
  id: string;
  text: string;
  /** Lock or close it here, when the person may and it isn't locked. */
  secure: HomeAlarmAction | null;
}

export interface HomeAlarmLatchView {
  id: number;
  text: string;
  state: string;
  open: boolean;
}

export interface HomeAlarmPartitionView {
  id: string;
  name: string;
  phase: AlarmPhase;
  phaseText: string;
  tone: HomeAlarmTone;
  detail: string;
  notes: readonly string[];
  blockers: readonly HomeAlarmBlockerView[];
  latches: readonly HomeAlarmLatchView[];
  /** Nothing is in the way, and from 2.59 every sensor it watches is heard from. */
  ready: boolean;
  /** What the person may ask now, in the order the card draws them. */
  actions: readonly HomeAlarmAction[];
  controls: AlarmPartitionControls;
  /** From 2.59: what goes off now for real, with what set it off; null in a rehearsal. */
  alarm: { text: string; items: readonly string[] } | null;
  /** From 2.59: what turning it off here takes besides the right. */
  proof: 'none' | 'passkey' | 'code';
  /** From 2.59: panic from the app; `off` where it isn't offered, and in a rehearsal, which would warn nobody. */
  panic: 'off' | 'silent' | 'audible';
}

export interface HomeAlarmAccessView {
  id: string;
  name: string;
  kind: 'lock' | 'gate';
  secured: 'secured' | 'not_secured' | 'unknown';
  tone: HomeAlarmTone;
  detail: string;
  actions: readonly HomeAlarmAction[];
}

export interface HomeAlarmNeedView {
  key: string;
  text: string;
  /** The person can do it themselves. */
  you: boolean;
  /** What helps next: a request here, the owner's setup, or nothing they can do. */
  action: HomeAlarmAction | { kind: 'setup'; label: string; spoken: string } | null;
  partition: string | null;
}

export interface HomeAlarmView {
  operation: AlarmRuns;
  /** What stands at the right of the title: a rehearsal, or how a live alarm really is. */
  tag: HomeAlarmTag;
  /** That nothing is connected: always shown, never hidden, until the alarm is live. */
  rehearsal: string | null;
  fault: string | null;
  fenced: boolean;
  /** Fresh enough to offer requests. */
  fresh: boolean;
  checked: string;
  needs: readonly HomeAlarmNeedView[];
  partitions: readonly HomeAlarmPartitionView[];
  access: readonly HomeAlarmAccessView[];
  /** The person's own rights, line by line. */
  rights: readonly string[];
  /** For the owner: what stands between this setup and driving equipment. */
  gaps: { title: string; items: readonly string[] } | null;
}

function list(names: readonly string[], o: HomeViewOptions): string {
  const fmt = (Intl as { ListFormat?: typeof Intl.ListFormat }).ListFormat;
  if (!fmt) return names.join(', ');
  return new fmt(formatLocaleOf(o.locale), { type: 'conjunction' }).format(names);
}

function action(
  kind: HomeAlarmRequest['kind'],
  name: string,
  w: HomeAlarmWords,
  gate = false,
  /** What it is called in a rehearsal. */
  own?: string,
): HomeAlarmAction {
  const label =
    own ??
    (kind === 'release'
      ? gate
        ? w.act.open
        : w.act.unlock
      : kind === 'secure'
        ? gate
          ? w.act.close
          : w.act.lock
        : w.act[kind]);
  return { kind, label, spoken: fillWords(w.act.of, { action: label, name }) };
}

function accessStateText(a: Pick<AlarmAccessRow, 'kind' | 'secured'>, w: HomeAlarmWords): string {
  if (a.secured === 'unknown') return w.access.unknown;
  if (a.kind === 'gate') return a.secured === 'secured' ? w.access.gateSecured : w.access.gateOpen;
  return a.secured === 'secured' ? w.access.lockSecured : w.access.lockOpen;
}

function blockerText(b: AlarmBlocker, name: string, kind: 'lock' | 'gate', w: HomeAlarmWords): string {
  if (b.kind === 'zone') {
    const words = w.blockers[b.problem];
    return words ? fillWords(words, { name }) : name;
  }
  if (b.kind === 'home') return w.blockers[b.id];
  const key =
    kind === 'gate'
      ? b.problem === 'stale'
        ? 'gateStale'
        : 'gateOpen'
      : b.problem === 'stale'
        ? 'lockStale'
        : 'lockOpen';
  return fillWords(w.blockers[key], { name });
}

/** A time in the home's clock, as the cards say it. */
export function homeAlarmClock(iso: string, o: HomeViewOptions): string {
  return homeClock(iso, o);
}
const clock = homeAlarmClock;

/** The status as the cards draw it, for an asker with `access`, at `now`. */
export function homeAlarmView(
  s: AlarmStatus,
  access: HomeAlarmAccess,
  now: number,
  o: HomeViewOptions,
  names: HomeAlarmNames = {},
): HomeAlarmView {
  const w = homeAlarmWords(o.locale);
  const wl = homeAlarmLiveWords(o.locale);
  const live = s.operation === 'live';
  const more = access.view === 'shown' && access.more;
  // From 2.59 a rehearsal is called one in every phase, and in what starts and ends it.
  const rehearses = more && s.operation === 'shadow' ? wl.rehearse : null;
  const controls = homeAlarmControls(s, access, now);
  const zones = new Map(s.zones.map((z) => [z.id, z]));
  const doors = new Map(s.access.map((a) => [a.id, a]));
  const parts = new Map(s.partitions.map((p) => [p.id, p]));
  const name = (id: string) => zones.get(id)?.name ?? doors.get(id)?.name ?? parts.get(id)?.name ?? id;
  const secureOf = new Map(controls.access.map((a) => [a.access, a]));

  const partitions = s.partitions.map((p): HomeAlarmPartitionView => {
    const c = controls.partitions.find((x) => x.partition === p.id) ?? {
      partition: p.id,
      arm: [],
      bypass: [],
      disarm: false,
      acknowledge: false,
      reset: false,
    };
    const phaseText = (live ? wl.phases : (rehearses?.phases ?? w.phases))[p.phase];
    const parts1: string[] = [phaseText];
    if (p.mode) parts1.push(w.modes[p.mode]);
    if (p.phase === 'exit' && p.deadline)
      parts1.push(fillWords(w.partition.exitUntil, { time: clock(p.deadline, o) }));
    else if (p.phase === 'entry' && p.deadline)
      parts1.push(fillWords(w.partition.entryUntil, { time: clock(p.deadline, o) }));
    else if (live && p.phase === 'triggered') parts1.push(homeAlarmTriggeredText(p, o));
    else if (p.phase === 'triggered' && p.sirenUntil)
      parts1.push(
        fillWords(p.audible ? w.partition.sirenUntil : w.partition.silentUntil, {
          time: clock(p.sirenUntil, o),
        }),
      );
    else parts1.push(fillWords(w.partition.since, { time: clock(p.since, o) }));
    const notes: string[] = [];
    if (p.bypassed.length)
      notes.push(
        `${w.partition.bypassed(p.bypassed.length, { count: String(p.bypassed.length) })}: ${list(p.bypassed.map(name), o)}`,
      );
    if (p.lockedUntil && Date.parse(p.lockedUntil) > now)
      notes.push(fillWords(more ? wl.proof.locked : w.partition.locked, { time: clock(p.lockedUntil, o) }));
    if (!p.remoteDisarm && s.you.disarm.includes(p.id)) notes.push(w.partition.homeOnly);
    const away = c.disarm ? homeAlarmAwayNote(s, p.id, o) : null;
    if (away) notes.push(away);
    const blockers = p.blocking.map((b): HomeAlarmBlockerView => {
      const door = b.kind === 'access' ? doors.get(b.id) : undefined;
      const sec = door ? secureOf.get(door.id) : undefined;
      return {
        key: `${b.kind}:${b.id}`,
        kind: b.kind,
        id: b.id,
        text:
          b.kind === 'door'
            ? fillWords(wl.door[b.problem], { name: names.door?.(b.id) ?? b.id })
            : blockerText(b, name(b.id), door?.kind ?? 'lock', w),
        secure: door && sec?.secure ? action('secure', door.name, w, door.kind === 'gate') : null,
      };
    });
    const latches = s.latches
      .filter((l) => l.partition === p.id)
      .map((l): HomeAlarmLatchView => {
        const kind = w.latches.kinds[l.kind];
        const items = l.items.map((r) => name(r.id));
        const when = fillWords(w.latches.line, { kind, time: clock(l.openedAt, o) });
        const what = [
          homeAlarmCauseText(l, o),
          items.length ? list(items, o) : null,
          w.latches.count(l.count, { count: String(l.count) }),
        ]
          .filter(Boolean)
          .join(' · ');
        return {
          id: l.id,
          text: `${when} · ${what}`,
          state: l.acknowledgedAt
            ? fillWords(w.latches.acknowledged, { time: clock(l.acknowledgedAt, o) })
            : w.latches.open,
          open: l.acknowledgedAt === null,
        };
      });
    const actions: HomeAlarmAction[] = [];
    if (c.arm.length) actions.push(action('arm', p.name, w, false, rehearses?.act.arm));
    if (c.disarm) actions.push(action('disarm', p.name, w, false, rehearses?.act.disarm));
    if (c.acknowledge) actions.push(action('acknowledge', p.name, w));
    if (c.reset) actions.push(action('reset', p.name, w));
    return {
      id: p.id,
      name: p.name,
      phase: p.phase,
      phaseText,
      // Never the green of a home on guard while it only rehearses.
      tone: rehearses && p.phase === 'armed' ? 'lilac' : PHASE_TONE[p.phase],
      detail: parts1.join(' · '),
      notes,
      blockers,
      latches,
      ready:
        !blockers.length &&
        !s.zones.some((z) => z.partition === p.id && (z.now === 'unknown' || z.confirmed === false)),
      actions,
      controls: c,
      alarm:
        live && p.phase === 'triggered'
          ? {
              text: homeAlarmTriggeredText(p, o),
              items: s.latches
                .filter((l) => l.partition === p.id && l.acknowledgedAt === null && l.kind !== 'trouble')
                .flatMap((l) => {
                  const cause = homeAlarmCauseText(l, o);
                  return [...(cause ? [cause] : []), ...l.items.map((r) => name(r.id))];
                }),
            }
          : null,
      proof: p.proof ?? 'none',
      panic: more && live ? (p.panic ?? 'off') : 'off',
    };
  });

  const accessViews = s.access.map((a): HomeAlarmAccessView => {
    const c = secureOf.get(a.id);
    const gate = a.kind === 'gate';
    const notes: string[] = [accessStateText(a, w)];
    if (a.partition) notes.push(fillWords(w.access.tied, { name: name(a.partition) }));
    if (a.lockedUntil && Date.parse(a.lockedUntil) > now)
      notes.push(fillWords(more ? wl.proof.locked : w.access.locked, { time: clock(a.lockedUntil, o) }));
    else if (!a.remoteRelease && s.you.access.includes(a.id)) notes.push(w.access.homeOnly);
    const actions: HomeAlarmAction[] = [];
    if (c?.release) actions.push(action('release', a.name, w, gate));
    if (c?.secure) actions.push(action('secure', a.name, w, gate));
    return {
      id: a.id,
      name: a.name,
      kind: a.kind,
      secured: a.secured,
      tone: a.secured === 'secured' ? 'sage' : a.secured === 'unknown' ? 'amber' : null,
      detail: notes.join(' · '),
      actions,
    };
  });

  const setupAction = access.view === 'shown' && access.setup ? { kind: 'setup' as const } : null;
  const needs = s.needed.map((n, i): HomeAlarmNeedView => {
    const key = `${n.need}:${'partition' in n ? n.partition : i}`;
    const setup = setupAction ? { kind: 'setup' as const, label: w.openSetup, spoken: w.openSetup } : null;
    switch (n.need) {
      case 'acknowledge':
      case 'reset':
      case 'fault': {
        const p = name(n.partition);
        const c = partitions.find((x) => x.id === n.partition)?.controls;
        const kind = n.need === 'fault' ? 'disarm' : n.need;
        const can = n.you && !!c && c[kind];
        const other =
          n.need === 'acknowledge' ? 'acknowledgeOther' : n.need === 'reset' ? 'resetOther' : 'faultOther';
        return {
          key,
          text: fillWords(n.you ? w.needs[n.need] : w.needs[other], { name: p }),
          you: n.you,
          action: can ? action(kind, p, w) : null,
          partition: n.partition,
        };
      }
      case 'setup':
        return { key, text: w.needs.setup, you: true, action: setup, partition: null };
      case 'shadow':
        return { key, text: w.needs.shadow, you: true, action: setup, partition: null };
      case 'walk_test':
        return {
          key,
          text: `${w.needs.walkTest(n.zones.length, { count: String(n.zones.length) })} ${list(n.zones.map(name), o)}`,
          you: true,
          action: null,
          partition: null,
        };
      case 'review_grants':
        return {
          key,
          text: w.needs.reviewGrants(n.people.length, { count: String(n.people.length) }),
          you: true,
          action: setup,
          partition: null,
        };
      // The steps, a phone nobody can be warned on and an own code (2.59) have places of their own on the card.
      default:
        return { key, text: '', you: true, action: null, partition: null };
    }
  });

  /** An incident to acknowledge later says nothing useful while its alarm still goes off. */
  const waits = (n: HomeAlarmNeedView) =>
    n.key.startsWith('acknowledge:') &&
    partitions.some((p) => p.id === n.partition && ['entry', 'exit', 'triggered'].includes(p.phase));

  const rights: string[] = [];
  const named = (ids: readonly string[]) => list(ids.map(name), o);
  if (s.you.arm.length) rights.push(fillWords(w.you.arm, { list: named(s.you.arm) }));
  if (s.you.disarm.length) rights.push(fillWords(w.you.disarm, { list: named(s.you.disarm) }));
  if (s.you.access.length) rights.push(fillWords(w.you.release, { list: named(s.you.access) }));
  if (!rights.length) rights.push(w.you.none);
  if (s.access.length) rights.push(w.you.secure);

  // From 2.59 the steps say what is left, each with what to do about it.
  const gaps =
    s.gaps && !more
      ? {
          title: w.setup.gaps.title,
          items: ALARM_TRANSFER_GAPS.filter((g) => s.gaps?.missing.includes(g)).map((g) => w.setup.gaps[g]),
        }
      : null;

  return {
    operation: s.operation,
    tag: homeAlarmTag(s, access.view === 'shown' && access.connected && homeAlarmFresh(s, now), o),
    rehearsal: live ? null : s.operation === 'off' ? w.rehearsal.off : w.rehearsal.shadow,
    fault: s.fault ? w.fault[s.fault] : null,
    fenced: s.fenced,
    fresh: homeAlarmFresh(s, now),
    checked: fillWords(w.checked, { time: clock(s.checked, o) }),
    needs: needs.filter((n) => n.text && !(more && (n.key.startsWith('walk_test:') || waits(n)))),
    partitions,
    access: accessViews,
    rights,
    gaps,
  };
}

/* Outcomes ------------------------------------------------------------------------------------------------------ */

/** What a refusal says, with what it is about, by name. */
export function homeAlarmRefusalText(
  why: AlarmRefusal,
  items: readonly AlarmRefusalItem[],
  s: AlarmStatus | null,
  o: HomeViewOptions,
  names: HomeAlarmNames = {},
): { text: string; items: readonly string[] } {
  const w = homeAlarmWords(o.locale);
  const wl = homeAlarmLiveWords(o.locale);
  const zones = new Map((s?.zones ?? []).map((z) => [z.id, z.name]));
  const doors = new Map((s?.access ?? []).map((a) => [a.id, a]));
  const lines = items.map((it) => {
    if (it.kind === 'latch') return fillWords(w.items.latch, { kind: w.latches.kinds[it.latch] });
    if (it.kind === 'zone') {
      const name = zones.get(it.id) ?? it.id;
      // A problem these words don't know (a newer Home) still names the zone.
      const words = it.problem === 'not_bypassable' ? w.items.not_bypassable : w.blockers[it.problem];
      return words ? fillWords(words, { name }) : name;
    }
    if (it.kind === 'door') return fillWords(wl.door[it.problem], { name: names.door?.(it.id) ?? it.id });
    const door = doors.get(it.id);
    return blockerText(
      { kind: 'access', id: it.id, problem: it.problem },
      door?.name ?? it.id,
      door?.kind ?? 'lock',
      w,
    );
  });
  // From 2.59 wrong codes lock one device for a while, not the partition for everyone.
  const locked = why === 'locked_out' && s?.mine !== undefined;
  return { text: locked ? wl.proof.lockedSoon : w.refused[why], items: lines };
}

/** What a request that went through says: done in the alarm's own state, or recorded and held back. */
export function homeAlarmDoneText(
  request: HomeAlarmRequest,
  s: AlarmStatus | null,
  o: HomeViewOptions,
): string {
  const w = homeAlarmWords(o.locale);
  if (request.kind === 'release' || request.kind === 'secure') {
    const name = s?.access.find((a) => a.id === request.access)?.name ?? request.access;
    return fillWords(w.done.withheld, { name });
  }
  const name = s?.partitions.find((p) => p.id === request.partition)?.name ?? request.partition;
  const wl = homeAlarmLiveWords(o.locale);
  // `mine` comes with 2.59: an older Home box keeps its own words for a rehearsal.
  const own = s?.operation === 'live' ? wl.done : s?.mine !== undefined ? wl.rehearse.done : null;
  if (own && (request.kind === 'arm' || request.kind === 'disarm'))
    return fillWords(own[request.kind], { name });
  return fillWords(w.done[request.kind], { name });
}

/* The owner's setup --------------------------------------------------------------------------------------------- */

/** Whether the draft differs from what is saved. */
export function homeAlarmDraftChanged(saved: AlarmSetup | null, draft: HomeAlarmDraft | null): boolean {
  if (!draft) return false;
  return JSON.stringify(saved) !== JSON.stringify(draft);
}

const allIds = homeAlarmIds;

/** The delays a new partition starts with, per mode; the owner changes them before they save. */
export const HOME_ALARM_DEFAULT_DELAYS = { exitS: 30, entryS: 30, sirenS: 180 } as const;

const EMPTY_SETUP: HomeAlarmDraft = { partitions: [], zones: [], sirens: [], access: [], grants: [] };

/** A draft with a new partition named `name` in `modes`, switched off like every new setup. */
export function homeAlarmAddPartition(
  draft: HomeAlarmDraft | null,
  name: string,
  modes: readonly AlarmMode[],
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft ?? EMPTY_SETUP);
  const chosen = ALARM_MODES.filter((m) => modes.includes(m));
  const partition: AlarmPartitionSetup = {
    id: homeAlarmNewId(name, allIds(d), 'area'),
    name: name.trim(),
    modes: chosen,
    delays: Object.fromEntries(chosen.map((m) => [m, { ...HOME_ALARM_DEFAULT_DELAYS }])),
    afterTrigger: 'rearm',
    maxBypass: 0,
    swingerLimit: 3,
    notify: { roles: ['owner', 'admin'], minRole: 'admin' },
    automationMayArm: [],
    screenMayArm: false,
    remoteDisarm: false,
  };
  d.partitions.push(partition);
  return d;
}

/** A value of a device the owner may choose for a zone or a siren. */
export interface HomeAlarmValueChoice {
  deviceId: string;
  valueId: string;
  label: string;
  room: string | null;
  /** For a zone: what its reading reports, taken from the value's own reading, never guessed. */
  sense: AlarmZoneSense;
  /** From 2.59: the sensor as Home judged it, with the tamper switch and the silence limit that judgement needs. */
  sensor?: AlarmSensorRow;
}

const SENSES: readonly AlarmZoneSense[] = ['open', 'presence', 'on'];

/**
 * The values Home lists that a zone may watch (a reading of opening, movement or on and off), or a siren may switch
 * (on and off, writable), leaving out every value the draft already gives a role.
 */
export function homeAlarmValueChoices(
  rows: readonly DeviceRow[],
  draft: HomeAlarmDraft | null,
  kind: 'zone' | 'siren',
  o: HomeViewOptions,
): HomeAlarmValueChoice[] {
  const w = homeAlarmWords(o.locale).setup.pick;
  const taken = homeAlarmTaken(draft);
  const out: HomeAlarmValueChoice[] = [];
  const seen = new Set<string>();
  for (const row of rows)
    for (const v of [row.main, ...row.more]) {
      if (!v || seen.has(v.id) || taken.has(v.id)) continue;
      const sense = v.reading?.kind;
      if (!sense || !(SENSES as readonly string[]).includes(sense)) continue;
      if (kind === 'siren' && (sense !== 'on' || v.writable !== true)) continue;
      seen.add(v.id);
      out.push({
        deviceId: row.id,
        valueId: v.id,
        label: fillWords(w.value, { device: row.name, value: v.name }),
        room: row.roomName,
        sense: sense as AlarmZoneSense,
      });
    }
  return out;
}

/** A draft with a zone watching `value` in `partition`, active in every mode the partition has (none for a day24). */
export function homeAlarmAddZone(
  draft: HomeAlarmDraft,
  z: {
    partition: string;
    name: string;
    type: AlarmZoneType;
    value: HomeAlarmValueChoice;
  },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const p = d.partitions.find((x) => x.id === z.partition);
  d.zones.push({
    id: homeAlarmNewId(z.name, allIds(d), 'zone'),
    name: z.name.trim(),
    partition: z.partition,
    type: z.type,
    modes: z.type === 'day24' ? [] : [...(p?.modes ?? [])],
    input: {
      deviceId: z.value.deviceId,
      valueId: z.value.valueId,
      sense: z.value.sense,
      ...(z.value.sense === 'state' && { activeWhen: [...(z.value.sensor?.activeWhen ?? [])] }),
    },
    tamper: z.value.sensor?.tamper ?? null,
    bypassable: false,
    supervisionS: z.value.sensor?.supervisionS ?? null,
  });
  return d;
}

/** A draft with a siren switching `value`, sounding for every partition (it is told nothing while disconnected). */
export function homeAlarmAddSiren(
  draft: HomeAlarmDraft,
  s: { name: string; value: HomeAlarmValueChoice },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  d.sirens.push({
    id: homeAlarmNewId(s.name, allIds(d), 'siren'),
    name: s.name.trim(),
    output: { deviceId: s.value.deviceId, valueId: s.value.valueId },
    partitions: d.partitions.map((p) => p.id),
  });
  return d;
}

export type HomeAlarmPart = 'partition' | 'zone' | 'siren' | 'access';

/**
 * A draft without one part, and without everything that names it: a partition takes its zones and its rights with it,
 * a siren stops sounding for it and a lock or gate is no longer tied to it; a lock or gate takes its rights with it.
 */
export function homeAlarmRemove(draft: HomeAlarmDraft, part: HomeAlarmPart, id: string): HomeAlarmDraft {
  const d = homeAlarmDraftOf(part === 'partition' ? homeAlarmMoreWithout(draft, { partition: id }) : draft);
  if (part === 'partition') {
    d.partitions = d.partitions.filter((p) => p.id !== id);
    d.zones = d.zones.filter((z) => z.partition !== id);
    d.sirens = d.sirens
      .map((r) => ({ ...r, partitions: r.partitions.filter((p) => p !== id) }))
      .filter((r) => r.partitions.length > 0);
    d.access = d.access.map((a) =>
      a.partition === id ? { ...a, partition: null, armRequiresSecured: false } : a,
    );
    d.grants = d.grants.map((g) => ({
      ...g,
      arm: g.arm.filter((p) => p !== id),
      disarm: g.disarm.filter((p) => p !== id),
    }));
  } else if (part === 'zone') d.zones = d.zones.filter((z) => z.id !== id);
  else if (part === 'siren') d.sirens = d.sirens.filter((r) => r.id !== id);
  else {
    d.access = d.access.filter((a) => a.id !== id);
    d.grants = d.grants.map((g) => ({ ...g, access: g.access.filter((a) => a !== id) }));
  }
  for (const p of d.partitions) {
    const bypassable = d.zones.filter((z) => z.partition === p.id && z.bypassable).length;
    p.maxBypass = Math.min(p.maxBypass, bypassable);
  }
  d.grants = d.grants.filter((g) => g.arm.length || g.disarm.length || g.access.length);
  return d;
}

/** A draft with one partition's own settings changed: a delay of one mode, the remote disarm, how many may be left out. */
export function homeAlarmPartitionSet(
  draft: HomeAlarmDraft,
  id: string,
  change:
    | { remoteDisarm: boolean }
    | { maxBypass: number }
    | { mode: AlarmMode; delay: 'exitS' | 'entryS' | 'sirenS'; seconds: number },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const p = d.partitions.find((x) => x.id === id);
  if (!p) return d;
  if ('remoteDisarm' in change) p.remoteDisarm = change.remoteDisarm;
  else if ('maxBypass' in change) p.maxBypass = change.maxBypass;
  else {
    const delays = p.delays[change.mode];
    if (delays) delays[change.delay] = change.seconds as never;
  }
  return d;
}

/** A draft where a zone may or may not be left out when arming (an always-watched zone never). */
export function homeAlarmZoneSet(draft: HomeAlarmDraft, id: string, bypassable: boolean): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const z = d.zones.find((x) => x.id === id);
  if (z && z.type !== 'day24') z.bypassable = bypassable;
  const p = z ? d.partitions.find((x) => x.id === z.partition) : undefined;
  if (p)
    p.maxBypass = Math.min(p.maxBypass, d.zones.filter((x) => x.partition === p.id && x.bypassable).length);
  return d;
}

/** A draft where a lock or gate may or may not be released from away, or must or needn't be secured to arm. */
export function homeAlarmAccessSet(
  draft: HomeAlarmDraft,
  id: string,
  change: { remoteRelease: boolean } | { armRequiresSecured: boolean },
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  const a = d.access.find((x) => x.id === id);
  if (!a) return d;
  if ('remoteRelease' in change) a.remoteRelease = change.remoteRelease;
  else a.armRequiresSecured = change.armRequiresSecured && a.partition !== null;
  return d;
}

export type HomeAlarmRight = 'arm' | 'disarm' | 'access';

/** A draft with one right of one person given or taken; a person left with none has no entry. */
export function homeAlarmGrantSet(
  draft: HomeAlarmDraft,
  person: string,
  right: HomeAlarmRight,
  id: string,
  on: boolean,
): HomeAlarmDraft {
  const d = homeAlarmDraftOf(draft);
  let g = d.grants.find((x) => x.person === person);
  if (!g) {
    if (!on) return d;
    g = { person, arm: [], disarm: [], access: [] };
    d.grants.push(g);
  }
  const ids = g[right];
  const next = on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((x) => x !== id);
  g[right] = next;
  d.grants = d.grants.filter((x) => x.arm.length || x.disarm.length || x.access.length);
  return d;
}

/** A draft without any right of one person (one who left the Home box). */
export function homeAlarmGrantRemove(draft: HomeAlarmDraft, person: string): HomeAlarmDraft {
  const d = homeAlarmMoreWithout(draft, { person });
  d.grants = d.grants.filter((g) => g.person !== person);
  return d;
}

function partName(
  d: Pick<HomeAlarmDraft, 'partitions' | 'zones' | 'sirens' | 'access' | 'grants' | 'sounders' | 'duressTo'>,
  path: string,
) {
  const m = /^(partitions|zones|sirens|access|grants|sounders|duressTo)(?:[.[](\d+))?/.exec(path);
  if (!m?.[1] || m[2] === undefined) return null;
  const at = Number(m[2]);
  if (m[1] === 'grants') return { kind: 'grants' as const, person: d.grants[at]?.person ?? null };
  if (m[1] === 'duressTo') return { kind: 'grants' as const, person: d.duressTo?.[at] ?? null };
  const part = (
    d[m[1] as 'partitions' | 'zones' | 'sirens' | 'access' | 'sounders'] as
      | readonly { name: string }[]
      | undefined
  )?.[at];
  return { kind: m[1], name: part?.name ?? null };
}

export interface HomeAlarmDraftProblem {
  key: string;
  text: string;
  /** `gap`: something still to add or choose. `invalid`: something chosen that breaks a bound or a rule of the alarm. */
  kind: 'gap' | 'invalid';
  /** Whether Home can't be asked to review the draft yet: the contract itself refuses it. */
  blocks: boolean;
}

type ProblemKey = keyof HomeAlarmWords['setup']['problems'];
const BINDINGS: readonly string[] = ['input', 'tamper', 'output', 'feedback', 'obstruction'];

/** Which problem a path of the contract's schema is, and whether something is missing there or wrong. */
function problemOf(d: HomeAlarmDraft, path: readonly string[]): { key: ProblemKey; kind: 'gap' | 'invalid' } {
  const [part, index] = path;
  const at = Number(index);
  const last = path.at(-1) ?? '';
  const gap = (key: ProblemKey) => ({ key, kind: 'gap' as const });
  const invalid = (key: ProblemKey) => ({ key, kind: 'invalid' as const });
  if (path.length === 0) return invalid('tooBig');
  if (path.includes('name')) return gap('name');
  if (path.includes('delays')) return invalid('delay');
  if (path.includes('maxBypass')) return invalid('maxBypass');
  if (path.includes('swingerLimit')) return invalid('swinger');
  if (path.includes('supervisionS')) return invalid('supervision');
  if (path.includes('maxAgeS')) return invalid('maxAge');
  if (part === 'partitions') {
    if (path.includes('notify')) return gap('notify');
    if (last === 'modes') return gap('modes');
    if (path.length === 2) {
      const id = d.partitions[at]?.id;
      return d.zones.some((z) => z.partition === id) ? invalid('rule') : gap('noZones');
    }
  }
  if (part === 'zones' && path.length === 1) return gap('noZones');
  if (part === 'zones' && path.length === 2) {
    const zone = d.zones[at];
    if (zone && zone.type !== 'day24' && zone.modes.length === 0) return gap('zoneModes');
  }
  if ((part === 'sirens' || part === 'sounders') && path.length === 3 && last === 'partitions')
    return gap('sirenPartitions');
  if (part === 'sounders' && last === 'sounds') return gap('sounds');
  if (path.includes('activeWhen')) return gap('words');
  if (part === 'access' && path.length === 2) {
    const a = d.access[at];
    if (a?.kind === 'gate' && a.obstruction === null) return gap('obstruction');
  }
  if (BINDINGS.includes(last)) return invalid('shared');
  return invalid('rule');
}

/**
 * What stands in the way before Home is asked to review a draft, each a gap (a name, a mode, a zone, a sensor or a
 * right still to add) or an error (a delay or a limit out of range, a value given two roles, another rule of the
 * alarm), from the contract's own schema; and a partition nobody may disarm yet, which Home's review refuses too but
 * which doesn't keep the owner from asking for it. Home's review then checks the equipment and the people.
 */
export function homeAlarmDraftProblems(
  draft: HomeAlarmDraft,
  people: ReadonlyMap<string, string>,
  o: HomeViewOptions,
): HomeAlarmDraftProblem[] {
  const w = homeAlarmWords(o.locale).setup;
  if (!draft.partitions.length)
    return [{ key: 'partitions', text: w.problems.noPartition, kind: 'gap', blocks: true }];
  const out: HomeAlarmDraftProblem[] = [];
  const add = (p: HomeAlarmDraftProblem) => {
    if (!out.some((x) => x.key === p.key)) out.push(p);
  };
  const read = AlarmSetup.safeParse(draft);
  for (const issue of read.success ? [] : read.error.issues) {
    const path = issue.path.map(String);
    const joined = path.join('.');
    const where = partName(draft, joined);
    const name =
      where?.kind === 'grants'
        ? (people.get(where.person ?? '') ?? w.rights.gone)
        : (where?.name ?? (path[0] === 'zones' ? w.zones : w.theSetup));
    const { key, kind } = problemOf(draft, path);
    add({ key: `${key}:${joined}`, text: fillWords(w.problems[key], { name }), kind, blocks: true });
  }
  draft.partitions.forEach((p, i) => {
    if (!draft.grants.some((g) => g.disarm.includes(p.id)))
      add({
        key: `noDisarm:partitions.${i}`,
        text: fillWords(w.problems.noDisarm, { name: p.name }),
        kind: 'gap',
        blocks: false,
      });
  });
  return out.slice(0, 16);
}

/* The setup as the owner reads it ------------------------------------------------------------------------------- */

export interface HomeAlarmSetupRow {
  id: string;
  name: string;
  detail: string;
}

export interface HomeAlarmPersonRights {
  person: string;
  name: string;
  /** Their rights in words, or none. */
  detail: string;
  gone: boolean;
  grant: AlarmPersonGrant;
}

export interface HomeAlarmSetupView {
  /** Each partition with its delays per mode, and what happens after a trigger, how often a zone sounds and who hears. */
  partitions: readonly (HomeAlarmSetupRow & { delays: readonly string[]; settings: readonly string[] })[];
  zones: readonly HomeAlarmSetupRow[];
  sirens: readonly HomeAlarmSetupRow[];
  access: readonly HomeAlarmSetupRow[];
  people: readonly HomeAlarmPersonRights[];
}

function secondsText(s: number, w: HomeAlarmWords): string {
  return fillWords(w.setup.seconds, { seconds: String(s) });
}

/**
 * The setup (saved or a draft) as the owner's card lists it, each person on the Home box with their rights, and anyone
 * the rights still name who left.
 */
export function homeAlarmSetupView(
  setup: HomeAlarmDraft,
  people: readonly { readonly person: string; readonly name: string }[],
  o: HomeViewOptions,
  /** From 2.59 a saved `disarm` guards on like the other: only a person turns the alarm off. */
  guardsOn = false,
): HomeAlarmSetupView {
  const w = homeAlarmWords(o.locale);
  const ws = w.setup;
  const parts = new Map(setup.partitions.map((p) => [p.id, p.name]));
  const doors = new Map(setup.access.map((a) => [a.id, a.name]));
  const collator = new Intl.Collator(formatLocaleOf(o.locale));
  const wm = ws.partitionMore;
  const partitions = setup.partitions.map((p) => {
    const flags = [p.remoteDisarm ? ws.remoteDisarm : ws.homeDisarm, `${ws.maxBypass}: ${p.maxBypass}`];
    const below = homeAlarmRolesBelow(p.notify);
    const roles = (all: readonly HomeRole[]) =>
      list(
        HOME_ALARM_ROLES.filter((r) => all.includes(r)).map((r) => wm.roles[r]),
        o,
      );
    const settings = [
      [
        p.afterTrigger === 'rearm' ? wm.rearms : guardsOn ? null : wm.disarms,
        wm.swingerLine(p.swingerLimit, { count: String(p.swingerLimit) }),
        p.notify.roles.length ? fillWords(wm.alerts, { list: roles(p.notify.roles) }) : null,
      ]
        .filter(Boolean)
        .join(' · '),
      ...(guardsOn && p.afterTrigger === 'disarm' ? [wm.guardsOn] : []),
      ...(below.length ? [fillWords(wm.belowMin, { list: roles(below) })] : []),
    ];
    return {
      id: p.id,
      name: p.name,
      detail: `${p.modes.map((m) => w.modes[m]).join(', ')} · ${flags.join(' · ')}`,
      delays: p.modes.map((m) => {
        const d = p.delays[m];
        return fillWords(ws.delays, {
          mode: w.modes[m],
          exit: String(d?.exitS ?? 0),
          entry: String(d?.entryS ?? 0),
          siren: !d || d.sirenS === 0 ? ws.silent : secondsText(d.sirenS, w),
        });
      }),
      settings: [...settings, ...homeAlarmPartitionMoreText(p, o)],
    };
  });
  const zones = setup.zones.map((z) => ({
    id: z.id,
    name: z.name,
    detail: [
      parts.get(z.partition) ?? z.partition,
      ws.zoneTypes[z.type],
      ws.senses[z.input.sense],
      z.type === 'day24' || !z.modes.length
        ? null
        : fillWords(ws.zone.inModes, {
            list: list(
              z.modes.map((m) => w.modes[m]),
              o,
            ),
          }),
      z.bypassable ? ws.bypassable : ws.notBypassable,
      z.tamper ? ws.zone.tamperWatched : null,
      z.supervisionS === null ? null : fillWords(ws.zone.silence, { seconds: String(z.supervisionS) }),
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  const sirens = setup.sirens.map((r) => ({
    id: r.id,
    name: r.name,
    detail: fillWords(ws.sirenOf, {
      list: list(
        r.partitions.map((p) => parts.get(p) ?? p),
        o,
      ),
    }),
  }));
  const access = setup.access.map((a) => ({
    id: a.id,
    name: a.name,
    detail: [
      a.kind === 'gate' ? ws.gateKind : ws.lockKind,
      a.partition ? (parts.get(a.partition) ?? a.partition) : null,
      homeAlarmCommandText(
        { key: homeAlarmCommandKey(a, HOME_ALARM_COMMAND_CHOICES), release: a.release, secure: a.secure },
        a.kind,
        o,
      ),
      homeAlarmFeedbackText(a.feedback, a.kind, o),
      a.remoteRelease ? ws.remoteRelease : null,
      a.armRequiresSecured ? ws.armRequiresSecured : null,
    ]
      .filter(Boolean)
      .join(' · '),
  }));
  const named = new Map(people.map((p) => [p.person, p.name]));
  const everyone = [
    ...people.map((p) => p.person),
    ...setup.grants.map((g) => g.person).filter((p) => !named.has(p)),
  ];
  const rows = everyone.map((person): HomeAlarmPersonRights => {
    const grant = setup.grants.find((g) => g.person === person) ?? {
      person,
      arm: [],
      disarm: [],
      access: [],
    };
    const lines = [
      grant.arm.length
        ? `${ws.rights.arm}: ${list(
            grant.arm.map((p) => parts.get(p) ?? p),
            o,
          )}`
        : null,
      grant.disarm.length
        ? `${w.act.disarm}: ${list(
            grant.disarm.map((p) => parts.get(p) ?? p),
            o,
          )}`
        : null,
      grant.access.length
        ? `${ws.rights.release}: ${list(
            grant.access.map((a) => doors.get(a) ?? a),
            o,
          )}`
        : null,
    ].filter((x): x is string => x !== null);
    const gone = !named.has(person);
    return {
      person,
      name: named.get(person) ?? ws.rights.gone,
      detail: [gone ? ws.rights.gone : null, lines.length ? lines.join(' · ') : ws.rights.none]
        .filter(Boolean)
        .join(' · '),
      gone,
      grant,
    };
  });
  rows.sort((a, b) => Number(a.gone) - Number(b.gone) || collator.compare(a.name, b.name));
  return { partitions, zones, sirens, access, people: rows };
}

/* Home's review ------------------------------------------------------------------------------------------------- */

export interface HomeAlarmPreviewView {
  change: string;
  ready: boolean;
  issues: readonly string[];
  notes: readonly string[];
  owns: readonly string[];
  frees: readonly string[];
  grants: readonly string[];
  clears: readonly string[];
  armed: string | null;
  /** A save may be asked: Home gave a token and it still holds at `now`. */
  confirm: boolean;
  holds: string | null;
  expired: boolean;
}

function grantWords(
  g: AlarmGrantSet,
  names: { parts: ReadonlyMap<string, string>; doors: ReadonlyMap<string, string> },
  w: HomeAlarmWords,
): string[] {
  return [
    ...g.arm.map((p) => fillWords(w.setup.preview.armRight, { name: names.parts.get(p) ?? p })),
    ...g.disarm.map((p) => fillWords(w.setup.preview.disarmRight, { name: names.parts.get(p) ?? p })),
    ...g.access.map((a) => fillWords(w.setup.preview.releaseRight, { name: names.doors.get(a) ?? a })),
  ];
}

/**
 * Home's review in words: what the change does, each problem by the part it is about (by name, never Home's own text),
 * notes, the outputs the alarm would own and give back, each person's rights gained and lost, what a save clears, the
 * partitions to disarm first, and whether its token still holds. `draft` is the setup reviewed (null for an undo),
 * `saved` the one saved now: names come from them.
 */
export function homeAlarmPreviewView(
  p: AlarmSetupPreview,
  draft: HomeAlarmDraft | null,
  saved: HomeAlarmDraft | null,
  people: ReadonlyMap<string, string>,
  now: number,
  o: HomeViewOptions,
): HomeAlarmPreviewView {
  const w = homeAlarmWords(o.locale);
  const wp = w.setup.preview;
  const both = [draft, saved].filter((x): x is HomeAlarmDraft => x !== null);
  const parts = new Map(both.flatMap((s) => s.partitions.map((x) => [x.id, x.name] as const)));
  const doors = new Map(both.flatMap((s) => s.access.map((x) => [x.id, x.name] as const)));
  const sirens = new Map(
    both.flatMap((s) => [...s.sirens, ...(s.sounders ?? [])].map((x) => [x.id, x.name] as const)),
  );
  const byValue = new Map(
    both.flatMap((s) => [
      ...[...s.sirens, ...(s.sounders ?? [])].map((x) => [x.output.valueId, x.name] as const),
      ...s.access.map((x) => [x.output.valueId, x.name] as const),
    ]),
  );
  const where = (path: string) => {
    const at = draft ? partName(draft, path) : null;
    if (at?.kind === 'grants') return people.get(at.person ?? '') ?? w.setup.rights.gone;
    return at?.name ?? w.setup.theSetup;
  };
  const holds = p.expires ? Date.parse(p.expires) : null;
  const expired = holds !== null && !(holds > now);
  const clears: string[] = [];
  if (p.clears.latches) clears.push(wp.latches(p.clears.latches, { count: String(p.clears.latches) }));
  if (p.clears.lockouts) clears.push(wp.lockouts(p.clears.lockouts, { count: String(p.clears.lockouts) }));
  if (p.clears.evidence) clears.push(wp.evidence);
  const names = { parts, doors };
  const grants = p.grants.flatMap((g: AlarmGrantChange) => {
    const name = people.get(g.person) ?? w.setup.rights.gone;
    const gains = grantWords(g.gains, names, w);
    const loses = grantWords(g.loses, names, w);
    return [
      ...(gains.length ? [fillWords(wp.gains, { name, list: list(gains, o) })] : []),
      ...(loses.length ? [fillWords(wp.loses, { name, list: list(loses, o) })] : []),
    ];
  });
  return {
    change: wp.change[p.change],
    ready: p.ready,
    issues: p.issues.map((i) => fillWords(w.setup.issues[i.code], { name: where(i.path) })),
    notes: p.notes.map((n) => fillWords(wp.no_reading, { name: where(n.path) })),
    owns: p.owns.map((x) => (x.kind === 'access' ? doors.get(x.id) : sirens.get(x.id)) ?? x.id),
    frees: p.frees.map((v) => byValue.get(v) ?? fillWords(wp.freed, { value: v })),
    grants,
    clears,
    armed: p.armed.length
      ? fillWords(wp.armed, {
          list: list(
            p.armed.map((x) => parts.get(x) ?? x),
            o,
          ),
        })
      : null,
    confirm: p.confirm !== null && !expired,
    holds: p.expires && !expired ? fillWords(wp.holds, { time: clock(p.expires, o) }) : null,
    expired,
  };
}

/** What a refused preview, save or switch says. */
export function homeAlarmSetupRefusalText(
  why: AlarmSaveRefusal | AlarmOperationRefusal | 'nothing_to_undo',
  o: HomeViewOptions,
): string {
  return homeAlarmWords(o.locale).setup.refused[why];
}

/** The bounds the editor's number fields keep to, from the contract. */
export const HOME_ALARM_BOUNDS = {
  delayMax: ALARM_DELAY_MAX_SECONDS,
  sirenMin: ALARM_SIREN_MIN_SECONDS,
  sirenMax: ALARM_SIREN_MAX_SECONDS,
  partitionsMax: ALARM_PARTITIONS_MAX,
  zonesMax: ALARM_ZONES_MAX,
  sirensMax: ALARM_SIRENS_MAX,
  accessMax: ALARM_ACCESS_MAX,
  swingerMax: ALARM_SWINGER_MAX,
  supervisionMin: ALARM_SUPERVISION_MIN_SECONDS,
  supervisionMax: ALARM_SUPERVISION_MAX_SECONDS,
  feedbackAgeMax: ALARM_FEEDBACK_MAX_AGE_SECONDS,
} as const;

/** A number the owner typed, as whole seconds, or null when it isn't one. */
export function homeAlarmSeconds(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  return Number(t);
}
