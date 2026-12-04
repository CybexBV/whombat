/**
 * Translates one Home Assistant action that does something (`service`/`action` calls and `device` actions) into
 * `HouseAutomationAction` steps. The lists of actions around them, with their branches, loops and waits, are
 * `translate-steps.ts`.
 */
import { localParts } from '../../automations/schedule.js';
import type { HouseActionCommand } from '../../domain/house.js';
import type { HouseHaItemKind } from '../../domain/house-ha-automations.js';
import { isAllowedMediaSource } from '../automations/allowlist.js';
import { normalizeHelperDatetimeValue } from '../automations/helpers.js';
import type {
  HouseAutomationAction,
  HouseAutomationCapabilityInfo,
  HouseHelperOperation,
  HouseNotifyMessagePart,
  HouseNotifyReadingAttribute,
} from '../automations/model.js';
import { MAX_DURATION_SECONDS } from '../automations/model.js';
import { parseHaDurationSeconds } from './duration.js';
import { readHaLightValues } from './light-values.js';
import { hasTemplateSyntax, parseNotifyMessageTemplate } from './templates.js';
import { isHelperEntityId, lookupHelper, resolveDeviceEntity } from './translate-common.js';
import { capabilitiesForDomain, resolveActionTargets } from './translate-targets.js';
import { asRecord, parseEntityIdList, type TriggerConditionCollector } from './translate-triggers.js';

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
    'rgbw_color',
    'rgbww_color',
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
  'motion_blinds.set_absolute_position': ['absolute_position', 'tilt_position'],
  'media_player.select_source': ['source'],
  'media_player.volume_set': ['volume_level'],
  'media_player.volume_mute': ['is_volume_muted'],
  'climate.set_temperature': ['temperature', 'hvac_mode'],
  'climate.set_hvac_mode': ['hvac_mode'],
  'siren.turn_on': ['duration'],
  'input_number.set_value': ['value'],
  'counter.set_value': ['value'],
  'input_select.select_option': ['option'],
  'input_select.select_next': ['cycle'],
  'input_select.select_previous': ['cycle'],
  'input_text.set_value': ['value'],
  'input_datetime.set_datetime': ['date', 'time', 'datetime', 'timestamp'],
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
 * A Telegram message comes over only with its words: a chat it picks, a keyboard, its formatting or a silent
 * delivery would be lost in a house alert.
 */
const TELEGRAM_KEYS = new Set(['message', 'title']);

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
  const allowed = domain === 'telegram_bot' ? TELEGRAM_KEYS : NOTIFY_KEYS;
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) return { ok: false, detail: key };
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

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function recordDep(c: TriggerConditionCollector, kind: HouseHaItemKind, haEntityId: string): void {
  c.dependencies.set(`${kind}:${haEntityId}`, { kind, haEntityId });
}

function mapNotifyReadingAttribute(
  raw: string,
  capKind: HouseAutomationCapabilityInfo['kind'],
): { ok: true; attr?: HouseNotifyReadingAttribute } | { ok: false; name: string } {
  const a = raw.trim().toLowerCase();
  if (a === 'state') return { ok: true };
  if (a === 'current_temperature') return { ok: true, attr: 'temperature' };
  if (a === 'temperature') return { ok: true, attr: capKind === 'climate' ? 'targetTemp' : 'temperature' };
  if (a === 'hvac_mode') return { ok: true, attr: 'hvacMode' };
  if (a === 'hvac_action') return { ok: true, attr: 'hvacAction' };
  if (a === 'current_position' || a === 'position') return { ok: true, attr: 'position' };
  if (a === 'current_tilt_position' || a === 'tilt_position' || a === 'tilt')
    return { ok: true, attr: 'tilt' };
  if (a === 'brightness_pct') return { ok: true, attr: 'brightness' };
  if (a === 'color_temp_kelvin' || a === 'kelvin') return { ok: true, attr: 'colorTempK' };
  if (a === 'power') return { ok: true, attr: 'powerW' };
  if (a === 'energy') return { ok: true, attr: 'energyKwh' };
  if (a === 'source') return { ok: true, attr: 'mediaSource' };
  if (a === 'media_title') return { ok: true, attr: 'mediaTitle' };
  if (a === 'media_artist') return { ok: true, attr: 'mediaArtist' };
  if (a === 'media_state') return { ok: true, attr: 'mediaState' };
  if (a === 'is_volume_muted') return { ok: true, attr: 'muted' };
  if (a === 'unit_of_measurement') return { ok: true, attr: 'unit' };
  return { ok: false, name: a };
}

function translateNotifyMessageParts(
  rawMsg: string,
  service: string,
  c: TriggerConditionCollector,
): { preview: string; parts: HouseNotifyMessagePart[] } | null {
  const parsed = parseNotifyMessageTemplate(rawMsg);
  if (!parsed.ok) {
    c.reasons.push({ code: 'unsupported_template', service });
    return null;
  }
  const parts: HouseNotifyMessagePart[] = [];
  const previewChunks: string[] = [];
  for (const part of parsed.parts) {
    if (part.kind === 'text') {
      parts.push({ kind: 'text', text: part.text });
      previewChunks.push(part.text);
      continue;
    }
    if (part.kind === 'trigger_device') {
      if (!c.allowTriggerDevice) {
        c.reasons.push({ code: 'unsupported_template', service });
        return null;
      }
      parts.push({ kind: 'trigger_device', field: part.field });
      continue;
    }
    const eid = part.entityId;
    if (isHelperEntityId(eid)) {
      if (part.attribute) {
        c.reasons.push({
          code: 'unsupported_attribute',
          service,
          entityId: eid,
          detail: part.attribute,
        });
        return null;
      }
      const found = lookupHelper(c, eid);
      if (!found) {
        c.reasons.push({ code: 'unmapped_entity', entityId: eid, service });
        return null;
      }
      if (found.blocked) return null;
      parts.push({
        kind: 'reading_helper',
        helperId: found.def.id,
        label: found.helper.name,
        ...(part.round !== undefined ? { round: part.round } : {}),
        ...(part.asInt ? { asInt: true } : {}),
      });
      previewChunks.push(found.helper.name);
      continue;
    }
    const cap = c.index.byEntityId.get(eid);
    if (!cap) {
      c.reasons.push({
        code: 'unmapped_entity',
        entityId: eid,
        targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
        service,
      });
      return null;
    }
    let mappedAttr: HouseNotifyReadingAttribute | undefined;
    if (part.attribute) {
      const attrRes = mapNotifyReadingAttribute(part.attribute, cap.kind);
      if (!attrRes.ok) {
        c.reasons.push({
          code: 'unsupported_attribute',
          entityId: eid,
          targetName: cap.deviceName,
          detail: attrRes.name,
          service,
        });
        return null;
      }
      mappedAttr = attrRes.attr;
    }
    const label = cap.deviceName;
    parts.push({
      kind: 'reading',
      deviceId: cap.deviceId,
      capabilityId: cap.capabilityId,
      ...(mappedAttr ? { attribute: mappedAttr } : {}),
      label,
      ...(part.round !== undefined ? { round: part.round } : {}),
      ...(part.asInt ? { asInt: true } : {}),
    });
    previewChunks.push(label);
  }
  const preview = previewChunks.join('').replace(/ {2,}/g, ' ').trim();
  const hasTriggerDevice = parts.some((p) => p.kind === 'trigger_device');
  if (!preview && !hasTriggerDevice) {
    c.reasons.push({ code: 'unsupported_service', service });
    return null;
  }
  return { preview: (preview || '—').slice(0, 500), parts };
}

function buildLightTurnOnCommand(
  data: Record<string, unknown>,
  cap: HouseAutomationCapabilityInfo,
  c: TriggerConditionCollector,
): HouseActionCommand | null {
  const entityId = cap.entityId ?? undefined;
  const targetName = cap.deviceName;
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

  const read = readHaLightValues(data, 'call', { allowRgbww: cap.meta.supportsWhite === true });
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
  const { brightness, rounded, colorTempK, rgb, white } = read.values;
  const cmd: Extract<HouseActionCommand, { kind: 'turn_on' }> = { kind: 'turn_on' };
  if (brightness !== undefined) cmd.brightness = brightness;
  if (colorTempK !== undefined) cmd.colorTempK = colorTempK;
  if (rgb) cmd.rgb = rgb;
  if (white !== undefined) cmd.white = white;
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
    } else if (domain === 'input_select' && h.definition.kind === 'select') {
      if (service === 'select_option' && typeof data.option === 'string') {
        const want = data.option.trim().toLowerCase();
        const canonical = h.definition.options.find((o) => o.toLowerCase() === want);
        if (canonical) op = { op: 'select_option', option: canonical };
      } else if (service === 'select_next') {
        op = { op: 'select_next', ...(data.cycle === false ? { cycle: false } : {}) };
      } else if (service === 'select_previous') {
        op = { op: 'select_previous', ...(data.cycle === false ? { cycle: false } : {}) };
      } else if (service === 'select_first') {
        op = { op: 'select_first' };
      } else if (service === 'select_last') {
        op = { op: 'select_last' };
      }
    } else if (domain === 'counter' && h.definition.kind === 'number') {
      if (service === 'increment') op = { op: 'number_increment' };
      else if (service === 'decrement') op = { op: 'number_decrement' };
      else if (service === 'reset') op = { op: 'number_reset' };
      else if (service === 'set_value') {
        const val = finiteNum(data.value);
        if (val !== null) op = { op: 'number_set', value: val };
      }
    } else if (domain === 'input_text' && h.definition.kind === 'text') {
      if (service === 'set_value' && typeof data.value === 'string') {
        if (data.value.length >= h.definition.minLength && data.value.length <= h.definition.maxLength) {
          op = { op: 'text_set', value: data.value };
        }
      }
    } else if (domain === 'input_datetime' && h.definition.kind === 'datetime') {
      if (service === 'set_datetime') {
        let rawVal: string | null = null;
        if (typeof data.datetime === 'string' && data.datetime.trim()) {
          rawVal = data.datetime.trim();
        } else if (typeof data.date === 'string' && typeof data.time === 'string') {
          rawVal = `${data.date.trim()} ${data.time.trim()}`;
        } else if (typeof data.date === 'string' && data.date.trim()) {
          rawVal = data.date.trim();
        } else if (typeof data.time === 'string' && data.time.trim()) {
          rawVal = data.time.trim();
        } else if (data.timestamp !== undefined && data.timestamp !== null) {
          const ts = finiteNum(data.timestamp);
          if (ts !== null) {
            const p = localParts(ts * 1000, c.index.ctx.timeZone);
            const pad2 = (n: number) => String(n).padStart(2, '0');
            const dateStr = `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`;
            const timeStr = `${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
            rawVal =
              h.definition.mode === 'date'
                ? dateStr
                : h.definition.mode === 'time'
                  ? timeStr
                  : `${dateStr} ${timeStr}`;
          }
        }
        const normalized = rawVal ? normalizeHelperDatetimeValue(h.definition.mode, rawVal) : null;
        if (normalized) op = { op: 'datetime_set', value: normalized };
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
  if (domain === 'media_player' && service === 'play_media') {
    for (const cap of caps) {
      c.reasons.push({
        code: 'media_play_media_not_brought_over',
        service: fullService,
        entityId: cap.entityId ?? undefined,
        targetName: cap.deviceName,
      });
    }
    return [];
  }
  if (hasTemplateSyntax(data)) {
    c.reasons.push({ code: 'unsupported_template', service: fullService });
    return [];
  }

  const out: HouseAutomationAction[] = [];

  for (const cap of caps) {
    const eid = cap.entityId ?? undefined;
    let command: HouseActionCommand | null = null;
    let durationSeconds: number | undefined;
    let specificRefusal = false;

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
      if (service === 'turn_on') {
        command = buildLightTurnOnCommand(data, cap, c);
        if (!command) specificRefusal = true;
      } else if (service === 'turn_off') command = { kind: 'turn_off' };
      else if (service === 'toggle') command = { kind: 'toggle' };
    } else if (
      domain === 'switch' ||
      domain === 'fan' ||
      (domain === 'homeassistant' && (cap.kind === 'switch' || cap.kind === 'fan'))
    ) {
      if (service === 'turn_on') command = { kind: 'turn_on' };
      else if (service === 'turn_off') command = { kind: 'turn_off' };
      else if (service === 'toggle') command = { kind: 'toggle' };
    } else if (domain === 'media_player' || (domain === 'homeassistant' && cap.kind === 'media')) {
      if (service === 'turn_on') command = { kind: 'turn_on' };
      else if (service === 'turn_off') command = { kind: 'turn_off' };
      else if (service === 'toggle') command = { kind: 'toggle' };
      else if (service === 'media_play') command = { kind: 'set_media', command: 'play' };
      else if (service === 'media_pause') command = { kind: 'set_media', command: 'pause' };
      else if (service === 'media_next_track') command = { kind: 'set_media', command: 'next' };
      else if (service === 'media_previous_track') command = { kind: 'set_media', command: 'previous' };
      else if (service === 'volume_set') {
        const lvl = finiteNum(data.volume_level);
        if (lvl !== null && lvl >= 0 && lvl <= 1) {
          command = { kind: 'set_media', volume: Math.round(lvl * 100) };
        } else {
          c.reasons.push({
            code: 'unsupported_service_option',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: 'volume_level',
          });
          specificRefusal = true;
        }
      } else if (service === 'volume_mute') {
        const rawMute = data.is_volume_muted;
        const muted =
          typeof rawMute === 'boolean'
            ? rawMute
            : rawMute === 'true'
              ? true
              : rawMute === 'false'
                ? false
                : null;
        if (muted !== null) {
          command = { kind: 'set_media', command: muted ? 'mute' : 'unmute' };
        } else {
          c.reasons.push({
            code: 'unsupported_service_option',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: 'is_volume_muted',
          });
          specificRefusal = true;
        }
      } else if (service === 'select_source') {
        const source = typeof data.source === 'string' ? data.source.trim() : '';
        if (!source) {
          c.reasons.push({
            code: 'unsupported_service_option',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: 'source',
          });
          specificRefusal = true;
        } else if (!isAllowedMediaSource(cap, source)) {
          c.reasons.push({
            code: 'unsupported_media_source',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: source.slice(0, 80),
          });
          specificRefusal = true;
        } else {
          command = { kind: 'set_media', source };
        }
      }
    } else if (domain === 'motion_blinds') {
      if (service === 'set_absolute_position') {
        const pos = finiteNum(data.absolute_position);
        const hasTilt = data.tilt_position !== undefined && data.tilt_position !== null;
        const tilt = hasTilt ? finiteNum(data.tilt_position) : null;
        if (pos === null || pos < 0 || pos > 100) {
          c.reasons.push({
            code: 'unsupported_service_option',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: 'absolute_position',
          });
          specificRefusal = true;
        } else if (hasTilt && (tilt === null || tilt < 0 || tilt > 100)) {
          c.reasons.push({
            code: 'unsupported_service_option',
            service: fullService,
            entityId: eid,
            targetName: cap.deviceName,
            detail: 'tilt_position',
          });
          specificRefusal = true;
        } else {
          command = {
            kind: 'set_cover',
            position: Math.trunc(pos),
            ...(tilt !== null ? { tilt: Math.trunc(tilt) } : {}),
          };
        }
      }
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
          command = { kind: 'set_cover', position: Math.trunc(pos) };
        }
      } else if (service === 'set_cover_tilt_position') {
        const tilt = finiteNum(data.tilt_position);
        if (tilt !== null && tilt >= 0 && tilt <= 100) {
          command = { kind: 'set_cover', tilt: Math.trunc(tilt) };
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
      else if (service === 'alarm_arm_night') command = { kind: 'door', command: 'arm_night' };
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
      if (!specificRefusal) {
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

export function translateDeviceAction(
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
    arm_night: 'alarm_arm_night',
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

export function translateServiceAction(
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
  const hasData = raw.data !== undefined && raw.data !== null;
  const hasDataTemplate = raw.data_template !== undefined && raw.data_template !== null;
  if (hasData && hasDataTemplate) {
    c.reasons.push({ code: 'unsupported_template', service: clean });
    return [];
  }
  const rawPayload = hasData ? raw.data : hasDataTemplate ? raw.data_template : undefined;
  if (rawPayload !== undefined && !asRecord(rawPayload) && hasTemplateSyntax(rawPayload)) {
    c.reasons.push({ code: 'unsupported_template', service: clean });
    return [];
  }
  const data = asRecord(rawPayload) ?? {};

  // Notifications -> Whombat House alert notice (`HouseNotifyAction`)
  if (
    domain === 'notify' ||
    (domain === 'persistent_notification' && service === 'create') ||
    (domain === 'telegram_bot' && service === 'send_message')
  ) {
    const { message: rawMessage, ...otherData } = data;
    if (hasTemplateSyntax(otherData)) {
      c.reasons.push({ code: 'unsupported_template', service: clean });
      return [];
    }
    const msgRaw = typeof rawMessage === 'string' ? rawMessage.trim() : '';
    const title = typeof data.title === 'string' ? data.title.trim() : undefined;
    if (!msgRaw) {
      c.reasons.push({ code: 'unsupported_service', service: clean });
      return [];
    }
    let preview = msgRaw;
    let parts: HouseNotifyMessagePart[] | undefined;
    if (hasTemplateSyntax(msgRaw)) {
      const parsed = translateNotifyMessageParts(msgRaw, clean, c);
      if (!parsed) return [];
      preview = parsed.preview;
      parts = parsed.parts;
    }
    const notifyCheck =
      domain === 'telegram_bot' && raw.target !== undefined && raw.target !== null
        ? { ok: false as const, detail: 'target' }
        : checkNotifyData(domain, preview, data);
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
        message: preview.slice(0, 500),
        ...(parts ? { parts } : {}),
        severity: 'alert',
      },
    ];
  }

  if ('data_template' in raw && hasTemplateSyntax(raw.data_template)) {
    c.reasons.push({ code: 'unsupported_template', service: clean });
    return [];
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
      const lockSteps = tr.automationLockSteps ?? [];
      if (!tr.scene && lockSteps.length === 0) {
        recordDep(c, 'scene', scid);
        const unlockReasons = tr.reasons.filter(
          (r) => r.code === 'allowlist_refused' && r.allowlistCode === 'unlock_not_allowed',
        );
        if (unlockReasons.length > 0) {
          c.reasons.push(...unlockReasons);
        } else {
          c.reasons.push({ code: 'dependency_stays_in_ha', entityId: scid, targetName: tr.name });
        }
        continue;
      }
      if (tr.scene) {
        recordDep(c, 'scene', scid);
        if (data.transition !== undefined && data.transition !== null) {
          c.changes.push({
            code: 'light_transition_omitted',
            entityId: scid,
            targetName: tr.name,
            from: String(data.transition),
          });
        }
        // When lock steps were split out of this scene, keep going if a light fails or the scene is gone so
        // the door still locks (matching Home Assistant's per-entity scene execution).
        out.push({
          kind: 'scene',
          sceneId: tr.scene.id,
          onError: lockSteps.length > 0 ? 'continue' : 'stop',
          skipUnavailable: true,
        });
      }
      if (lockSteps.length > 0) {
        const lockNames: string[] = [];
        for (let i = 0; i < lockSteps.length; i++) {
          const lockStep = lockSteps[i];
          if (!lockStep) continue;
          const cap = c.index.allowlistLookup.getCapability(lockStep.deviceId, lockStep.capabilityId);
          if (cap?.deviceName && !lockNames.includes(cap.deviceName)) lockNames.push(cap.deviceName);
          out.push({
            kind: 'capability',
            deviceId: lockStep.deviceId,
            capabilityId: lockStep.capabilityId,
            command: lockStep.command,
            onError: i < lockSteps.length - 1 ? 'continue' : 'stop',
            skipUnavailable: true,
          });
        }
        c.changes.push({
          code: 'scene_locks_to_steps',
          entityId: scid,
          targetName: tr.name,
          ...(lockNames.length > 0 ? { names: lockNames.slice(0, 12) } : {}),
        });
      }
    }
    return out;
  }

  // Helper services
  if (
    domain === 'input_boolean' ||
    domain === 'input_number' ||
    domain === 'input_select' ||
    domain === 'counter' ||
    domain === 'input_text' ||
    domain === 'input_datetime' ||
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
    const deviceCaps: HouseAutomationCapabilityInfo[] = [];
    const expandedHelperEids: string[] = [];
    for (const cap of resolved.capabilities) {
      const capEid = cap.entityId?.toLowerCase();
      if (capEid?.startsWith('input_boolean.')) {
        expandedHelperEids.push(capEid);
      } else {
        deviceCaps.push(cap);
      }
    }
    if (deviceCaps.length > 0) {
      out.push(...translateCapabilityService(domain, service, deviceCaps, data, c));
    }
    const helperEids = [
      ...new Set([
        ...resolved.rawEntityIds.filter((id) => id.startsWith('input_boolean.')),
        ...expandedHelperEids,
      ]),
    ];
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
      if (eid.startsWith('input_boolean.')) continue;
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
    'motion_blinds',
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
