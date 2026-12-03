/**
 * Pure viewer projection for Whombat House.
 *
 * Every read, tile, room summary, count, source outage, and live frame passes through projection first
 * so a viewer only sees capabilities they have permission for, and every count, summary, status line, or
 * outage notice is derived strictly from the projected view.
 */
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  HOUSE_FOR_YOU_MAX,
  type HouseActionCommand,
  type HouseCapability,
  type HouseCapabilityGate,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseDeviceDetail,
  type HouseDoorSummary,
  type HouseMemberPermissions,
  type HouseOverview,
  type HouseOverviewGroup,
  type HouseReadingSummary,
  type HouseRoomDetail,
  type HouseRoomSummary,
  type HouseSnapshot,
  type HouseSourceNotAnswering,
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
  convertTemp,
  convertTempStep,
  effectiveClimateLimits,
  formatTempUnit,
  parseTempUnit,
  withinClimateLimits,
} from './classify.js';
import { doorActionsForCapability } from './doors.js';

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

/** Enforces the rule that every other member permission requires `see`. */
export function normalizeHousePermissions(permissions: HouseMemberPermissions): HouseMemberPermissions {
  if (!permissions.see) return { ...EMPTY_HOUSE_PERMISSIONS };
  return { ...permissions };
}

/** Effective permissions of a viewer (owner holds every permission; members require `see`). */
export function viewerPermissions(viewer: HouseViewer): HouseMemberPermissions {
  if (viewer.role === 'owner') return { ...FULL_HOUSE_PERMISSIONS };
  return normalizeHousePermissions(viewer.permissions);
}

/** True when this viewer has access to House at all (owner, or member with `see`). */
export function viewerHasHouse(viewer: HouseViewer): boolean {
  return viewer.role === 'owner' || viewer.permissions.see;
}

/** True when `viewer` satisfies a capability permission gate. */
export function viewerCanPass(viewer: HouseViewer, gate: HouseCapabilityGate): boolean {
  if (gate === 'none') return false;
  if (gate === 'owner') return viewer.role === 'owner';
  if (viewer.role === 'owner') return true;
  if (!viewer.permissions.see) return false;
  return viewer.permissions[gate];
}

export function viewerCanSeeCapability(
  viewer: HouseViewer,
  cap: Pick<HouseCapability, 'seenWith' | 'alsoSeenWith'>,
): boolean {
  if (!viewerCanPass(viewer, cap.seenWith)) return false;
  if (cap.alsoSeenWith) {
    for (const extra of cap.alsoSeenWith) {
      if (!viewerCanPass(viewer, extra)) return false;
    }
  }
  return true;
}

export function viewerCanActCapability(
  viewer: HouseViewer,
  cap: Pick<HouseCapability, 'readOnly' | 'actedWith' | 'modeActedWith' | 'meta'>,
  action?: HouseActionCommand,
  limits?: HouseClimateLimits | null,
  units?: { houseUnit: HouseTempUnit; capabilityUnit: HouseTempUnit },
): boolean {
  if (cap.readOnly) return false;
  if (action?.kind === 'set_climate_mode') {
    const modeGate = cap.modeActedWith ?? 'owner';
    return viewerCanPass(viewer, modeGate);
  }
  if (!viewerCanPass(viewer, cap.actedWith)) return false;
  if (action?.kind === 'set_temperature') {
    // Members are bounded by the owner's climate limits; device min/max always hold in the house's unit.
    const checkLimits =
      viewer.role === 'owner'
        ? effectiveClimateLimits(null, null, cap.meta.min ?? null, cap.meta.max ?? null, units)
        : (limits ?? null);
    if (!withinClimateLimits(action.temperature, checkLimits)) return false;
  }
  if (action?.kind === 'door') {
    const actions = doorActionsForCapability(cap);
    return actions.some((a) => a.kind === action.command);
  }
  return true;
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

  const limits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(opts.deviceLimits, opts.houseLimits, cap.meta.min, cap.meta.max, {
          houseUnit,
          capabilityUnit: capUnit,
        })
      : undefined;

  const canAct = !cap.state.stale && cap.available && viewerCanActCapability(viewer, cap);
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
  if (device.ownerSetClass && device.deviceClass === 'door' && !viewerCanPass(viewer, 'doors')) return null;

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

  return {
    device: {
      id: device.id,
      placement: device.placement,
      roomId: device.roomId,
      name: device.name,
      deviceClass: device.deviceClass,
      available: device.available,
      stale: device.stale,
      capabilities: shown,
      extraReadingCount: extraReadings,
    },
    allCapabilities,
  };
}

/** Projects source outages: viewers only hear of sources with at least one visible device, and only the owner gets connectionId. */
export function projectSourcesNotAnswering(
  sources: readonly HouseSourceNotAnswering[],
  visibleSourceIds: ReadonlySet<string>,
  viewer: HouseViewer,
): HouseSourceNotAnswering[] {
  const out: HouseSourceNotAnswering[] = [];
  for (const src of sources) {
    if (!visibleSourceIds.has(src.sourceId)) continue;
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

function formatNum(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatPower(watts: number): string {
  const abs = Math.abs(watts);
  if (abs >= 1000) {
    return `${(Math.round((abs / 1000) * 10) / 10).toFixed(1)} kW`;
  }
  return `${Math.round(abs)} W`;
}

function formatClockTime(iso: string, timeZone?: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: timeZone || 'UTC',
    }).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }).format(new Date(ms));
  }
}

function capitalize(s: string): string {
  const trimmed = s.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : '';
}

function lowercaseFirst(s: string): string {
  const trimmed = s.trim();
  return trimmed ? trimmed.charAt(0).toLowerCase() + trimmed.slice(1) : '';
}

/** Builds a short room status line from its main non-light state when the room has no lights. */
function buildRoomStatus(
  projectedDevices: readonly { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[],
  timeZone?: string,
): { statusText: string | null; statusSince: string | null } {
  const caps = projectedDevices.flatMap((d) =>
    d.device.capabilities.length > 0 ? d.device.capabilities : d.allCapabilities.slice(0, 4),
  );
  if (caps.length === 0) return { statusText: null, statusSince: null };

  // 1. Charger / power + string status sensor on the same device (e.g. "Charging · 7.4 kW").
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
      const label = capitalize(String(labelCap.state.value));
      return {
        statusText: `${label} · ${formatPower(powerCap.state.powerW)}`.slice(0, 120),
        statusSince: labelCap.state.lastChanged ?? powerCap.state.lastChanged ?? null,
      };
    }
  }

  // 2. Valve / switch / fan (e.g. "Off since 06:35", "On", "On · 7.4 kW").
  const activeSwitch = caps.find(
    (c) =>
      c.available &&
      (c.kind === 'valve' || c.kind === 'switch' || c.kind === 'fan') &&
      typeof c.state.on === 'boolean',
  );
  if (activeSwitch) {
    if (activeSwitch.state.on) {
      const powerCap = caps.find(
        (c) => c.available && typeof c.state.powerW === 'number' && Math.abs(c.state.powerW) > 0,
      );
      const powerPart =
        powerCap && typeof powerCap.state.powerW === 'number'
          ? ` · ${formatPower(powerCap.state.powerW)}`
          : '';
      return {
        statusText: `On${powerPart}`.slice(0, 120),
        statusSince: activeSwitch.state.lastChanged ?? null,
      };
    }
    const hhmm = activeSwitch.state.lastChanged
      ? formatClockTime(activeSwitch.state.lastChanged, timeZone)
      : null;
    return {
      statusText: (hhmm ? `Off since ${hhmm}` : 'Off').slice(0, 120),
      statusSince: activeSwitch.state.lastChanged ?? null,
    };
  }

  // 3. Power / energy reading alone (e.g. "7.4 kW").
  const powerCap = caps.find(
    (c) => c.available && typeof c.state.powerW === 'number' && Math.abs(c.state.powerW) > 0,
  );
  if (powerCap && typeof powerCap.state.powerW === 'number') {
    return {
      statusText: formatPower(powerCap.state.powerW).slice(0, 120),
      statusSince: powerCap.state.lastChanged ?? null,
    };
  }

  // 4. Climate (e.g. "Heating · 21°", "Off since 06:35").
  const climateCap = caps.find((c) => c.available && c.kind === 'climate');
  if (climateCap) {
    if (climateCap.state.hvacMode === 'off') {
      const hhmm = climateCap.state.lastChanged
        ? formatClockTime(climateCap.state.lastChanged, timeZone)
        : null;
      return {
        statusText: (hhmm ? `Off since ${hhmm}` : 'Off').slice(0, 120),
        statusSince: climateCap.state.lastChanged ?? null,
      };
    }
    const actionWord = climateCap.state.hvacAction ? capitalize(climateCap.state.hvacAction) : null;
    const targetWord =
      typeof climateCap.state.targetTemp === 'number' ? `${formatNum(climateCap.state.targetTemp)}°` : null;
    const text = [actionWord, targetWord].filter(Boolean).join(' · ') || 'On';
    return { statusText: text.slice(0, 120), statusSince: climateCap.state.lastChanged ?? null };
  }

  // 5. Cover (e.g. "Open", "Closed", "Open · 50%").
  const coverCap = caps.find((c) => c.available && c.kind === 'cover' && c.state.coverState);
  if (coverCap?.state.coverState) {
    const base = capitalize(coverCap.state.coverState);
    const pos =
      coverCap.state.coverState === 'open' &&
      typeof coverCap.state.position === 'number' &&
      coverCap.state.position < 100
        ? ` · ${coverCap.state.position}%`
        : '';
    return { statusText: `${base}${pos}`.slice(0, 120), statusSince: coverCap.state.lastChanged ?? null };
  }

  // 6. Media player.
  const mediaCap = caps.find((c) => c.available && c.kind === 'media' && c.state.mediaState);
  if (mediaCap?.state.mediaState) {
    const base = capitalize(mediaCap.state.mediaState);
    const text =
      mediaCap.state.mediaState === 'playing' && mediaCap.state.mediaTitle
        ? `${base} · ${mediaCap.state.mediaTitle}`
        : base;
    return { statusText: text.slice(0, 120), statusSince: mediaCap.state.lastChanged ?? null };
  }

  // 7. String status sensor or non-temperature numeric reading.
  const textSensor = caps.find(
    (c) =>
      c.available &&
      c.kind === 'sensor' &&
      typeof c.state.value === 'string' &&
      c.state.value.trim().length > 0,
  );
  if (textSensor) {
    return {
      statusText: capitalize(String(textSensor.state.value)).slice(0, 120),
      statusSince: textSensor.state.lastChanged ?? null,
    };
  }

  return { statusText: null, statusSince: null };
}

/** Builds a short status line for one Technical device (e.g. "Heat pump on", "Floor heating 34°"). */
function buildTechnicalStatus(
  device: ProjectedHouseDevice,
  allCaps: readonly ProjectedHouseCapability[],
): string | null {
  if (allCaps.length === 0) return null;
  if (!device.available) return `${device.name} unavailable`.slice(0, 120);

  const primary = allCaps.filter((c) => c.meta.matter !== false);
  const candidates = primary.length > 0 ? primary : allCaps;

  const partFor = (cap: ProjectedHouseCapability): string | null => {
    if (!cap.available) return null;
    if (cap.kind === 'climate') {
      if (cap.state.hvacMode === 'off') return 'off';
      if (cap.state.hvacAction) return lowercaseFirst(cap.state.hvacAction);
      if (typeof cap.state.temperature === 'number') return `${formatNum(cap.state.temperature)}°`;
      return cap.state.on === false ? 'off' : 'on';
    }
    if (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'valve' || cap.kind === 'light') {
      if (typeof cap.state.on === 'boolean') return cap.state.on ? 'on' : 'off';
    }
    if (cap.kind === 'binary') {
      const dc = cap.meta.deviceClass?.toLowerCase();
      if (typeof cap.state.on === 'boolean') {
        if (dc === 'problem' || dc === 'safety') return cap.state.on ? 'alert' : 'normal';
        return cap.state.on ? 'on' : 'off';
      }
    }
    if (cap.kind === 'sensor' && cap.meta.deviceClass?.toLowerCase() === 'temperature') {
      const t = typeof cap.state.value === 'number' ? cap.state.value : cap.state.temperature;
      if (typeof t === 'number' && Number.isFinite(t)) return `${formatNum(t)}°`;
    }
    if (cap.kind === 'energy' && typeof cap.state.powerW === 'number') {
      return formatPower(cap.state.powerW);
    }
    if (cap.kind === 'energy' && typeof cap.state.energyKwh === 'number') {
      return `${formatNum(cap.state.energyKwh)} kWh`;
    }
    if (cap.kind === 'sensor') {
      if (typeof cap.state.value === 'number' && Number.isFinite(cap.state.value)) {
        const u = cap.state.unit ?? cap.meta.unit;
        if (u === '%') return `${Math.round(cap.state.value)}%`;
        if (u === '°C' || u === '°F') return `${formatNum(cap.state.value)}°`;
        return u ? `${formatNum(cap.state.value)} ${u}` : formatNum(cap.state.value);
      }
      if (typeof cap.state.value === 'string' && cap.state.value.trim()) {
        return lowercaseFirst(cap.state.value);
      }
    }
    return null;
  };

  for (const cap of candidates) {
    const part = partFor(cap);
    if (part) return `${device.name} ${part}`.slice(0, 120);
  }
  return null;
}

function summarizeRoom(
  room: HouseSnapshot['rooms'][number],
  projectedDevices: readonly { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[],
  houseTempUnit: HouseTempUnit,
  timeZone?: string,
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
      if (cap.kind === 'light') {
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

  const { statusText, statusSince } =
    lightsTotal === 0 ? buildRoomStatus(projectedDevices, timeZone) : { statusText: null, statusSince: null };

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
    statusText,
    ...(statusSince ? { statusSince } : {}),
    deviceCount: projectedDevices.length,
    stale,
  };
}

function buildDoorSummary(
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
    engine: raw.source.engine,
    available: projected.device.available,
    stale: projected.device.stale,
    statusText: buildTechnicalStatus(projected.device, projected.allCapabilities),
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

function doorValueText(cap: ProjectedHouseCapability): string | null {
  const dk = cap.meta.doorKind;
  if (!dk) return null;
  if (dk === 'lock') {
    if (cap.state.lockState === 'locked') return 'Locked';
    if (cap.state.lockState === 'unlocked') return 'Unlocked';
    return cap.state.lockState ? capitalize(cap.state.lockState) : null;
  }
  if (dk === 'cover') {
    return cap.state.coverState ? capitalize(cap.state.coverState) : null;
  }
  if (dk === 'pulse') {
    if (typeof cap.state.contactOpen === 'boolean') return cap.state.contactOpen ? 'Open' : 'Closed';
    return null;
  }
  if (dk === 'alarm') {
    return cap.state.alarmState ? capitalize(cap.state.alarmState.replace(/_/g, ' ')) : null;
  }
  return null;
}

function projectForYouTiles(
  refs: readonly HouseTileRef[],
  viewer: HouseViewer,
  ctx: {
    roomsById: ReadonlyMap<string, HouseRoomSummary>;
    devicesById: ReadonlyMap<
      string,
      { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[]; roomName: string | null }
    >;
    doorsByCapId: ReadonlyMap<string, HouseDoorSummary>;
    scenesById: ReadonlyMap<string, HouseSnapshot['scenes'][number]>;
    technical: HouseTechnicalDevice[] | null;
    gridPower: HouseSummaryLine['gridPower'];
  },
): HouseTile[] {
  const tiles: HouseTile[] = [];
  for (const ref of refs) {
    if (tiles.length >= HOUSE_FOR_YOU_MAX) break;
    if (ref.kind === 'room') {
      const room = ctx.roomsById.get(ref.roomId);
      if (!room) continue;
      tiles.push({
        kind: 'room',
        roomId: room.id,
        name: room.name,
        icon: room.icon,
        lightsOn: room.lightsOn,
        lightsTotal: room.lightsTotal,
        temperature: room.temperature,
        tempUnit: room.tempUnit,
        statusText: room.statusText ?? null,
        stale: room.stale,
      });
    } else if (ref.kind === 'device') {
      const found = ctx.devicesById.get(ref.deviceId);
      if (!found) continue;
      const primary = found.device.capabilities[0] ?? found.allCapabilities[0];
      if (!primary) continue;
      const doorKind = primary.meta.doorKind ?? null;
      const doorActions = doorKind ? (primary.doorActions ?? []) : undefined;
      const valueText =
        doorKind !== null
          ? doorValueText(primary)
          : primary.state.value !== undefined && primary.state.value !== null
            ? `${primary.state.value}${(primary.state.unit ?? primary.meta.unit) ? ` ${primary.state.unit ?? primary.meta.unit}` : ''}`
            : primary.state.temperature !== undefined && primary.state.temperature !== null
              ? `${primary.state.temperature}°`
              : null;
      tiles.push({
        kind: 'device',
        deviceId: found.device.id,
        roomId: found.device.roomId,
        roomName: found.roomName,
        name: found.device.name,
        capabilityId: primary.id,
        capabilityKind: primary.kind,
        ...(doorKind !== null ? { doorKind, doorActions } : {}),
        on: primary.state.on ?? null,
        available: primary.available,
        stale: primary.state.stale,
        canAct: doorKind !== null ? primary.canAct && (doorActions?.length ?? 0) > 0 : primary.canAct,
        valueText: valueText ? valueText.slice(0, 64) : null,
      });
    } else if (ref.kind === 'door') {
      const door = ctx.doorsByCapId.get(ref.capabilityId);
      if (!door || door.deviceId !== ref.deviceId) continue;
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
      });
    } else if (ref.kind === 'scene') {
      const scene = ctx.scenesById.get(ref.sceneId);
      if (!scene || !viewerCanPass(viewer, scene.seenWith)) continue;
      tiles.push({
        kind: 'scene',
        sceneId: scene.id,
        name: scene.name,
        canAct: viewerCanPass(viewer, scene.actedWith),
      });
    } else if (ref.kind === 'technical') {
      if (!ctx.technical) continue;
      const statuses = ctx.technical
        .filter((t): t is HouseTechnicalDevice & { statusText: string } => Boolean(t.statusText))
        .slice(0, 6)
        .map((t) => ({ deviceId: t.deviceId, name: t.name, statusText: t.statusText }));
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

/** Projects the full house overview for `viewer`, or returns null when the viewer has no House access. */
export function projectOverview(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  forYouRefs: readonly HouseTileRef[] = [],
): HouseOverview | null {
  if (!viewerHasHouse(viewer)) return null;

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const allCapsById = indexCapabilities(snapshot.devices);
  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name]));
  const roomDevices = new Map<
    string,
    { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[]
  >();
  const devicesById = new Map<
    string,
    { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[]; roomName: string | null }
  >();
  const visibleCapsById = new Map<string, ProjectedHouseCapability>();
  const visibleSourceIds = new Set<string>();
  const doorsList: HouseDoorSummary[] = [];
  const doorsByCapId = new Map<string, HouseDoorSummary>();
  const technicalList: HouseTechnicalDevice[] = [];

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
      list.push(projected);
      roomDevices.set(raw.roomId, list);
    } else if (raw.placement === 'technical' && canSeeTechnical) {
      technicalList.push(buildTechnicalDevice(raw, projected));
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

  const roomsById = new Map<string, HouseRoomSummary>();
  let totalLightsOn = 0;
  let totalLights = 0;

  for (const room of snapshot.rooms) {
    const summary = summarizeRoom(room, roomDevices.get(room.id) ?? [], houseTempUnit, snapshot.timeZone);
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

  const gridPower = canSeeTechnical ? snapshot.gridPower : null;
  const summary: HouseSummaryLine = {
    lightsOn: totalLightsOn,
    lightsTotal: totalLights,
    insideTemp: computeInsideTemp(snapshot, visibleCapsById, houseTempUnit),
    outsideWeather: convertOutsideWeather(snapshot.outsideWeather, houseTempUnit),
    gridPower,
    needsLookCount: canSeeAlerts ? snapshot.needsLookCount : null,
  };

  const scenesById = new Map(snapshot.scenes.map((s) => [s.id, s]));
  const forYou = projectForYouTiles(forYouRefs, viewer, {
    roomsById,
    devicesById,
    doorsByCapId,
    scenesById,
    technical: canSeeTechnical ? technicalList : null,
    gridPower,
  });

  return {
    houseId: snapshot.houseId,
    name: snapshot.name,
    revision: snapshot.revision,
    temperatureUnit: houseTempUnit,
    summary,
    forYou,
    groups,
    doors: canSeeDoors ? doorsList : null,
    technical: canSeeTechnical ? technicalList : null,
    sourcesNotAnswering: projectSourcesNotAnswering(snapshot.sourcesNotAnswering, visibleSourceIds, viewer),
  };
}

/**
 * Projects a single room sheet for `viewer`, paging and byte-capping `devices` so any room stays under
 * the 64 KiB session message limit. Returns null when the room is not visible.
 */
export function projectRoom(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
  page: { offset?: number; limit?: number; maxBytes?: number } = {},
): HouseRoomDetail | null {
  if (!viewerHasHouse(viewer)) return null;
  const room = snapshot.rooms.find((r) => r.id === roomId);
  if (!room) return null;

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const allCapsById = indexCapabilities(snapshot.devices);
  const projectedEntries: { device: ProjectedHouseDevice; allCapabilities: ProjectedHouseCapability[] }[] =
    [];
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
      projectedEntries.push(projected);
      visibleSourceIds.add(raw.source.sourceId);
    }
  }

  const roomSummary = summarizeRoom(room, projectedEntries, houseTempUnit, snapshot.timeZone);
  const sourcesNotAnswering = projectSourcesNotAnswering(
    snapshot.sourcesNotAnswering,
    visibleSourceIds,
    viewer,
  );

  const totalDevices = projectedEntries.length;
  const offset = Math.max(0, page.offset ?? 0);
  const limit = Math.max(1, page.limit ?? HOUSE_ROOM_PAGE_DEFAULT);
  const maxBytes = Math.max(4096, page.maxBytes ?? HOUSE_ROOM_MAX_BYTES);

  const overheadBytes = utf8Bytes({
    room: roomSummary,
    devices: [],
    totalDevices,
    nextCursor: '999999',
    sourcesNotAnswering,
  });

  const pageDevices: ProjectedHouseDevice[] = [];
  let runningBytes = overheadBytes;
  const end = Math.min(totalDevices, offset + limit);
  for (let i = offset; i < end; i++) {
    const dev = projectedEntries[i]?.device;
    if (!dev) break;
    const devBytes = utf8Bytes(dev) + 1;
    if (pageDevices.length > 0 && runningBytes + devBytes > maxBytes) {
      break;
    }
    pageDevices.push(dev);
    runningBytes += devBytes;
  }

  const nextCursor = offset + pageDevices.length < totalDevices ? String(offset + pageDevices.length) : null;

  return {
    room: roomSummary,
    devices: pageDevices,
    totalDevices,
    nextCursor,
    sourcesNotAnswering,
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

  return {
    device: projected.device,
    allReadings: slice,
    totalReadings,
    nextCursor,
    sourcesNotAnswering: projectSourcesNotAnswering(snapshot.sourcesNotAnswering, visibleSourceIds, viewer),
  };
}
