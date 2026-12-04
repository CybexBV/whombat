/**
 * Translates Home Assistant automation triggers (both classic singular and HA 2024.10+ plural forms) into Whombat
 * `HouseAutomationTrigger` structures.
 */
import { normalizeHelperDatetimeValue } from '../automations/helpers.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseAutomationTrigger,
  type HouseNumericAttribute,
  HouseNumericTrigger,
  HouseScheduleTrigger,
  HouseStateTrigger,
  HouseSunTrigger,
  MAX_AUTOMATION_TRIGGERS,
  MAX_SUN_OFFSET_MINUTES,
} from '../automations/model.js';
import { parseHaClockTime, parseHaDurationSeconds, parseHaWeekdays } from './duration.js';
import { hasTemplateSyntax, parseSimpleHaTemplate, type SimpleTemplateExpr } from './templates.js';
import {
  asList,
  asRecord,
  brightnessLimit,
  finiteNum,
  haItemEnabled,
  isHelperEntityId,
  lookupHelper,
  mapNumericAttribute,
  mapStateAttribute,
  parseEntityIdList,
  parseHoldSeconds,
  parseStringOrList,
  resolveDeviceEntity,
  resolveNumericTemplateBound,
  type TriggerConditionCollector,
} from './translate-common.js';

export {
  asList,
  asRecord,
  haItemEnabled,
  parseEntityIdList,
  type TriggerConditionCollector,
} from './translate-common.js';

// ---------------------------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------------------------

/**
 * The sunrise or sunset a `sun.sun` state trigger waits for: Home Assistant's sun is below the horizon from sunset to
 * sunrise. Only a plain `to` (with at most the other side as `from`) is that; a hold, an attribute or several states
 * mean something else.
 */
function sunStateEvent(
  toParsed: { values: string[] } | null,
  fromParsed: { values: string[] } | null,
  attribute: unknown,
  forSeconds: number | undefined,
): 'sunrise' | 'sunset' | null {
  if (forSeconds || (attribute !== undefined && attribute !== null) || toParsed?.values.length !== 1)
    return null;
  const to = toParsed.values[0]?.toLowerCase();
  const event = to === 'below_horizon' ? 'sunset' : to === 'above_horizon' ? 'sunrise' : null;
  if (!event) return null;
  const from = fromParsed?.values.map((v) => v.toLowerCase()) ?? [];
  const other = to === 'below_horizon' ? 'above_horizon' : 'below_horizon';
  return from.every((f) => f === other) ? event : null;
}

function translateStateTriggerForEntity(
  eid: string,
  raw: Record<string, unknown>,
  forSeconds: number | undefined,
  c: TriggerConditionCollector,
): HouseAutomationTrigger[] {
  const toParsed = parseStringOrList(raw.to);
  const fromParsed = parseStringOrList(raw.from);
  if (toParsed?.templated || fromParsed?.templated) {
    c.reasons.push({ code: 'unsupported_template', entityId: eid });
    return [];
  }

  // Handle `not_from` / `not_to`.
  if (raw.not_to !== undefined && raw.not_to !== null) {
    c.reasons.push({ code: 'unsupported_trigger', platform: 'state:not_to', entityId: eid });
    return [];
  }
  if (raw.not_from !== undefined && raw.not_from !== null) {
    const nf = parseStringOrList(raw.not_from);
    if (!nf || nf.templated) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'state:not_from', entityId: eid });
      return [];
    }
    const onlyUnavail = nf.values.every((v) => {
      const l = v.toLowerCase();
      return l === 'unavailable' || l === 'unknown';
    });
    if (!onlyUnavail) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'state:not_from', entityId: eid });
      return [];
    }
    c.changes.push({ code: 'unavailable_guard_built_in', entityId: eid });
  }

  // A remote's or wall switch's `event.*` entity changes state on every press: map to a HouseEventTrigger
  // when Whombat has a press-reporting button capability for it, otherwise keep the clear refusal.
  if (eid.startsWith('event.')) {
    const cap = c.index.byEntityId.get(eid);
    if (!cap || !isPressReportingButton(cap)) {
      c.reasons.push({ code: 'button_press_not_brought_over', platform: 'state', entityId: eid });
      return [];
    }
    if (forSeconds !== undefined || (fromParsed && fromParsed.values.length > 0)) {
      c.reasons.push({
        code: 'unsupported_trigger',
        platform: forSeconds !== undefined ? 'event:for' : 'event:from',
        entityId: eid,
        targetName: cap.deviceName,
      });
      return [];
    }
    const rawAttr =
      typeof raw.attribute === 'string' && raw.attribute.trim() ? raw.attribute.trim().toLowerCase() : null;
    if (rawAttr && rawAttr !== 'state' && rawAttr !== 'event_type') {
      c.reasons.push({
        code: 'unsupported_attribute',
        entityId: eid,
        targetName: cap.deviceName,
        detail: rawAttr,
      });
      return [];
    }
    if (rawAttr === 'event_type' && toParsed && toParsed.values.length > 0) {
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const resolved = resolveButtonEventKind(cap, v);
        if (!resolved.ok) {
          c.reasons.push({
            code: 'button_press_not_brought_over',
            platform: 'state:event_type',
            entityId: eid,
            targetName: cap.deviceName,
          });
          return [];
        }
        out.push({
          kind: 'event',
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          ...(resolved.eventKind ? { eventKind: resolved.eventKind } : {}),
        });
      }
      return out;
    }
    if (!rawAttr && toParsed && toParsed.values.length > 0) {
      c.reasons.push({
        code: 'unsupported_trigger',
        platform: 'event:state_value',
        entityId: eid,
        targetName: cap.deviceName,
      });
      return [];
    }
    return [{ kind: 'event', deviceId: cap.deviceId, capabilityId: cap.capabilityId }];
  }

  // The sun going below or above the horizon is sunset or sunrise.
  if (eid === 'sun.sun') {
    const event = sunStateEvent(toParsed, fromParsed, raw.attribute, forSeconds);
    if (event) return [{ kind: 'sun', event, offsetMinutes: 0 }];
  }

  // 1. Presence via `person.*`
  if (eid.startsWith('person.')) {
    const mapped = c.index.personByEntityId.get(eid);
    if (!mapped) {
      c.reasons.push({ code: 'unmapped_person', entityId: eid });
      return [];
    }
    const toVals = [...new Set(toParsed?.values.map((v) => v.toLowerCase()) ?? [])];
    const fromVals = [...new Set(fromParsed?.values.map((v) => v.toLowerCase()) ?? [])];
    // Whombat knows home and away, not Home Assistant's other zones: every value must be one of those, or the
    // trigger stays there (`to: [home, work]` would otherwise lose “work”).
    const otherZone = [...toVals, ...fromVals].find((v) => v !== 'home' && v !== 'not_home');
    if (otherZone !== undefined) {
      c.reasons.push({ code: 'non_home_zone', entityId: eid, detail: otherZone.slice(0, 80) });
      return [];
    }
    const events: ('arrives' | 'leaves')[] = [];
    if (toVals.length === 0) {
      if (fromVals.length === 1 && fromVals[0] === 'home') events.push('leaves');
    } else {
      for (const v of toVals) {
        // A `from` that isn't simply the other side narrows the change in a way Whombat can't express.
        const other = v === 'home' ? 'not_home' : 'home';
        if (fromVals.some((f) => f !== other)) {
          c.reasons.push({ code: 'non_home_zone', entityId: eid, detail: fromVals.join(',').slice(0, 80) });
          return [];
        }
        events.push(v === 'home' ? 'arrives' : 'leaves');
      }
    }
    if (events.length === 0) {
      c.reasons.push({ code: 'non_home_zone', entityId: eid });
      return [];
    }
    c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
    return events.map((event) => ({
      kind: 'presence' as const,
      event,
      personId: mapped.principalId,
      ...(forSeconds ? { forSeconds } : {}),
    }));
  }

  // 2. Household presence via `zone.home`
  if (eid === 'zone.home') {
    const toVals = toParsed?.values.map((v) => v.trim()) ?? [];
    const fromVals = fromParsed?.values.map((v) => v.trim()) ?? [];
    if (toVals.length === 1 && toVals[0] === '0') {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return [{ kind: 'presence', event: 'everyone_away', ...(forSeconds ? { forSeconds } : {}) }];
    }
    if (fromVals.length === 1 && fromVals[0] === '0' && toVals.length === 0) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return [{ kind: 'presence', event: 'first_home', ...(forSeconds ? { forSeconds } : {}) }];
    }
    c.reasons.push({ code: 'unsupported_trigger', platform: 'zone.home', entityId: eid });
    return [];
  }

  // 3. Mapped helper (`input_boolean`, 2-option `input_select`, `timer`)
  if (isHelperEntityId(eid)) {
    const found = lookupHelper(c, eid);
    if (!found) {
      c.reasons.push({ code: 'unmapped_entity', entityId: eid });
      return [];
    }
    if (found.blocked) return [];
    const { helper, def } = found;
    if (!toParsed || toParsed.values.length === 0) {
      c.reasons.push({ code: 'wildcard_state_trigger', entityId: eid, targetName: helper.name });
      return [];
    }
    if (def.kind === 'mode') {
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const vl = v.toLowerCase();
        let targetBool: boolean | null = null;
        if (helper.selectOptionMap) {
          if (vl === helper.selectOptionMap.on.toLowerCase()) targetBool = true;
          else if (vl === helper.selectOptionMap.off.toLowerCase()) targetBool = false;
        } else {
          if (vl === 'on' || vl === 'true') targetBool = true;
          else if (vl === 'off' || vl === 'false') targetBool = false;
        }
        if (targetBool === null) {
          c.reasons.push({ code: 'unsupported_trigger', platform: 'state', entityId: eid, detail: v });
          return [];
        }
        out.push({
          kind: 'helper',
          helperId: def.id,
          change: 'mode',
          to: targetBool,
          ...(forSeconds ? { forSeconds } : {}),
        });
      }
      return out;
    }
    if (def.kind === 'timer') {
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const vl = v.toLowerCase();
        if (vl === 'active') {
          out.push({ kind: 'helper', helperId: def.id, change: 'timer', event: 'started' });
        } else if (vl === 'paused') {
          out.push({ kind: 'helper', helperId: def.id, change: 'timer', event: 'paused' });
        } else if (vl === 'idle') {
          c.changes.push({ code: 'timer_idle_mapped_to_finished', entityId: eid, targetName: helper.name });
          out.push({ kind: 'helper', helperId: def.id, change: 'timer', event: 'finished' });
        } else {
          c.reasons.push({ code: 'unsupported_trigger', platform: 'timer_state', entityId: eid, detail: v });
          return [];
        }
      }
      return out;
    }
    if (def.kind === 'schedule') {
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const vl = v.toLowerCase();
        const targetBool =
          vl === 'on' || vl === 'true' ? true : vl === 'off' || vl === 'false' ? false : null;
        if (targetBool === null) {
          c.reasons.push({
            code: 'unsupported_trigger',
            platform: 'schedule_state',
            entityId: eid,
            detail: v,
          });
          return [];
        }
        out.push({
          kind: 'helper',
          helperId: def.id,
          change: 'schedule',
          to: targetBool,
          ...(forSeconds ? { forSeconds } : {}),
        });
      }
      return out;
    }
    if (def.kind === 'select') {
      const resolveOpt = (rawVal: string): string | null => {
        const want = rawVal.trim().toLowerCase();
        return def.options.find((o) => o.toLowerCase() === want) ?? null;
      };
      const fromList = fromParsed?.values.length ? fromParsed.values : [undefined];
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const toOpt = resolveOpt(v);
        if (!toOpt) {
          c.reasons.push({ code: 'unsupported_trigger', platform: 'select_state', entityId: eid, detail: v });
          return [];
        }
        for (const f of fromList) {
          const fromOpt = f !== undefined ? resolveOpt(f) : undefined;
          if (f !== undefined && !fromOpt) {
            c.reasons.push({
              code: 'unsupported_trigger',
              platform: 'select_state',
              entityId: eid,
              detail: f,
            });
            return [];
          }
          out.push({
            kind: 'helper',
            helperId: def.id,
            change: 'select',
            to: toOpt,
            ...(fromOpt ? { from: fromOpt } : {}),
            ...(forSeconds ? { forSeconds } : {}),
          });
        }
      }
      return out;
    }
    if (def.kind === 'text') {
      const fromList = fromParsed?.values.length ? fromParsed.values : [undefined];
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        for (const f of fromList) {
          out.push({
            kind: 'helper',
            helperId: def.id,
            change: 'text',
            to: v.slice(0, 255),
            ...(f !== undefined ? { from: f.slice(0, 255) } : {}),
            ...(forSeconds ? { forSeconds } : {}),
          });
        }
      }
      return out;
    }
    if (def.kind === 'datetime') {
      const fromList = fromParsed?.values.length ? fromParsed.values : [undefined];
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const toVal = normalizeHelperDatetimeValue(def.mode, v);
        if (!toVal) {
          c.reasons.push({
            code: 'unsupported_trigger',
            platform: 'datetime_state',
            entityId: eid,
            detail: v,
          });
          return [];
        }
        for (const f of fromList) {
          const fromVal = f !== undefined ? normalizeHelperDatetimeValue(def.mode, f) : undefined;
          if (f !== undefined && !fromVal) {
            c.reasons.push({
              code: 'unsupported_trigger',
              platform: 'datetime_state',
              entityId: eid,
              detail: f,
            });
            return [];
          }
          out.push({
            kind: 'helper',
            helperId: def.id,
            change: 'datetime',
            to: toVal,
            ...(fromVal ? { from: fromVal } : {}),
            ...(forSeconds ? { forSeconds } : {}),
          });
        }
      }
      return out;
    }
    if (def.kind === 'number') {
      const out: HouseAutomationTrigger[] = [];
      for (const v of toParsed.values) {
        const n = finiteNum(v);
        if (n === null) {
          c.reasons.push({ code: 'unsupported_trigger', platform: 'number_state', entityId: eid, detail: v });
          return [];
        }
        out.push({
          kind: 'helper',
          helperId: def.id,
          change: 'numeric',
          equals: n,
          ...(forSeconds ? { forSeconds } : {}),
        });
      }
      return out;
    }
    c.reasons.push({ code: 'unsupported_trigger', platform: 'helper_state', entityId: eid });
    return [];
  }

  // 4. House device capability
  const cap = c.index.byEntityId.get(eid);
  if (!cap) {
    c.reasons.push({
      code: 'unmapped_entity',
      entityId: eid,
      targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
    });
    return [];
  }

  if (!toParsed || toParsed.values.length === 0) {
    c.reasons.push({ code: 'wildcard_state_trigger', entityId: eid, targetName: cap.deviceName });
    return [];
  }

  const attrRes = mapStateAttribute(raw.attribute);
  if (!attrRes.ok) {
    c.reasons.push({
      code: 'unsupported_attribute',
      entityId: eid,
      targetName: cap.deviceName,
      detail: attrRes.name,
    });
    return [];
  }

  const fromList = fromParsed?.values.length ? fromParsed.values : [undefined];
  const out: HouseAutomationTrigger[] = [];
  for (const to of toParsed.values) {
    for (const from of fromList) {
      const parsed = HouseStateTrigger.safeParse({
        kind: 'state',
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
        to,
        ...(from !== undefined ? { from } : {}),
        ...(forSeconds ? { forSeconds } : {}),
      });
      if (!parsed.success) {
        c.reasons.push({ code: 'validation_failed', entityId: eid, targetName: cap.deviceName });
        return [];
      }
      out.push(parsed.data);
    }
  }
  return out;
}

function translateNumericTriggerForEntity(
  eid: string,
  raw: Record<string, unknown>,
  forSeconds: number | undefined,
  c: TriggerConditionCollector,
): HouseAutomationTrigger[] {
  if (raw.value_template !== undefined && raw.value_template !== null) {
    c.reasons.push({ code: 'unsupported_template', entityId: eid });
    return [];
  }

  const parseBound = (
    v: unknown,
  ): { ok: true; num?: number } | { ok: false; dynamic: boolean; templated: boolean } => {
    if (v === undefined || v === null) return { ok: true };
    if (typeof v === 'string') {
      if (hasTemplateSyntax(v)) return { ok: false, dynamic: false, templated: true };
      if (/^[a-z0-9_]+\.[a-z0-9_]+$/i.test(v.trim())) return { ok: false, dynamic: true, templated: false };
    }
    const n = finiteNum(v);
    if (n === null) return { ok: false, dynamic: true, templated: false };
    return { ok: true, num: n };
  };

  const aboveRes = parseBound(raw.above);
  const belowRes = parseBound(raw.below);
  if (!aboveRes.ok) {
    c.reasons.push({
      code: aboveRes.templated ? 'unsupported_template' : 'dynamic_numeric_threshold',
      entityId: eid,
    });
    return [];
  }
  if (!belowRes.ok) {
    c.reasons.push({
      code: belowRes.templated ? 'unsupported_template' : 'dynamic_numeric_threshold',
      entityId: eid,
    });
    return [];
  }
  if (aboveRes.num === undefined && belowRes.num === undefined) {
    c.reasons.push({ code: 'unsupported_trigger', platform: 'numeric_state', entityId: eid });
    return [];
  }

  // `zone.home` numeric_state (`above: 0` -> first_home, `below: 1` -> everyone_away)
  if (eid === 'zone.home') {
    if (aboveRes.num === 0 && belowRes.num === undefined) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return [{ kind: 'presence', event: 'first_home', ...(forSeconds ? { forSeconds } : {}) }];
    }
    if (belowRes.num === 1 && aboveRes.num === undefined) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return [{ kind: 'presence', event: 'everyone_away', ...(forSeconds ? { forSeconds } : {}) }];
    }
    c.reasons.push({ code: 'unsupported_trigger', platform: 'numeric_state:zone.home', entityId: eid });
    return [];
  }

  // `input_number.*` helper
  if (isHelperEntityId(eid)) {
    const found = lookupHelper(c, eid);
    if (!found) {
      c.reasons.push({ code: 'unmapped_entity', entityId: eid });
      return [];
    }
    if (found.blocked) return [];
    if (found.def.kind !== 'number') {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'numeric_state', entityId: eid });
      return [];
    }
    return [
      {
        kind: 'helper',
        helperId: found.def.id,
        change: 'numeric',
        ...(aboveRes.num !== undefined ? { above: aboveRes.num } : {}),
        ...(belowRes.num !== undefined ? { below: belowRes.num } : {}),
        ...(forSeconds ? { forSeconds } : {}),
      },
    ];
  }

  const cap = c.index.byEntityId.get(eid);
  if (!cap) {
    c.reasons.push({
      code: 'unmapped_entity',
      entityId: eid,
      targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
    });
    return [];
  }

  const attrRes = mapNumericAttribute(raw.attribute, cap.kind);
  if (!attrRes.ok) {
    c.reasons.push({
      code: 'unsupported_attribute',
      entityId: eid,
      targetName: cap.deviceName,
      detail: attrRes.name,
    });
    return [];
  }
  const scale = (n: number | undefined, side: 'above' | 'below') =>
    n !== undefined && attrRes.scaleBrightness255 ? brightnessLimit(n, side, eid, cap.deviceName, c) : n;

  const parsed = HouseNumericTrigger.safeParse({
    kind: 'numeric',
    deviceId: cap.deviceId,
    capabilityId: cap.capabilityId,
    ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
    ...(aboveRes.num !== undefined ? { above: scale(aboveRes.num, 'above') } : {}),
    ...(belowRes.num !== undefined ? { below: scale(belowRes.num, 'below') } : {}),
    ...(forSeconds ? { forSeconds } : {}),
  });
  if (!parsed.success) {
    c.reasons.push({ code: 'validation_failed', entityId: eid, targetName: cap.deviceName });
    return [];
  }
  return [parsed.data];
}

function translateSimpleTemplateAsTrigger(
  expr: SimpleTemplateExpr,
  forSeconds: number | undefined,
  c: TriggerConditionCollector,
): HouseAutomationTrigger[] {
  if (expr.kind === 'state_eq' && !expr.negated && !expr.conditionOnly) {
    return translateStateTriggerForEntity(
      expr.entityId,
      {
        to: expr.values.length === 1 ? expr.values[0] : expr.values,
        ...(expr.attribute ? { attribute: expr.attribute } : {}),
      },
      forSeconds,
      c,
    );
  }
  if (expr.kind === 'numeric_cmp') {
    const bound = resolveNumericTemplateBound(expr, c);
    if (!bound) return [];
    return translateNumericTriggerForEntity(
      expr.entityId,
      {
        ...(bound.side === 'above' ? { above: bound.threshold } : { below: bound.threshold }),
        ...(expr.attribute ? { attribute: expr.attribute } : {}),
      },
      forSeconds,
      c,
    );
  }
  c.reasons.push({ code: 'unsupported_template' });
  return [];
}

/** Home Assistant events that report a remote's or wall switch's button press. */
const BUTTON_EVENT_TYPES = new Set([
  'hue_event',
  'zha_event',
  'deconz_event',
  'shelly.click',
  'knx_event',
  'zwave_js_value_notification',
  'zwave_js_notification',
  'lutron_caseta_button_event',
  'homematic.keypress',
  'esphome.button_pressed',
]);

/** `event_data` keys that button event translation reads, plus pure device-identity fields. */
const SUPPORTED_BUTTON_EVENT_DATA_KEYS = new Set([
  'device_id',
  'unique_id',
  'subtype',
  'channel',
  'type',
  'click_type',
  'id',
  'device',
  'device_ieee',
  'generation',
]);

/** Device trigger domains that name one of the device's entities (the rest are device-level events). */
const ENTITY_DEVICE_DOMAINS = new Set([
  'binary_sensor',
  'sensor',
  'light',
  'switch',
  'fan',
  'cover',
  'lock',
  'climate',
  'alarm_control_panel',
  'media_player',
  'valve',
  'siren',
]);

/** Device-level trigger domains whose events are presses (buttons, remotes, wall switches). */
const BUTTON_DEVICE_DOMAINS = new Set([
  'button',
  'event',
  'hue',
  'zha',
  'deconz',
  'shelly',
  'mqtt',
  'zwave_js',
  'knx',
  'lutron_caseta',
  'tasmota',
  'homekit_controller',
]);

const BUTTON_WORDS = /press|click|button|release|hold|rotat|shake|tap|double|triple|long|short|remote/;

const BUTTON_TYPE_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  remote_button_short_press: ['initial_press', 'short_press', 'single_push', 'single_press'],
  remote_button_short_release: ['short_release', 'short_press', 'single_push'],
  remote_button_long_press: ['long_press', 'long_push', 'held_down'],
  remote_button_long_release: ['long_release', 'released'],
  remote_button_double_press: ['double_short_release', 'double_press', 'double_push', 'double_pressed'],
  remote_button_triple_press: ['triple_press', 'triple_push'],
  remote_button_quadruple_press: ['quadruple_press'],
  button_short_press: ['short_press', 'initial_press', 'single_push'],
  button_double_press: ['double_press', 'double_short_release', 'double_push'],
  button_triple_press: ['triple_press', 'triple_push'],
  button_long_press: ['long_press', 'long_push'],
  button_long_release: ['long_release'],
  single: ['single_push', 'short_press', 'single_press'],
  single_click: ['single_push', 'short_press', 'single_press'],
  single_press: ['single_push', 'short_press', 'single_press'],
  double: ['double_push', 'double_press', 'double_short_release'],
  double_click: ['double_push', 'double_press', 'double_short_release'],
  double_press: ['double_press', 'double_push', 'double_short_release'],
  triple: ['triple_push', 'triple_press'],
  triple_click: ['triple_push', 'triple_press'],
  triple_press: ['triple_press', 'triple_push'],
  long: ['long_push', 'long_press'],
  long_click: ['long_push', 'long_press'],
  long_press: ['long_press', 'long_push'],
};

const GENERIC_BUTTON_TYPES = new Set(['', 'press', 'pressed', 'event_occurred', 'action', 'button_pressed']);

/** True only for capabilities that report physical presses (never action-only HA `button.*` like Identify). */
function isPressReportingButton(cap: HouseAutomationCapabilityInfo): boolean {
  return cap.kind === 'button' && (cap.meta.haDomain === 'event' || cap.engine === 'native');
}

type ButtonEventKindResolution = { ok: true; eventKind?: string } | { ok: false };

function resolveButtonEventKind(
  cap: HouseAutomationCapabilityInfo,
  rawType: string,
): ButtonEventKindResolution {
  const t = rawType.trim().toLowerCase();
  const known = cap.meta.eventTypes ?? [];
  const findKnown = (want: string): string | undefined =>
    known.find((ev) => ev.trim().toLowerCase() === want.toLowerCase());

  if (GENERIC_BUTTON_TYPES.has(t)) {
    if (known.length <= 1 || t === '' || t === 'event_occurred' || t === 'action') {
      return { ok: true };
    }
    const hit = findKnown(t);
    return hit ? { ok: true, eventKind: hit } : { ok: false };
  }
  const exact = findKnown(t);
  if (exact) return { ok: true, eventKind: exact };
  const candidates = BUTTON_TYPE_CANDIDATES[t];
  if (candidates) {
    for (const cand of candidates) {
      const hit = findKnown(cand);
      if (hit) return { ok: true, eventKind: hit };
    }
  }
  return { ok: false };
}

const HUE_SUBTYPE_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  turn_on: ['turn_on', 'button_1', 'on'],
  dim_up: ['dim_up', 'button_2', 'up'],
  dim_down: ['dim_down', 'button_3', 'down'],
  turn_off: ['turn_off', 'button_4', 'off'],
};

function normalizeButtonToken(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function capButtonFields(cap: HouseAutomationCapabilityInfo): string[] {
  return [
    cap.entityId ? (cap.entityId.split('.')[1] ?? cap.entityId) : '',
    cap.capabilityName,
    cap.meta.nameKey === 'button' && cap.meta.nameNumber !== undefined ? `button_${cap.meta.nameNumber}` : '',
  ]
    .map(normalizeButtonToken)
    .filter(Boolean);
}

function capMatchesButtonSubtype(
  cap: HouseAutomationCapabilityInfo,
  rawSubtype: string,
  domain: string,
): boolean {
  const st = rawSubtype.trim().toLowerCase();
  if (!st) return false;
  const subNorm = normalizeButtonToken(st);
  const aliases = new Set<string>();

  if (domain === 'shelly') {
    const shellyNum = /^(?:channel_?|button_?)?(\d+)$/.exec(subNorm);
    if (shellyNum?.[1]) {
      const n = Number(shellyNum[1]);
      if (n >= 1) {
        // Shelly channels are 1-based while HA `event.*` inputs are 0-based (`input_0` for channel 1).
        aliases.add(`input_${n - 1}`);
        aliases.add(`button_${n}`);
      }
    } else {
      aliases.add(subNorm);
    }
  } else if (domain === 'hue') {
    const hueNum = /^(?:button_?)?(\d+)$/.exec(subNorm);
    if (hueNum?.[1]) {
      aliases.add(`button_${hueNum[1]}`);
    } else {
      aliases.add(subNorm);
      for (const syn of HUE_SUBTYPE_SYNONYMS[subNorm] ?? []) aliases.add(syn);
    }
  } else if (!/^\d+$/.test(subNorm)) {
    aliases.add(subNorm);
  }

  if (aliases.size === 0) return false;
  for (const field of capButtonFields(cap)) {
    for (const alias of aliases) {
      if (field === alias || field.endsWith(`_${alias}`)) return true;
    }
  }
  return false;
}

function capHasConflictingButtonNumber(
  cap: HouseAutomationCapabilityInfo,
  domain: string,
  expectedOneBased: number,
): boolean {
  for (const field of capButtonFields(cap)) {
    const inputMatch = /(?:^|_)input_(\d+)$/.exec(field);
    if (inputMatch?.[1]) {
      const idx = Number(inputMatch[1]);
      if (domain === 'shelly' ? idx !== expectedOneBased - 1 : true) return true;
    }
    const btnMatch = /(?:^|_)(?:button|channel)_(\d+)$/.exec(field);
    if (btnMatch?.[1] && Number(btnMatch[1]) !== expectedOneBased) return true;
  }
  return false;
}

function resolveButtonCapFromDevice(
  devId: string | undefined,
  subtype: string,
  domain: string,
  uniqueId: string | undefined,
  c: TriggerConditionCollector,
): HouseAutomationCapabilityInfo | null {
  if (!devId) return null;
  const buttonCaps = (c.index.byHaDeviceId.get(devId) ?? []).filter(isPressReportingButton);
  if (buttonCaps.length === 0) return null;

  if (uniqueId) {
    const uidLower = uniqueId.toLowerCase();
    const byUid = buttonCaps.filter((cap) => cap.meta.haUniqueId?.trim().toLowerCase() === uidLower);
    if (byUid.length === 1) return byUid[0] as HouseAutomationCapabilityInfo;
    if (byUid.length > 1) return null;
    if (buttonCaps.some((cap) => Boolean(cap.meta.haUniqueId?.trim()))) return null;
  }

  const st = subtype.trim().toLowerCase();
  if (st) {
    const matched = buttonCaps.filter((cap) => capMatchesButtonSubtype(cap, st, domain));
    if (matched.length === 1) return matched[0] as HouseAutomationCapabilityInfo;
    if (matched.length > 1) return null;
    if (buttonCaps.length === 1) {
      const only = buttonCaps[0] as HouseAutomationCapabilityInfo;
      const isSingleFirst =
        st === 'button' ||
        st === '1' ||
        st === 'button_1' ||
        st === 'button1' ||
        (domain === 'shelly' && (st === 'channel_1' || st === 'channel1')) ||
        (domain === 'hue' && st === 'turn_on');
      if (isSingleFirst && !capHasConflictingButtonNumber(only, domain, 1)) return only;
    }
    return null;
  }

  return buttonCaps.length === 1 ? (buttonCaps[0] as HouseAutomationCapabilityInfo) : null;
}

function translateSingleTrigger(
  rawTrigger: unknown,
  c: TriggerConditionCollector,
  defaultId?: string,
): HouseAutomationTrigger[] {
  const raw = asRecord(rawTrigger);
  if (!raw) {
    c.reasons.push({ code: 'unsupported_trigger', platform: 'unknown' });
    return [];
  }
  let triggerId: string | undefined;
  if (raw.id !== undefined && raw.id !== null) {
    if (typeof raw.id === 'string') {
      if (hasTemplateSyntax(raw.id)) {
        c.reasons.push({ code: 'unsupported_template', platform: 'trigger_id' });
        return [];
      }
      const trimmed = raw.id.trim();
      if (trimmed) triggerId = trimmed.slice(0, 64);
    } else if (typeof raw.id === 'number' && Number.isFinite(raw.id)) {
      triggerId = String(raw.id);
    }
  }
  if (!triggerId && defaultId !== undefined) {
    triggerId = defaultId;
  }
  const translated = translateSingleTriggerBody(raw, c);
  if (!triggerId) return translated;
  return translated.map((t) => ({ ...t, id: triggerId }));
}

function translateSingleTriggerBody(
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseAutomationTrigger[] {
  const platformRaw = raw.trigger ?? raw.platform;
  const platform = typeof platformRaw === 'string' ? platformRaw.trim().toLowerCase() : '';

  if (platform === 'state') {
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template' });
      return [];
    }
    if (eids.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'state' });
      return [];
    }
    const forSec = parseHoldSeconds(raw.for, c, eids.ids[0]);
    if (forSec === null) return [];
    const out: HouseAutomationTrigger[] = [];
    for (const eid of eids.ids) {
      out.push(...translateStateTriggerForEntity(eid, raw, forSec, c));
    }
    return out;
  }

  if (platform === 'numeric_state') {
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template' });
      return [];
    }
    if (eids.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'numeric_state' });
      return [];
    }
    const forSec = parseHoldSeconds(raw.for, c, eids.ids[0]);
    if (forSec === null) return [];
    const out: HouseAutomationTrigger[] = [];
    for (const eid of eids.ids) {
      out.push(...translateNumericTriggerForEntity(eid, raw, forSec, c));
    }
    return out;
  }

  if (platform === 'time') {
    const ats = asList(raw.at);
    if (ats.length === 0) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'time' });
      return [];
    }
    // Home Assistant 2025.8+ limits a time trigger to some weekdays; they go in the cron's day-of-week field.
    let dow = '*';
    let parsedWeekdays: number[] | undefined;
    if (raw.weekday !== undefined && raw.weekday !== null) {
      const days = parseHaWeekdays(raw.weekday);
      if (!days) {
        c.reasons.push({ code: 'unsupported_trigger', platform: 'time:weekday' });
        return [];
      }
      parsedWeekdays = days;
      dow = days.length === 7 ? '*' : days.join(',');
    }
    const out: HouseAutomationTrigger[] = [];
    for (const at of ats) {
      if (typeof at === 'string' && at.trim().toLowerCase().startsWith('input_datetime.')) {
        const eid = at.trim().toLowerCase();
        const found = lookupHelper(c, eid);
        if (!found) {
          c.reasons.push({ code: 'unmapped_entity', entityId: eid, platform: 'time' });
          continue;
        }
        if (found.blocked) continue;
        if (found.def.kind !== 'datetime') {
          c.reasons.push({ code: 'dynamic_time_trigger', platform: 'time', entityId: eid });
          continue;
        }
        out.push({
          kind: 'helper',
          helperId: found.def.id,
          change: 'datetime_at',
          ...(parsedWeekdays && parsedWeekdays.length < 7 ? { days: parsedWeekdays } : {}),
        });
        continue;
      }
      const parsed = parseHaClockTime(at);
      if (!parsed.ok) {
        c.reasons.push({
          code: parsed.templated
            ? 'unsupported_template'
            : parsed.dynamic
              ? 'dynamic_time_trigger'
              : 'unsupported_trigger',
          platform: 'time',
          detail: typeof at === 'string' ? at.slice(0, 80) : undefined,
        });
        continue;
      }
      if (parsed.hadNonZeroSeconds) {
        c.changes.push({ code: 'time_seconds_rounded', from: String(at), to: parsed.hhmm });
      }
      const trig = HouseScheduleTrigger.safeParse({
        kind: 'schedule',
        schedule: { kind: 'cron', expr: `${parsed.minute} ${parsed.hour} * * ${dow}` },
        timeZone: c.index.ctx.timeZone,
      });
      if (!trig.success) {
        c.reasons.push({ code: 'validation_failed', platform: 'time' });
        continue;
      }
      out.push(trig.data);
    }
    return out;
  }

  if (platform === 'time_pattern') {
    const sec = raw.seconds;
    if (sec !== undefined && sec !== null && String(sec).trim() !== '' && String(sec).trim() !== '0') {
      c.reasons.push({ code: 'sub_minute_time_pattern', platform: 'time_pattern', detail: String(sec) });
      return [];
    }
    const fmtField = (v: unknown, fallback: string, max: number): string | null => {
      if (v === undefined || v === null || String(v).trim() === '') return fallback;
      const s = String(v).trim();
      if (hasTemplateSyntax(s)) return null;
      if (s === '*') return '*';
      if (/^\/\d+$/.test(s)) {
        const n = Number(s.slice(1));
        return Number.isInteger(n) && n >= 1 && n <= max ? `*/${n}` : null;
      }
      if (/^\d+$/.test(s)) {
        const n = Number(s);
        return Number.isInteger(n) && n >= 0 && n <= max ? String(n) : null;
      }
      return null;
    };
    const hasHours = raw.hours !== undefined && raw.hours !== null && String(raw.hours).trim() !== '';
    const hasMinutes = raw.minutes !== undefined && raw.minutes !== null && String(raw.minutes).trim() !== '';
    if (!hasHours && !hasMinutes) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'time_pattern' });
      return [];
    }
    const minExpr = fmtField(raw.minutes, hasHours ? '0' : '*', 59);
    const hourExpr = fmtField(raw.hours, '*', 23);
    if (!minExpr || !hourExpr) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'time_pattern' });
      return [];
    }
    const trig = HouseScheduleTrigger.safeParse({
      kind: 'schedule',
      schedule: { kind: 'cron', expr: `${minExpr} ${hourExpr} * * *` },
      timeZone: c.index.ctx.timeZone,
    });
    if (!trig.success) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'time_pattern' });
      return [];
    }
    return [trig.data];
  }

  if (platform === 'sun') {
    const ev = typeof raw.event === 'string' ? raw.event.trim().toLowerCase() : '';
    if (ev !== 'sunrise' && ev !== 'sunset') {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'sun' });
      return [];
    }
    let offsetMinutes = 0;
    if (raw.offset !== undefined && raw.offset !== null && raw.offset !== '') {
      const dur = parseHaDurationSeconds(raw.offset, { allowNegative: true });
      if (!dur.ok) {
        c.reasons.push({
          code: dur.templated ? 'unsupported_template' : 'sun_offset_out_of_range',
          platform: 'sun',
        });
        return [];
      }
      if (dur.seconds % 60 !== 0) {
        c.changes.push({ code: 'time_seconds_rounded', from: String(raw.offset) });
      }
      offsetMinutes = Math.round(dur.seconds / 60);
      if (Math.abs(offsetMinutes) > MAX_SUN_OFFSET_MINUTES) {
        c.reasons.push({ code: 'sun_offset_out_of_range', platform: 'sun', detail: String(offsetMinutes) });
        return [];
      }
    }
    return [HouseSunTrigger.parse({ kind: 'sun', event: ev, offsetMinutes })];
  }

  if (platform === 'zone') {
    const zone = typeof raw.zone === 'string' ? raw.zone.trim().toLowerCase() : '';
    const ev = typeof raw.event === 'string' ? raw.event.trim().toLowerCase() : '';
    if (zone !== 'zone.home') {
      c.reasons.push({ code: 'non_home_zone', platform: 'zone', detail: zone || undefined });
      return [];
    }
    if (ev !== 'enter' && ev !== 'leave') {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'zone' });
      return [];
    }
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template' });
      return [];
    }
    if (eids.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_trigger', platform: 'zone' });
      return [];
    }
    const out: HouseAutomationTrigger[] = [];
    for (const eid of eids.ids) {
      const mapped = c.index.personByEntityId.get(eid);
      if (!mapped) {
        c.reasons.push({ code: 'unmapped_person', entityId: eid });
        continue;
      }
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      out.push({
        kind: 'presence',
        event: ev === 'enter' ? 'arrives' : 'leaves',
        personId: mapped.principalId,
      });
    }
    return out;
  }

  if (platform === 'event') {
    const eventType = typeof raw.event_type === 'string' ? raw.event_type.trim().toLowerCase() : '';
    const data = asRecord(raw.event_data) ?? {};

    // Timer helper events (`timer.finished`, `timer.started`, `timer.cancelled`, `timer.paused`, `timer.restarted`)
    const timerEvMap: Readonly<Record<string, 'started' | 'finished' | 'cancelled' | 'paused' | 'resumed'>> =
      {
        'timer.started': 'started',
        'timer.finished': 'finished',
        'timer.cancelled': 'cancelled',
        'timer.paused': 'paused',
        'timer.restarted': 'started',
      };
    const mappedTimerEv = timerEvMap[eventType];
    if (mappedTimerEv && typeof data.entity_id === 'string') {
      const eid = data.entity_id.trim().toLowerCase();
      const found = lookupHelper(c, eid);
      if (!found) {
        c.reasons.push({ code: 'unmapped_entity', entityId: eid });
        return [];
      }
      if (found.blocked) return [];
      if (found.def.kind !== 'timer') {
        c.reasons.push({ code: 'unsupported_event_trigger', platform: eventType, entityId: eid });
        return [];
      }
      return [{ kind: 'helper', helperId: found.def.id, change: 'timer', event: mappedTimerEv }];
    }

    if (BUTTON_EVENT_TYPES.has(eventType)) {
      const rawData = raw.event_data;
      const validDataObj = rawData === undefined || rawData === null || asRecord(rawData) !== null;
      const hasUnsupportedKey = Object.keys(data).some((k) => !SUPPORTED_BUTTON_EVENT_DATA_KEYS.has(k));
      const invalidKindFilter =
        ('type' in data && data.type !== undefined && typeof data.type !== 'string') ||
        ('click_type' in data && data.click_type !== undefined && typeof data.click_type !== 'string');
      if (!validDataObj || hasUnsupportedKey || invalidKindFilter) {
        c.reasons.push({ code: 'button_press_not_brought_over', platform: eventType });
        return [];
      }
      const devId = typeof data.device_id === 'string' ? data.device_id.trim() : undefined;
      const domain = eventType === 'shelly.click' ? 'shelly' : eventType === 'hue_event' ? 'hue' : '';
      const uniqueId =
        typeof data.unique_id === 'string' && data.unique_id.trim() ? data.unique_id.trim() : undefined;
      const subtypeRaw =
        typeof data.subtype === 'string' || typeof data.subtype === 'number'
          ? String(data.subtype)
          : typeof data.channel === 'string' || typeof data.channel === 'number'
            ? String(data.channel)
            : '';
      const rawKind =
        typeof data.type === 'string'
          ? data.type
          : typeof data.click_type === 'string'
            ? data.click_type
            : '';
      const cap = resolveButtonCapFromDevice(devId, subtypeRaw, domain, uniqueId, c);
      if (cap) {
        const resolved = resolveButtonEventKind(cap, rawKind);
        if (resolved.ok) {
          return [
            {
              kind: 'event',
              deviceId: cap.deviceId,
              capabilityId: cap.capabilityId,
              ...(resolved.eventKind ? { eventKind: resolved.eventKind } : {}),
            },
          ];
        }
      }
      c.reasons.push({ code: 'button_press_not_brought_over', platform: eventType });
      return [];
    }

    c.reasons.push({ code: 'unsupported_event_trigger', platform: eventType || 'event' });
    return [];
  }

  if (platform === 'device') {
    const devId = typeof raw.device_id === 'string' ? raw.device_id.trim() : undefined;
    const eid = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : undefined;
    const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
    const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
    const subtype =
      typeof raw.subtype === 'string'
        ? raw.subtype.trim().toLowerCase()
        : typeof raw.subtype === 'number' && Number.isFinite(raw.subtype)
          ? String(raw.subtype)
          : '';
    const uniqueId =
      typeof raw.unique_id === 'string' && raw.unique_id.trim() ? raw.unique_id.trim() : undefined;

    const isButtonDeviceTrigger =
      BUTTON_DEVICE_DOMAINS.has(domain) || BUTTON_WORDS.test(`${type} ${subtype}`);

    if (!ENTITY_DEVICE_DOMAINS.has(domain)) {
      if (isButtonDeviceTrigger) {
        let cap: HouseAutomationCapabilityInfo | null = null;
        if (eid) {
          const eidLower = eid.toLowerCase();
          const resolvedEid = eidLower.includes('.')
            ? eidLower
            : (c.index.ctx.snapshotMeta?.entityRegistryIds?.[eid]?.trim().toLowerCase() ??
              c.index.ctx.snapshotMeta?.entityRegistryIds?.[eidLower]?.trim().toLowerCase());
          const candidate = resolvedEid ? c.index.byEntityId.get(resolvedEid) : undefined;
          if (candidate && isPressReportingButton(candidate)) cap = candidate;
        }
        if (!cap) cap = resolveButtonCapFromDevice(devId, subtype, domain, uniqueId, c);
        if (cap) {
          const forSec = parseHoldSeconds(raw.for, c, cap.entityId ?? devId);
          if (forSec === null) return [];
          if (forSec !== undefined) {
            c.reasons.push({
              code: 'unsupported_device_trigger',
              platform: `${domain}:${type}:for`.slice(0, 80),
              targetName: cap.deviceName,
            });
            return [];
          }
          const rawEventType =
            typeof raw.event_type === 'string' && raw.event_type.trim() ? raw.event_type : type;
          const resolved = resolveButtonEventKind(cap, rawEventType);
          if (resolved.ok) {
            return [
              {
                kind: 'event',
                deviceId: cap.deviceId,
                capabilityId: cap.capabilityId,
                ...(resolved.eventKind ? { eventKind: resolved.eventKind } : {}),
              },
            ];
          }
        }
      }
      c.reasons.push({
        code: isButtonDeviceTrigger ? 'button_press_not_brought_over' : 'unsupported_device_trigger',
        platform: `${domain || 'device'}:${type}`.slice(0, 80),
      });
      return [];
    }

    const cap = resolveDeviceEntity(c, eid, devId, domain);
    if (!cap) return [];
    if (cap.kind === 'button') {
      if (!isPressReportingButton(cap)) {
        c.reasons.push({
          code: 'button_press_not_brought_over',
          platform: `${domain}:${type}`.slice(0, 80),
          targetName: cap.deviceName,
        });
        return [];
      }
      const forSec = parseHoldSeconds(raw.for, c, cap.entityId ?? devId);
      if (forSec === null) return [];
      if (forSec !== undefined) {
        c.reasons.push({
          code: 'unsupported_device_trigger',
          platform: `${domain}:${type}:for`.slice(0, 80),
          targetName: cap.deviceName,
        });
        return [];
      }
      const rawEventType =
        typeof raw.event_type === 'string' && raw.event_type.trim() ? raw.event_type : type;
      const resolved = resolveButtonEventKind(cap, rawEventType);
      if (!resolved.ok) {
        c.reasons.push({
          code: 'button_press_not_brought_over',
          platform: `${domain}:${type}`.slice(0, 80),
          targetName: cap.deviceName,
        });
        return [];
      }
      return [
        {
          kind: 'event',
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          ...(resolved.eventKind ? { eventKind: resolved.eventKind } : {}),
        },
      ];
    }

    const forSec = parseHoldSeconds(raw.for, c, cap.entityId ?? devId);
    if (forSec === null) return [];

    // Numeric device triggers (`sensor` or `cover` position)
    if (raw.above !== undefined || raw.below !== undefined) {
      const above = finiteNum(raw.above) ?? undefined;
      const below = finiteNum(raw.below) ?? undefined;
      if (above === undefined && below === undefined) {
        c.reasons.push({
          code: 'unsupported_device_trigger',
          platform: `${domain}:${type}`,
          targetName: cap.deviceName,
        });
        return [];
      }
      const attr: HouseNumericAttribute | undefined =
        domain === 'cover' && type === 'position' ? 'position' : undefined;
      const parsed = HouseNumericTrigger.safeParse({
        kind: 'numeric',
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        ...(attr ? { attribute: attr } : {}),
        ...(above !== undefined ? { above } : {}),
        ...(below !== undefined ? { below } : {}),
        ...(forSec ? { forSeconds: forSec } : {}),
      });
      if (!parsed.success) {
        c.reasons.push({ code: 'validation_failed', targetName: cap.deviceName });
        return [];
      }
      return [parsed.data];
    }

    // Discrete state device triggers
    const stateMap: Readonly<Record<string, string>> = {
      turned_on: 'on',
      turned_off: 'off',
      motion: 'on',
      no_motion: 'off',
      occupied: 'on',
      not_occupied: 'off',
      moisture: 'on',
      no_moisture: 'off',
      smoke: 'on',
      no_smoke: 'off',
      gas: 'on',
      no_gas: 'off',
      problem: 'on',
      no_problem: 'off',
      opened: 'open',
      closed: 'closed',
      locked: 'locked',
      unlocked: 'unlocked',
      triggered: 'triggered',
      armed_home: 'armed_home',
      armed_away: 'armed_away',
      disarmed: 'disarmed',
    };
    const to = stateMap[type];
    if (to) {
      return [
        {
          kind: 'state',
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          to,
          ...(forSec ? { forSeconds: forSec } : {}),
        },
      ];
    }

    c.reasons.push({
      code: 'unsupported_device_trigger',
      platform: `${domain}:${type}`,
      targetName: cap.deviceName,
    });
    return [];
  }

  if (platform === 'template') {
    const exprStr = typeof raw.value_template === 'string' ? raw.value_template : '';
    const parsed = parseSimpleHaTemplate(exprStr);
    if (!parsed.ok) {
      c.reasons.push({ code: 'unsupported_template', platform: 'template' });
      return [];
    }
    const forSec = parseHoldSeconds(raw.for, c);
    if (forSec === null) return [];
    return translateSimpleTemplateAsTrigger(parsed.expr, forSec, c);
  }

  c.reasons.push({ code: 'unsupported_trigger', platform: platform || 'unknown' });
  return [];
}

export function translateHaTriggers(
  rawTriggers: unknown,
  c: TriggerConditionCollector,
  opts?: { includeDefaultIds?: boolean },
): HouseAutomationTrigger[] {
  const list = asList(rawTriggers);
  if (list.length === 0) {
    c.reasons.push({ code: 'empty_triggers' });
    return [];
  }
  const out: HouseAutomationTrigger[] = [];
  // Home Assistant assigns unnamed triggers their 0-based index in the original trigger list, counting disabled ones.
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!haItemEnabled(item, c)) continue;
    out.push(...translateSingleTrigger(item, c, opts?.includeDefaultIds ? String(i) : undefined));
  }
  if (out.length === 0 && c.reasons.length === 0) {
    // Every trigger is switched off in Home Assistant: it never starts there, so nothing can start it here.
    c.reasons.push({ code: 'empty_triggers' });
  }
  if (out.length > MAX_AUTOMATION_TRIGGERS) {
    c.reasons.push({ code: 'too_many_triggers', detail: String(out.length) });
  }
  return out;
}
