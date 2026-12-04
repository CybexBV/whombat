/**
 * Pure viewer projection for Whombat House.
 *
 * Every read, tile, room summary, count, source outage, and live frame passes through projection first
 * so a viewer only sees capabilities they have permission for, and every count, summary, status line, or
 * outage notice is derived strictly from the projected view.
 */
import {
  HOUSE_FOR_YOU_MAX,
  HOUSE_TECHNICAL_GROUP_NAME,
  type HouseAlert,
  type HouseCapability,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseDeviceClass,
  type HouseDeviceDetail,
  type HouseDoorSummary,
  type HouseGroup,
  type HouseOverview,
  type HouseOverviewGroup,
  type HouseReadingSummary,
  type HouseRoomDetail,
  type HouseRoomSceneSummary,
  type HouseRoomSummary,
  type HouseSnapshot,
  type HouseSourceNotAnswering,
  type HouseStatus,
  type HouseSummaryLine,
  type HouseTechnicalDevice,
  type HouseTempUnit,
  type HouseTile,
  type HouseTileRef,
  type HouseViewer,
  type ProjectedHouseCapability,
  type ProjectedHouseDevice,
} from '../domain/house.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  compareHouseRoomDevices,
  type HouseRoomDeviceSortKey,
  normalizeHousePermissions,
  viewerCanActCapability,
  viewerCanPass,
  viewerCanSeeCapability,
  viewerHasHouse,
  viewerPermissions,
} from './access.js';
import { projectHouseAlerts } from './alerts.js';
import {
  convertTemp,
  convertTempStep,
  type EffectiveClimateLimits,
  effectiveClimateLimits,
  formatTempUnit,
  houseClassInputOf,
  houseDeviceClassOf,
  parseTempUnit,
} from './classify.js';
import { doorActionsForCapability } from './doors.js';
import { projectPeoplePresence } from './presence.js';
import {
  indexSnapshotForScenes,
  projectRoomSceneSummaries,
  projectSceneById,
  type SceneProjectionIndex,
} from './scenes.js';

export {
  compareHouseRoomDevices,
  type HouseRoomDeviceSortKey,
  normalizeHousePermissions,
  viewerCanActCapability,
  viewerCanPass,
  viewerCanSeeCapability,
  viewerHasHouse,
  viewerPermissions,
};

/** Maximum number of primary controls shown per device in a room sheet before "More detail". */
export const MAX_PRIMARY_CONTROLS = 4;

/** Maximum number of primary readings shown per device on a room or Technical card before "More detail". */
export const MAX_PRIMARY_READINGS = 4;

/** Default number of devices per `house.room` page. */
export const HOUSE_ROOM_PAGE_DEFAULT = 40;

/** Safe byte budget for a `house.room` payload, well below the 64 KiB session message limit. */
export const HOUSE_ROOM_MAX_BYTES = 48 * 1024;

function utf8Bytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

function isReadingCapability(cap: HouseCapability): boolean {
  return cap.kind === 'sensor' || cap.kind === 'binary' || cap.kind === 'energy';
}

function capabilityTempUnit(cap: HouseCapability, houseUnit: HouseTempUnit): HouseTempUnit {
  return parseTempUnit(cap.state.unit ?? cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
}

function isTemperatureCapability(cap: HouseCapability): boolean {
  if (cap.kind === 'climate') return true;
  if (cap.kind !== 'sensor') return false;
  return (
    cap.meta.deviceClass?.toLowerCase() === 'temperature' ||
    parseTempUnit(cap.state.unit ?? cap.meta.unit) !== null
  );
}

function resolvePulseContact(
  cap: HouseCapability,
  allCapsById: ReadonlyMap<string, HouseCapability>,
  viewer: HouseViewer,
): boolean | null {
  if (cap.meta.doorKind !== 'pulse') return cap.state.contactOpen ?? null;
  const contactId = cap.meta.pairedContactId;
  if (!contactId) return null;
  const contact = allCapsById.get(contactId);
  if (!contact || !viewerCanSeeCapability(viewer, contact)) return null;
  if (!contact.available) return null;
  if (typeof contact.state.contactOpen === 'boolean') return contact.state.contactOpen;
  if (typeof contact.state.on === 'boolean') return contact.state.on;
  return null;
}

/** Projects a single capability for `viewer`, converting temperatures to `houseUnit`, or returns null. */
export function projectCapability(
  cap: HouseCapability,
  viewer: HouseViewer,
  opts: {
    deviceLimits: HouseClimateLimits | null;
    houseLimits: HouseClimateLimits | null;
    houseTempUnit?: HouseTempUnit;
    allCapsById?: ReadonlyMap<string, HouseCapability>;
  },
): ProjectedHouseCapability | null {
  if (!viewerCanSeeCapability(viewer, cap)) return null;

  const houseUnit: HouseTempUnit = opts.houseTempUnit ?? 'C';
  const capUnit = capabilityTempUnit(cap, houseUnit);
  const convert = isTemperatureCapability(cap) && capUnit !== houseUnit;

  let meta = cap.meta;
  let state = cap.state;

  if (convert) {
    const unitLabel = formatTempUnit(houseUnit);
    meta = {
      ...cap.meta,
      unit: unitLabel,
      min: cap.meta.min !== null ? convertTemp(cap.meta.min, capUnit, houseUnit) : null,
      max: cap.meta.max !== null ? convertTemp(cap.meta.max, capUnit, houseUnit) : null,
      step: cap.meta.step !== null ? convertTempStep(cap.meta.step, capUnit, houseUnit) : null,
    };
    state = {
      ...cap.state,
      unit: unitLabel,
      ...(typeof cap.state.temperature === 'number'
        ? { temperature: convertTemp(cap.state.temperature, capUnit, houseUnit) }
        : {}),
      ...(typeof cap.state.targetTemp === 'number'
        ? { targetTemp: convertTemp(cap.state.targetTemp, capUnit, houseUnit) }
        : {}),
      ...(cap.kind === 'sensor' && typeof cap.state.value === 'number'
        ? { value: convertTemp(cap.state.value, capUnit, houseUnit) }
        : {}),
    };
  } else if (cap.kind === 'climate' && !meta.unit) {
    meta = { ...meta, unit: formatTempUnit(houseUnit) };
  }

  const climateStep = cap.meta.step ?? (capUnit === 'F' ? 1 : 0.5);
  const mergedLimits: EffectiveClimateLimits | undefined =
    cap.kind === 'climate'
      ? effectiveClimateLimits(opts.deviceLimits, opts.houseLimits, cap.meta.min, cap.meta.max, {
          houseUnit,
          capabilityUnit: capUnit,
          step: climateStep,
        })
      : undefined;
  // The owner sees the device's own range (converted to the house unit); members see the merged limits.
  const displayedLimits: EffectiveClimateLimits | undefined =
    cap.kind === 'climate'
      ? viewer.role === 'owner'
        ? effectiveClimateLimits(null, null, cap.meta.min, cap.meta.max, {
            houseUnit,
            capabilityUnit: capUnit,
          })
        : mergedLimits
      : undefined;
  const limits: HouseClimateLimits | null | undefined =
    displayedLimits === undefined ? undefined : displayedLimits === 'none' ? null : displayedLimits;

  const canAct =
    !cap.state.stale && cap.available && viewerCanActCapability(viewer, cap, undefined, mergedLimits);
  const canActMode =
    cap.kind === 'climate'
      ? !cap.state.stale && cap.available && viewerCanPass(viewer, cap.modeActedWith ?? 'owner')
      : undefined;
  const doorActions = cap.meta.doorKind ? (canAct ? doorActionsForCapability(cap) : []) : undefined;

  // A pulse door shows state only from its paired contact sensor, never its own switch state.
  if (cap.meta.doorKind === 'pulse') {
    const contactOpen = opts.allCapsById ? resolvePulseContact(cap, opts.allCapsById, viewer) : null;
    state = { ...state, on: null, contactOpen };
  }

  return {
    id: cap.id,
    kind: cap.kind,
    name: cap.name,
    ...(cap.meta.nameKey ? { nameKey: cap.meta.nameKey } : {}),
    ...(cap.meta.nameNumber ? { nameNumber: cap.meta.nameNumber } : {}),
    ...(cap.meta.phase ? { phase: cap.meta.phase } : {}),
    available: cap.available,
    readOnly: cap.readOnly,
    canAct,
    ...(canActMode !== undefined ? { canActMode } : {}),
    ...(limits !== undefined ? { climateLimits: limits } : {}),
    ...(doorActions !== undefined ? { doorActions } : {}),
    meta,
    state,
  };
}

/**
 * Projects a device for `viewer`. Returns null if the device is hidden, gone, or has no capabilities
 * visible to `viewer` (so callers report "not found" without leaking name or class).
 *
 * When `mode` is `'primary'`, settings (`meta.matter === false`: config, diagnostic, hidden) stay under
 * More detail (`house.device`), and at most `MAX_PRIMARY_CONTROLS` controls and `MAX_PRIMARY_READINGS`
 * readings appear on the room card with `extraReadingCount` reporting the rest.
 */
export function projectDevice(
  device: HouseDevice,
  viewer: HouseViewer,
  opts: {
    houseLimits: HouseClimateLimits | null;
    houseTempUnit?: HouseTempUnit;
    allCapsById?: ReadonlyMap<string, HouseCapability>;
    mode?: 'primary' | 'all';
  },
): { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] } | null {
  if (device.hidden || device.gone) return null;
  if (device.placement === 'unplaced' && viewer.role !== 'owner') return null;
  if (device.placement === 'technical' && !viewerCanPass(viewer, 'technical')) return null;
  if (device.ownerSetClass && device.deviceClass === 'owner' && viewer.role !== 'owner') return null;
  const canSeeDoors = viewerCanPass(viewer, 'doors');
  if (device.ownerSetClass && device.deviceClass === 'door' && !canSeeDoors) return null;

  const deviceClass = houseDeviceClassOf(device, device.capabilities.map(houseClassInputOf));
  const isDoorDevice = deviceClass === 'door';

  const visible: { raw: HouseCapability; projected: ProjectedHouseCapability }[] = [];
  for (const cap of device.capabilities) {
    const p = projectCapability(cap, viewer, {
      deviceLimits: device.climateLimits,
      houseLimits: opts.houseLimits,
      houseTempUnit: opts.houseTempUnit,
      allCapsById: opts.allCapsById,
    });
    if (p) visible.push({ raw: cap, projected: p });
  }
  if (visible.length === 0) return null;

  // An inferred door device (lock, door contact, door cover) with only auxiliary readings stays hidden
  // from viewers who cannot see doors (including in Technical) so neither its door class nor its door name leaks.
  if (!canSeeDoors && isDoorDevice) {
    const hasNonReadingControl = visible.some((v) => !isReadingCapability(v.raw));
    if (!hasNonReadingControl) return null;
  }

  const controls: ProjectedHouseCapability[] = [];
  const primaryReadings: ProjectedHouseCapability[] = [];
  let extraReadings = 0;

  for (const item of visible) {
    if (!isReadingCapability(item.raw)) {
      if (item.raw.meta.matter !== false && controls.length < MAX_PRIMARY_CONTROLS) {
        controls.push(item.projected);
      } else {
        extraReadings += 1;
      }
    } else if (item.raw.meta.matter !== false && primaryReadings.length < MAX_PRIMARY_READINGS) {
      primaryReadings.push(item.projected);
    } else {
      extraReadings += 1;
    }
  }

  const allCapabilities = visible.map((v) => v.projected);
  const shown = opts.mode === 'all' ? allCapabilities : [...controls, ...primaryReadings];

  let projectedClass: HouseDeviceClass | undefined;
  if (viewer.role === 'owner') {
    projectedClass = deviceClass;
  } else if (canSeeDoors && isDoorDevice) {
    projectedClass = 'door';
  } else if (deviceClass === 'everyday') {
    projectedClass = 'everyday';
  }

  return {
    device: {
      id: device.id,
      placement: device.placement,
      roomId: device.roomId,
      name: device.name,
      ...(device.nameKey ? { nameKey: device.nameKey } : {}),
      ...(device.nameKey && device.nameNumber ? { nameNumber: device.nameNumber } : {}),
      ...(projectedClass !== undefined ? { deviceClass: projectedClass } : {}),
      available: device.available,
      stale: device.stale,
      capabilities: shown,
      extraReadingCount: extraReadings,
    },
    allCapabilities,
  };
}

/**
 * Projects source outages:
 * - when `includeAllForOwner` is set (house overview), the owner hears of every source not answering,
 *   including one with no devices yet;
 * - members (and room / device views) hear only of sources behind visible devices in that view;
 * - only the owner receives `connectionId`.
 */
export function projectSourcesNotAnswering(
  sources: readonly HouseSourceNotAnswering[],
  visibleSourceIds: ReadonlySet<string>,
  viewer: HouseViewer,
  opts?: { includeAllForOwner?: boolean },
): HouseSourceNotAnswering[] {
  const out: HouseSourceNotAnswering[] = [];
  for (const src of sources) {
    if (!(opts?.includeAllForOwner && viewer.role === 'owner') && !visibleSourceIds.has(src.sourceId)) {
      continue;
    }
    out.push({
      ...src,
      connectionId: viewer.role === 'owner' ? src.connectionId : null,
    });
  }
  return out;
}

function indexCapabilities(devices: readonly HouseDevice[]): Map<string, HouseCapability> {
  const map = new Map<string, HouseCapability>();
  for (const d of devices) {
    for (const c of d.capabilities) map.set(c.id, c);
  }
  return map;
}

/** Encodes a room page cursor naming the last device's sort key and id (fits within `Cursor`'s 512-char limit). */
export function encodeHouseRoomCursor(key: HouseRoomDeviceSortKey): string {
  return `v1:${key.position}:${key.id}:${key.name}`;
}

/** Decodes a room page cursor produced by `encodeHouseRoomCursor`, or returns null if malformed. */
export function decodeHouseRoomCursor(cursor: string): HouseRoomDeviceSortKey | null {
  if (!cursor.startsWith('v1:')) return null;
  const secondColon = cursor.indexOf(':', 3);
  if (secondColon < 0) return null;
  const thirdColon = cursor.indexOf(':', secondColon + 1);
  if (thirdColon < 0) return null;
  const posStr = cursor.slice(3, secondColon);
  if (!/^\d+$/.test(posStr)) return null;
  const position = Number.parseInt(posStr, 10);
  if (!Number.isSafeInteger(position)) return null;
  const id = cursor.slice(secondColon + 1, thirdColon);
  if (!id) return null;
  const name = cursor.slice(thirdColon + 1);
  return { position, name, id };
}

/** Builds a structured status from the room's main non-light state when the room has no lights. */
function buildRoomStatus(
  projectedDevices: readonly { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[],
  houseTempUnit: HouseTempUnit,
): HouseStatus | null {
  const caps = projectedDevices.flatMap((d) =>
    d.device.capabilities.length > 0 ? d.device.capabilities : d.allCapabilities.slice(0, 4),
  );
  if (caps.length === 0) return null;

  // 1. Charger / power + string status sensor on the same device.
  for (const entry of projectedDevices) {
    const devCaps =
      entry.device.capabilities.length > 0 ? entry.device.capabilities : entry.allCapabilities.slice(0, 6);
    const powerCap = devCaps.find(
      (c) => c.available && typeof c.state.powerW === 'number' && Math.abs(c.state.powerW) > 0,
    );
    const labelCap = devCaps.find(
      (c) =>
        c.available &&
        c.kind === 'sensor' &&
        typeof c.state.value === 'string' &&
        c.state.value.trim().length > 0,
    );
    if (labelCap && powerCap && typeof powerCap.state.powerW === 'number') {
      const since = labelCap.state.lastChanged ?? powerCap.state.lastChanged ?? null;
      return {
        kind: 'text',
        text: String(labelCap.state.value).trim().slice(0, 200),
        powerW: powerCap.state.powerW,
        ...(since ? { since } : {}),
      };
    }
  }

  // 2. Valve / switch / fan.
  const activeSwitch = caps.find(
    (c) =>
      c.available &&
      (c.kind === 'valve' || c.kind === 'switch' || c.kind === 'fan') &&
      typeof c.state.on === 'boolean',
  );
  if (activeSwitch) {
    const since = activeSwitch.state.lastChanged ?? null;
    if (activeSwitch.state.on) {
      const powerCap = caps.find(
        (c) => c.available && typeof c.state.powerW === 'number' && Math.abs(c.state.powerW) > 0,
      );
      return {
        kind: 'on',
        ...(powerCap && typeof powerCap.state.powerW === 'number' ? { powerW: powerCap.state.powerW } : {}),
        ...(since ? { since } : {}),
      };
    }
    return {
      kind: 'off',
      ...(since ? { since } : {}),
    };
  }

  // 3. Power / energy reading alone.
  const powerCap = caps.find(
    (c) => c.available && typeof c.state.powerW === 'number' && Math.abs(c.state.powerW) > 0,
  );
  if (powerCap && typeof powerCap.state.powerW === 'number') {
    const since = powerCap.state.lastChanged ?? null;
    return {
      kind: 'power',
      powerW: powerCap.state.powerW,
      ...(since ? { since } : {}),
    };
  }

  // 4. Climate.
  const climateCap = caps.find((c) => c.available && c.kind === 'climate');
  if (climateCap) {
    const since = climateCap.state.lastChanged ?? null;
    if (climateCap.state.hvacMode === 'off') {
      return { kind: 'off', ...(since ? { since } : {}) };
    }
    const action = climateCap.state.hvacAction?.trim() || undefined;
    const targetTemp =
      typeof climateCap.state.targetTemp === 'number' && Number.isFinite(climateCap.state.targetTemp)
        ? climateCap.state.targetTemp
        : undefined;
    if (action !== undefined || targetTemp !== undefined) {
      return {
        kind: 'climate',
        ...(action !== undefined ? { action } : {}),
        ...(targetTemp !== undefined ? { targetTemp, unit: houseTempUnit } : {}),
        ...(since ? { since } : {}),
      };
    }
    return { kind: 'on', ...(since ? { since } : {}) };
  }

  // 5. Cover.
  const coverCap = caps.find((c) => c.available && c.kind === 'cover' && c.state.coverState);
  if (coverCap?.state.coverState) {
    const since = coverCap.state.lastChanged ?? null;
    const position =
      coverCap.state.coverState === 'open' &&
      typeof coverCap.state.position === 'number' &&
      coverCap.state.position < 100
        ? coverCap.state.position
        : undefined;
    return {
      kind: 'cover',
      state: coverCap.state.coverState,
      ...(position !== undefined ? { position } : {}),
      ...(since ? { since } : {}),
    };
  }

  // 6. Media player.
  const mediaCap = caps.find((c) => c.available && c.kind === 'media' && c.state.mediaState);
  if (mediaCap?.state.mediaState) {
    const since = mediaCap.state.lastChanged ?? null;
    const title =
      mediaCap.state.mediaState === 'playing' && mediaCap.state.mediaTitle
        ? mediaCap.state.mediaTitle
        : undefined;
    return {
      kind: 'media',
      state: mediaCap.state.mediaState,
      ...(title !== undefined ? { title } : {}),
      ...(since ? { since } : {}),
    };
  }

  // 7. String status sensor passed through verbatim as the source gave it (preferred over button press).
  const textSensor = caps.find(
    (c) =>
      c.available &&
      c.kind === 'sensor' &&
      typeof c.state.value === 'string' &&
      c.state.value.trim().length > 0,
  );
  if (textSensor) {
    const since = textSensor.state.lastChanged ?? null;
    return {
      kind: 'text',
      text: String(textSensor.state.value).trim().slice(0, 200),
      ...(since ? { since } : {}),
    };
  }

  // 8. Button last press (structured timestamp, never raw text).
  const pressedButton = caps.find(
    (c) => c.available && c.kind === 'button' && typeof c.state.lastPressedAt === 'string',
  );
  if (pressedButton?.state.lastPressedAt) {
    return { kind: 'pressed', at: pressedButton.state.lastPressedAt };
  }

  return null;
}

/** Builds a structured status for one Technical device (apps combine device name and status). */
function buildTechnicalStatus(
  device: ProjectedHouseDevice,
  allCaps: readonly ProjectedHouseCapability[],
  houseTempUnit: HouseTempUnit,
): HouseStatus | null {
  if (allCaps.length === 0) return null;
  if (!device.available) return { kind: 'unavailable' };

  const primary = allCaps.filter((c) => c.meta.matter !== false);
  const candidates = primary.length > 0 ? primary : allCaps;

  const statusFor = (cap: ProjectedHouseCapability): HouseStatus | null => {
    if (!cap.available) return null;
    if (cap.kind === 'climate') {
      if (cap.state.hvacMode === 'off') {
        return { kind: 'off', ...(cap.state.lastChanged ? { since: cap.state.lastChanged } : {}) };
      }
      if (cap.state.hvacAction) {
        return {
          kind: 'climate',
          action: cap.state.hvacAction,
          ...(typeof cap.state.targetTemp === 'number'
            ? { targetTemp: cap.state.targetTemp, unit: houseTempUnit }
            : typeof cap.state.temperature === 'number'
              ? { temperature: cap.state.temperature, unit: houseTempUnit }
              : {}),
        };
      }
      if (typeof cap.state.temperature === 'number' && Number.isFinite(cap.state.temperature)) {
        return { kind: 'temperature', value: cap.state.temperature, unit: houseTempUnit };
      }
      return cap.state.on === false ? { kind: 'off' } : { kind: 'on' };
    }
    if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'valve' || cap.kind === 'light') {
      if (typeof cap.state.on === 'boolean') return cap.state.on ? { kind: 'on' } : { kind: 'off' };
    }
    if (cap.kind === 'binary') {
      const dc = cap.meta.deviceClass?.toLowerCase();
      if (typeof cap.state.on === 'boolean') {
        if (dc === 'problem' || dc === 'safety') return { kind: 'alert', active: cap.state.on };
        return cap.state.on ? { kind: 'on' } : { kind: 'off' };
      }
    }
    if (cap.kind === 'button' && typeof cap.state.lastPressedAt === 'string') {
      return { kind: 'pressed', at: cap.state.lastPressedAt };
    }
    if (cap.kind === 'sensor' && cap.meta.deviceClass?.toLowerCase() === 'temperature') {
      const t = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
      if (typeof t === 'number' && Number.isFinite(t)) {
        return { kind: 'temperature', value: t, unit: houseTempUnit };
      }
    }
    if (cap.kind === 'energy' && typeof cap.state.powerW === 'number') {
      return { kind: 'power', powerW: cap.state.powerW };
    }
    if (cap.kind === 'energy' && typeof cap.state.energyKwh === 'number') {
      return { kind: 'energy', energyKwh: cap.state.energyKwh };
    }
    if (cap.kind === 'sensor') {
      if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value)) {
        const u = cap.state.unit ?? cap.meta.unit;
        if (u === '°C' || u === '°F') {
          return { kind: 'temperature', value: cap.state.value, unit: houseTempUnit };
        }
        return { kind: 'reading', value: cap.state.value, ...(u ? { unit: u } : {}) };
      }
      if (typeof cap.state.value === 'string' && cap.state.value.trim()) {
        return { kind: 'text', text: cap.state.value.trim().slice(0, 200) };
      }
    }
    return null;
  };

  for (const cap of candidates) {
    const status = statusFor(cap);
    if (status) return status;
  }
  return null;
}

function summarizeRoom(
  room: HouseSnapshot['rooms'][number],
  projectedDevices: readonly { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[],
  houseTempUnit: HouseTempUnit,
  roomAlerts?: readonly HouseAlert[] | null,
): HouseRoomSummary {
  let lightsOn = 0;
  let lightsTotal = 0;
  let tempSum = 0;
  let tempCount = 0;
  let humidity: number | null = null;
  let stale = false;

  for (const entry of projectedDevices) {
    if (entry.device.stale) stale = true;
    for (const cap of entry.allCapabilities) {
      if (cap.kind === 'light' && cap.meta.deviceClass !== 'group') {
        lightsTotal += 1;
        if (cap.state.on === true) lightsOn += 1;
      } else if (
        (cap.kind === 'sensor' && cap.meta.deviceClass === 'temperature') ||
        cap.kind === 'climate'
      ) {
        const val =
          cap.kind === 'climate'
            ? cap.state.temperature
            : typeof cap.state.value === 'number'
              ? cap.state.value
              : cap.state.temperature;
        if (typeof val === 'number' && Number.isFinite(val) && cap.available) {
          tempSum += val;
          tempCount += 1;
        }
      } else if (cap.kind === 'sensor' && cap.meta.deviceClass === 'humidity' && humidity === null) {
        if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value) && cap.available) {
          humidity = Math.round(cap.state.value);
        }
      }
    }
  }

  const status = lightsTotal === 0 ? buildRoomStatus(projectedDevices, houseTempUnit) : null;

  return {
    id: room.id,
    groupId: room.groupId,
    name: room.name,
    icon: room.icon,
    position: room.position,
    lightsOn,
    lightsTotal,
    temperature: tempCount > 0 ? Math.round((tempSum / tempCount) * 10) / 10 : null,
    tempUnit: tempCount > 0 ? houseTempUnit : null,
    humidity,
    status,
    deviceCount: projectedDevices.length,
    stale,
    ...(roomAlerts && roomAlerts.length > 0 ? { alerts: [...roomAlerts] } : {}),
  };
}

/** A door, gate, lock or alarm control as House's Doors and gates list shows it; null for anything else. */
export function buildDoorSummary(
  device: ProjectedHouseDevice,
  cap: ProjectedHouseCapability,
  roomName: string | null,
): HouseDoorSummary | null {
  const doorKind = cap.meta.doorKind;
  if (!doorKind) return null;
  let open: boolean | null = null;
  let locked: boolean | null = null;
  if (doorKind === 'lock') {
    locked = cap.state.lockState === 'locked' ? true : cap.state.lockState === 'unlocked' ? false : null;
  } else if (doorKind === 'cover') {
    open =
      cap.state.coverState === 'open' || cap.state.coverState === 'opening'
        ? true
        : cap.state.coverState === 'closed'
          ? false
          : typeof cap.state.position === 'number'
            ? cap.state.position > 0
            : null;
  } else if (doorKind === 'pulse') {
    open = typeof cap.state.contactOpen === 'boolean' ? cap.state.contactOpen : null;
  }

  return {
    deviceId: device.id,
    capabilityId: cap.id,
    roomId: device.roomId,
    roomName,
    name: cap.name || device.name,
    doorKind,
    open,
    locked,
    alarmState: doorKind === 'alarm' ? (cap.state.alarmState ?? null) : null,
    ...(doorKind === 'alarm' && cap.state.alarmTargetMode !== undefined
      ? { alarmTargetMode: cap.state.alarmTargetMode }
      : {}),
    ...(doorKind === 'alarm' && cap.state.alarmDeadlineAt !== undefined
      ? { alarmDeadlineAt: cap.state.alarmDeadlineAt }
      : {}),
    ...(doorKind === 'alarm' && cap.state.alarmBypassedNames !== undefined
      ? { alarmBypassedNames: cap.state.alarmBypassedNames }
      : {}),
    ...(doorKind === 'alarm' && cap.state.alarmTriggerSensor !== undefined
      ? { alarmTriggerSensor: cap.state.alarmTriggerSensor }
      : {}),
    ...(doorKind === 'alarm' && cap.state.alarmTriggerRoom !== undefined
      ? { alarmTriggerRoom: cap.state.alarmTriggerRoom }
      : {}),
    ...(doorKind === 'alarm' && cap.meta.isWhombatAlarm ? { isWhombatAlarm: true } : {}),
    needsCode: Boolean(cap.meta.needsCode),
    available: cap.available,
    stale: cap.state.stale,
    canAct: cap.canAct && (cap.doorActions?.length ?? 0) > 0,
    actions: cap.doorActions ?? [],
  };
}

function buildTechnicalDevice(
  raw: HouseDevice,
  projected: { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] },
  houseTempUnit: HouseTempUnit,
): HouseTechnicalDevice {
  const readings: HouseReadingSummary[] = [];
  let extra = 0;
  for (const cap of projected.allCapabilities) {
    const val =
      cap.state.value ??
      cap.state.powerW ??
      cap.state.energyKwh ??
      cap.state.temperature ??
      cap.state.on ??
      null;
    const isMatter = cap.meta.matter !== false;
    if (isMatter && readings.length < MAX_PRIMARY_READINGS) {
      readings.push({
        capabilityId: cap.id,
        kind: cap.kind,
        name: cap.name,
        ...(cap.nameKey ? { nameKey: cap.nameKey } : {}),
        ...(cap.nameNumber ? { nameNumber: cap.nameNumber } : {}),
        ...(cap.phase ? { phase: cap.phase } : {}),
        deviceClass: cap.meta.deviceClass,
        value: val,
        unit: cap.state.unit ?? cap.meta.unit,
        available: cap.available,
        stale: cap.state.stale,
      });
    } else {
      extra += 1;
    }
  }
  return {
    deviceId: projected.device.id,
    name: projected.device.name,
    ...(projected.device.nameKey ? { nameKey: projected.device.nameKey } : {}),
    ...(projected.device.nameNumber ? { nameNumber: projected.device.nameNumber } : {}),
    engine: raw.source.engine,
    available: projected.device.available,
    stale: projected.device.stale,
    status: buildTechnicalStatus(projected.device, projected.allCapabilities, houseTempUnit),
    readings,
    extraReadingCount: extra,
  };
}

function computeInsideTemp(
  snapshot: HouseSnapshot,
  visibleCapsById: ReadonlyMap<string, ProjectedHouseCapability>,
  houseTempUnit: HouseTempUnit,
): HouseSummaryLine['insideTemp'] {
  if (snapshot.insideSensorIds.length === 0) return null;
  let sum = 0;
  let count = 0;
  let stale = false;
  for (const capId of snapshot.insideSensorIds) {
    const cap = visibleCapsById.get(capId);
    if (!cap?.available) continue;
    const val =
      typeof cap.state.value === 'number'
        ? cap.state.value
        : typeof cap.state.temperature === 'number'
          ? cap.state.temperature
          : null;
    if (val === null || !Number.isFinite(val)) continue;
    sum += val;
    count += 1;
    if (cap.state.stale) stale = true;
  }
  if (count === 0) return null;
  return { value: Math.round((sum / count) * 10) / 10, unit: houseTempUnit, stale };
}

function convertOutsideWeather(
  weather: HouseSummaryLine['outsideWeather'],
  houseTempUnit: HouseTempUnit,
): HouseSummaryLine['outsideWeather'] {
  if (!weather) return null;
  if (weather.unit === houseTempUnit) return weather;
  return {
    ...weather,
    temp: convertTemp(weather.temp, weather.unit, houseTempUnit),
    unit: houseTempUnit,
  };
}

function buildDeviceTileStatus(
  cap: ProjectedHouseCapability,
  houseTempUnit: HouseTempUnit,
): HouseStatus | null {
  if (!cap.available) return { kind: 'unavailable' };
  const dk = cap.meta.doorKind;
  if (dk === 'lock') {
    return cap.state.lockState ? { kind: 'lock', state: cap.state.lockState } : null;
  }
  if (dk === 'cover') {
    if (!cap.state.coverState) return null;
    const position =
      cap.state.coverState === 'open' && typeof cap.state.position === 'number' && cap.state.position < 100
        ? cap.state.position
        : undefined;
    return {
      kind: 'cover',
      state: cap.state.coverState,
      ...(position !== undefined ? { position } : {}),
    };
  }
  if (dk === 'pulse') {
    return typeof cap.state.contactOpen === 'boolean'
      ? { kind: 'contact', open: cap.state.contactOpen }
      : null;
  }
  if (dk === 'alarm') {
    return cap.state.alarmState ? { kind: 'alarm', state: cap.state.alarmState } : null;
  }
  if (cap.kind === 'climate') {
    const since = cap.state.lastChanged ?? null;
    if (cap.state.hvacMode === 'off') return { kind: 'off', ...(since ? { since } : {}) };
    if (cap.state.hvacAction || typeof cap.state.targetTemp === 'number') {
      return {
        kind: 'climate',
        ...(cap.state.hvacAction ? { action: cap.state.hvacAction } : {}),
        ...(typeof cap.state.targetTemp === 'number'
          ? { targetTemp: cap.state.targetTemp, unit: houseTempUnit }
          : {}),
        ...(since ? { since } : {}),
      };
    }
    if (typeof cap.state.temperature === 'number') {
      return { kind: 'temperature', value: cap.state.temperature, unit: houseTempUnit };
    }
  }
  if (cap.kind === 'cover' && cap.state.coverState) {
    const position =
      cap.state.coverState === 'open' && typeof cap.state.position === 'number' && cap.state.position < 100
        ? cap.state.position
        : undefined;
    return {
      kind: 'cover',
      state: cap.state.coverState,
      ...(position !== undefined ? { position } : {}),
    };
  }
  if (cap.kind === 'media' && cap.state.mediaState) {
    return {
      kind: 'media',
      state: cap.state.mediaState,
      ...(cap.state.mediaState === 'playing' && cap.state.mediaTitle ? { title: cap.state.mediaTitle } : {}),
    };
  }
  if (cap.kind === 'button' && typeof cap.state.lastPressedAt === 'string') {
    return { kind: 'pressed', at: cap.state.lastPressedAt };
  }
  if (cap.kind === 'sensor' && cap.meta.deviceClass?.toLowerCase() === 'temperature') {
    const t = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
    if (typeof t === 'number' && Number.isFinite(t)) {
      return { kind: 'temperature', value: t, unit: houseTempUnit };
    }
  }
  if (typeof cap.state.powerW === 'number' && Number.isFinite(cap.state.powerW)) {
    return { kind: 'power', powerW: cap.state.powerW };
  }
  if (typeof cap.state.energyKwh === 'number' && Number.isFinite(cap.state.energyKwh)) {
    return { kind: 'energy', energyKwh: cap.state.energyKwh };
  }
  if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value)) {
    const u = cap.state.unit ?? cap.meta.unit;
    if (u === '°C' || u === '°F') {
      return { kind: 'temperature', value: cap.state.value, unit: houseTempUnit };
    }
    return { kind: 'reading', value: cap.state.value, ...(u ? { unit: u } : {}) };
  }
  if (typeof cap.state.value === 'string' && cap.state.value.trim()) {
    return { kind: 'text', text: cap.state.value.trim().slice(0, 200) };
  }
  if (typeof cap.state.temperature === 'number' && Number.isFinite(cap.state.temperature)) {
    return { kind: 'temperature', value: cap.state.temperature, unit: houseTempUnit };
  }
  if (typeof cap.state.on === 'boolean') {
    const since = cap.state.lastChanged ?? null;
    return cap.state.on
      ? { kind: 'on', ...(since ? { since } : {}) }
      : { kind: 'off', ...(since ? { since } : {}) };
  }
  return null;
}

function projectForYouTiles(
  refs: readonly HouseTileRef[],
  viewer: HouseViewer,
  ctx: {
    snapshot: HouseSnapshot;
    sceneIndex: SceneProjectionIndex;
    houseTempUnit: HouseTempUnit;
    roomsById: ReadonlyMap<string, HouseRoomSummary>;
    devicesById: ReadonlyMap<
      string,
      { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[]; roomName: string | null }
    >;
    doorsByCapId: ReadonlyMap<string, HouseDoorSummary>;
    technical: HouseTechnicalDevice[] | null;
    gridPower: HouseSummaryLine['gridPower'];
    alerts: readonly HouseAlert[] | null;
  },
): HouseTile[] {
  const tiles: HouseTile[] = [];
  for (const ref of refs) {
    if (tiles.length >= HOUSE_FOR_YOU_MAX) break;
    if (ref.kind === 'room') {
      const room = ctx.roomsById.get(ref.roomId);
      if (!room) continue;
      const roomAlert = room.alerts?.[0] ?? null;
      tiles.push({
        kind: 'room',
        roomId: room.id,
        name: room.name,
        icon: room.icon,
        lightsOn: room.lightsOn,
        lightsTotal: room.lightsTotal,
        temperature: room.temperature,
        tempUnit: room.tempUnit,
        status: room.status ?? null,
        stale: room.stale,
        ...(roomAlert ? { alert: roomAlert } : {}),
      });
    } else if (ref.kind === 'device') {
      const found = ctx.devicesById.get(ref.deviceId);
      if (!found) continue;
      const primary = found.device.capabilities[0] ?? found.allCapabilities[0];
      if (!primary) continue;
      const doorKind = primary.meta.doorKind ?? null;
      const doorActions = doorKind ? (primary.doorActions ?? []) : undefined;
      const deviceAlert = ctx.alerts?.find((a) => a.deviceId === found.device.id) ?? null;
      tiles.push({
        kind: 'device',
        deviceId: found.device.id,
        roomId: found.device.roomId,
        roomName: found.roomName,
        name: found.device.name,
        ...(found.device.nameKey ? { nameKey: found.device.nameKey } : {}),
        ...(found.device.nameNumber ? { nameNumber: found.device.nameNumber } : {}),
        capabilityId: primary.id,
        capabilityKind: primary.kind,
        ...(doorKind !== null ? { doorKind, doorActions } : {}),
        on: primary.state.on ?? null,
        available: primary.available,
        stale: primary.state.stale,
        canAct: doorKind !== null ? primary.canAct && (doorActions?.length ?? 0) > 0 : primary.canAct,
        status: buildDeviceTileStatus(primary, ctx.houseTempUnit),
        ...(deviceAlert ? { alert: deviceAlert } : {}),
      });
    } else if (ref.kind === 'door') {
      const door = ctx.doorsByCapId.get(ref.capabilityId);
      if (!door || door.deviceId !== ref.deviceId) continue;
      const doorAlert =
        ctx.alerts?.find((a) => a.capabilityId === door.capabilityId || a.deviceId === door.deviceId) ?? null;
      tiles.push({
        kind: 'door',
        deviceId: door.deviceId,
        capabilityId: door.capabilityId,
        name: door.name,
        doorKind: door.doorKind,
        open: door.open,
        locked: door.locked,
        available: door.available,
        stale: door.stale,
        canAct: door.canAct,
        actions: door.actions,
        ...(doorAlert ? { alert: doorAlert } : {}),
      });
    } else if (ref.kind === 'scene') {
      const projected = projectSceneById(ctx.snapshot, ref.sceneId, viewer, ctx.sceneIndex);
      if (!projected) continue;
      tiles.push({
        kind: 'scene',
        sceneId: projected.id,
        name: projected.name,
        ...(projected.roomId !== null ? { roomId: projected.roomId } : {}),
        ...(projected.roomName !== null ? { roomName: projected.roomName } : {}),
        ...(projected.icon !== null ? { icon: projected.icon } : {}),
        ...(projected.builtIn ? { builtIn: projected.builtIn } : {}),
        ...(projected.actionCount > 0 ? { actionCount: projected.actionCount } : {}),
        canAct: projected.canAct,
        ...(projected.stale ? { stale: true } : {}),
      });
    } else if (ref.kind === 'technical') {
      if (!ctx.technical) continue;
      const statuses = ctx.technical
        .filter((t): t is HouseTechnicalDevice & { status: HouseStatus } => Boolean(t.status))
        .slice(0, 6)
        .map((t) => ({
          deviceId: t.deviceId,
          name: t.name,
          ...(t.nameKey ? { nameKey: t.nameKey } : {}),
          ...(t.nameNumber ? { nameNumber: t.nameNumber } : {}),
          status: t.status,
        }));
      tiles.push({
        kind: 'technical',
        deviceCount: ctx.technical.length,
        gridPowerW: ctx.gridPower?.watts ?? null,
        gridDirection: ctx.gridPower?.direction ?? null,
        statuses,
        stale: ctx.technical.some((t) => t.stale) || Boolean(ctx.gridPower?.stale),
      });
    }
  }
  return tiles;
}

/** The name the house gave its Technical group, or null while it keeps the one Whombat gives it at setup. */
export function houseTechnicalGroupName(groups: readonly Pick<HouseGroup, 'kind' | 'name'>[]): string | null {
  const group = groups.find((g) => g.kind === 'technical');
  return group && group.name !== HOUSE_TECHNICAL_GROUP_NAME ? group.name : null;
}

/** A name as a device carries it: a Whombat-given `nameKey` is worded per language. */
export type HouseTechnicalOwnName = Pick<HouseTechnicalDevice, 'name' | 'nameKey' | 'nameNumber'>;

/**
 * The house's own name for its Technical part: its Technical group's name when the house gave it one, else its one
 * Technical device's name, else null (no single one). The device comes from the overview's live `technical` list, so
 * a renamed device renames the tile without a new read.
 */
export function houseTechnicalName(
  groupName: string | null | undefined,
  technical: readonly HouseTechnicalOwnName[],
): HouseTechnicalOwnName | null {
  if (groupName) return { name: groupName };
  const only = technical.length === 1 ? technical[0] : undefined;
  if (!only) return null;
  return {
    name: only.name,
    ...(only.nameKey != null ? { nameKey: only.nameKey } : {}),
    ...(only.nameNumber != null ? { nameNumber: only.nameNumber } : {}),
  };
}

/** Projects the full house overview for `viewer`, or returns null when the viewer has no House access. */
export function projectOverview(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  forYouRefs: readonly HouseTileRef[] = [],
  opts?: { roomScreen?: boolean },
): HouseOverview | null {
  if (!viewerHasHouse(viewer)) return null;

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const allCapsById = indexCapabilities(snapshot.devices);
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const roomDevices = new Map<
    string,
    {
      sortKey: HouseRoomDeviceSortKey;
      device: ProjectedHouseDevice;
      allCapabilities: ProjectedHouseCapability[];
    }[]
  >();
  const devicesById = new Map<
    string,
    { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[]; roomName: string | null }
  >();
  const visibleCapsById = new Map<string, ProjectedHouseCapability>();
  const visibleSourceIds = new Set<string>();
  const doorsList: HouseDoorSummary[] = [];
  const doorsByCapId = new Map<string, HouseDoorSummary>();
  const technicalEntries: { device: HouseTechnicalDevice; sortKey: HouseRoomDeviceSortKey }[] = [];

  const canSeeDoors = viewerCanPass(viewer, 'doors');
  const canSeeTechnical = viewerCanPass(viewer, 'technical');
  const canSeeAlerts = viewerCanPass(viewer, 'alerts');

  for (const raw of snapshot.devices) {
    const projected = projectDevice(raw, viewer, {
      houseLimits: snapshot.climateLimits,
      houseTempUnit,
      allCapsById,
      mode: 'primary',
    });
    if (!projected) continue;

    visibleSourceIds.add(raw.source.sourceId);
    const roomName = raw.roomId ? (roomNames.get(raw.roomId) ?? null) : null;
    devicesById.set(raw.id, {
      device: projected.device,
      allCapabilities: projected.allCapabilities,
      roomName,
    });
    for (const cap of projected.allCapabilities) visibleCapsById.set(cap.id, cap);

    if (raw.placement === 'room' && raw.roomId) {
      const list = roomDevices.get(raw.roomId) ?? [];
      list.push({
        sortKey: { position: raw.position ?? 0, name: raw.name, id: raw.id },
        ...projected,
      });
      roomDevices.set(raw.roomId, list);
    } else if (raw.placement === 'technical' && canSeeTechnical) {
      technicalEntries.push({
        device: buildTechnicalDevice(raw, projected, houseTempUnit),
        sortKey: { position: raw.position ?? 0, name: raw.name, id: raw.id },
      });
    }

    if (canSeeDoors && raw.placement !== 'unplaced') {
      for (const cap of projected.allCapabilities) {
        const door = buildDoorSummary(projected.device, cap, roomName);
        if (door) {
          doorsList.push(door);
          doorsByCapId.set(cap.id, door);
        }
      }
    }
  }

  // Technical lists its devices as a room does, so House and House settings show them in the same order.
  const technicalList = technicalEntries
    .sort((a, b) => compareHouseRoomDevices(a.sortKey, b.sortKey))
    .map((e) => e.device);

  const projectedAlerts =
    snapshot.alerts !== undefined
      ? projectHouseAlerts(snapshot.alerts, viewer, {
          visibleCapIds: new Set(visibleCapsById.keys()),
          visibleDeviceIds: new Set(devicesById.keys()),
          visibleSourceIds,
          includeAllSourcesForOwner: true,
        })
      : null;

  const alertsByRoom = new Map<string, HouseAlert[]>();
  if (projectedAlerts) {
    for (const alert of projectedAlerts) {
      if (!alert.roomId) continue;
      const list = alertsByRoom.get(alert.roomId) ?? [];
      list.push(alert);
      alertsByRoom.set(alert.roomId, list);
    }
  }

  const roomsById = new Map<string, HouseRoomSummary>();
  let totalLightsOn = 0;
  let totalLights = 0;

  for (const room of snapshot.rooms) {
    const entries = (roomDevices.get(room.id) ?? []).sort((a, b) =>
      compareHouseRoomDevices(a.sortKey, b.sortKey),
    );
    const summary = summarizeRoom(room, entries, houseTempUnit, alertsByRoom.get(room.id) ?? null);
    roomsById.set(room.id, summary);
    totalLightsOn += summary.lightsOn;
    totalLights += summary.lightsTotal;
  }

  const roomGroups = snapshot.groups
    .filter((g) => g.kind === 'rooms')
    .sort((a, b) => a.position - b.position);

  const groups: HouseOverviewGroup[] = roomGroups.map((g) => ({
    id: g.id,
    name: g.name,
    position: g.position,
    rooms: snapshot.rooms
      .filter((r) => r.groupId === g.id)
      .sort((a, b) => a.position - b.position)
      .map((r) => roomsById.get(r.id) as HouseRoomSummary),
  }));

  const technicalGroupName = canSeeTechnical ? houseTechnicalGroupName(snapshot.groups) : null;
  const gridPower = canSeeTechnical ? snapshot.gridPower : null;
  const summary: HouseSummaryLine = {
    lightsOn: totalLightsOn,
    lightsTotal: totalLights,
    insideTemp: computeInsideTemp(snapshot, visibleCapsById, houseTempUnit),
    outsideWeather: convertOutsideWeather(snapshot.outsideWeather, houseTempUnit),
    gridPower,
    needsLookCount:
      snapshot.alerts !== undefined
        ? projectedAlerts !== null
          ? projectedAlerts.length
          : null
        : canSeeAlerts
          ? snapshot.needsLookCount
          : null,
  };

  const sceneIndex = indexSnapshotForScenes(snapshot);
  const forYou = projectForYouTiles(forYouRefs, viewer, {
    snapshot,
    sceneIndex,
    houseTempUnit,
    roomsById,
    devicesById,
    doorsByCapId,
    technical: canSeeTechnical ? technicalList : null,
    gridPower,
    alerts: projectedAlerts,
  });

  const people =
    snapshot.people !== undefined
      ? projectPeoplePresence(snapshot.people, viewer, {
          now: snapshot.now,
          roomScreen: opts?.roomScreen,
        })
      : null;

  return {
    houseId: snapshot.houseId,
    name: snapshot.name,
    revision: snapshot.revision,
    liveVersion: snapshot.liveVersion ?? 1,
    serverStartId: snapshot.serverStartId ?? 'local',
    temperatureUnit: houseTempUnit,
    summary,
    forYou,
    groups,
    doors: canSeeDoors ? doorsList : null,
    technical: canSeeTechnical ? technicalList : null,
    ...(people !== null ? { people } : {}),
    ...(snapshot.alerts !== undefined ? { alerts: projectedAlerts } : {}),
    technicalGroupName,
    sourcesNotAnswering: projectSourcesNotAnswering(snapshot.sourcesNotAnswering, visibleSourceIds, viewer, {
      includeAllForOwner: true,
    }),
  };
}

export interface ProjectedWatchedRoom {
  room: HouseRoomSummary;
  devices: ProjectedHouseDevice[];
  sortKeys: HouseRoomDeviceSortKey[];
  alerts?: HouseAlert[] | null;
  sourcesNotAnswering: HouseSourceNotAnswering[];
}

/**
 * Projects EVERY device of one room visible to `viewer`, stably ordered (position, name, id) with no paging.
 * Used both to seed/diff live watched-room frames across all pages and as the source for paged `projectRoom`.
 */
export function projectWatchedRoom(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
): ProjectedWatchedRoom | null {
  if (!viewerHasHouse(viewer)) return null;
  const room = snapshot.rooms.find((r) => r.id === roomId);
  if (!room) return null;

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const allCapsById = indexCapabilities(snapshot.devices);
  const projectedEntries: {
    sortKey: HouseRoomDeviceSortKey;
    device: ProjectedHouseDevice;
    allCapabilities: ProjectedHouseCapability[];
  }[] = [];
  const visibleSourceIds = new Set<string>();

  for (const raw of snapshot.devices) {
    if (raw.placement !== 'room' || raw.roomId !== roomId) continue;
    const projected = projectDevice(raw, viewer, {
      houseLimits: snapshot.climateLimits,
      houseTempUnit,
      allCapsById,
      mode: 'primary',
    });
    if (projected) {
      projectedEntries.push({
        sortKey: { position: raw.position ?? 0, name: raw.name, id: raw.id },
        ...projected,
      });
      visibleSourceIds.add(raw.source.sourceId);
    }
  }

  projectedEntries.sort((a, b) => compareHouseRoomDevices(a.sortKey, b.sortKey));

  const visibleCapIds = new Set<string>();
  const visibleDeviceIds = new Set<string>();
  for (const entry of projectedEntries) {
    visibleDeviceIds.add(entry.device.id);
    for (const cap of entry.allCapabilities) visibleCapIds.add(cap.id);
  }
  const roomAlerts =
    snapshot.alerts !== undefined
      ? projectHouseAlerts(
          snapshot.alerts.filter((a) => a.roomId === roomId),
          viewer,
          { visibleCapIds, visibleDeviceIds, visibleSourceIds },
        )
      : undefined;

  const roomSummary = summarizeRoom(room, projectedEntries, houseTempUnit, roomAlerts ?? null);
  const sourcesNotAnswering = projectSourcesNotAnswering(
    snapshot.sourcesNotAnswering,
    visibleSourceIds,
    viewer,
  );

  return {
    room: roomSummary,
    devices: projectedEntries.map((e) => e.device),
    sortKeys: projectedEntries.map((e) => e.sortKey),
    ...(roomAlerts !== undefined ? { alerts: roomAlerts } : {}),
    sourcesNotAnswering,
  };
}

/**
 * Projects a single room sheet for `viewer`, stably ordered and keyset-paged under a 48 KiB cap so any room
 * stays under the 64 KiB session message limit and page edges never skip or repeat devices as live state grows.
 */
export function projectRoom(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
  page: { cursor?: string; limit?: number; maxBytes?: number; includeScenes?: boolean } = {},
): HouseRoomDetail | null {
  const full = projectWatchedRoom(snapshot, roomId, viewer);
  if (!full) return null;

  const totalDevices = full.devices.length;
  const cursorKey = page.cursor ? decodeHouseRoomCursor(page.cursor) : null;
  let start = 0;
  if (cursorKey) {
    while (start < totalDevices) {
      const key = full.sortKeys[start];
      if (!key || compareHouseRoomDevices(key, cursorKey) > 0) break;
      start += 1;
    }
  }

  const limit = Math.max(1, page.limit ?? HOUSE_ROOM_PAGE_DEFAULT);
  const maxBytes = Math.max(4096, page.maxBytes ?? HOUSE_ROOM_MAX_BYTES);

  const liveVersion = snapshot.liveVersion ?? 1;
  const serverStartId = snapshot.serverStartId ?? 'local';
  const includeFirstPageScenes = Boolean(page.includeScenes && !page.cursor);

  // Reserve room for the worst-case encoded keyset cursor (~256 bytes) when budgeting scenes and devices.
  const baseOverheadBytes =
    utf8Bytes({
      houseId: snapshot.houseId,
      liveVersion,
      serverStartId,
      room: full.room,
      devices: [],
      totalDevices,
      nextCursor: null,
      ...(includeFirstPageScenes ? { scenes: [] } : {}),
      ...(full.alerts !== undefined ? { alerts: full.alerts } : {}),
      sourcesNotAnswering: full.sourcesNotAnswering,
    }) + 256;

  const end = Math.min(totalDevices, start + limit);
  const firstDev = start < end ? full.devices[start] : undefined;
  const firstDevBytes = firstDev ? utf8Bytes(firstDev) + 1 : 0;

  let pageScenes: HouseRoomSceneSummary[] | undefined;
  let runningBytes = baseOverheadBytes;
  if (includeFirstPageScenes) {
    const allScenes = projectRoomSceneSummaries(snapshot, roomId, viewer);
    pageScenes = [];
    for (const summary of allScenes) {
      const sceneBytes = utf8Bytes(summary) + 1;
      // Keep enough budget for at least the first device on the page when the room has devices.
      if (runningBytes + sceneBytes + firstDevBytes > maxBytes) break;
      pageScenes.push(summary);
      runningBytes += sceneBytes;
    }
  }

  const pageDevices: ProjectedHouseDevice[] = [];
  let lastKey: HouseRoomDeviceSortKey | null = null;
  for (let i = start; i < end; i++) {
    const dev = full.devices[i];
    const key = full.sortKeys[i];
    if (!dev || !key) break;
    const devBytes = utf8Bytes(dev) + 1;
    if (pageDevices.length > 0 && runningBytes + devBytes > maxBytes) {
      break;
    }
    pageDevices.push(dev);
    lastKey = key;
    runningBytes += devBytes;
  }

  const hasMore = start + pageDevices.length < totalDevices;
  const nextCursor = hasMore && lastKey ? encodeHouseRoomCursor(lastKey) : null;

  return {
    houseId: snapshot.houseId,
    liveVersion,
    serverStartId,
    room: full.room,
    devices: pageDevices,
    totalDevices,
    nextCursor,
    ...(pageScenes !== undefined ? { scenes: pageScenes } : {}),
    ...(full.alerts !== undefined ? { alerts: full.alerts } : {}),
    sourcesNotAnswering: full.sourcesNotAnswering,
  };
}

/** Projects a single device with its readings ("More detail"), paged so huge devices stay under the session limit. */
export function projectDeviceDetail(
  snapshot: HouseSnapshot,
  deviceId: string,
  viewer: HouseViewer,
  page: { offset?: number; limit?: number } = {},
): HouseDeviceDetail | null {
  if (!viewerHasHouse(viewer)) return null;
  const raw = snapshot.devices.find((d) => d.id === deviceId);
  if (!raw) return null;

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const allCapsById = indexCapabilities(snapshot.devices);
  const projected = projectDevice(raw, viewer, {
    houseLimits: snapshot.climateLimits,
    houseTempUnit,
    allCapsById,
    mode: 'primary',
  });
  if (!projected) return null;

  const totalReadings = projected.allCapabilities.length;
  const offset = Math.max(0, page.offset ?? 0);
  const limit = Math.max(1, page.limit ?? 60);
  const slice = projected.allCapabilities.slice(offset, offset + limit);
  const nextCursor = offset + slice.length < totalReadings ? String(offset + slice.length) : null;
  const visibleSourceIds = new Set([raw.source.sourceId]);
  const visibleCapIds = new Set(projected.allCapabilities.map((c) => c.id));
  const deviceAlerts =
    snapshot.alerts !== undefined
      ? projectHouseAlerts(
          snapshot.alerts.filter((a) => a.deviceId === deviceId),
          viewer,
          { visibleCapIds, visibleDeviceIds: new Set([deviceId]), visibleSourceIds },
        )
      : undefined;

  return {
    houseId: snapshot.houseId,
    liveVersion: snapshot.liveVersion ?? 1,
    serverStartId: snapshot.serverStartId ?? 'local',
    device: projected.device,
    allReadings: slice,
    totalReadings,
    nextCursor,
    ...(deviceAlerts !== undefined ? { alerts: deviceAlerts } : {}),
    sourcesNotAnswering: projectSourcesNotAnswering(snapshot.sourcesNotAnswering, visibleSourceIds, viewer),
  };
}
