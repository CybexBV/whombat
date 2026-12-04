/**
 * Translates Home Assistant automation and script actions (`delay`, `choose`, `if`, `repeat`,
 * `wait_for_trigger`, `wait_template`, `parallel`, `sequence`, `condition`, `stop`, `variables`,
 * `event`, `device` actions, `scene` shorthand, and `service`/`action` calls) into linear
 * `HouseAutomationAction` steps.
 */
import type { HouseActionCommand } from '../../domain/house.js';
import type { HouseHaItemKind } from '../../domain/house-ha-automations.js';
import { isWateringValveCapability } from '../automations/allowlist.js';
import {
  type HouseAutomationAction,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  type HouseHelperOperation,
  type HouseSequenceId,
  MAX_AUTOMATION_ACTIONS,
  MAX_DURATION_SECONDS,
  MAX_WAIT_SECONDS,
} from '../automations/model.js';
import { parseHaDurationSeconds } from './duration.js';
import { readHaLightValues } from './light-values.js';
import { hasTemplateSyntax } from './templates.js';
import { resolveDeviceEntity } from './translate-common.js';
import { translateHaConditions } from './translate-conditions.js';
import {
  asList,
  asRecord,
  haItemEnabled,
  parseEntityIdList,
  type TriggerConditionCollector,
} from './translate-triggers.js';
import type { HouseHaLookupIndex } from './types.js';

const MAX_STATIC_REPEAT_COUNT = 10;

/** Data keys that only say what a call targets. */
const TARGET_DATA_KEYS = new Set(['entity_id', 'device_id', 'area_id', 'floor_id', 'label_id']);

/**
 * The settings a service call may carry that Whombat carries over or names as a change (a transition). Any other
 * setting (a light's `rgbw_color` or `profile`, a fan's `percentage`, a siren's `tone`, a lock's `code`…) keeps the
 * automation in Home Assistant: leaving it out would do something else.
 */
const SERVICE_DATA_KEYS: Readonly<Record<string, readonly string[]>> = {
  'light.turn_on': [
    'brightness_pct',
    'brightness',
    'color_temp_kelvin',
    'kelvin',
    'color_temp',
    'rgb_color',
    'hs_color',
    'xy_color',
    'color_name',
    'transition',
    'effect',
    'flash',
    'brightness_step',
    'brightness_step_pct',
  ],
  'light.turn_off': ['transition', 'flash'],
  'light.toggle': ['transition'],
  'cover.set_cover_position': ['position'],
  'cover.set_cover_tilt_position': ['tilt_position'],
  'climate.set_temperature': ['temperature', 'hvac_mode'],
  'climate.set_hvac_mode': ['hvac_mode'],
  'siren.turn_on': ['duration'],
  'input_number.set_value': ['value'],
  'input_select.select_option': ['option'],
  'input_select.select_next': ['cycle'],
  'input_select.select_previous': ['cycle'],
  'timer.start': ['duration'],
  'scene.turn_on': ['transition'],
};

/** The first data key of a call that Whombat can't carry over, or null when all are known. */
function unknownServiceKey(service: string, data: Record<string, unknown>): string | null {
  const allowed = SERVICE_DATA_KEYS[service] ?? [];
  for (const key of Object.keys(data)) {
    if (TARGET_DATA_KEYS.has(key) || allowed.includes(key)) continue;
    return key;
  }
  return null;
}

/** The domain `homeassistant.turn_on` hands a call to, by the kind of thing it reaches. */
function domainOfKind(kind: HouseAutomationCapabilityInfo['kind']): string {
  return kind === 'media' ? 'media_player' : kind === 'alarm' ? 'alarm_control_panel' : kind;
}

/** What a notification may carry besides its words: who it reaches and the phone's own settings (`data`). */
const NOTIFY_KEYS = new Set(['message', 'title', 'data', 'notification_id', ...TARGET_DATA_KEYS]);

/**
 * Phone settings that only change how a notification looks or is grouped; leaving them out is named. Any other
 * setting (action buttons, a critical sound, priority, how long it lives, a picture, what a tap opens…) changes
 * what the person gets, and Whombat's alerts have nothing like it.
 */
const NOTIFY_LOOKS_ONLY = new Set(['tag', 'group', 'color', 'notification_icon', 'icon_url', 'ledColor']);

/** Messages the Home Assistant phone app takes as an order for the phone, not as words to show. */
function isPhoneCommand(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m === 'clear_notification' ||
    m === 'request_location_update' ||
    m === 'remove_channel' ||
    m === 'tts' ||
    m.startsWith('command_')
  );
}

/**
 * Whether a notification keeps its meaning as a house alert. `target` picks who gets it and `data` carries the
 * phone's settings; either is refused unless leaving it out changes nothing that matters.
 */
function checkNotifyData(
  domain: string,
  message: string,
  data: Record<string, unknown>,
): { ok: true; omitted: string[] } | { ok: false; detail: string } {
  if (domain === 'notify' && isPhoneCommand(message)) return { ok: false, detail: `message:${message}` };
  const omitted: string[] = [];
  for (const key of Object.keys(data)) {
    if (!NOTIFY_KEYS.has(key)) return { ok: false, detail: key };
  }
  // A fixed id replaces the earlier notification with the same id; Whombat adds a new alert each time.
  if (data.notification_id !== undefined && data.notification_id !== null) omitted.push('notification_id');
  if (data.data === undefined || data.data === null) return { ok: true, omitted };
  const phone = asRecord(data.data);
  if (!phone) return { ok: false, detail: 'data' };
  for (const key of Object.keys(phone)) {
    if (!NOTIFY_LOOKS_ONLY.has(key)) return { ok: false, detail: key };
    omitted.push(key);
  }
  return { ok: true, omitted };
}

export interface ActionTranslationOptions {
  /** True for top-level automation actions (allows lifting leading conditions / single-branch if/choose). */
  allowConditionLift: boolean;
  /** Mutable array of lifted conditions (only used when `allowConditionLift` is true). */
  liftedConditions?: HouseAutomationCondition[];
}

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function strList(raw: unknown): { values: string[]; templated: boolean } {
  const out: string[] = [];
  let templated = false;
  const push = (v: unknown) => {
    if (typeof v === 'string') {
      if (hasTemplateSyntax(v)) {
        templated = true;
        return;
      }
      for (const part of v.split(',')) {
        const clean = part.trim();
        if (clean && clean !== 'none') out.push(clean);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) push(item);
    }
  };
  push(raw);
  return { values: [...new Set(out)], templated };
}

function recordDep(c: TriggerConditionCollector, kind: HouseHaItemKind, haEntityId: string): void {
  c.dependencies.set(`${kind}:${haEntityId}`, { kind, haEntityId });
}

function capabilitiesForDomain(
  caps: readonly HouseAutomationCapabilityInfo[],
  domain: string,
): HouseAutomationCapabilityInfo[] {
  const dom = domain.toLowerCase();
  if (dom === 'homeassistant') {
    return caps.filter(
      (cap) =>
        cap.kind === 'light' ||
        cap.kind === 'switch' ||
        cap.kind === 'fan' ||
        cap.kind === 'media' ||
        cap.kind === 'cover' ||
        cap.kind === 'valve',
    );
  }
  if (
    dom === 'light' ||
    dom === 'switch' ||
    dom === 'fan' ||
    dom === 'cover' ||
    dom === 'climate' ||
    dom === 'lock' ||
    dom === 'valve' ||
    dom === 'button'
  ) {
    return caps.filter((cap) => cap.kind === dom);
  }
  if (dom === 'media_player') return caps.filter((cap) => cap.kind === 'media');
  if (dom === 'alarm_control_panel') return caps.filter((cap) => cap.kind === 'alarm');
  if (dom === 'siren') {
    return caps.filter(
      (cap) =>
        cap.isSiren === true ||
        cap.meta.haDomain?.toLowerCase() === 'siren' ||
        cap.meta.deviceClass?.toLowerCase() === 'siren',
    );
  }
  return [];
}

/** Resolves `target` + legacy `entity_id`/`device_id`/`area_id`/`floor_id`/`label_id` into capabilities & raw entities. */
function resolveActionTargets(
  raw: Record<string, unknown>,
  data: Record<string, unknown>,
  domain: string,
  c: TriggerConditionCollector,
): {
  capabilities: HouseAutomationCapabilityInfo[];
  rawEntityIds: string[];
  hadTarget: boolean;
} {
  const target = asRecord(raw.target) ?? {};
  const entityParsed = parseEntityIdList([target.entity_id, raw.entity_id, data.entity_id]);
  const deviceParsed = strList([target.device_id, raw.device_id, data.device_id]);
  const areaParsed = strList([target.area_id, raw.area_id, data.area_id]);
  const floorParsed = strList([target.floor_id, raw.floor_id, data.floor_id]);
  const labelParsed = strList([target.label_id, raw.label_id, data.label_id]);

  if (
    entityParsed.templated ||
    deviceParsed.templated ||
    areaParsed.templated ||
    floorParsed.templated ||
    labelParsed.templated
  ) {
    c.reasons.push({ code: 'unsupported_template', service: domain });
    return { capabilities: [], rawEntityIds: [], hadTarget: true };
  }
  if (entityParsed.all) {
    c.reasons.push({ code: 'wildcard_target_all', service: domain });
    return { capabilities: [], rawEntityIds: [], hadTarget: true };
  }

  const hadTarget =
    entityParsed.ids.length > 0 ||
    deviceParsed.values.length > 0 ||
    areaParsed.values.length > 0 ||
    floorParsed.values.length > 0 ||
    labelParsed.values.length > 0;

  const capSet = new Map<string, HouseAutomationCapabilityInfo>();
  const addCap = (cap: HouseAutomationCapabilityInfo) => {
    capSet.set(`${cap.deviceId}:${cap.capabilityId}`, cap);
  };

  for (const eid of entityParsed.ids) {
    const cap = c.index.byEntityId.get(eid);
    if (cap) {
      addCap(cap);
    } else if (
      // `homeassistant.turn_on` handles helpers, scripts and scenes itself; anywhere else they are unknown.
      domain !== 'homeassistant' ||
      !(
        eid.startsWith('input_') ||
        eid.startsWith('timer.') ||
        eid.startsWith('script.') ||
        eid.startsWith('scene.')
      )
    ) {
      c.reasons.push({
        code: 'unmapped_entity',
        entityId: eid,
        targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
      });
    }
  }

  for (const devId of deviceParsed.values) {
    const matched = capabilitiesForDomain(c.index.byHaDeviceId.get(devId) ?? [], domain);
    if (matched.length === 0) {
      c.reasons.push({ code: 'unmapped_device', entityId: devId, service: domain });
    } else {
      for (const cap of matched) addCap(cap);
    }
  }

  for (const areaId of areaParsed.values) {
    const room = c.index.roomByAreaId.get(areaId);
    if (!room) {
      c.reasons.push({
        code: 'unmapped_area',
        entityId: areaId,
        targetName: c.index.ctx.snapshotMeta?.areaNames?.[areaId] ?? areaId,
      });
      continue;
    }
    const matched = capabilitiesForDomain(c.index.byRoomId.get(room.id) ?? [], domain);
    if (matched.length === 0) {
      c.reasons.push({ code: 'unmapped_area', entityId: areaId, targetName: room.name });
      continue;
    }
    c.changes.push({
      code: 'area_target_expanded',
      entityId: areaId,
      targetName: room.name,
      count: matched.length,
    });
    for (const cap of matched) addCap(cap);
  }

  for (const floorId of floorParsed.values) {
    const group = c.index.groupByFloorId.get(floorId);
    if (!group) {
      c.reasons.push({ code: 'unmapped_area', entityId: floorId });
      continue;
    }
    const rooms = c.index.roomsByGroupId.get(group.id) ?? [];
    const matched: HouseAutomationCapabilityInfo[] = [];
    for (const r of rooms) {
      matched.push(...capabilitiesForDomain(c.index.byRoomId.get(r.id) ?? [], domain));
    }
    if (matched.length === 0) {
      c.reasons.push({ code: 'unmapped_area', entityId: floorId, targetName: group.name });
      continue;
    }
    c.changes.push({
      code: 'floor_target_expanded',
      entityId: floorId,
      targetName: group.name,
      count: matched.length,
    });
    for (const cap of matched) addCap(cap);
  }

  for (const labelId of labelParsed.values) {
    const meta = c.index.ctx.snapshotMeta;
    const labelEids = new Set<string>();
    if (meta) {
      for (const [eid, lbls] of Object.entries(meta.entityLabels ?? {})) {
        if (lbls.includes(labelId)) labelEids.add(eid.toLowerCase());
      }
      for (const [aid, lbls] of Object.entries(meta.areaLabels ?? {})) {
        if (!lbls.includes(labelId)) continue;
        const room = c.index.roomByAreaId.get(aid);
        if (!room) continue;
        for (const cap of capabilitiesForDomain(c.index.byRoomId.get(room.id) ?? [], domain)) {
          if (cap.entityId) labelEids.add(cap.entityId.toLowerCase());
        }
      }
      for (const [haDevId, lbls] of Object.entries(meta.deviceLabels ?? {})) {
        if (!lbls.includes(labelId)) continue;
        for (const cap of capabilitiesForDomain(c.index.byHaDeviceId.get(haDevId) ?? [], domain)) {
          if (cap.entityId) labelEids.add(cap.entityId.toLowerCase());
        }
      }
    }
    const matched = [...labelEids]
      .map((eid) => c.index.byEntityId.get(eid))
      .filter((x): x is HouseAutomationCapabilityInfo => Boolean(x));
    const filtered = capabilitiesForDomain(matched, domain);
    if (filtered.length === 0) {
      c.reasons.push({ code: 'unmapped_entity', entityId: `label:${labelId}` });
      continue;
    }
    c.changes.push({ code: 'label_target_expanded', entityId: labelId, count: filtered.length });
    for (const cap of filtered) addCap(cap);
  }

  return {
    capabilities: [...capSet.values()],
    rawEntityIds: entityParsed.ids,
    hadTarget,
  };
}

function buildLightTurnOnCommand(
  data: Record<string, unknown>,
  entityId: string | undefined,
  targetName: string,
  c: TriggerConditionCollector,
): HouseActionCommand | null {
  if (hasTemplateSyntax(data)) {
    c.reasons.push({ code: 'unsupported_template', service: 'light.turn_on', entityId });
    return null;
  }

  if (typeof data.effect === 'string' && data.effect.trim() && data.effect.trim().toLowerCase() !== 'none') {
    c.reasons.push({
      code: 'unsupported_service_option',
      service: 'light.turn_on',
      entityId,
      targetName,
      detail: `effect:${data.effect.trim().slice(0, 40)}`,
    });
    return null;
  }
  if (data.flash !== undefined && data.flash !== null) {
    c.reasons.push({
      code: 'unsupported_service_option',
      service: 'light.turn_on',
      entityId,
      targetName,
      detail: 'flash',
    });
    return null;
  }
  if (data.brightness_step !== undefined || data.brightness_step_pct !== undefined) {
    c.reasons.push({
      code: 'unsupported_service_option',
      service: 'light.turn_on',
      entityId,
      targetName,
      detail: 'brightness_step',
    });
    return null;
  }

  const read = readHaLightValues(data, 'call');
  if (!read.ok) {
    c.reasons.push({
      code: 'unsupported_service_option',
      service: 'light.turn_on',
      entityId,
      targetName,
      detail: read.detail,
    });
    return null;
  }
  const { brightness, rounded, colorTempK, rgb } = read.values;
  const cmd: Extract<HouseActionCommand, { kind: 'turn_on' }> = { kind: 'turn_on' };
  if (brightness !== undefined) cmd.brightness = brightness;
  if (colorTempK !== undefined) cmd.colorTempK = colorTempK;
  if (rgb) cmd.rgb = rgb;
  if (rounded) c.changes.push({ code: 'brightness_rounded', entityId, targetName, ...rounded });

  if (data.transition !== undefined && data.transition !== null) {
    c.changes.push({
      code: 'light_transition_omitted',
      entityId,
      targetName,
      from: String(data.transition),
    });
  }
  return cmd;
}

function translateHelperService(
  domain: string,
  service: string,
  rawEntityIds: readonly string[],
  data: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseAutomationAction[] {
  if (hasTemplateSyntax(data)) {
    c.reasons.push({ code: 'unsupported_template', service: `${domain}.${service}` });
    return [];
  }
  if (rawEntityIds.length === 0) {
    c.reasons.push({ code: 'unsupported_service', service: `${domain}.${service}` });
    return [];
  }
  const extraKey = unknownServiceKey(`${domain}.${service}`, data);
  if (extraKey) {
    c.reasons.push({ code: 'unsupported_service_option', service: `${domain}.${service}`, detail: extraKey });
    return [];
  }

  const out: HouseAutomationAction[] = [];
  for (const eid of rawEntityIds) {
    const h = c.index.helperByEntityId.get(eid);
    if (!h) {
      c.reasons.push({ code: 'unmapped_entity', entityId: eid, service: `${domain}.${service}` });
      continue;
    }
    recordDep(c, 'helper', eid);
    if (!h.definition) {
      c.reasons.push({ code: 'dependency_stays_in_ha', entityId: eid, targetName: h.name });
      continue;
    }

    let op: HouseHelperOperation | null = null;
    if (domain === 'input_boolean' && h.definition.kind === 'mode') {
      if (service === 'turn_on') op = { op: 'mode_on' };
      else if (service === 'turn_off') op = { op: 'mode_off' };
      else if (service === 'toggle') op = { op: 'mode_toggle' };
    } else if (domain === 'input_number' && h.definition.kind === 'number') {
      if (service === 'set_value') {
        const val = finiteNum(data.value);
        if (val !== null) op = { op: 'number_set', value: val };
      } else if (service === 'increment') {
        op = { op: 'number_increment' };
      } else if (service === 'decrement') {
        op = { op: 'number_decrement' };
      }
    } else if (domain === 'input_select' && h.definition.kind === 'mode' && h.selectOptionMap) {
      if (service === 'select_option' && typeof data.option === 'string') {
        const opt = data.option.trim().toLowerCase();
        if (opt === h.selectOptionMap.on.toLowerCase()) op = { op: 'mode_on' };
        else if (opt === h.selectOptionMap.off.toLowerCase()) op = { op: 'mode_off' };
      } else if (service === 'select_next' || service === 'select_previous') {
        // With two options, next and previous swap them, unless `cycle: false` stops at the end.
        if (data.cycle === undefined || data.cycle === true) op = { op: 'mode_toggle' };
      } else if (service === 'select_first' || service === 'select_last') {
        // By position in Home Assistant's list, whichever of the two that is.
        const map = h.selectOptionMap;
        const wantFirst = service === 'select_first';
        const firstIsOn = map.first.toLowerCase() === map.on.toLowerCase();
        op = wantFirst === firstIsOn ? { op: 'mode_on' } : { op: 'mode_off' };
      }
    } else if (domain === 'timer' && h.definition.kind === 'timer') {
      if (service === 'start') {
        let durationSeconds: number | undefined;
        if (data.duration !== undefined && data.duration !== null && data.duration !== '') {
          const parsed = parseHaDurationSeconds(data.duration);
          // Home Assistant starts a timer given a duration of zero with its own duration.
          const zero = parsed.ok && parsed.seconds === 0 && !parsed.rounded;
          if (!zero && (!parsed.ok || parsed.seconds < 1 || parsed.seconds > MAX_DURATION_SECONDS)) {
            c.reasons.push({
              code: !parsed.ok && parsed.templated ? 'unsupported_template' : 'duration_out_of_range',
              entityId: eid,
              targetName: h.name,
            });
            continue;
          }
          if (!zero && parsed.ok) durationSeconds = parsed.seconds;
        }
        op = { op: 'timer_start', ...(durationSeconds !== undefined ? { durationSeconds } : {}) };
      } else if (service === 'pause') {
        op = { op: 'timer_pause' };
      } else if (service === 'cancel') {
        op = { op: 'timer_cancel' };
      } else if (service === 'finish') {
        op = { op: 'timer_finish' };
      }
    }

    if (!op) {
      c.reasons.push({
        code: 'unsupported_service',
        service: `${domain}.${service}`,
        entityId: eid,
        targetName: h.name,
      });
      continue;
    }

    out.push({
      kind: 'helper',
      helperId: h.definition.id,
      operation: op,
      onError: 'stop',
    });
  }
  return out;
}

function translateCapabilityService(
  domain: string,
  service: string,
  caps: readonly HouseAutomationCapabilityInfo[],
  data: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseAutomationAction[] {
  const fullService = `${domain}.${service}`;
  if (hasTemplateSyntax(data)) {
    c.reasons.push({ code: 'unsupported_template', service: fullService });
    return [];
  }

  const out: HouseAutomationAction[] = [];

  for (const cap of caps) {
    const eid = cap.entityId ?? undefined;
    let command: HouseActionCommand | null = null;
    let durationSeconds: number | undefined;

    const effectiveService =
      domain === 'homeassistant' ? `${domainOfKind(cap.kind)}.${service}` : fullService;
    const extraKey = unknownServiceKey(effectiveService, data);
    if (extraKey) {
      c.reasons.push({
        code: 'unsupported_service_option',
        service: fullService,
        entityId: eid,
        targetName: cap.deviceName,
        detail: extraKey,
      });
      continue;
    }
    if (service !== 'turn_on' && data.transition !== undefined && data.transition !== null) {
      c.changes.push({
        code: 'light_transition_omitted',
        entityId: eid,
        targetName: cap.deviceName,
        from: String(data.transition),
      });
    }
    if (service === 'turn_off' && data.flash !== undefined && data.flash !== null) {
      c.reasons.push({
        code: 'unsupported_service_option',
        service: fullService,
        entityId: eid,
        targetName: cap.deviceName,
        detail: 'flash',
      });
      continue;
    }

    if (domain === 'light' || (domain === 'homeassistant' && cap.kind === 'light')) {
      if (service === 'turn_on') command = buildLightTurnOnCommand(data, eid, cap.deviceName, c);
      else if (service === 'turn_off') command = { kind: 'turn_off' };
      else if (service === 'toggle') command = { kind: 'toggle' };
    } else if (
      domain === 'switch' ||
      domain === 'fan' ||
      domain === 'media_player' ||
      (domain === 'homeassistant' && (cap.kind === 'switch' || cap.kind === 'fan' || cap.kind === 'media'))
    ) {
      if (service === 'turn_on') command = { kind: 'turn_on' };
      else if (service === 'turn_off') command = { kind: 'turn_off' };
      else if (service === 'toggle') command = { kind: 'toggle' };
    } else if (domain === 'cover' || (domain === 'homeassistant' && cap.kind === 'cover')) {
      if (service === 'open_cover' || service === 'turn_on') {
        command =
          cap.meta.doorKind === 'cover'
            ? { kind: 'door', command: 'open' }
            : { kind: 'set_cover', command: 'open' };
      } else if (service === 'close_cover' || service === 'turn_off') {
        command =
          cap.meta.doorKind === 'cover'
            ? { kind: 'door', command: 'close' }
            : { kind: 'set_cover', command: 'close' };
      } else if (service === 'stop_cover') {
        command =
          cap.meta.doorKind === 'cover'
            ? { kind: 'door', command: 'stop' }
            : { kind: 'set_cover', command: 'stop' };
      } else if (service === 'set_cover_position') {
        const pos = finiteNum(data.position);
        if (pos !== null && pos >= 0 && pos <= 100) {
          command = { kind: 'set_cover', position: Math.round(pos) };
        }
      } else if (service === 'set_cover_tilt_position') {
        const tilt = finiteNum(data.tilt_position);
        if (tilt !== null && tilt >= 0 && tilt <= 100) {
          command = { kind: 'set_cover', tilt: Math.round(tilt) };
        }
      } else if (service === 'open_cover_tilt') {
        command = { kind: 'set_cover', tilt: 100 };
      } else if (service === 'close_cover_tilt') {
        command = { kind: 'set_cover', tilt: 0 };
      }
    } else if (domain === 'climate') {
      if (service === 'set_temperature') {
        const temp = finiteNum(data.temperature);
        if (temp !== null && temp >= -40 && temp <= 150) {
          if (typeof data.hvac_mode === 'string' && data.hvac_mode.trim()) {
            // Setting HVAC mode alongside temperature is refused by HOU-40 (mode is owner-only).
            command = { kind: 'set_climate_mode', mode: data.hvac_mode.trim().slice(0, 40) };
          } else {
            command = { kind: 'set_temperature', temperature: temp };
          }
        }
      } else if (service === 'set_hvac_mode') {
        const mode = typeof data.hvac_mode === 'string' ? data.hvac_mode.trim() : 'off';
        command = { kind: 'set_climate_mode', mode: mode.slice(0, 40) || 'off' };
      } else if (service === 'turn_off') {
        command = { kind: 'set_climate_mode', mode: 'off' };
      } else if (service === 'turn_on') {
        command = { kind: 'set_climate_mode', mode: 'heat' };
      }
    } else if (domain === 'lock') {
      if (service === 'lock') command = { kind: 'door', command: 'lock' };
      else if (service === 'unlock' || service === 'open') command = { kind: 'door', command: 'unlock' };
    } else if (domain === 'alarm_control_panel') {
      if (service === 'alarm_arm_home') command = { kind: 'door', command: 'arm_home' };
      else if (service === 'alarm_arm_away') command = { kind: 'door', command: 'arm_away' };
      else if (service === 'alarm_disarm') command = { kind: 'door', command: 'disarm' };
    } else if (domain === 'valve' || (domain === 'homeassistant' && cap.kind === 'valve')) {
      if (service === 'open_valve' || service === 'turn_on') {
        command = { kind: 'turn_on' };
        if (data.duration !== undefined && data.duration !== null) {
          const parsed = parseHaDurationSeconds(data.duration);
          if (parsed.ok && parsed.seconds >= 1 && parsed.seconds <= MAX_DURATION_SECONDS) {
            durationSeconds = parsed.seconds;
          }
        }
      } else if (service === 'close_valve' || service === 'turn_off') {
        command = { kind: 'turn_off' };
      }
    } else if (domain === 'siren') {
      if (service === 'turn_on') {
        command = { kind: 'turn_on' };
        if (data.duration !== undefined && data.duration !== null) {
          const parsed = parseHaDurationSeconds(data.duration);
          if (!parsed.ok || parsed.seconds < 1 || parsed.seconds > MAX_DURATION_SECONDS) {
            c.reasons.push({
              code: 'duration_out_of_range',
              service: fullService,
              entityId: eid,
              targetName: cap.deviceName,
            });
            continue;
          }
          durationSeconds = parsed.seconds;
        }
      } else if (service === 'turn_off') {
        command = { kind: 'turn_off' };
      }
    } else if (domain === 'button' || domain === 'input_button') {
      if (service === 'press') command = { kind: 'press' };
    }

    if (!command) {
      // Only push unsupported_service if buildLightTurnOnCommand didn't already push a specific refusal.
      if (!(domain === 'light' && service === 'turn_on')) {
        c.reasons.push({
          code: 'unsupported_service',
          service: fullService,
          entityId: eid,
          targetName: cap.deviceName,
        });
      }
      continue;
    }

    out.push({
      kind: 'capability',
      deviceId: cap.deviceId,
      capabilityId: cap.capabilityId,
      command,
      ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      onError: 'stop',
      skipUnavailable: true,
    });
  }

  return out;
}

/** Keys every device action has; the rest are its settings. */
const DEVICE_ACTION_BASE_KEYS = new Set([
  'device_id',
  'domain',
  'entity_id',
  'type',
  'metadata',
  'alias',
  'enabled',
  'continue_on_error',
]);

/** Settings a device action may carry per type, and the service key each becomes. */
const DEVICE_ACTION_SETTINGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  turn_on: { brightness_pct: 'brightness_pct', flash: 'flash' },
  set_position: { position: 'position' },
  // Home Assistant's cover tilt action keeps its value under `position` too.
  set_tilt_position: { position: 'tilt_position' },
  set_hvac_mode: { hvac_mode: 'hvac_mode' },
};

function translateDeviceAction(
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseAutomationAction[] {
  const devId = typeof raw.device_id === 'string' ? raw.device_id.trim() : undefined;
  const eid = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : undefined;
  const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
  const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';

  const cap = resolveDeviceEntity(c, eid, devId, `${domain}:${type}`.slice(0, 80));
  if (!cap) return [];
  if (capabilitiesForDomain([cap], domain).length === 0) {
    c.reasons.push({
      code: 'unsupported_service',
      service: `${domain}:${type}`,
      entityId: cap.entityId ?? undefined,
      targetName: cap.deviceName,
    });
    return [];
  }

  const settings = DEVICE_ACTION_SETTINGS[type] ?? {};
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (DEVICE_ACTION_BASE_KEYS.has(key)) continue;
    const serviceKey = settings[key];
    if (!serviceKey) {
      c.reasons.push({
        code: 'unsupported_service_option',
        service: `${domain}:${type}`,
        entityId: cap.entityId ?? undefined,
        targetName: cap.deviceName,
        detail: key.slice(0, 80),
      });
      return [];
    }
    data[serviceKey] = value;
  }

  const serviceByType: Readonly<Record<string, string>> = {
    turn_on: 'turn_on',
    turn_off: 'turn_off',
    toggle: 'toggle',
    open: domain === 'cover' ? 'open_cover' : domain === 'lock' ? 'open' : 'open_valve',
    close: domain === 'cover' ? 'close_cover' : 'close_valve',
    stop: 'stop_cover',
    set_position: 'set_cover_position',
    set_tilt_position: 'set_cover_tilt_position',
    lock: 'lock',
    unlock: 'unlock',
    arm_home: 'alarm_arm_home',
    arm_away: 'alarm_arm_away',
    disarm: 'alarm_disarm',
    press: 'press',
    set_hvac_mode: 'set_hvac_mode',
  };
  const service = serviceByType[type];
  if (!service) {
    c.reasons.push({
      code: 'unsupported_service',
      service: `${domain}:${type}`,
      entityId: cap.entityId ?? undefined,
      targetName: cap.deviceName,
    });
    return [];
  }
  return translateCapabilityService(domain, service, [cap], data, c);
}

function translateServiceAction(
  raw: Record<string, unknown>,
  serviceName: string,
  c: TriggerConditionCollector,
): HouseAutomationAction[] {
  if (hasTemplateSyntax(serviceName)) {
    c.reasons.push({ code: 'unsupported_template', service: serviceName.slice(0, 120) });
    return [];
  }
  const clean = serviceName.trim().toLowerCase();
  const dot = clean.indexOf('.');
  if (dot <= 0) {
    c.reasons.push({ code: 'unsupported_service', service: clean });
    return [];
  }
  const domain = clean.slice(0, dot);
  const service = clean.slice(dot + 1);
  const data = asRecord(raw.data) ?? asRecord(raw.data_template) ?? {};
  if ('data_template' in raw && hasTemplateSyntax(raw.data_template)) {
    c.reasons.push({ code: 'unsupported_template', service: clean });
    return [];
  }

  // Notifications -> Whombat House alert notice (`HouseNotifyAction`)
  if (domain === 'notify' || (domain === 'persistent_notification' && service === 'create')) {
    if (hasTemplateSyntax(data)) {
      c.reasons.push({ code: 'unsupported_template', service: clean });
      return [];
    }
    const msg = typeof data.message === 'string' ? data.message.trim() : '';
    const title = typeof data.title === 'string' ? data.title.trim() : undefined;
    if (!msg) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    const notifyCheck = checkNotifyData(domain, msg, data);
    if (!notifyCheck.ok) {
      c.reasons.push({
        code: 'unsupported_service_option',
        service: clean,
        detail: notifyCheck.detail.slice(0, 80),
      });
      return [];
    }
    c.changes.push({
      code: 'notify_routed_to_house_alerts',
      from: clean,
    });
    if (notifyCheck.omitted.length > 0) {
      c.changes.push({ code: 'notify_detail_omitted', names: notifyCheck.omitted.slice(0, 12) });
    }
    return [
      {
        kind: 'notify',
        ...(title ? { title: title.slice(0, 120) } : {}),
        message: msg.slice(0, 500),
        severity: 'alert',
      },
    ];
  }

  // Script calls: `script.turn_on` or direct `script.<slug>`
  if (domain === 'script') {
    const scriptEntityIds =
      service === 'turn_on'
        ? parseEntityIdList([asRecord(raw.target)?.entity_id, raw.entity_id, data.entity_id]).ids
        : service === 'turn_off' || service === 'reload' || service === 'toggle'
          ? []
          : [`script.${service}`];
    if (scriptEntityIds.length === 0) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    if (hasTemplateSyntax(data)) {
      c.reasons.push({ code: 'unsupported_template', service: clean });
      return [];
    }
    // Values handed to a script (`variables`, or its fields on a direct call) aren't carried over.
    const extraKey = unknownServiceKey(clean, data);
    if (extraKey) {
      c.reasons.push({ code: 'unsupported_service_option', service: clean, detail: extraKey.slice(0, 80) });
      return [];
    }
    const out: HouseAutomationAction[] = [];
    for (const seid of scriptEntityIds) {
      const tr = c.index.scriptByEntityId.get(seid);
      if (!tr) {
        c.reasons.push({
          code: 'allowlist_refused',
          allowlistCode: 'ha_scene_or_script_not_allowed',
          entityId: seid,
          service: clean,
        });
        continue;
      }
      recordDep(c, 'script', seid);
      if (!tr.sequence) {
        c.reasons.push({ code: 'dependency_stays_in_ha', entityId: seid, targetName: tr.name });
        continue;
      }
      if (service === 'turn_on') {
        // Home Assistant starts the script and goes on without waiting, and its errors don't reach the caller;
        // Whombat runs it in line, which is checked against what follows once the whole list is known.
        const step: HouseAutomationAction = {
          kind: 'sequence',
          sequenceId: tr.sequence.id,
          onError: 'continue',
        };
        c.startedScripts?.add(step);
        out.push(step);
      } else {
        out.push({ kind: 'sequence', sequenceId: tr.sequence.id, onError: 'stop' });
      }
    }
    return out;
  }

  // Scene activation: `scene.turn_on`
  if (domain === 'scene') {
    if (service !== 'turn_on') {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    const sceneIds = parseEntityIdList([asRecord(raw.target)?.entity_id, raw.entity_id, data.entity_id]);
    if (sceneIds.templated) {
      c.reasons.push({ code: 'unsupported_template', service: clean });
      return [];
    }
    if (sceneIds.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    const extraKey = unknownServiceKey(clean, data);
    if (extraKey) {
      c.reasons.push({ code: 'unsupported_service_option', service: clean, detail: extraKey.slice(0, 80) });
      return [];
    }
    const out: HouseAutomationAction[] = [];
    for (const scid of sceneIds.ids) {
      const tr = c.index.sceneByEntityId.get(scid);
      if (!tr) {
        c.reasons.push({
          code: 'allowlist_refused',
          allowlistCode: 'ha_scene_or_script_not_allowed',
          entityId: scid,
          service: clean,
        });
        continue;
      }
      recordDep(c, 'scene', scid);
      if (!tr.scene) {
        c.reasons.push({ code: 'dependency_stays_in_ha', entityId: scid, targetName: tr.name });
        continue;
      }
      if (data.transition !== undefined && data.transition !== null) {
        c.changes.push({
          code: 'light_transition_omitted',
          entityId: scid,
          targetName: tr.name,
          from: String(data.transition),
        });
      }
      out.push({ kind: 'scene', sceneId: tr.scene.id, onError: 'stop', skipUnavailable: true });
    }
    return out;
  }

  // Helper services
  if (
    domain === 'input_boolean' ||
    domain === 'input_number' ||
    domain === 'input_select' ||
    domain === 'timer'
  ) {
    const eids = parseEntityIdList([asRecord(raw.target)?.entity_id, raw.entity_id, data.entity_id]);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template', service: clean });
      return [];
    }
    return translateHelperService(domain, service, eids.ids, data, c);
  }

  // `homeassistant.turn_on` / `turn_off` / `toggle` may target helpers, scripts, scenes, or devices
  if (
    domain === 'homeassistant' &&
    (service === 'turn_on' || service === 'turn_off' || service === 'toggle')
  ) {
    const resolved = resolveActionTargets(raw, data, domain, c);
    const out: HouseAutomationAction[] = [];
    if (resolved.capabilities.length > 0) {
      out.push(...translateCapabilityService(domain, service, resolved.capabilities, data, c));
    }
    const helperEids = resolved.rawEntityIds.filter((id) => id.startsWith('input_boolean.'));
    if (helperEids.length > 0) {
      out.push(...translateHelperService('input_boolean', service, helperEids, data, c));
    }
    const scriptEids = resolved.rawEntityIds.filter((id) => id.startsWith('script.'));
    if (scriptEids.length > 0 && service === 'turn_on') {
      out.push(...translateServiceAction({ entity_id: scriptEids }, 'script.turn_on', c));
    }
    const sceneEids = resolved.rawEntityIds.filter((id) => id.startsWith('scene.'));
    if (sceneEids.length > 0 && service === 'turn_on') {
      out.push(...translateServiceAction({ entity_id: sceneEids }, 'scene.turn_on', c));
    }
    // Whatever else it names (another helper kind, or a script or scene with turn_off/toggle) has no house
    // action; leaving it out silently would change what the automation does.
    for (const eid of resolved.rawEntityIds) {
      if (c.index.byEntityId.has(eid) || eid.startsWith('input_boolean.')) continue;
      if ((eid.startsWith('script.') || eid.startsWith('scene.')) && service === 'turn_on') continue;
      if (
        eid.startsWith('input_') ||
        eid.startsWith('timer.') ||
        eid.startsWith('script.') ||
        eid.startsWith('scene.')
      ) {
        c.reasons.push({ code: 'unsupported_service', service: clean, entityId: eid });
      }
    }
    if (!resolved.hadTarget) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
    }
    return out;
  }

  // Device capability services
  const capDomains = new Set([
    'light',
    'switch',
    'fan',
    'cover',
    'climate',
    'media_player',
    'lock',
    'alarm_control_panel',
    'valve',
    'siren',
    'button',
    'input_button',
  ]);
  if (capDomains.has(domain)) {
    const resolved = resolveActionTargets(raw, data, domain, c);
    if (!resolved.hadTarget) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    if (resolved.capabilities.length === 0) return [];
    return translateCapabilityService(domain, service, resolved.capabilities, data, c);
  }

  c.reasons.push({ code: 'unsupported_service', service: clean });
  return [];
}

/**
 * Collapses the common Home Assistant watering idiom `[valve open, delay D, valve close]` on the same
 * watering valve into a single bounded `HouseCapabilityAction { command: turn_on, durationSeconds: D }`
 * so HOU-40's watering-deadline requirement succeeds cleanly.
 */
function collapseWateringValveTriplets(
  steps: HouseAutomationAction[],
  index: HouseHaLookupIndex,
): HouseAutomationAction[] {
  const out: HouseAutomationAction[] = [];
  for (let i = 0; i < steps.length; i++) {
    const cur = steps[i] as HouseAutomationAction;
    const next1 = steps[i + 1];
    const next2 = steps[i + 2];
    if (
      cur.kind === 'capability' &&
      cur.command.kind === 'turn_on' &&
      cur.durationSeconds === undefined &&
      next1?.kind === 'wait' &&
      next2?.kind === 'capability' &&
      next2.command.kind === 'turn_off' &&
      next2.deviceId === cur.deviceId &&
      next2.capabilityId === cur.capabilityId
    ) {
      const cap = index.allowlistLookup.getCapability(cur.deviceId, cur.capabilityId);
      if (cap && isWateringValveCapability(cap)) {
        out.push({ ...cur, durationSeconds: next1.seconds });
        i += 2;
        continue;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Whether Home Assistant goes on after this action fails (`continue_on_error: true`); it stops otherwise. Null when
 * that can't be known ahead (a template), which keeps the automation there.
 */
function continueOnError(raw: Record<string, unknown>, c: TriggerConditionCollector): boolean | null {
  const flag = raw.continue_on_error;
  if (flag === undefined || flag === null || flag === false || flag === 'false') return false;
  if (flag === true || flag === 'true') return true;
  c.reasons.push({ code: 'unsupported_template', platform: 'continue_on_error' });
  return null;
}

function isContainerAction(raw: Record<string, unknown>): boolean {
  return (
    'if' in raw ||
    'choose' in raw ||
    'repeat' in raw ||
    'parallel' in raw ||
    ('sequence' in raw && !('action' in raw) && !('service' in raw))
  );
}

/** Marks the steps made from one action as going on after a failure, as Home Assistant's original does. */
function keepGoingFrom(out: HouseAutomationAction[], firstNew: number): void {
  for (let i = firstNew; i < out.length; i++) {
    const step = out[i];
    if (step && 'onError' in step) step.onError = 'continue';
  }
}

/** True when the sequence (or one it runs) waits somewhere. */
function sequenceWaits(sequenceId: HouseSequenceId, index: HouseHaLookupIndex, seen: Set<string>): boolean {
  if (seen.has(sequenceId)) return false;
  seen.add(sequenceId);
  const seq = index.scriptById.get(sequenceId as HouseSequenceId)?.sequence;
  if (!seq) return false;
  return seq.steps.some(
    (step) =>
      step.kind === 'wait' || (step.kind === 'sequence' && sequenceWaits(step.sequenceId, index, seen)),
  );
}

/**
 * True when a step of the sequence (or of one it runs) stops on failure. In Whombat that ends the run that started
 * the sequence too, whatever that run's own step says.
 */
function sequenceCanStop(sequenceId: HouseSequenceId, index: HouseHaLookupIndex, seen: Set<string>): boolean {
  if (seen.has(sequenceId)) return false;
  seen.add(sequenceId);
  const seq = index.scriptById.get(sequenceId as HouseSequenceId)?.sequence;
  if (!seq) return true;
  return seq.steps.some(
    (step) =>
      ('onError' in step && step.onError === 'stop') ||
      (step.kind === 'sequence' && sequenceCanStop(step.sequenceId, index, seen)),
  );
}

/**
 * Settles each `script.turn_on` once the whole step list is known. Home Assistant goes on right away, and a failure
 * inside the script never reaches the caller, while Whombat runs the script in line: harmless (a listed change) when
 * nothing follows it, or when the script neither waits (the timing of what follows would shift) nor can stop on a
 * failure (that would end the rest of the run too). Otherwise it stays in Home Assistant.
 */
export function settleStartedScripts(
  steps: readonly HouseAutomationAction[],
  c: TriggerConditionCollector,
): void {
  const started = c.startedScripts;
  if (!started || started.size === 0) return;
  const done = new Set<string>();
  steps.forEach((step, i) => {
    if (step.kind !== 'sequence' || !started.has(step)) return;
    const tr = c.index.scriptById.get(step.sequenceId);
    const target = { entityId: tr?.haEntityId, targetName: tr?.name };
    const stepsFollow = i < steps.length - 1;
    if (stepsFollow && sequenceWaits(step.sequenceId, c.index, new Set())) {
      c.reasons.push({ code: 'script_start_waits', ...target });
    } else if (stepsFollow && sequenceCanStop(step.sequenceId, c.index, new Set())) {
      c.reasons.push({ code: 'script_start_can_stop', ...target });
    } else if (!done.has(step.sequenceId)) {
      done.add(step.sequenceId);
      c.changes.push({ code: 'script_started_in_line', ...target });
    }
  });
}

export function translateHaActions(
  rawActions: unknown,
  c: TriggerConditionCollector,
  opts: ActionTranslationOptions,
): HouseAutomationAction[] {
  const list = asList(rawActions);
  if (list.length === 0) {
    c.reasons.push({ code: 'empty_actions' });
    return [];
  }

  const out: HouseAutomationAction[] = [];
  let hadSideEffectOrWait = false;

  // `canLift`: a check here may become one of the automation's conditions. Only while nothing has happened yet and
  // the check would end the whole run in Home Assistant too: a check inside a nested block that isn't the
  // automation's only step ends just that block there.
  const walkList = (items: unknown[], isRoot: boolean, depth: number, canLift: boolean) => {
    if (depth > 8) {
      c.reasons.push({ code: 'unsupported_action', detail: 'nesting_too_deep' });
      return;
    }

    for (let idx = 0; idx < items.length; idx++) {
      const raw = asRecord(items[idx]);
      if (!raw) {
        c.reasons.push({ code: 'unsupported_action' });
        continue;
      }
      // Home Assistant skips an action marked `enabled: false`.
      if (!haItemEnabled(raw, c)) continue;

      const keepGoing = continueOnError(raw, c);
      if (keepGoing === null) continue;
      if (keepGoing && isContainerAction(raw)) {
        // Home Assistant would leave the block at its first failure and go on after it; Whombat can't.
        c.reasons.push({ code: 'unsupported_action', platform: 'continue_on_error' });
        continue;
      }
      const firstNew = out.length;

      // 1. Wait for trigger / wait template -> stays in HA
      if ('wait_for_trigger' in raw) {
        c.reasons.push({ code: 'unsupported_action_wait_for_trigger' });
        continue;
      }
      if ('wait_template' in raw) {
        c.reasons.push({ code: 'unsupported_action_wait_template' });
        continue;
      }

      // 2. Stop / Variables / Fire custom event -> stays in HA
      if ('stop' in raw) {
        c.reasons.push({ code: 'unsupported_action_stop' });
        continue;
      }
      if ('variables' in raw) {
        c.reasons.push({ code: 'unsupported_action_variables' });
        continue;
      }
      if ('event' in raw && !('action' in raw) && !('service' in raw)) {
        c.reasons.push({ code: 'unsupported_action_event', platform: String(raw.event).slice(0, 80) });
        continue;
      }

      // 3. Delay -> `HouseWaitAction`
      if ('delay' in raw) {
        const parsed = parseHaDurationSeconds(raw.delay);
        if (!parsed.ok) {
          c.reasons.push({
            code: parsed.templated ? 'unsupported_template' : 'duration_out_of_range',
            platform: 'delay',
          });
          continue;
        }
        // A wait of zero (the editor's empty duration) waits for nothing.
        if (parsed.seconds === 0 && !parsed.rounded) continue;
        if (parsed.seconds < 1 || parsed.seconds > MAX_WAIT_SECONDS) {
          c.reasons.push({
            code: 'duration_out_of_range',
            platform: 'delay',
            detail: String(parsed.seconds),
          });
          continue;
        }
        if (parsed.rounded) {
          c.changes.push({ code: 'delay_rounded' });
        }
        hadSideEffectOrWait = true;
        out.push({ kind: 'wait', seconds: parsed.seconds });
        continue;
      }

      // 4. Inline `condition` step (only liftable before any action/wait at top level of an automation)
      if ('condition' in raw && !('action' in raw) && !('service' in raw) && !('choose' in raw)) {
        if (canLift && opts.liftedConditions && !hadSideEffectOrWait) {
          const lifted = translateHaConditions([raw], c);
          opts.liftedConditions.push(...lifted);
          continue;
        }
        c.reasons.push({ code: 'mid_sequence_condition' });
        continue;
      }

      // 5. `if` / `then` / `else`
      if ('if' in raw) {
        const hasElse = asList(raw.else).length > 0;
        const liftedTarget = opts.liftedConditions;
        if (
          isRoot &&
          canLift &&
          liftedTarget !== undefined &&
          !hadSideEffectOrWait &&
          !hasElse &&
          items.length === 1
        ) {
          const lifted = translateHaConditions(raw.if, c);
          liftedTarget.push(...lifted);
          c.changes.push({ code: 'single_branch_flattened', from: 'if' });
          walkList(asList(raw.then), false, depth + 1, canLift);
          continue;
        }
        c.reasons.push({ code: 'unsupported_action_if_else' });
        continue;
      }

      // 6. `choose`
      if ('choose' in raw) {
        const branches = asList(raw.choose);
        const hasDefault = asList(raw.default).length > 0;
        const liftedTarget = opts.liftedConditions;
        if (
          isRoot &&
          canLift &&
          liftedTarget !== undefined &&
          !hadSideEffectOrWait &&
          !hasDefault &&
          branches.length === 1 &&
          items.length === 1
        ) {
          const branch = asRecord(branches[0]);
          if (branch) {
            const lifted = translateHaConditions(branch.conditions, c);
            liftedTarget.push(...lifted);
            c.changes.push({ code: 'single_branch_flattened', from: 'choose' });
            walkList(asList(branch.sequence), false, depth + 1, canLift);
            continue;
          }
        }
        c.reasons.push({ code: 'unsupported_action_choose', detail: String(branches.length) });
        continue;
      }

      // 7. `repeat`
      if ('repeat' in raw) {
        const rep = asRecord(raw.repeat);
        if (!rep || 'while' in rep || 'until' in rep || 'for_each' in rep) {
          c.reasons.push({ code: 'unsupported_action_repeat' });
          continue;
        }
        if (hasTemplateSyntax(rep.count)) {
          c.reasons.push({ code: 'unsupported_template', platform: 'repeat' });
          continue;
        }
        const count = finiteNum(rep.count);
        if (count === null || !Number.isInteger(count) || count < 1 || count > MAX_STATIC_REPEAT_COUNT) {
          c.reasons.push({
            code: 'unsupported_action_repeat',
            detail: count !== null ? String(count) : undefined,
          });
          continue;
        }
        const subCollector: TriggerConditionCollector = {
          index: c.index,
          changes: [],
          reasons: [],
          dependencies: c.dependencies,
          startedScripts: c.startedScripts,
        };
        const subSteps = translateHaActions(rep.sequence, subCollector, { allowConditionLift: false });
        c.reasons.push(...subCollector.reasons);
        c.changes.push(...subCollector.changes);
        if (subCollector.reasons.length > 0 || subSteps.length === 0) continue;
        if (out.length + subSteps.length * count > MAX_AUTOMATION_ACTIONS) {
          c.reasons.push({ code: 'too_many_steps', detail: String(out.length + subSteps.length * count) });
          continue;
        }
        c.changes.push({ code: 'repeat_unrolled', count });
        hadSideEffectOrWait = true;
        for (let k = 0; k < count; k++) {
          for (const s of subSteps) out.push(s);
        }
        continue;
      }

      // 8. `parallel`
      if ('parallel' in raw) {
        const branches = asList(raw.parallel);
        const subStepsAll: HouseAutomationAction[] = [];
        let hasWait = false;
        for (const br of branches) {
          const brRec = asRecord(br);
          const brItems = brRec && 'sequence' in brRec ? asList(brRec.sequence) : [br];
          const subCollector: TriggerConditionCollector = {
            index: c.index,
            changes: [],
            reasons: [],
            dependencies: c.dependencies,
            startedScripts: c.startedScripts,
          };
          const subSteps = translateHaActions(brItems, subCollector, { allowConditionLift: false });
          c.reasons.push(...subCollector.reasons);
          c.changes.push(...subCollector.changes);
          if (subSteps.some((s) => s.kind === 'wait')) hasWait = true;
          subStepsAll.push(...subSteps);
        }
        if (hasWait) {
          c.reasons.push({ code: 'unsupported_action_parallel_with_wait' });
          continue;
        }
        if (subStepsAll.length > 0) {
          c.changes.push({ code: 'parallel_serialized', count: branches.length });
          hadSideEffectOrWait = true;
          out.push(...subStepsAll);
        }
        continue;
      }

      // 9. Inline `sequence` block
      if ('sequence' in raw && !('action' in raw) && !('service' in raw)) {
        const onlyStep = isRoot && items.length === 1;
        walkList(asList(raw.sequence), onlyStep, depth + 1, canLift && onlyStep);
        continue;
      }

      // 10. Scene shorthand `{ scene: "scene.evening" }`
      if (typeof raw.scene === 'string') {
        hadSideEffectOrWait = true;
        out.push(...translateServiceAction({ entity_id: raw.scene }, 'scene.turn_on', c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      // 11. Service / action call (`action:` in HA 2024.10+ or `service:` classic)
      const svcName =
        typeof raw.action === 'string'
          ? raw.action
          : typeof raw.service === 'string'
            ? raw.service
            : typeof raw.service_template === 'string'
              ? raw.service_template
              : null;
      if (svcName !== null) {
        hadSideEffectOrWait = true;
        out.push(...translateServiceAction(raw, svcName, c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      // 12. Device action (`device_id` + `domain` + `type`)
      if (
        typeof raw.device_id === 'string' &&
        typeof raw.domain === 'string' &&
        typeof raw.type === 'string'
      ) {
        hadSideEffectOrWait = true;
        out.push(...translateDeviceAction(raw, c));
        if (keepGoing) keepGoingFrom(out, firstNew);
        continue;
      }

      c.reasons.push({ code: 'unsupported_action' });
    }
  };

  walkList(list, true, 0, opts.allowConditionLift);

  const collapsed = collapseWateringValveTriplets(out, c.index);
  if (collapsed.length > MAX_AUTOMATION_ACTIONS) {
    c.reasons.push({ code: 'too_many_steps', detail: String(collapsed.length) });
  }
  return collapsed;
}
