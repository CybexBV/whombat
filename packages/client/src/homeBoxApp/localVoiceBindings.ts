import type { LogicalTarget, TargetRequest } from '@whombat/home-api/v2';
import { targetRequestFits } from '@whombat/home-api/v2';
import {
  houseCurrent,
  houseHomeNow,
  housePermissions,
  houseTargetList,
  readHouseTargets,
  sourceFresh,
} from './household';
import type { VoiceContext, VoiceRef, VoiceTurn } from './localVoiceCommon';
import { normal, risky, type VoiceAction, type VoiceRequest } from './localVoiceLanguage';

export interface VoiceTarget {
  t: LogicalTarget;
  label: string;
  ref: VoiceRef;
  places: string[];
}

const kinds: Partial<Record<LogicalTarget['kind'], string[]>> = {
  light: ['light', 'lights', 'lamp', 'lamps', 'lampen', 'licht', 'lichten', 'verlichting'],
  blind: [
    'blind',
    'blinds',
    'shade',
    'shades',
    'curtain',
    'curtains',
    'gordijn',
    'gordijnen',
    'rolgordijn',
    'rolgordijnen',
    'jaloezie',
    'jaloezieën',
    'rolluik',
    'rolluiken',
    'zonwering',
  ],
  climate: ['thermostat', 'heating', 'temperature', 'thermostaat', 'verwarming', 'temperatuur'],
  sensor: ['sensor', 'sensors', 'sensoren'],
  plug: ['plug', 'socket', 'stekker', 'stopcontact'],
};
const placeWords = [
  ['downstairs', 'ground floor', 'beneden', 'begane grond'],
  ['upstairs', 'boven'],
  ['living room', 'lounge', 'woonkamer', 'huiskamer'],
  ['kitchen', 'keuken'],
  ['bedroom', 'slaapkamer'],
  ['hall', 'hallway', 'hal', 'gang'],
  ['bathroom', 'badkamer'],
  ['office', 'study', 'kantoor', 'werkkamer'],
  ['garden', 'tuin'],
  ['dining room', 'eetkamer'],
];
function aliases(s: string) {
  const name = normal(s);
  return placeWords.find((group) => group.includes(name)) ?? [name];
}

/** No search of raw equipment, shared projections or names from another box. Join only to the person's own room labels. */
export async function voiceHouse(turn: VoiceTurn) {
  const { api, minor, now } = turn;
  const house = await readHouseTargets((after) => api.call('targets', after ? { after } : {}), now);
  const permissions = housePermissions(house);
  if (
    !permissions ||
    !houseCurrent(minor, house, now()) ||
    house.pages.some(({ page }) => page.clock !== 'trusted')
  )
    throw Error();
  const overview = await api.call('overview', {});
  const rooms = new Map<string, { name: string; floor: string }>();
  for (const floor of overview.floors)
    for (const room of floor.rooms) {
      if (rooms.has(room.id) || room.floor !== floor.id) throw Error();
      rooms.set(room.id, { name: room.name, floor: floor.name });
    }
  const targets: VoiceTarget[] = [];
  for (const t of houseTargetList(house)) {
    if (
      !kinds[t.kind] ||
      (t.state.basis === 'unknown' && t.state.why === 'private') ||
      (t.state.basis !== 'unknown' && t.state.reading.kind === 'presence')
    )
      continue;
    const room = t.room && rooms.get(t.room);
    if (t.room && !room) continue;
    const places = room ? [...aliases(room.name), ...aliases(room.floor)] : [];
    const label = room ? [t.name, room.name].join(' · ') : t.name;
    const binding = JSON.stringify([t.device, t.kind, t.name, t.room, room, t.channels]);
    targets.push({ t, label, places, ref: { id: t.target, room: t.room, kind: t.kind, binding } });
  }
  if (!houseCurrent(minor, house, now())) throw Error();
  return {
    targets,
    permissions,
    paused: overview.pause?.paused === true,
    homeNow: () => houseHomeNow(house, now()),
    current: () => turn.current() && houseCurrent(minor, house, now()),
  };
}

export type VoiceHouse = Awaited<ReturnType<typeof voiceHouse>>;

function matchesKind(t: LogicalTarget, action: VoiceAction['action']) {
  switch (action) {
    case 'state':
    case 'why':
      return true;
    case 'power':
    case 'brightness':
      return t.kind === 'light';
    case 'setpoint':
      return t.kind === 'climate';
    case 'temperature':
      return (
        t.kind === 'climate' ||
        (t.kind === 'sensor' &&
          t.state.basis !== 'unknown' &&
          t.state.reading.kind === 'number' &&
          t.state.reading.unit === '°C')
      );
    case 'position':
    case 'stop':
      return t.kind === 'blind';
    case 'resume':
      return t.kind === 'climate' || t.kind === 'light' || t.kind === 'blind';
    case 'percent':
    case 'extend':
      return t.kind === 'light' || t.kind === 'blind';
  }
}

function phrase(subject: string, word: string, places: string[]) {
  if (subject === word) return true;
  return places.some(
    (place) =>
      subject === `${place} ${word}` ||
      subject === `${word} ${place}` ||
      [' in ', ' in the ', ' in de ', ' in het ', ' van de ', ' van het ', ' on the '].some(
        (link) => subject === word + link + place,
      ),
  );
}

/** All references in a continuation must still denote the same channels. Never drop a missing member of a set. */
function byRefs(candidates: VoiceTarget[], refs: VoiceRef[]) {
  const found = candidates.filter(({ ref }) =>
    refs.some((r) => r.id === ref.id && r.binding === ref.binding),
  );
  return found.length === refs.length ? found : [];
}

const plural =
  /\b(?:lights|lamps|lampen|lichten|verlichting|blinds|shades|curtains|gordijnen|rolgordijnen|rolluiken|jaloezieën|sensors|sensoren)\b/;
export function isQuestion(intent: VoiceAction) {
  return intent.action === 'state' || intent.action === 'why' || intent.action === 'temperature';
}

export function selectVoice(house: VoiceHouse, request: VoiceRequest, last?: VoiceContext) {
  const { intent, subject } = request;
  const candidates = house.targets.filter(({ t }) =>
    intent.action === 'state' && intent.power !== undefined
      ? t.kind === 'light'
      : matchesKind(t, intent.action),
  );
  const previous = last?.refs;
  if (!subject && previous?.length === 0) return { picked: [], multiple: false };
  if (!subject && previous?.length) {
    const picked = byRefs(candidates, previous);
    // A follow-up about a different kind can carry its room, never its channel.
    if (picked.length || !['temperature', 'setpoint'].includes(intent.action))
      return { picked, multiple: !last?.picking && !request.single };
    if (
      previous.some((p) => p.kind === 'climate') ||
      byRefs(house.targets, previous).length !== previous.length
    )
      return { picked: [], multiple: false };
    const only = previous[0]?.room;
    return {
      picked:
        only && previous.every((p) => p.room === only) ? candidates.filter((c) => c.t.room === only) : [],
      multiple: false,
    };
  }
  if (!subject)
    return {
      picked: intent.action === 'temperature' || ('relative' in intent && intent.relative) ? candidates : [],
      multiple: false,
    };
  const all = /^(?:all|alle) (?:the |de |het )?/.test(subject);
  const key = subject.replace(/^(?:all|alle) (?:the |de |het )?/, '');
  const rooms = new Set(previous?.map((p) => p.room));
  const generic = candidates.some((c) => kinds[c.t.kind]?.includes(key));
  const sameRoom = !all && generic && rooms.size === 1 && previous?.[0]?.room;
  let picked = candidates.filter(({ t, places }) => {
    if (sameRoom && t.room !== sameRoom) return false;
    return phrase(key, normal(t.name), places) || kinds[t.kind]?.some((word) => phrase(key, word, places));
  });
  const named = picked.some((c) => phrase(key, normal(c.t.name), c.places));
  if (!picked.length && !all) {
    // “In the bedroom instead” keeps the kind of the previous question, even when it could mean several devices.
    const previousKinds = new Set(previous?.map((p) => p.kind));
    picked = candidates.filter(
      (c) =>
        c.places.includes(key) &&
        (!isQuestion(intent) ||
          intent.action === 'temperature' ||
          !previousKinds.size ||
          previousKinds.has(c.t.kind)),
    );
  }
  if (last?.picking && previous && intent === last.request?.intent) {
    const prior = byRefs(candidates, previous);
    picked = picked.filter((c) => prior.includes(c));
  }
  const samePlace = new Set(picked.map((c) => c.t.room)).size === 1;
  const multiple =
    !named && plural.test(key) && (all || isQuestion(intent) || (samePlace && (!generic || !!sameRoom)));
  return { picked, multiple };
}

type Choice = TargetRequest['choice'];
export interface VoiceStep extends VoiceTarget {
  choice: Choice;
  signature: string;
}

/** Absolute changes use the channel Home declared. Relative changes need the actual setting, never an ambient sample. */
export function voiceStep(
  house: VoiceHouse,
  target: VoiceTarget,
  request: VoiceRequest,
): VoiceStep | 'absolute' | 'held' | 'range' | 'denied' | 'scheduleOnly' {
  const { t } = target;
  const { intent, duration, schedule } = request;
  const now = house.homeNow();
  if (t.hold && t.hold.origin !== 'yours') return 'held';
  if (
    risky.test(normal(t.name)) ||
    (t.hold && t.hold.scope !== 'target') ||
    !house.current() ||
    house.paused ||
    t.unavailable ||
    t.handover.writer !== 'home' ||
    t.manualWithoutState ||
    t.state.basis !== 'measured' ||
    !sourceFresh(t.state.freshness, now) ||
    (t.decision?.result.kind === 'chosen' && t.decision.result.feedback.status === 'pending')
  )
    return 'denied';
  const action =
    intent.action === 'percent' ? (t.kind === 'blind' ? 'position' : 'brightness') : intent.action;
  if (duration === 'home' && t.kind !== 'climate') return 'denied';
  if (duration && duration !== 'home' && t.kind === 'climate') return 'scheduleOnly';
  let choice: Choice;
  if (intent.action === 'resume' || intent.action === 'extend') {
    if (schedule || duration || !t.hold || !t.capabilities.some((c) => c.permission === 'allowed'))
      return 'denied';
    choice = intent.action === 'extend' ? { kind: 'extend', seconds: intent.seconds } : { kind: 'resume' };
  } else {
    const cap = t.capabilities.find((c) => c.action === action);
    if (cap?.permission !== 'allowed' || t.channels[cap.action] !== cap.value) return 'denied';
    const seconds = typeof duration === 'number' ? { seconds: duration } : {};
    if (intent.action === 'stop') {
      if (schedule || duration) return 'denied';
      choice = { kind: 'set', intent: { action: 'stop', value: 'stop' } };
    } else if (intent.action === 'power')
      choice = { kind: 'set', intent: { action: 'power', value: intent.value }, ...seconds };
    else if (
      'value' in intent &&
      (action === 'brightness' || action === 'position' || action === 'setpoint')
    ) {
      let value = intent.value;
      if (intent.relative) {
        const { source, reading } = t.state;
        if (
          schedule ||
          source !== cap.value ||
          reading.kind !== 'number' ||
          cap.range.kind !== 'number' ||
          reading.unit !== cap.range.unit
        )
          return 'absolute';
        value = reading.value + value;
      }
      if (!Number.isFinite(value) || !Number.isInteger(value * 100)) return 'range';
      choice = { kind: 'set', intent: { action, value }, ...seconds };
    } else return 'denied';
  }
  if (!targetRequestFits(t, { target: t.target, revision: t.revision, request: 'preflight', choice }, now))
    return 'range';
  const signature = JSON.stringify([
    target.ref,
    t.revision,
    t.hold,
    t.capabilities,
    house.permissions,
    choice,
  ]);
  return { ...target, choice, signature };
}

export interface VoicePlan {
  request: VoiceRequest;
  steps: VoiceStep[];
  context: VoiceContext;
  last?: VoiceContext;
}

/** Re-resolve the whole scope. A newly added lamp, different range or new hold also invalidates a preview. */
export async function recheck(turn: VoiceTurn, plan: VoicePlan) {
  const house = await voiceHouse(turn);
  const { picked } = selectVoice(house, plan.request, plan.last);
  if (!picked.length || picked.length !== plan.steps.length) return null;
  for (const [i, target] of picked.entries()) {
    const next = voiceStep(house, target, plan.request);
    if (typeof next === 'string' || next.signature !== plan.steps[i]?.signature) return null;
  }
  return house;
}
