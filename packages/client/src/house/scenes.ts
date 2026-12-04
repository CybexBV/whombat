/**
 * Whombat House scenes, shared by web and mobile: how a scene is named and described on a tile or row, what running
 * one says afterwards, which of a room's controls can be in a scene, and the owner's editor draft. Pure: no React, no
 * I/O. The React Query hooks are in `scenes-react.ts`, exported from `@whombat/client/house/react`.
 */
import type {
  HouseCapabilityKind,
  HouseRoomSceneSummary,
  HouseSceneActionCommand,
  HouseSceneRunResult,
  HouseSceneSetBody,
  HouseTempUnit,
  ProjectedHouseCapability,
  ProjectedHouseDevice,
  ProjectedHouseScene,
} from '@whombat/core';
import { convertTemp, HOUSE_SCENE_ACTIONS_MAX, parseTempUnit } from '@whombat/core';
import {
  HOUSE_MEMBER_SCENES_MINOR,
  HOUSE_SCENES_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ApiError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_SCENES_WORDS } from '../i18n/messages/houseScenes';
import { formatHouseError, formatHouseName, formatHouseTemp } from './format';

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/** Localized House scene words in the given locale (English when omitted). */
export function houseScenesWords(locale?: string | null) {
  return clientTree(locale, HOUSE_SCENES_WORDS);
}

/**
 * True when this box lets the viewer list and run Whombat scenes (`house.scenes`, `house.scene.run`): the owner's from
 * an earlier box than a member's.
 */
export function houseScenesAvailable(
  protocol: ProtocolVersion | null | undefined,
  role: 'owner' | 'member' = 'owner',
): boolean {
  return protocolAtLeast(protocol, role === 'owner' ? HOUSE_SCENES_MINOR : HOUSE_MEMBER_SCENES_MINOR);
}

interface SceneLike {
  name: string;
  builtIn?: 'all_off' | undefined;
  roomName?: string | null | undefined;
  actionCount?: number | undefined;
}

/** A scene's name as people read it: a room's built-in All off is phrased in their language. */
export function houseSceneName(scene: Pick<SceneLike, 'name' | 'builtIn'>, locale?: string | null): string {
  return scene.builtIn === 'all_off' ? houseScenesWords(locale).allOff : scene.name;
}

/** The line under a scene's name: “Everything in Keuken off”, or where it is and how much it sets. */
export function houseSceneLine(
  scene: SceneLike,
  locale?: string | null,
  opts?: { inRoom?: boolean },
): string {
  const w = houseScenesWords(locale);
  if (scene.builtIn === 'all_off') {
    return scene.roomName && !opts?.inRoom ? fmt(w.allOffLine, { room: scene.roomName }) : w.allOffLineHouse;
  }
  const count = scene.actionCount ?? 0;
  if (scene.roomName && !opts?.inRoom) return w.thingsIn(count, { room: scene.roomName });
  return w.things(count);
}

/** What running a scene says: done, part of it, or nothing, from the box's receipt. */
export function houseSceneOutcomeMessage(
  result: Pick<HouseSceneRunResult, 'outcome' | 'results'>,
  name: string,
  locale?: string | null,
): { message: string; ok: boolean } {
  const w = houseScenesWords(locale);
  switch (result.outcome) {
    case 'done':
      return { message: fmt(w.outcome.done, { name }), ok: true };
    case 'partial': {
      const missed = result.results.filter((r) => r.outcome !== 'done').length;
      return { message: w.outcome.partial(Math.max(1, missed), { name }), ok: false };
    }
    case 'not_confirmed':
      return { message: fmt(w.outcome.notConfirmed, { name }), ok: false };
    default:
      return { message: fmt(w.outcome.failed, { name }), ok: false };
  }
}

const SCENE_ERROR_CODES = new Set([
  'scene_limit',
  'built_in_scene',
  'duplicate_action',
  'invalid_scene_action',
]);

/** Words for a refused scene save, removal or run: the scene's own codes first, then House's. */
export function houseSceneErrorMessage(err: unknown, locale?: string | null): string {
  const details = err instanceof ApiError ? ((err.details ?? null) as Record<string, unknown> | null) : null;
  const code = typeof details?.code === 'string' ? details.code : null;
  if (code && SCENE_ERROR_CODES.has(code)) {
    const errors = houseScenesWords(locale).errors as Record<string, string>;
    return errors[code] ?? houseScenesWords(locale).errors.failed;
  }
  const reason =
    details?.reason === 'device_range' || details?.reason === 'member_limits' ? details.reason : undefined;
  const automationName = typeof details?.name === 'string' && details.name ? details.name : undefined;
  return formatHouseError(code ?? undefined, locale, { reason, automationName });
}

/** Scenes in the order the box keeps them: the room's All off last, so the person's own scenes come first. */
export function houseRoomScenesInOrder<T extends Pick<HouseRoomSceneSummary, 'builtIn' | 'position'>>(
  scenes: readonly T[],
): T[] {
  return [...scenes].sort((a, b) => {
    const aBuilt = a.builtIn ? 1 : 0;
    const bBuilt = b.builtIn ? 1 : 0;
    if (aBuilt !== bBuilt) return aBuilt - bBuilt;
    return a.position - b.position;
  });
}

/** One thing a scene sets, phrased short: “On at 40%”, “Open to 30%”, “Set to 19.5°”. */
export function houseSceneActionLabel(
  action: HouseSceneActionCommand,
  locale?: string | null,
  fallbackUnit?: HouseTempUnit | null,
): string {
  const w = houseScenesWords(locale).action;
  switch (action.kind) {
    case 'turn_on':
      return action.brightness !== undefined ? fmt(w.onAt, { pct: Math.round(action.brightness) }) : w.on;
    case 'turn_off':
      return w.off;
    case 'set_brightness':
      return fmt(w.onAt, { pct: Math.round(action.brightness) });
    case 'set_color_temp':
    case 'set_color':
      return w.on;
    case 'set_cover':
      if (action.command === 'open') return w.open;
      if (action.command === 'close') return w.close;
      if (action.command === 'stop') return w.stop;
      if (action.position === 0) return w.close;
      if (action.position === 100) return w.open;
      return fmt(w.openTo, { pct: Math.round(action.position ?? action.tilt ?? 0) });
    case 'set_temperature':
      return fmt(w.setTo, {
        temp: formatHouseTemp(action.temperature, action.unit ?? fallbackUnit ?? 'C', {
          decimals: 1,
          locale,
        }),
      });
  }
}

/** One line in the editor: the control, the device it is on, and what the scene does with it. */
export interface HouseSceneDraftAction {
  deviceId: string;
  capabilityId: string;
  deviceName: string;
  capabilityName: string;
  capabilityKind: HouseCapabilityKind;
  /** The lowest and highest target a thermostat takes, when the box said. */
  min?: number | null;
  max?: number | null;
  action: HouseSceneActionCommand;
}

export interface HouseSceneDraft {
  sceneId?: string;
  name: string;
  roomId: string | null;
  icon?: string | null;
  actions: HouseSceneDraftAction[];
}

/** An empty draft for a new scene, in a room when it was started from one. */
export function emptyHouseSceneDraft(roomId: string | null = null): HouseSceneDraft {
  return { name: '', roomId, actions: [] };
}

/** A stored scene as a draft the editor changes. */
export function houseSceneDraftFromScene(
  scene: ProjectedHouseScene,
  locale?: string | null,
): HouseSceneDraft {
  return {
    sceneId: scene.id,
    name: scene.name,
    roomId: scene.roomId,
    icon: scene.icon,
    actions: scene.actions.map((a) => ({
      deviceId: a.deviceId,
      capabilityId: a.capabilityId,
      deviceName: formatHouseName(a.deviceName, undefined, undefined, null, locale),
      capabilityName: a.capabilityName,
      capabilityKind: a.capabilityKind,
      action: a.action,
    })),
  };
}

/** Whether a draft can be saved: a name and between one and sixty things it sets. */
export function houseSceneDraftReady(draft: HouseSceneDraft): boolean {
  return (
    draft.name.trim().length > 0 &&
    draft.actions.length > 0 &&
    draft.actions.length <= HOUSE_SCENE_ACTIONS_MAX
  );
}

/** The `house.scene.set` body for a draft (the room cleared with null, as the op takes it). */
export function houseSceneSetBody(draft: HouseSceneDraft): HouseSceneSetBody {
  return {
    ...(draft.sceneId ? { sceneId: draft.sceneId } : {}),
    name: draft.name.trim(),
    roomId: draft.roomId,
    ...(draft.icon !== undefined ? { icon: draft.icon } : {}),
    actions: draft.actions.map((a) => ({
      deviceId: a.deviceId,
      capabilityId: a.capabilityId,
      action: a.action,
    })),
  };
}

const SCENE_KINDS: ReadonlySet<HouseCapabilityKind> = new Set([
  'light',
  'fan',
  'media',
  'cover',
  'climate',
  'switch',
]);

/**
 * Whether a room's control can be in a scene, as far as the app can tell: everyday lights, fans, music, blinds,
 * thermostats and switches; never a door, a lock, the alarm, a control kept to the owner, or a Home Assistant scene
 * or script. The box checks again when the scene is saved.
 */
export function houseSceneCapabilityAllowed(
  device: Pick<ProjectedHouseDevice, 'deviceClass'>,
  cap: Pick<ProjectedHouseCapability, 'kind' | 'readOnly' | 'canAct' | 'meta'>,
): boolean {
  if (!SCENE_KINDS.has(cap.kind) || cap.readOnly || !cap.canAct) return false;
  if (cap.meta.doorKind != null || cap.meta.isWhombatAlarm) return false;
  const domain = cap.meta.haDomain?.toLowerCase();
  if (domain === 'scene' || domain === 'script') return false;
  if (device.deviceClass === 'door') return false;
  if (
    (cap.kind === 'switch' || cap.kind === 'cover') &&
    device.deviceClass &&
    device.deviceClass !== 'everyday'
  ) {
    return false;
  }
  return true;
}

/** The unit a thermostat speaks: its own when it says, else the house's. */
function climateUnit(cap: Pick<ProjectedHouseCapability, 'meta'>, houseUnit: HouseTempUnit): HouseTempUnit {
  return parseTempUnit(cap.meta.unit) ?? houseUnit;
}

/**
 * The lowest and highest target a thermostat takes, in `unit`: its own range, narrowed by the limits the owner set
 * for this viewer (which keep the unit they were set in).
 */
export function houseSceneTemperatureBounds(
  cap: Pick<ProjectedHouseCapability, 'meta' | 'climateLimits'>,
  unit: HouseTempUnit,
  houseUnit: HouseTempUnit = unit,
): { min: number | null; max: number | null } {
  const own = climateUnit(cap, houseUnit);
  let min = cap.meta.min !== null ? convertTemp(cap.meta.min, own, unit) : null;
  let max = cap.meta.max !== null ? convertTemp(cap.meta.max, own, unit) : null;
  const limits = cap.climateLimits;
  if (limits?.minTemp != null) {
    const v = convertTemp(limits.minTemp, limits.unit, unit);
    min = min === null ? v : Math.max(min, v);
  }
  if (limits?.maxTemp != null) {
    const v = convertTemp(limits.maxTemp, limits.unit, unit);
    max = max === null ? v : Math.min(max, v);
  }
  return { min, max };
}

/** What a scene does with a control at first: how it is right now, so “make a scene of this room” just works. */
export function houseSceneDefaultAction(
  cap: Pick<ProjectedHouseCapability, 'kind' | 'state' | 'meta'>,
  houseUnit: HouseTempUnit = 'C',
): HouseSceneActionCommand {
  switch (cap.kind) {
    case 'light':
      if (cap.state.on === false) return { kind: 'turn_off' };
      return typeof cap.state.brightness === 'number' && cap.meta.supportsBrightness
        ? { kind: 'turn_on', brightness: Math.round(cap.state.brightness) }
        : { kind: 'turn_on' };
    case 'cover':
      if (cap.meta.supportsPosition && typeof cap.state.position === 'number') {
        return { kind: 'set_cover', position: Math.round(cap.state.position) };
      }
      return { kind: 'set_cover', command: cap.state.coverState === 'closed' ? 'close' : 'open' };
    case 'climate': {
      const unit = climateUnit(cap, houseUnit);
      const target = cap.state.targetTemp ?? cap.state.temperature ?? (unit === 'F' ? 68 : 20);
      return { kind: 'set_temperature', temperature: roundTemperature(target, unit), unit };
    }
    default:
      return cap.state.on === false ? { kind: 'turn_off' } : { kind: 'turn_on' };
  }
}

/** The room's controls the scene can take, as draft lines (leaving out what the draft has already). */
export function houseSceneCandidates(
  devices: readonly ProjectedHouseDevice[],
  draft: Pick<HouseSceneDraft, 'actions'>,
  locale?: string | null,
  houseUnit: HouseTempUnit = 'C',
): HouseSceneDraftAction[] {
  const taken = new Set(draft.actions.map((a) => a.capabilityId));
  const out: HouseSceneDraftAction[] = [];
  for (const device of devices) {
    const deviceName = formatHouseName(device.name, device.nameKey, device.nameNumber, null, locale);
    for (const cap of device.capabilities) {
      if (taken.has(cap.id) || !houseSceneCapabilityAllowed(device, cap)) continue;
      out.push({
        deviceId: device.id,
        capabilityId: cap.id,
        deviceName,
        capabilityName: formatHouseName(cap.name, cap.nameKey, cap.nameNumber, null, locale),
        capabilityKind: cap.kind,
        ...(cap.kind === 'climate'
          ? houseSceneTemperatureBounds(cap, climateUnit(cap, houseUnit), houseUnit)
          : {}),
        action: houseSceneDefaultAction(cap, houseUnit),
      });
    }
  }
  return out;
}

/** A draft line's name: the device, and the control when the device has more than one (“Plafond”, “Bed · Light 2”). */
export function houseSceneDraftActionName(
  a: Pick<HouseSceneDraftAction, 'deviceName' | 'capabilityName'>,
): string {
  if (!a.capabilityName || a.capabilityName === a.deviceName) return a.deviceName;
  return `${a.deviceName} · ${a.capabilityName}`;
}

/** The choices the editor offers for a control: a light and a switch go on or off, a blind opens or closes. */
export type HouseSceneChoice = 'on' | 'off' | 'open' | 'close';

export function houseSceneChoices(kind: HouseCapabilityKind): HouseSceneChoice[] {
  if (kind === 'cover') return ['open', 'close'];
  if (kind === 'climate') return [];
  return ['on', 'off'];
}

/** Which choice an action is, for the editor's two-way pick. */
export function houseSceneChoiceOf(action: HouseSceneActionCommand): HouseSceneChoice | null {
  switch (action.kind) {
    case 'turn_off':
      return 'off';
    case 'turn_on':
    case 'set_brightness':
    case 'set_color_temp':
    case 'set_color':
      return 'on';
    case 'set_cover':
      if (action.command === 'close' || action.position === 0) return 'close';
      return 'open';
    default:
      return null;
  }
}

/** The action for a choice, keeping a light's brightness when it was set. */
export function houseSceneActionForChoice(
  current: HouseSceneActionCommand,
  choice: HouseSceneChoice,
): HouseSceneActionCommand {
  switch (choice) {
    case 'off':
      return { kind: 'turn_off' };
    case 'on':
      if (current.kind === 'turn_on') return current;
      if (current.kind === 'set_brightness') return { kind: 'turn_on', brightness: current.brightness };
      return { kind: 'turn_on' };
    case 'open':
      return { kind: 'set_cover', command: 'open' };
    case 'close':
      return { kind: 'set_cover', command: 'close' };
  }
}

/** A target as thermostats take it: half degrees Celsius, whole degrees Fahrenheit. */
function roundTemperature(value: number, unit: HouseTempUnit): number {
  return unit === 'F' ? Math.round(value) : Math.round(value * 2) / 2;
}

/** Where a thermostat line may go when the thermostat doesn't say: 5–35 °C, or 41–95 °F. */
const FALLBACK_BOUNDS: Record<HouseTempUnit, { min: number; max: number }> = {
  C: { min: 5, max: 35 },
  F: { min: 41, max: 95 },
};

/**
 * A thermostat line's target one step up (`1`) or down (`-1`): half a degree Celsius or one degree Fahrenheit, within
 * what the thermostat takes, in the unit the line is in.
 */
export function houseSceneStepTemperature(
  line: Pick<HouseSceneDraftAction, 'action' | 'min' | 'max'>,
  direction: 1 | -1,
): HouseSceneActionCommand {
  if (line.action.kind !== 'set_temperature') return line.action;
  const unit = line.action.unit ?? 'C';
  const fallback = FALLBACK_BOUNDS[unit];
  const step = unit === 'F' ? 1 : 0.5;
  // A converted limit (17 °C is 62.6 °F) rounds inwards, so every step lands on a target the thermostat takes.
  const min = Math.ceil((line.min ?? fallback.min) / step) * step;
  const max = Math.floor((line.max ?? fallback.max) / step) * step;
  const next = Math.min(
    max,
    Math.max(min, roundTemperature(line.action.temperature + direction * step, unit)),
  );
  return { ...line.action, temperature: next };
}

/**
 * A draft line with its thermostat's range, from the room's devices when the line doesn't carry it yet (a stored
 * scene says only its target), in the line's own unit.
 */
export function houseSceneLineWithBounds<
  T extends Pick<HouseSceneDraftAction, 'capabilityId' | 'action' | 'min' | 'max'>,
>(
  line: T,
  devices: readonly Pick<ProjectedHouseDevice, 'capabilities'>[],
  houseUnit: HouseTempUnit = 'C',
): T {
  if (line.action.kind !== 'set_temperature' || (line.min != null && line.max != null)) return line;
  const cap = devices.flatMap((d) => d.capabilities).find((c) => c.id === line.capabilityId);
  if (!cap) return line;
  const bounds = houseSceneTemperatureBounds(cap, line.action.unit ?? houseUnit, houseUnit);
  return { ...line, min: line.min ?? bounds.min, max: line.max ?? bounds.max };
}
