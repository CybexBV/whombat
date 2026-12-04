// Grouping ETS group addresses into logical KNX devices and mapping datapoint types to Whombat's house model.
import {
  type HouseCapabilityMeta,
  HouseNameKey,
  KNX_DEVICE_GROUP_ADDRESSES_MAX,
  matchesDoorWords,
} from '@whombat/core';
import { z } from 'zod';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { dptMainType, isSupportedDpt, normalizeDpt } from './dpt.js';
import type { EtsFunction, EtsGroupAddress, EtsProject } from './ets.js';
import { knxGroupAddressesOf, knxHaUniqueIds } from './ha-ids.js';

export {
  type AppliedTelegram,
  applyTelegramToCapability,
  type KnxActionPlan,
  type KnxClimateShiftState,
  type KnxPlannedWrite,
  planKnxAction,
  statusAddressForWrite,
} from './state.js';

// ---------------------------------------------------------------------------------------------------------------
// Sealed configuration schemas for mapped KNX devices and capabilities
// ---------------------------------------------------------------------------------------------------------------

export const KnxAddressRefSchema = z.object({
  ga: z.string().min(3).max(16),
  dpt: z.string().min(1).max(16),
});
export type KnxAddressRef = z.infer<typeof KnxAddressRefSchema>;

export const KnxCapabilityAddressesSchema = z.object({
  switchGa: KnxAddressRefSchema.optional(),
  switchStatusGa: KnxAddressRefSchema.optional(),
  brightnessGa: KnxAddressRefSchema.optional(),
  brightnessStatusGa: KnxAddressRefSchema.optional(),
  dimmingGa: KnxAddressRefSchema.optional(),
  colorTempGa: KnxAddressRefSchema.optional(),
  colorTempStatusGa: KnxAddressRefSchema.optional(),
  rgbGa: KnxAddressRefSchema.optional(),
  rgbStatusGa: KnxAddressRefSchema.optional(),
  rgbwGa: KnxAddressRefSchema.optional(),
  rgbwStatusGa: KnxAddressRefSchema.optional(),
  moveGa: KnxAddressRefSchema.optional(),
  stopGa: KnxAddressRefSchema.optional(),
  positionGa: KnxAddressRefSchema.optional(),
  positionStatusGa: KnxAddressRefSchema.optional(),
  tiltGa: KnxAddressRefSchema.optional(),
  tiltStatusGa: KnxAddressRefSchema.optional(),
  temperatureGa: KnxAddressRefSchema.optional(),
  setpointGa: KnxAddressRefSchema.optional(),
  setpointStatusGa: KnxAddressRefSchema.optional(),
  setpointShiftGa: KnxAddressRefSchema.optional(),
  setpointShiftStatusGa: KnxAddressRefSchema.optional(),
  modeGa: KnxAddressRefSchema.optional(),
  modeStatusGa: KnxAddressRefSchema.optional(),
  valueGa: KnxAddressRefSchema.optional(),
  sceneNumber: z.number().int().min(0).max(63).optional(),
});
export type KnxCapabilityAddresses = z.infer<typeof KnxCapabilityAddressesSchema>;

export const KnxCapabilityConfigSchema = z.object({
  key: z.string().min(1).max(120),
  kind: z.enum([
    'light',
    'switch',
    'fan',
    'cover',
    'climate',
    'lock',
    'alarm',
    'valve',
    'sensor',
    'binary',
    'camera',
    'media',
    'energy',
    'button',
    'scene',
  ]),
  name: z.string().min(1).max(120),
  /** Set only when Whombat assigns a generic reading name; omitted when the ETS group address gives its own name. */
  nameKey: HouseNameKey.nullable().optional(),
  readOnly: z.boolean(),
  deviceClass: z.string().max(64).nullable(),
  unit: z.string().max(32).nullable(),
  matter: z.boolean(),
  isContact: z.boolean().optional(),
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  step: z.number().positive().nullable().optional(),
  /** Explicit write mode when both setpoint and shift GAs exist (carried over from Home Assistant on move). */
  setpointWriteMode: z.enum(['setpoint', 'shift']).optional(),
  /** Step in Kelvin per DPT 6.010 count (default 0.1K, matching Home Assistant / xknx). */
  setpointShiftStep: z.number().positive().max(5).optional(),
  /** Lower bound for setpoint shift in Kelvin (default -6K). */
  setpointShiftMin: z.number().min(-30).max(0).optional(),
  /** Upper bound for setpoint shift in Kelvin (default +6K). */
  setpointShiftMax: z.number().min(0).max(30).optional(),
  hvacModes: z.array(z.string().max(40)).optional(),
  addresses: KnxCapabilityAddressesSchema,
});
export type KnxCapabilityConfig = z.infer<typeof KnxCapabilityConfigSchema>;

export const KnxDeviceConfigSchema = z.object({
  key: z.string().min(1).max(160),
  name: z.string().min(1).max(120),
  suggestedRoom: z.string().max(80).nullable(),
  capabilities: z.array(KnxCapabilityConfigSchema).min(1),
});
export type KnxDeviceConfig = z.infer<typeof KnxDeviceConfigSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Name & role heuristics (EN, NL, DE ETS conventions)
// ---------------------------------------------------------------------------------------------------------------

interface GaWithRole {
  ga: EtsGroupAddress;
  dpt: string;
  role: string | null;
  isStatus: boolean;
  baseName: string;
}

const STATUS_WORD_RE =
  /(?:^|[\s\-_:/])(status|state|feedback|fb|rückmeldung|rueckmeldung|rm|terugmelding|ist|actual|actueel|info)(?:$|[\s\-_:/])/i;

const ROLE_GROUP_RE =
  /^(?:switch|switching|schakelen|schalten|status|feedback|terugmelding|rückmeldung|rueckmeldung|dim|dimming|dimmen|brightness|helligkeit|position|positie|up[\s/_-]?down|move|stop|stop[\s/_-]?step|temperature|temperatuur|temperatur|setpoint|setpoint[\s/_-]?shift|shift|verschiebung|verschuiving|soll|doel|mode|modus|hvac|climate|klimaat|energy|energie|power|vermogen|sensors?|sensoren|contacts?|contacten|kontakte|tilt|slat|lamellen|rgbw?|color|colour|kleur|scenes?|scènes?)$/i;

const LIGHT_WORD_RE =
  /(?<![\p{L}])(light|lights|lamp|lamps|spot|spots|ceiling|pendant|chandelier|sconce|strip|led|verlichting|licht|plafondlamp|wandlamp|staanlamp|beleuchtung|leuchte|lichtband|dimmer|dimmable|lumi[èe]res?|[ée]clairage)(?![\p{L}])/iu;

const SWITCH_FOLDER_WORD_RE =
  /\b(switch|switching|schakelen|schakelaar|schalten|outlet|socket|stopcontact|steckdose)\b/i;

const SCENE_NUMBER_RE = /(?:scene|sc[èe]ne|szene)[\s#_-]*(\d{1,2})\b/i;

const OUTLET_WORD_RE = /\b(outlet|socket|plug|stopcontact|wandcontactdoos|steckdose)\b/i;

const COVER_WORD_RE =
  /\b(blind|blinds|shutter|shutters|curtain|curtains|shade|shades|awning|jalousie|rolluik|rolluiken|gordijn|gordijnen|zonwering|screen|screens|rollladen|markise|vorhang|volet|volets)\b/i;

const POSITION_WORD_RE = /(?<![\p{L}])(position|positie|height|hoogte|[öo]ffnung)(?![\p{L}])/iu;
const GARAGE_WORD_RE = /garage/i;
const GATE_WORD_RE = new RegExp(
  [
    '(?<![\\p{L}])(?:driveway|garden|front|back|side|main|entry|entrance|yard|farm|garage|estate|courtyard|sliding|swing)?gates?(?![\\p{L}])',
    '(?:hof|einfahrts?|zufahrts?|garagen|garten|roll|sektional|schiebe|fl[üu]gel|dreh|falt|kipp|haus|hallen)tor(?:e|es|s|öffner|oeffner|antrieb(?:e|s)?)?(?![\\p{L}])',
    '(?<![\\p{L}])tor(?:e|es|s|öffner|oeffner|antrieb(?:e|s)?)?(?![\\p{L}])',
    'poort',
    '(?:(?<!t)hek|(?:inrit|oprit)hek)(?:ken|je|jes|opener|motor|slot|werk)?(?![\\p{L}])',
    'slagb(?:oom|omen)(?![\\p{L}])',
    '(?<![\\p{L}])(?:portails?|portillons?)(?![\\p{L}])',
  ].join('|'),
  'iu',
);
const WINDOW_WORD_RE = /(?<![\p{L}])(window|raam|venster|fenster|fen[êe]tre)(?![\p{L}])/iu;

const SETPOINT_WORD_RE = /\b(setpoint|target|soll|sollwert|doel|doeltemperatuur|gewenst|streef)\b/i;
const SETPOINT_SHIFT_WORD_RE =
  /(?:setpoint[\s_-]*shift|sollwert[\s_-]*verschiebung|basis[\s_-]*sollwert[\s_-]*verschiebung|verschiebung|verschuiving|d[ée]calage|\bshift\b)/i;
const SETPOINT_SHIFT_STEP_RE = /(\d+(?:[.,]\d+)?)\s*(?:k|°c|c)\b/i;
const STOP_WORD_RE = /\b(stop|stopp|step|halt|step\/stop|stop\/step)\b/i;
const TILT_WORD_RE = /\b(tilt|slat|slats|lamel|lamellen|lamelle|kantel|kantelen|angle|hoek)\b/i;
const MOTION_WORD_RE = /\b(motion|movement|beweging|bewegung|pir|presence|aanwezig|aanwezigheid|präsenz)\b/i;
const LEAK_WORD_RE = /\b(leak|water|moisture|lek|lekkage|vocht|wasser)\b/i;
const SMOKE_WORD_RE = /\b(smoke|fire|rook|brand|rauch)\b/i;

const TRAILING_ROLE_RE = new RegExp(
  '(?:[\\s\\-_:/]+(?:' +
    [
      'brightness\\s+status',
      'position\\s+status',
      'setpoint\\s+shift\\s+status',
      'setpoint\\s+shift',
      'setpoint\\s+status',
      'sollwertverschiebung',
      'sollwert\\s+verschiebung',
      'verschiebung\\s+status',
      'verschiebung',
      'verschuiving\\s+status',
      'verschuiving',
      'shift\\s+status',
      'shift',
      'switch\\s+status',
      'mode\\s+status',
      'color\\s+temp(?:erature)?\\s+status',
      'colour\\s+temp(?:erature)?\\s+status',
      'rgbw?\\s+status',
      'tilt\\s+status',
      'slat\\s+status',
      'relative\\s+dimming',
      'rel\\.?\\s*dim(?:ming)?',
      'dim(?:ming)?\\s+value',
      'dim(?:ming)?\\s+status',
      'dim(?:ming)?\\s+control',
      'actual\\s+temp(?:erature)?',
      'current\\s+temp(?:erature)?',
      'target\\s+temp(?:erature)?',
      'setpoint\\s+temp(?:erature)?',
      'operating\\s+mode',
      'hvac\\s+mode',
      'up\\s*\\/\\s*down',
      'open\\s*\\/\\s*close',
      'on\\s*\\/\\s*off',
      'aan\\s*\\/\\s*uit',
      'ein\\s*\\/\\s*aus',
      'step\\s*\\/\\s*stop',
      'stop\\s*\\/\\s*step',
      'omhoog\\s*\\/\\s*omlaag',
      'auf\\s*\\/\\s*ab',
      'switch',
      'schakelen',
      'schakelaar',
      'schalten',
      'status',
      'state',
      'feedback',
      'fb',
      'rückmeldung',
      'rueckmeldung',
      'rm',
      'terugmelding',
      'brightness',
      'helligkeit',
      'dimming',
      'dimmen',
      'dimwaarde',
      'dim',
      'color\\s+temp(?:erature)?',
      'colour\\s+temp(?:erature)?',
      'kelvin',
      'rgbw?',
      'move',
      'fahren',
      'stopp?',
      'position',
      'positie',
      'height',
      'hoogte',
      'tilt',
      'slat',
      'lamellen?',
      'kantelen',
      'setpoint',
      'soll(?:wert)?',
      'doel(?:temperatuur)?',
      'actual',
      'actueel',
      'ist',
      'temperature',
      'temperatuur',
      'temperatur',
      'temp',
      'humidity',
      'vochtigheid',
      'feuchte',
      'illuminance',
      'lux',
      'power',
      'vermogen',
      'leistung',
      'energy',
      'energie',
      'co2',
      'pressure',
      'luchtdruk',
      'voltage',
      'spanning',
      'current',
      'stroom',
      'frequency',
      'frequentie',
      'motion',
      'beweging',
      'bewegung',
      'occupancy',
      'presence',
      'aanwezigheid',
      'präsenz',
      'mode',
      'modus',
      'betriebsart',
      'contact',
      'kontakt',
      'command',
      'cmd',
      'control',
      'value',
      'waarde',
    ].join('|') +
    '))+$',
  'i',
);

/** Strips trailing KNX role suffixes (switch, status, brightness, position, setpoint, ...) while keeping a non-empty name. */
export function extractBaseName(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(TRAILING_ROLE_RE, '').trim();
  return stripped.length >= 2 ? stripped : trimmed;
}

function normalizeKeyText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isStatusAddress(ga: EtsGroupAddress, role: string | null): boolean {
  if (role) {
    if (/^(?:info|status|feedback)/i.test(role) || /status|feedback/i.test(role)) return true;
  }
  if (STATUS_WORD_RE.test(ga.name)) return true;
  if (ga.groupPath.some((seg) => STATUS_WORD_RE.test(seg))) return true;
  return false;
}

function inferCoverDeviceClass(ownText: string, contextText: string): string | null {
  // Check the device's own name first so a gate or garage door beats a parent shutter/blind folder.
  if (GARAGE_WORD_RE.test(ownText)) return 'garage';
  if (GATE_WORD_RE.test(ownText)) return 'gate';
  if (matchesDoorWords(ownText)) return 'door';
  if (GARAGE_WORD_RE.test(contextText)) return 'garage';
  if (GATE_WORD_RE.test(contextText)) return 'gate';
  if (matchesDoorWords(contextText)) return 'door';
  if (/\b(curtain|curtains|gordijn|gordijnen|vorhang)\b/i.test(contextText)) return 'curtain';
  if (/\b(shutter|shutters|rolluik|rolluiken|rollladen|volet|volets)\b/i.test(contextText)) return 'shutter';
  if (/\b(awning|zonwering|markise)\b/i.test(contextText)) return 'awning';
  if (/\b(shade|shades|screen|screens)\b/i.test(contextText)) return 'shade';
  if (/\b(blind|blinds|jalousie)\b/i.test(contextText)) return 'blind';
  if (WINDOW_WORD_RE.test(contextText)) return 'window';
  return null;
}

function inferBinaryDeviceClass(
  dpt: string,
  ownText: string,
  fullText: string,
): { deviceClass: string; isContact: boolean } {
  if (dpt === '1.019') {
    if (GARAGE_WORD_RE.test(ownText) || GARAGE_WORD_RE.test(fullText)) {
      return { deviceClass: 'garage_door', isContact: true };
    }
    if (matchesDoorWords(ownText, fullText)) return { deviceClass: 'door', isContact: true };
    if (WINDOW_WORD_RE.test(fullText)) return { deviceClass: 'window', isContact: true };
    return { deviceClass: 'opening', isContact: true };
  }
  if (dpt === '1.018') return { deviceClass: 'occupancy', isContact: false };
  if (dpt === '1.005') return { deviceClass: 'problem', isContact: false };
  if (SMOKE_WORD_RE.test(fullText)) return { deviceClass: 'smoke', isContact: false };
  if (LEAK_WORD_RE.test(fullText)) return { deviceClass: 'moisture', isContact: false };
  if (MOTION_WORD_RE.test(fullText)) return { deviceClass: 'motion', isContact: false };
  if (GARAGE_WORD_RE.test(ownText) || GARAGE_WORD_RE.test(fullText)) {
    return { deviceClass: 'garage_door', isContact: true };
  }
  if (matchesDoorWords(ownText, fullText)) return { deviceClass: 'door', isContact: true };
  if (WINDOW_WORD_RE.test(fullText)) return { deviceClass: 'window', isContact: true };
  return { deviceClass: 'opening', isContact: false };
}

function inferSuggestedRoom(groupPath: readonly string[]): string | null {
  for (let i = groupPath.length - 1; i >= 0; i--) {
    const seg = (groupPath[i] ?? '').trim();
    if (!seg) continue;
    if (ROLE_GROUP_RE.test(seg) || LIGHT_WORD_RE.test(seg) || COVER_WORD_RE.test(seg)) continue;
    return seg.slice(0, 80);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Grouping ETS project -> KnxDeviceConfig[]
// ---------------------------------------------------------------------------------------------------------------

/**
 * Groups parsed ETS group addresses into logical Whombat devices:
 * 1. Uses ETS 6 `<Function>` definitions when present in a `.knxproj`.
 * 2. Groups remaining group addresses by enclosing scope (skipping function-only middle groups such as
 *    "Status" or "Dimming" so split command/status trees still merge) plus normalized base name.
 */
export function groupEtsProject(project: EtsProject): KnxDeviceConfig[] {
  const byAddress = new Map<string, EtsGroupAddress>();
  for (const ga of project.groupAddresses) {
    if (!byAddress.has(ga.address)) byAddress.set(ga.address, ga);
  }

  const devices: KnxDeviceConfig[] = [];
  const consumedAddresses = new Set<string>();

  // Tier 1: ETS 6 Functions.
  for (const fn of project.functions) {
    const members: GaWithRole[] = [];
    for (const ref of fn.groupAddresses) {
      const ga = byAddress.get(ref.address);
      if (!ga) continue;
      const dpt = normalizeDpt(ga.dpt);
      if (!dpt || !isSupportedDpt(dpt)) continue;
      members.push({
        ga,
        dpt,
        role: ref.role,
        isStatus: isStatusAddress(ga, ref.role),
        baseName: fn.name,
      });
    }
    if (members.length === 0) continue;
    const caps = buildCapabilitiesForGroup(fn.name, members, fn);
    if (caps.length === 0) continue;
    for (const m of members) consumedAddresses.add(m.ga.address);
    devices.push({
      key: `fn:${fn.id}`,
      name: fn.name.slice(0, 120),
      suggestedRoom: fn.roomName
        ? fn.roomName.slice(0, 80)
        : inferSuggestedRoom(members[0]?.ga.groupPath ?? []),
      capabilities: caps,
    });
  }

  // Tier 2: Group structure and normalized base name for remaining group addresses.
  const buckets = new Map<string, { displayName: string; members: GaWithRole[]; room: string | null }>();
  for (const ga of project.groupAddresses) {
    if (consumedAddresses.has(ga.address)) continue;
    const dpt = normalizeDpt(ga.dpt);
    if (!dpt || !isSupportedDpt(dpt)) continue;

    const baseName = extractBaseName(ga.name);
    const scope = scopeKeyForGroupPath(ga.groupPath);
    const bucketKey = `${scope}\0${normalizeKeyText(baseName)}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        displayName: baseName,
        members: [],
        room: inferSuggestedRoom(ga.groupPath),
      };
      buckets.set(bucketKey, bucket);
    }
    bucket.members.push({
      ga,
      dpt,
      role: null,
      isStatus: isStatusAddress(ga, null),
      baseName,
    });
  }

  for (const bucket of buckets.values()) {
    const caps = buildCapabilitiesForGroup(bucket.displayName, bucket.members, null);
    if (caps.length === 0) continue;
    const primaryGa = bucket.members.map((m) => m.ga.address).sort()[0] as string;
    devices.push({
      key: `ga:${primaryGa}`,
      name: bucket.displayName.slice(0, 120),
      suggestedRoom: bucket.room,
      capabilities: caps,
    });
  }

  return devices;
}

function scopeKeyForGroupPath(groupPath: readonly string[]): string {
  if (groupPath.length === 0) return '';
  // When the innermost group is a role/function folder (e.g. "Lights / Status" vs "Lights / Switch"),
  // scope by its parent so command and status addresses merge into one device.
  const last = groupPath[groupPath.length - 1] ?? '';
  const effective =
    groupPath.length >= 2 && ROLE_GROUP_RE.test(last.trim()) ? groupPath.slice(0, -1) : groupPath;
  return effective.map(normalizeKeyText).join('/');
}

function extractSceneNumber(name: string, description: string | null): number | null {
  for (const text of [name, description]) {
    if (!text) continue;
    const m = SCENE_NUMBER_RE.exec(text);
    if (!m) continue;
    const num = Number.parseInt(m[1] as string, 10);
    if (num >= 1 && num <= 64) return num - 1;
  }
  return null;
}

function buildCapabilitiesForGroup(
  deviceName: string,
  members: readonly GaWithRole[],
  etsFn: EtsFunction | null,
): KnxCapabilityConfig[] {
  const caps: KnxCapabilityConfig[] = [];
  const used = new Set<string>();
  const suggestedRoom = etsFn?.roomName ?? inferSuggestedRoom(members[0]?.ga.groupPath ?? []);
  const ownText = [deviceName, ...members.map((m) => m.ga.name)].join(' ');
  const contextText = [
    deviceName,
    etsFn?.roomName ?? '',
    ...members.flatMap((m) => [m.ga.name, ...m.ga.groupPath]),
  ].join(' ');
  // Safety: never let a device whose own name or room matches door/gate/lock words map as a light or outlet.
  const isDoorSensitive = matchesDoorWords(deviceName, suggestedRoom, ...members.map((m) => m.ga.name));

  // 1. Cover: DPTs decide (1.008 up/down, 1.009 open/close, 3.008 blinds step, or cover-named 5.001/5.003,
  //    or knx_master.xml FT-3 Sunblind alongside cover/position DPTs).
  const hasCoverMove = members.some(
    (m) =>
      m.dpt === '1.008' ||
      m.dpt === '1.009' ||
      m.dpt === '3.008' ||
      (m.role && /moveupdown|stopstep|shutter|blind|slat/i.test(m.role)) ||
      ((etsFn?.type === 'FT-3' || COVER_WORD_RE.test(contextText)) &&
        (m.dpt === '5.001' || m.dpt === '5.003')) ||
      (isDoorSensitive && POSITION_WORD_RE.test(ownText) && m.dpt === '5.001'),
  );
  if (hasCoverMove) {
    const cap = buildCoverCapability(deviceName, ownText, contextText, members, used);
    if (cap) caps.push(cap);
  }

  // 2. Climate: DPTs decide — HVAC mode (20.102/20.105) or a 9.001 setpoint. Shift only attaches alongside a 9.001
  //    setpoint (never building a climate on its own): DPT 6.010 is allowed in setpoint context, whereas DPT 9.002
  //    and bare DPT 6 require explicit shift naming so an unnamed temperature-difference 9.002 stays a sensor.
  const tempMembers = members.filter((m) => !used.has(m.ga.address) && m.dpt === '9.001');
  const hvacModeMembers = members.filter(
    (m) => !used.has(m.ga.address) && (m.dpt === '20.102' || m.dpt === '20.105'),
  );
  const hasSetpoint = tempMembers.some(
    (m) => SETPOINT_WORD_RE.test(m.ga.name) || (m.role && /setpoint/i.test(m.role)),
  );
  const isShiftNamed = (m: GaWithRole) =>
    SETPOINT_SHIFT_WORD_RE.test(m.ga.name) ||
    m.ga.groupPath.some((seg) => SETPOINT_SHIFT_WORD_RE.test(seg)) ||
    (m.role !== null && /shift|verschieb|verschuiv/i.test(m.role));
  const isShiftCandidate = (m: GaWithRole) =>
    m.dpt === '6.010' ? true : (m.dpt === '9.002' || m.dpt === '6') && isShiftNamed(m);
  const shiftMembers = hasSetpoint
    ? members.filter((m) => !used.has(m.ga.address) && isShiftCandidate(m))
    : [];
  if (hvacModeMembers.length > 0 || hasSetpoint) {
    const cap = buildClimateCapability(deviceName, tempMembers, hvacModeMembers, shiftMembers, used);
    if (cap) caps.push(cap);
  }

  // 3. Light or Switch: 1.001, 5.001, 3.007, 7.600, 232.600, 251.600 (not already consumed by cover).
  const lightSwitchCandidates = members.filter(
    (m) =>
      !used.has(m.ga.address) &&
      (m.dpt === '1.001' ||
        m.dpt === '1' ||
        m.dpt === '5.001' ||
        m.dpt === '3.007' ||
        m.dpt === '7.600' ||
        m.dpt === '232.600' ||
        m.dpt === '251.600'),
  );
  if (lightSwitchCandidates.length > 0) {
    const hasLightDpt = lightSwitchCandidates.some(
      (m) =>
        m.dpt === '5.001' ||
        m.dpt === '3.007' ||
        m.dpt === '7.600' ||
        m.dpt === '232.600' ||
        m.dpt === '251.600',
    );
    // Only knx_master.xml FT-1 (Switchable Light) and FT-2 (Dimmable Light) act as light hints; DPTs decide otherwise.
    const isEtsLightFn = etsFn?.type === 'FT-1' || etsFn?.type === 'FT-2';
    // A parent folder counts as a light hint only when it is purely lighting (not mixed e.g. "Verlichting en schakelen").
    const hasPureLightFolder = members.some((m) =>
      m.ga.groupPath.some((seg) => LIGHT_WORD_RE.test(seg) && !SWITCH_FOLDER_WORD_RE.test(seg)),
    );
    const isLight =
      !isDoorSensitive && (hasLightDpt || isEtsLightFn || LIGHT_WORD_RE.test(ownText) || hasPureLightFolder);
    const cap = isLight
      ? buildLightCapability(deviceName, lightSwitchCandidates, used)
      : buildSwitchCapability(deviceName, contextText, lightSwitchCandidates, used, isDoorSensitive);
    if (cap) caps.push(cap);
  }

  // 4. Remaining standalone readings, contacts, buttons, and scenes on the same device.
  for (const m of members) {
    if (used.has(m.ga.address)) continue;
    const cap = buildStandaloneCapability(m, deviceName);
    if (cap) {
      used.add(m.ga.address);
      caps.push(cap);
    }
  }

  return caps;
}

function buildCoverCapability(
  deviceName: string,
  ownText: string,
  contextText: string,
  members: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of members) {
    const looksLikeStop =
      m.dpt === '1.010' ||
      m.dpt === '1.007' ||
      m.dpt === '3.008' ||
      ((m.dpt === '1.001' || m.dpt === '1' || m.dpt === '1.008' || m.dpt === '1.009') &&
        (STOP_WORD_RE.test(m.ga.name) || (m.role !== null && /stop/i.test(m.role))));
    if (looksLikeStop) {
      if (!addresses.stopGa) {
        addresses.stopGa = { ga: m.ga.address, dpt: m.dpt };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '1.008' || m.dpt === '1.009') {
      if (!addresses.moveGa) {
        addresses.moveGa = { ga: m.ga.address, dpt: m.dpt };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '5.001' || m.dpt === '5.003') {
      const isTilt =
        TILT_WORD_RE.test(m.ga.name) || m.dpt === '5.003' || (m.role && /slat|tilt/i.test(m.role));
      if (isTilt) {
        if (m.isStatus && !addresses.tiltStatusGa) {
          addresses.tiltStatusGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.tiltGa) {
          addresses.tiltGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.tiltStatusGa) {
          addresses.tiltStatusGa = { ga: m.ga.address, dpt: m.dpt };
        }
        used.add(m.ga.address);
      } else {
        if (m.isStatus && !addresses.positionStatusGa) {
          addresses.positionStatusGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.positionGa) {
          addresses.positionGa = { ga: m.ga.address, dpt: m.dpt };
        } else if (!addresses.positionStatusGa) {
          addresses.positionStatusGa = { ga: m.ga.address, dpt: m.dpt };
        }
        used.add(m.ga.address);
      }
    }
  }

  const primaryGa =
    addresses.moveGa?.ga ??
    addresses.positionGa?.ga ??
    addresses.positionStatusGa?.ga ??
    addresses.stopGa?.ga;
  if (!primaryGa) return null;

  return {
    key: `cover:${primaryGa}`,
    kind: 'cover',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.moveGa && !addresses.positionGa && !addresses.stopGa && !addresses.tiltGa,
    deviceClass: inferCoverDeviceClass(ownText, contextText),
    unit: null,
    matter: true,
    addresses,
  };
}

function parseShiftStep(members: readonly GaWithRole[]): number | undefined {
  for (const m of members) {
    for (const text of [m.ga.name, m.ga.description]) {
      if (!text) continue;
      const match = SETPOINT_SHIFT_STEP_RE.exec(text);
      if (!match?.[1]) continue;
      const parsed = Number.parseFloat(match[1].replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 5) return parsed;
    }
  }
  return undefined;
}

function buildClimateCapability(
  deviceName: string,
  tempMembers: readonly GaWithRole[],
  modeMembers: readonly GaWithRole[],
  shiftMembers: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};

  const setpointMembers: GaWithRole[] = [];
  for (const m of tempMembers) {
    const isSp = SETPOINT_WORD_RE.test(m.ga.name) || (m.role !== null && /setpoint/i.test(m.role));
    if (isSp) {
      setpointMembers.push(m);
    } else if (!addresses.temperatureGa) {
      addresses.temperatureGa = { ga: m.ga.address, dpt: m.dpt };
      used.add(m.ga.address);
    }
  }

  // Prefer DPT 6.010 (1-byte signed counter) or DPT 9.002 (2-byte temperature delta) setpoint shifts.
  const orderedShifts = [...shiftMembers].sort((x, y) =>
    x.dpt === '6.010' ? -1 : y.dpt === '6.010' ? 1 : x.dpt === '9.002' ? -1 : y.dpt === '9.002' ? 1 : 0,
  );
  let shiftDpt: string | null = null;
  for (const m of orderedShifts) {
    if (shiftDpt && dptMainType(m.dpt) !== dptMainType(shiftDpt)) {
      used.add(m.ga.address);
      continue;
    }
    shiftDpt ??= m.dpt;
    if (m.isStatus && !addresses.setpointShiftStatusGa) {
      addresses.setpointShiftStatusGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.setpointShiftGa) {
      addresses.setpointShiftGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.setpointShiftStatusGa) {
      addresses.setpointShiftStatusGa = { ga: m.ga.address, dpt: m.dpt };
    }
    used.add(m.ga.address);
  }

  // When a thermostat is driven by setpoint shift and has only one 9.001 setpoint address, that address reports the
  // current effective target temperature (base + shift), so treat it as `setpointStatusGa` rather than a direct write.
  if (addresses.setpointShiftGa && setpointMembers.length === 1) {
    const only = setpointMembers[0] as GaWithRole;
    addresses.setpointStatusGa = { ga: only.ga.address, dpt: only.dpt };
    used.add(only.ga.address);
  } else {
    for (const m of setpointMembers) {
      if (m.isStatus && !addresses.setpointStatusGa) {
        addresses.setpointStatusGa = { ga: m.ga.address, dpt: m.dpt };
      } else if (!addresses.setpointGa) {
        addresses.setpointGa = { ga: m.ga.address, dpt: m.dpt };
      } else if (!addresses.setpointStatusGa) {
        addresses.setpointStatusGa = { ga: m.ga.address, dpt: m.dpt };
      }
      used.add(m.ga.address);
    }
  }

  // Prefer DPT 20.105 (HVAC controller mode) when present; otherwise use DPT 20.102 (operating mode).
  const orderedModes = [...modeMembers].sort((x, y) =>
    x.dpt === '20.105' ? -1 : y.dpt === '20.105' ? 1 : 0,
  );
  let modeDpt: string | null = null;
  for (const m of orderedModes) {
    if (modeDpt && m.dpt !== modeDpt) {
      used.add(m.ga.address);
      continue;
    }
    modeDpt ??= m.dpt;
    if (m.isStatus && !addresses.modeStatusGa) {
      addresses.modeStatusGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.modeGa) {
      addresses.modeGa = { ga: m.ga.address, dpt: m.dpt };
    } else if (!addresses.modeStatusGa) {
      addresses.modeStatusGa = { ga: m.ga.address, dpt: m.dpt };
    }
    used.add(m.ga.address);
  }

  const primaryGa =
    addresses.setpointGa?.ga ??
    addresses.setpointShiftGa?.ga ??
    addresses.modeGa?.ga ??
    addresses.temperatureGa?.ga ??
    addresses.setpointStatusGa?.ga ??
    addresses.setpointShiftStatusGa?.ga;
  if (!primaryGa) return null;

  // Match the Home Assistant bridge (`ha-mapper.ts`): Whombat's house model carries `hvacModes` without
  // separate climate presets, so DPT 20.102 exposes `heat`/`off` (while still accepting KNX mode names on act).
  const hvacModes =
    modeDpt === '20.105'
      ? ['auto', 'heat', 'cool', 'off', 'fan_only', 'dry']
      : modeDpt === '20.102'
        ? ['heat', 'off']
        : undefined;

  const hasShift = Boolean(addresses.setpointShiftGa || addresses.setpointShiftStatusGa);
  const parsedStep =
    hasShift && shiftDpt && dptMainType(shiftDpt) === 6 ? parseShiftStep(orderedShifts) : undefined;

  return {
    key: `climate:${primaryGa}`,
    kind: 'climate',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.setpointGa && !addresses.setpointShiftGa && !addresses.modeGa,
    deviceClass: null,
    unit: '°C',
    matter: true,
    min: 5,
    max: 35,
    step: parsedStep ?? 0.5,
    ...(hasShift
      ? {
          setpointShiftStep: parsedStep ?? 0.1,
          setpointShiftMin: -6,
          setpointShiftMax: 6,
        }
      : {}),
    ...(hvacModes ? { hvacModes } : {}),
    addresses,
  };
}

function buildLightCapability(
  deviceName: string,
  candidates: readonly GaWithRole[],
  used: Set<string>,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of candidates) {
    if (m.dpt === '1.001' || m.dpt === '1') {
      if (m.isStatus && !addresses.switchStatusGa) {
        addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
      } else if (!addresses.switchGa) {
        addresses.switchGa = { ga: m.ga.address, dpt: '1.001' };
      } else if (!addresses.switchStatusGa) {
        addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '5.001') {
      if (m.isStatus && !addresses.brightnessStatusGa) {
        addresses.brightnessStatusGa = { ga: m.ga.address, dpt: '5.001' };
      } else if (!addresses.brightnessGa) {
        addresses.brightnessGa = { ga: m.ga.address, dpt: '5.001' };
      } else if (!addresses.brightnessStatusGa) {
        addresses.brightnessStatusGa = { ga: m.ga.address, dpt: '5.001' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '3.007') {
      if (!addresses.dimmingGa) {
        addresses.dimmingGa = { ga: m.ga.address, dpt: '3.007' };
        used.add(m.ga.address);
      }
    } else if (m.dpt === '7.600') {
      if (m.isStatus && !addresses.colorTempStatusGa) {
        addresses.colorTempStatusGa = { ga: m.ga.address, dpt: '7.600' };
      } else if (!addresses.colorTempGa) {
        addresses.colorTempGa = { ga: m.ga.address, dpt: '7.600' };
      } else if (!addresses.colorTempStatusGa) {
        addresses.colorTempStatusGa = { ga: m.ga.address, dpt: '7.600' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '232.600') {
      if (m.isStatus && !addresses.rgbStatusGa) {
        addresses.rgbStatusGa = { ga: m.ga.address, dpt: '232.600' };
      } else if (!addresses.rgbGa) {
        addresses.rgbGa = { ga: m.ga.address, dpt: '232.600' };
      } else if (!addresses.rgbStatusGa) {
        addresses.rgbStatusGa = { ga: m.ga.address, dpt: '232.600' };
      }
      used.add(m.ga.address);
    } else if (m.dpt === '251.600') {
      if (m.isStatus && !addresses.rgbwStatusGa) {
        addresses.rgbwStatusGa = { ga: m.ga.address, dpt: '251.600' };
      } else if (!addresses.rgbwGa) {
        addresses.rgbwGa = { ga: m.ga.address, dpt: '251.600' };
      } else if (!addresses.rgbwStatusGa) {
        addresses.rgbwStatusGa = { ga: m.ga.address, dpt: '251.600' };
      }
      used.add(m.ga.address);
    }
  }

  const primaryGa =
    addresses.switchGa?.ga ??
    addresses.brightnessGa?.ga ??
    addresses.dimmingGa?.ga ??
    addresses.rgbwGa?.ga ??
    addresses.switchStatusGa?.ga ??
    addresses.brightnessStatusGa?.ga ??
    addresses.rgbwStatusGa?.ga;
  if (!primaryGa) return null;

  return {
    key: `light:${primaryGa}`,
    kind: 'light',
    name: deviceName.slice(0, 120),
    readOnly:
      !addresses.switchGa &&
      !addresses.brightnessGa &&
      !addresses.dimmingGa &&
      !addresses.colorTempGa &&
      !addresses.rgbGa &&
      !addresses.rgbwGa,
    deviceClass: null,
    unit: null,
    matter: true,
    addresses,
  };
}

function buildSwitchCapability(
  deviceName: string,
  contextText: string,
  candidates: readonly GaWithRole[],
  used: Set<string>,
  isDoorSensitive: boolean,
): KnxCapabilityConfig | null {
  const addresses: KnxCapabilityAddresses = {};
  for (const m of candidates) {
    if (m.dpt !== '1.001' && m.dpt !== '1') continue;
    if (m.isStatus && !addresses.switchStatusGa) {
      addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
    } else if (!addresses.switchGa) {
      addresses.switchGa = { ga: m.ga.address, dpt: '1.001' };
    } else if (!addresses.switchStatusGa) {
      addresses.switchStatusGa = { ga: m.ga.address, dpt: '1.001' };
    }
    used.add(m.ga.address);
  }

  const primaryGa = addresses.switchGa?.ga ?? addresses.switchStatusGa?.ga;
  if (!primaryGa) return null;

  // Report outlet class only when clear and not door-sensitive; leave other switches unclassified for the server.
  const deviceClass = !isDoorSensitive && OUTLET_WORD_RE.test(contextText) ? 'outlet' : null;
  return {
    key: `switch:${primaryGa}`,
    kind: 'switch',
    name: deviceName.slice(0, 120),
    readOnly: !addresses.switchGa,
    deviceClass,
    unit: null,
    matter: true,
    addresses,
  };
}

interface StandaloneReadingSpec {
  kind: 'sensor' | 'energy';
  deviceClass: string;
  unit: string;
  matter: boolean;
  nameKey: HouseNameKey;
  englishName: string;
}

const STANDALONE_READING_BY_DPT: Readonly<Record<string, StandaloneReadingSpec>> = {
  '9.001': {
    kind: 'sensor',
    deviceClass: 'temperature',
    unit: '°C',
    matter: true,
    nameKey: 'temperature',
    englishName: 'Temperature',
  },
  '14.068': {
    kind: 'sensor',
    deviceClass: 'temperature',
    unit: '°C',
    matter: true,
    nameKey: 'temperature',
    englishName: 'Temperature',
  },
  '9.004': {
    kind: 'sensor',
    deviceClass: 'illuminance',
    unit: 'lx',
    matter: true,
    nameKey: 'illuminance',
    englishName: 'Illuminance',
  },
  '9.007': {
    kind: 'sensor',
    deviceClass: 'humidity',
    unit: '%',
    matter: true,
    nameKey: 'humidity',
    englishName: 'Humidity',
  },
  '9.008': {
    kind: 'sensor',
    deviceClass: 'co2',
    unit: 'ppm',
    matter: true,
    nameKey: 'co2',
    englishName: 'CO2',
  },
  '9.006': {
    kind: 'sensor',
    deviceClass: 'pressure',
    unit: 'Pa',
    matter: false,
    nameKey: 'pressure',
    englishName: 'Pressure',
  },
  '9.005': {
    kind: 'sensor',
    deviceClass: 'wind_speed',
    unit: 'm/s',
    matter: false,
    nameKey: 'wind_speed',
    englishName: 'Wind speed',
  },
  '9.028': {
    kind: 'sensor',
    deviceClass: 'wind_speed',
    unit: 'km/h',
    matter: false,
    nameKey: 'wind_speed',
    englishName: 'Wind speed',
  },
  '14.056': {
    kind: 'energy',
    deviceClass: 'power',
    unit: 'W',
    matter: true,
    nameKey: 'power',
    englishName: 'Power',
  },
  '9.024': {
    kind: 'energy',
    deviceClass: 'power',
    unit: 'kW',
    matter: true,
    nameKey: 'power',
    englishName: 'Power',
  },
  '13.010': {
    kind: 'energy',
    deviceClass: 'energy',
    unit: 'Wh',
    matter: true,
    nameKey: 'energy',
    englishName: 'Energy',
  },
  '13.013': {
    kind: 'energy',
    deviceClass: 'energy',
    unit: 'kWh',
    matter: true,
    nameKey: 'energy',
    englishName: 'Energy',
  },
  '14.027': {
    kind: 'sensor',
    deviceClass: 'voltage',
    unit: 'V',
    matter: false,
    nameKey: 'voltage',
    englishName: 'Voltage',
  },
  '9.020': {
    kind: 'sensor',
    deviceClass: 'voltage',
    unit: 'mV',
    matter: false,
    nameKey: 'voltage',
    englishName: 'Voltage',
  },
  '14.019': {
    kind: 'sensor',
    deviceClass: 'current',
    unit: 'A',
    matter: false,
    nameKey: 'current',
    englishName: 'Current',
  },
  '9.021': {
    kind: 'sensor',
    deviceClass: 'current',
    unit: 'mA',
    matter: false,
    nameKey: 'current',
    englishName: 'Current',
  },
  '14.033': {
    kind: 'sensor',
    deviceClass: 'frequency',
    unit: 'Hz',
    matter: false,
    nameKey: 'frequency',
    englishName: 'Frequency',
  },
};

/**
 * Keeps the ETS group address name when the installer gave the reading its own name; assigns `nameKey`
 * only when Whombat is naming an unnamed address or a generic "<device> <reading>" suffix on a device.
 */
function readingNameAndKey(
  ga: EtsGroupAddress,
  deviceName: string,
  nameKey: HouseNameKey,
  englishFallback: string,
): { name: string; nameKey?: HouseNameKey } {
  const raw = ga.name.trim();
  if (!raw || raw === ga.address || normalizeKeyText(raw) === normalizeKeyText(englishFallback)) {
    return { name: englishFallback, nameKey };
  }
  const stripped = extractBaseName(raw);
  if (
    normalizeKeyText(stripped) === normalizeKeyText(deviceName) &&
    normalizeKeyText(raw) !== normalizeKeyText(stripped)
  ) {
    return { name: englishFallback, nameKey };
  }
  return { name: raw.slice(0, 120) };
}

function buildStandaloneCapability(m: GaWithRole, deviceName: string): KnxCapabilityConfig | null {
  const { dpt, ga } = m;
  const label = (ga.name || deviceName).slice(0, 120);
  const fullText = `${deviceName} ${ga.name} ${ga.groupPath.join(' ')}`;

  const spec = STANDALONE_READING_BY_DPT[dpt];
  if (spec) {
    const named = readingNameAndKey(ga, deviceName, spec.nameKey, spec.englishName);
    return {
      key: `${spec.kind}:${ga.address}`,
      kind: spec.kind,
      name: named.name,
      ...(named.nameKey ? { nameKey: named.nameKey } : {}),
      readOnly: true,
      deviceClass: spec.deviceClass,
      unit: spec.unit,
      matter: spec.matter,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '1.017') {
    return {
      key: `button:${ga.address}`,
      kind: 'button',
      name: label,
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }
  if (dpt === '17.001' || dpt === '18.001') {
    // Never default to scene 1: require an explicit scene number (1..64) in the name or description, else skip.
    const sceneNumber = extractSceneNumber(ga.name, ga.description);
    if (sceneNumber === null) return null;
    return {
      key: `scene:${ga.address}`,
      kind: 'scene',
      name: label,
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: { valueGa: { ga: ga.address, dpt }, sceneNumber },
    };
  }
  if (dptMainType(dpt) === 1) {
    const info = inferBinaryDeviceClass(dpt, `${deviceName} ${ga.name}`, fullText);
    const binKey: HouseNameKey | null =
      info.deviceClass === 'motion'
        ? 'motion'
        : info.deviceClass === 'occupancy'
          ? 'occupancy'
          : info.isContact
            ? 'contact'
            : null;
    const binEnglish = binKey === 'motion' ? 'Motion' : binKey === 'occupancy' ? 'Occupancy' : 'Contact';
    const named = binKey ? readingNameAndKey(ga, deviceName, binKey, binEnglish) : { name: label };
    return {
      key: `binary:${ga.address}`,
      kind: 'binary',
      name: named.name,
      ...(named.nameKey ? { nameKey: named.nameKey } : {}),
      readOnly: true,
      deviceClass: info.deviceClass,
      unit: null,
      matter: true,
      isContact: info.isContact,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }

  // Generic numeric sensor for any other supported numeric DPT (5.004, 5.010, 6.xxx, 7.xxx, 12.xxx, 13.xxx, 14.xxx).
  const main = dptMainType(dpt);
  if (main === 5 || main === 6 || main === 7 || main === 9 || main === 12 || main === 13 || main === 14) {
    const named = readingNameAndKey(ga, deviceName, 'sensor', 'Sensor');
    return {
      key: `sensor:${ga.address}`,
      kind: 'sensor',
      name: named.name,
      ...(named.nameKey ? { nameKey: named.nameKey } : {}),
      readOnly: true,
      deviceClass: null,
      unit: dpt === '5.004' ? '%' : null,
      matter: false,
      addresses: { valueGa: { ga: ga.address, dpt } },
    };
  }

  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Convert KnxDeviceConfig -> NativeDevice[] & readable status GAs
// ---------------------------------------------------------------------------------------------------------------

export function toNativeDevices(devices: readonly KnxDeviceConfig[]): NativeDevice[] {
  return devices.map((dev) => ({
    key: dev.key,
    name: dev.name,
    manufacturer: 'KNX',
    model: null,
    suggestedRoom: dev.suggestedRoom,
    // The group addresses are what identifies a KNX device to Home Assistant's YAML entities, which mostly have none.
    identifiers: { groupAddresses: knxGroupAddressesOf(dev).slice(0, KNX_DEVICE_GROUP_ADDRESSES_MAX) },
    capabilities: dev.capabilities.map(toNativeCapability),
  }));
}

function toNativeCapability(cap: KnxCapabilityConfig): NativeCapability {
  const meta: Partial<HouseCapabilityMeta> = {
    deviceClass: cap.deviceClass,
    unit: cap.unit,
    matter: cap.matter,
  };
  if (cap.min !== undefined) meta.min = cap.min;
  if (cap.max !== undefined) meta.max = cap.max;
  if (cap.step !== undefined) meta.step = cap.step;
  if (cap.isContact) meta.isContact = true;
  if (cap.nameKey) meta.nameKey = cap.nameKey;

  if (cap.kind === 'light') {
    // Only an absolute DPT 5.001 brightness address gives slider brightness support (3.007 alone does not).
    meta.supportsBrightness = Boolean(cap.addresses.brightnessGa);
    meta.supportsColorTemp = Boolean(cap.addresses.colorTempGa);
    meta.supportsColor = Boolean(cap.addresses.rgbGa || cap.addresses.rgbwGa);
    if (cap.addresses.rgbwGa) meta.supportsWhite = true;
    if (meta.supportsColorTemp) {
      meta.minColorTempK = 2000;
      meta.maxColorTempK = 6500;
    }
  } else if (cap.kind === 'cover') {
    meta.supportsPosition = Boolean(cap.addresses.positionGa || cap.addresses.positionStatusGa);
    meta.supportsTilt = Boolean(cap.addresses.tiltGa || cap.addresses.tiltStatusGa);
    meta.supportsStop = Boolean(cap.addresses.stopGa);
  } else if (cap.kind === 'climate' && cap.hvacModes) {
    meta.hvacModes = [...cap.hvacModes];
  }

  const haUniqueIds = knxHaUniqueIds(cap);
  return {
    key: cap.key,
    kind: cap.kind,
    name: cap.name,
    readOnly: cap.readOnly,
    meta,
    ...(haUniqueIds.length > 0 ? { haUniqueIds } : {}),
  };
}

/**
 * Returns the deduplicated list of status/sensor group addresses that should be queried via
 * GroupValue_Read at startup to fill unknown states. Prefers dedicated status addresses.
 */
export function readableAddressesOf(devices: readonly KnxDeviceConfig[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (ref: KnxAddressRef | undefined) => {
    if (ref && !seen.has(ref.ga)) {
      seen.add(ref.ga);
      out.push(ref.ga);
    }
  };

  for (const dev of devices) {
    for (const cap of dev.capabilities) {
      const a = cap.addresses;
      if (cap.kind === 'light') {
        add(a.switchStatusGa ?? a.switchGa);
        add(a.brightnessStatusGa ?? a.brightnessGa);
        add(a.colorTempStatusGa ?? a.colorTempGa);
        add(a.rgbStatusGa ?? a.rgbGa);
        add(a.rgbwStatusGa ?? a.rgbwGa);
      } else if (cap.kind === 'switch') {
        add(a.switchStatusGa ?? a.switchGa);
      } else if (cap.kind === 'cover') {
        add(a.positionStatusGa ?? a.positionGa);
        add(a.tiltStatusGa ?? a.tiltGa);
      } else if (cap.kind === 'climate') {
        add(a.temperatureGa);
        add(a.setpointStatusGa ?? a.setpointGa);
        add(a.setpointShiftStatusGa ?? a.setpointShiftGa);
        add(a.modeStatusGa ?? a.modeGa);
      } else if (cap.kind === 'sensor' || cap.kind === 'binary' || cap.kind === 'energy') {
        add(a.valueGa);
      }
    }
  }
  return out;
}
