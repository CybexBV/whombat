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
import { risky, type VoiceAction, type VoiceRequest } from './localVoiceLanguage';
import { deviceKind, normal, placeNames, voiceNames, voiceSubject } from './localVoiceNames';

export interface VoiceTarget {
  t: LogicalTarget;
  label: string;
  ref: VoiceRef;
  places: string[];
  floor?: { id: string; names: string[] };
  names: string[];
  kinds: string[];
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
  const rooms = new Map<string, { name: string; floor: string; floorId: string }>();
  for (const floor of overview.floors)
    for (const room of floor.rooms) {
      if (rooms.has(room.id) || room.floor !== floor.id) throw Error();
      rooms.set(room.id, { name: room.name, floor: floor.name, floorId: floor.id });
    }
  const targets: VoiceTarget[] = [];
  for (const t of houseTargetList(house)) {
    const names = voiceNames(t);
    if (
      !names ||
      (t.state.basis === 'unknown' && t.state.why === 'private') ||
      (t.state.basis !== 'unknown' && t.state.reading.kind === 'presence')
    )
      continue;
    const room = t.room && rooms.get(t.room);
    if (t.room && !room) continue;
    const floor = room ? { id: room.floorId, names: placeNames(room.floor) } : undefined;
    const places = room && floor ? [...placeNames(room.name), ...floor.names] : [];
    const label = room ? [t.name, room.name].join(' · ') : t.name;
    const binding = JSON.stringify([t.device, t.kind, t.name, t.room, room, t.channels]);
    targets.push({
      t,
      label,
      places,
      floor,
      ...names,
      ref: { id: t.target, room: t.room, kind: t.kind, binding },
    });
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

/** All references in a continuation must still denote the same channels. Never drop a missing member of a set. */
function byRefs(candidates: VoiceTarget[], refs: VoiceRef[]) {
  const bindings = new Map(refs.map((ref) => [ref.id, ref.binding]));
  const found = candidates.filter(({ ref }) => bindings.get(ref.id) === ref.binding);
  return found.length === refs.length ? found : [];
}

export function isQuestion(intent: VoiceAction) {
  return intent.action === 'state' || intent.action === 'why' || intent.action === 'temperature';
}

interface Selection {
  picked: VoiceTarget[];
  multiple: boolean;
  suggestion?: boolean;
}

export function selectVoice(house: VoiceHouse, request: VoiceRequest, last?: VoiceContext): Selection {
  const { intent, subject, scope } = request;
  const none = { picked: [], multiple: false };
  let candidates = house.targets.filter(({ t }) =>
    intent.action === 'state' && intent.power !== undefined
      ? t.kind === 'light'
      : matchesKind(t, intent.action),
  );
  const previous = last?.refs;
  const narrowing = scope === 'selection' || (scope === 'repeat' && last?.picking);
  const usesContext = !subject || scope;
  if (usesContext && previous && byRefs(house.targets, previous).length !== previous.length) return none;
  if (scope === 'other') {
    if (previous?.length !== 1 || !last?.other) return none;
    return { picked: byRefs(candidates, [last.other]), multiple: false };
  }
  const only = previous?.[0]?.room;
  const sameRoom = only && previous?.every((p) => p.room === only) ? only : null;
  if (!subject && previous) {
    if (!previous.length || (scope === 'selection' && !sameRoom)) return none;
    const picked = byRefs(candidates, previous);
    // A follow-up about a different kind can carry its room, never its channel.
    if (picked.length || !['temperature', 'setpoint'].includes(intent.action))
      return { picked, multiple: !last?.picking && !request.single, suggestion: last?.suggestion };
    if (
      last?.picking ||
      previous.some((p) => p.kind === 'climate') ||
      !sameRoom ||
      (intent.action === 'setpoint' && !intent.relative && previous.some((p) => p.kind !== 'sensor'))
    )
      return none;
    return { picked: candidates.filter((c) => c.t.room === sameRoom), multiple: false };
  }
  if (!subject) {
    if (scope) return none;
    return {
      picked: intent.action === 'temperature' || ('relative' in intent && intent.relative) ? candidates : [],
      multiple: false,
    };
  }
  if (narrowing) {
    if (!previous?.length) return none;
    candidates = byRefs(candidates, previous);
  }
  const all = /^(?:all|alle) (?:the |de |het )?/;
  const key = subject.replace(all, '');
  const match = voiceSubject(key);
  const generic = !!deviceKind(key);
  const here = scope === 'room' || (scope === 'repeat' && !narrowing && generic && !all.test(subject));
  if (here) {
    if (!sameRoom || last?.picking) return none;
    candidates = candidates.filter((c) => c.t.room === sameRoom);
  }
  const previousKinds = new Set(previous?.map((p) => p.kind));
  const find = (suggest: boolean) => {
    const matches = [];
    for (const candidate of candidates) {
      const by = match(candidate, suggest);
      if (!by) continue;
      if (scope === 'selection' && by !== 'place') continue;
      if (by === 'place') {
        if (all.test(subject)) continue;
        if (scope === 'repeat' && previousKinds.size && !previousKinds.has(candidate.t.kind)) continue;
      }
      matches.push({ candidate, by });
    }
    return matches;
  };
  const exact = find(false);
  const suggestion = !exact.length;
  const matches = suggestion ? find(true) : exact;
  const picked = matches.map((m) => m.candidate);
  const singleRoom = new Set(picked.map((c) => c.t.room)).size === 1;
  // “Office” and “Study” might be two rooms. Only a floor or a house-wide request may group both.
  if (
    !generic &&
    !singleRoom &&
    !picked.every(
      (c) => c.floor && c.floor.id === picked[0]?.floor?.id && match({ ...c, places: c.floor.names }),
    )
  )
    return { picked, multiple: false, suggestion };
  const group =
    matches.every((m) => m.by === 'plural') &&
    (all.test(subject) || isQuestion(intent) || (singleRoom && (!generic || here)));
  const list =
    ((intent.action === 'state' && intent.power !== undefined) ||
      (scope === 'selection' && !last?.picking && !request.single)) &&
    matches.every((m) => m.by === 'place');
  return { picked, multiple: !suggestion && !request.single && (group || list), suggestion };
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
  const { picked, suggestion } = selectVoice(house, plan.request, plan.last);
  if (suggestion || !picked.length || picked.length !== plan.steps.length) return null;
  for (const [i, target] of picked.entries()) {
    const next = voiceStep(house, target, plan.request);
    if (typeof next === 'string' || next.signature !== plan.steps[i]?.signature) return null;
  }
  return house;
}
