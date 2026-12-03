/**
 * Translates Home Assistant automation triggers and conditions (both classic singular and HA 2024.10+
 * plural forms) into Whombat `HouseAutomationTrigger` and `HouseAutomationCondition` structures.
 */
import type { HouseHaChange, HouseHaItemKind, HouseHaReason } from '../../domain/house-ha-automations.js';
import {
  conditionDepth,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  type HouseAutomationTrigger,
  type HouseNumericAttribute,
  HouseNumericCondition,
  HouseNumericTrigger,
  HouseScheduleTrigger,
  type HouseStateAttribute,
  HouseStateCondition,
  HouseStateTrigger,
  HouseSunCondition,
  HouseSunTrigger,
  HouseTimeCondition,
  MAX_AUTOMATION_CONDITIONS,
  MAX_AUTOMATION_TRIGGERS,
  MAX_CONDITION_DEPTH,
  MAX_HOLD_SECONDS,
  MAX_SUN_OFFSET_MINUTES,
} from '../automations/model.js';
import { parseHaClockTime, parseHaDurationSeconds, parseHaWeekdays } from './duration.js';
import { hasTemplateSyntax, parseSimpleHaTemplate, type SimpleTemplateExpr } from './templates.js';
import type { HouseHaLookupIndex } from './types.js';

export interface TriggerConditionCollector {
  index: HouseHaLookupIndex;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  dependencies: Map<string, { kind: HouseHaItemKind; haEntityId: string }>;
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export function asList(v: unknown): unknown[] {
  if (v === null || v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/**
 * Whether Home Assistant runs a trigger, condition or action at all: one marked `enabled: false` is skipped
 * there, so it must not run here either. A templated flag can't be known ahead, so it stays in Home Assistant.
 */
export function haItemEnabled(raw: unknown, c: TriggerConditionCollector): boolean {
  const rec = asRecord(raw);
  if (!rec || !('enabled' in rec)) return true;
  const flag = rec.enabled;
  if (flag === false || flag === 'false') return false;
  if (flag === true || flag === undefined || flag === null || flag === 'true') return true;
  c.reasons.push({ code: 'unsupported_template', platform: 'enabled' });
  return false;
}

export function parseEntityIdList(raw: unknown): { ids: string[]; templated: boolean; all: boolean } {
  const out: string[] = [];
  let templated = false;
  let all = false;
  const push = (v: unknown) => {
    if (typeof v === 'string') {
      if (hasTemplateSyntax(v)) {
        templated = true;
        return;
      }
      for (const part of v.split(',')) {
        const clean = part.trim().toLowerCase();
        if (!clean || clean === 'none') continue;
        if (clean === 'all') {
          all = true;
          continue;
        }
        out.push(clean);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) push(item);
    }
  };
  push(raw);
  return { ids: [...new Set(out)], templated, all };
}

function parseStringOrList(raw: unknown): { values: string[]; templated: boolean } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    if (hasTemplateSyntax(raw)) return { values: [], templated: true };
    const clean = raw.trim();
    return clean ? { values: [clean], templated: false } : null;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return { values: [String(raw)], templated: false };
  }
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        if (hasTemplateSyntax(item)) return { values: [], templated: true };
        const clean = item.trim();
        if (clean) out.push(clean);
      } else if (typeof item === 'number' || typeof item === 'boolean') {
        out.push(String(item));
      }
    }
    return out.length > 0 ? { values: out, templated: false } : null;
  }
  return null;
}

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function mapStateAttribute(
  raw: unknown,
): { ok: true; attr?: HouseStateAttribute } | { ok: false; name: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true };
  if (typeof raw !== 'string') return { ok: false, name: String(raw) };
  const a = raw.trim().toLowerCase();
  if (a === 'state') return { ok: true };
  if (a === 'hvac_mode') return { ok: true, attr: 'hvacMode' };
  if (a === 'hvac_action') return { ok: true, attr: 'hvacAction' };
  if (a === 'media_state') return { ok: true, attr: 'mediaState' };
  return { ok: false, name: a };
}

function mapNumericAttribute(
  raw: unknown,
  capKind: HouseAutomationCapabilityInfo['kind'],
): { ok: true; attr?: HouseNumericAttribute; scaleBrightness255?: boolean } | { ok: false; name: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true };
  if (typeof raw !== 'string') return { ok: false, name: String(raw) };
  const a = raw.trim().toLowerCase();
  if (a === 'brightness') return { ok: true, attr: 'brightness', scaleBrightness255: true };
  if (a === 'brightness_pct') return { ok: true, attr: 'brightness' };
  if (a === 'color_temp_kelvin' || a === 'kelvin') return { ok: true, attr: 'colorTempK' };
  if (a === 'current_position' || a === 'position') return { ok: true, attr: 'position' };
  if (a === 'current_tilt_position' || a === 'tilt_position' || a === 'tilt')
    return { ok: true, attr: 'tilt' };
  if (a === 'current_temperature') return { ok: true, attr: 'temperature' };
  if (a === 'temperature') return { ok: true, attr: capKind === 'climate' ? 'targetTemp' : 'temperature' };
  if (a === 'power') return { ok: true, attr: 'powerW' };
  if (a === 'energy') return { ok: true, attr: 'energyKwh' };
  return { ok: false, name: a };
}

function parseHoldSeconds(
  raw: unknown,
  c: TriggerConditionCollector,
  entityId?: string,
): number | undefined | null {
  if (raw === null || raw === undefined) return undefined;
  const parsed = parseHaDurationSeconds(raw);
  if (!parsed.ok) {
    c.reasons.push({
      code: parsed.templated ? 'unsupported_template' : 'duration_out_of_range',
      ...(entityId ? { entityId } : {}),
    });
    return null;
  }
  if (parsed.seconds < 1 || parsed.seconds > MAX_HOLD_SECONDS) {
    c.reasons.push({ code: 'duration_out_of_range', ...(entityId ? { entityId } : {}) });
    return null;
  }
  if (parsed.rounded) {
    c.changes.push({ code: 'delay_rounded', ...(entityId ? { entityId } : {}) });
  }
  return parsed.seconds;
}

function recordDep(c: TriggerConditionCollector, kind: HouseHaItemKind, haEntityId: string): void {
  c.dependencies.set(`${kind}:${haEntityId}`, { kind, haEntityId });
}

function lookupHelper(c: TriggerConditionCollector, eid: string) {
  const h = c.index.helperByEntityId.get(eid);
  if (!h) return null;
  recordDep(c, 'helper', eid);
  if (!h.definition) {
    c.reasons.push({
      code: 'dependency_stays_in_ha',
      entityId: eid,
      targetName: h.name,
    });
    return { blocked: true as const, helper: h };
  }
  return { blocked: false as const, helper: h, def: h.definition };
}

function isHelperEntityId(eid: string): boolean {
  const dot = eid.indexOf('.');
  if (dot <= 0) return false;
  const dom = eid.slice(0, dot);
  return (
    dom === 'input_boolean' ||
    dom === 'input_number' ||
    dom === 'input_select' ||
    dom === 'timer' ||
    dom === 'input_text' ||
    dom === 'input_datetime' ||
    dom === 'input_button' ||
    dom === 'counter' ||
    dom === 'schedule'
  );
}

function pickDeviceCapability(
  index: HouseHaLookupIndex,
  deviceId: string | undefined,
  entityId: string | undefined,
  domain: string,
  deviceType: string,
): HouseAutomationCapabilityInfo | null {
  if (entityId) {
    const direct = index.byEntityId.get(entityId.trim().toLowerCase());
    if (direct) return direct;
  }
  if (!deviceId) return null;
  const caps = index.byHaDeviceId.get(deviceId) ?? [];
  if (caps.length === 0) return null;

  const dom = domain.trim().toLowerCase();
  const type = deviceType.trim().toLowerCase();

  if (dom === 'binary_sensor') {
    const binaries = caps.filter((c) => c.kind === 'binary');
    const dcMatch = (want: string[]) =>
      binaries.find((c) => c.meta.deviceClass && want.includes(c.meta.deviceClass.toLowerCase()));
    if (type.includes('motion')) return dcMatch(['motion', 'occupancy', 'presence']) ?? binaries[0] ?? null;
    if (type.includes('occupied')) return dcMatch(['occupancy', 'presence', 'motion']) ?? binaries[0] ?? null;
    if (type === 'opened' || type === 'closed' || type === 'is_open' || type === 'is_not_open') {
      return dcMatch(['door', 'window', 'opening', 'garage_door']) ?? binaries[0] ?? null;
    }
    if (type.includes('moisture')) return dcMatch(['moisture']) ?? binaries[0] ?? null;
    if (type.includes('smoke')) return dcMatch(['smoke']) ?? binaries[0] ?? null;
    if (type.includes('gas')) return dcMatch(['gas', 'carbon_monoxide']) ?? binaries[0] ?? null;
    return binaries[0] ?? null;
  }

  if (dom === 'sensor') {
    const sensors = caps.filter((c) => c.kind === 'sensor' || c.kind === 'energy');
    if (type === 'temperature')
      return sensors.find((c) => c.meta.deviceClass === 'temperature') ?? sensors[0] ?? null;
    if (type === 'humidity')
      return sensors.find((c) => c.meta.deviceClass === 'humidity') ?? sensors[0] ?? null;
    if (type === 'illuminance')
      return sensors.find((c) => c.meta.deviceClass === 'illuminance') ?? sensors[0] ?? null;
    if (type === 'power')
      return sensors.find((c) => c.meta.deviceClass === 'power' || c.kind === 'energy') ?? sensors[0] ?? null;
    if (type === 'battery_level')
      return sensors.find((c) => c.meta.deviceClass === 'battery') ?? sensors[0] ?? null;
    return sensors[0] ?? null;
  }

  if (
    dom === 'light' ||
    dom === 'switch' ||
    dom === 'fan' ||
    dom === 'cover' ||
    dom === 'lock' ||
    dom === 'climate'
  ) {
    return caps.find((c) => c.kind === dom) ?? null;
  }
  if (dom === 'alarm_control_panel') return caps.find((c) => c.kind === 'alarm') ?? null;
  if (dom === 'media_player') return caps.find((c) => c.kind === 'media') ?? null;

  // Button / remote device triggers (hue, zha, shelly, mqtt, zwave_js, button, etc.).
  const btn = caps.find((c) => c.kind === 'button');
  if (btn) return btn;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------------------------------------------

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

  // 1. Presence via `person.*`
  if (eid.startsWith('person.')) {
    const mapped = c.index.personByEntityId.get(eid);
    if (!mapped) {
      c.reasons.push({ code: 'unmapped_person', entityId: eid });
      return [];
    }
    const toVals = toParsed?.values.map((v) => v.toLowerCase()) ?? [];
    const fromVals = fromParsed?.values.map((v) => v.toLowerCase()) ?? [];
    const out: HouseAutomationTrigger[] = [];
    if (toVals.includes('home')) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      out.push({
        kind: 'presence',
        event: 'arrives',
        personId: mapped.principalId,
        ...(forSeconds ? { forSeconds } : {}),
      });
    } else if (toVals.includes('not_home') || (toVals.length === 0 && fromVals.includes('home'))) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      out.push({
        kind: 'presence',
        event: 'leaves',
        personId: mapped.principalId,
        ...(forSeconds ? { forSeconds } : {}),
      });
    } else {
      c.reasons.push({ code: 'non_home_zone', entityId: eid, detail: toVals[0] });
    }
    return out;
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
  const scale = (n: number | undefined) =>
    n !== undefined && attrRes.scaleBrightness255 ? Math.round((n / 255) * 100) : n;

  const parsed = HouseNumericTrigger.safeParse({
    kind: 'numeric',
    deviceId: cap.deviceId,
    capabilityId: cap.capabilityId,
    ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
    ...(aboveRes.num !== undefined ? { above: scale(aboveRes.num) } : {}),
    ...(belowRes.num !== undefined ? { below: scale(belowRes.num) } : {}),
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
  if (expr.kind === 'state_eq' && !expr.negated) {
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
    const isAbove = expr.op === '>' || expr.op === '>=';
    if (expr.op === '>=' || expr.op === '<=') {
      c.changes.push({
        code: 'comparison_boundary_strict',
        entityId: expr.entityId,
        from: expr.op,
        to: isAbove ? '>' : '<',
      });
    }
    return translateNumericTriggerForEntity(
      expr.entityId,
      {
        ...(isAbove ? { above: expr.threshold } : { below: expr.threshold }),
        ...(expr.attribute ? { attribute: expr.attribute } : {}),
      },
      forSeconds,
      c,
    );
  }
  c.reasons.push({ code: 'unsupported_template' });
  return [];
}

function translateSingleTrigger(rawTrigger: unknown, c: TriggerConditionCollector): HouseAutomationTrigger[] {
  const raw = asRecord(rawTrigger);
  if (!raw) {
    c.reasons.push({ code: 'unsupported_trigger', platform: 'unknown' });
    return [];
  }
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
    const out: HouseAutomationTrigger[] = [];
    for (const at of ats) {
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
        schedule: { kind: 'cron', expr: `${parsed.minute} ${parsed.hour} * * *` },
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

    // Known button/remote hardware events mapped to a house `button` capability
    const buttonEvents = new Set([
      'hue_event',
      'zha_event',
      'deconz_event',
      'shelly.click',
      'knx_event',
      'zwave_js_value_notification',
    ]);
    if (buttonEvents.has(eventType)) {
      const devId = typeof data.device_id === 'string' ? data.device_id.trim() : undefined;
      const eid = typeof data.entity_id === 'string' ? data.entity_id.trim().toLowerCase() : undefined;
      const cap = pickDeviceCapability(c.index, devId, eid, 'button', eventType);
      if (cap && cap.kind === 'button') {
        const rawKind =
          typeof data.type === 'string'
            ? data.type
            : typeof data.command === 'string'
              ? data.command
              : typeof data.click_type === 'string'
                ? data.click_type
                : typeof data.event === 'number' || typeof data.event === 'string'
                  ? String(data.event)
                  : undefined;
        c.changes.push({
          code: 'event_trigger_normalized',
          entityId: cap.entityId ?? undefined,
          targetName: cap.deviceName,
          from: eventType,
        });
        return [
          {
            kind: 'event',
            deviceId: cap.deviceId,
            capabilityId: cap.capabilityId,
            ...(rawKind ? { eventKind: rawKind.slice(0, 64) } : {}),
          },
        ];
      }
    }

    c.reasons.push({ code: 'unsupported_event_trigger', platform: eventType || 'event' });
    return [];
  }

  if (platform === 'device') {
    const devId = typeof raw.device_id === 'string' ? raw.device_id.trim() : undefined;
    const eid = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : undefined;
    const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
    const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
    const subtype = typeof raw.subtype === 'string' ? raw.subtype.trim().toLowerCase() : undefined;

    const cap = pickDeviceCapability(c.index, devId, eid, domain, type);
    if (!cap) {
      c.reasons.push({ code: 'unmapped_device', entityId: eid ?? devId, platform: domain || 'device' });
      return [];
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

    // Button device triggers
    if (cap.kind === 'button') {
      const eventKind = [type, subtype].filter(Boolean).join(':').slice(0, 64) || undefined;
      return [
        {
          kind: 'event',
          deviceId: cap.deviceId,
          capabilityId: cap.capabilityId,
          ...(eventKind ? { eventKind } : {}),
        },
      ];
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
): HouseAutomationTrigger[] {
  const list = asList(rawTriggers);
  if (list.length === 0) {
    c.reasons.push({ code: 'empty_triggers' });
    return [];
  }
  const out: HouseAutomationTrigger[] = [];
  for (const item of list) {
    if (!haItemEnabled(item, c)) continue;
    out.push(...translateSingleTrigger(item, c));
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

// ---------------------------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------------------------

function translateStateConditionForEntity(
  eid: string,
  raw: Record<string, unknown>,
  forSeconds: number | undefined,
  negated: boolean,
  c: TriggerConditionCollector,
): HouseAutomationCondition | null {
  const valParsed = parseStringOrList(raw.state);
  if (!valParsed || valParsed.templated) {
    c.reasons.push({
      code: valParsed?.templated ? 'unsupported_template' : 'unsupported_condition',
      entityId: eid,
    });
    return null;
  }

  // `person.*` -> presence condition
  if (eid.startsWith('person.')) {
    const mapped = c.index.personByEntityId.get(eid);
    if (!mapped) {
      c.reasons.push({ code: 'unmapped_person', entityId: eid });
      return null;
    }
    const vals = valParsed.values.map((v) => v.toLowerCase());
    if (vals.length === 1 && vals[0] === 'home') {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      return {
        kind: 'presence',
        match: negated ? 'person_away' : 'person_home',
        personId: mapped.principalId,
      };
    }
    if (vals.length === 1 && vals[0] === 'not_home') {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      return {
        kind: 'presence',
        match: negated ? 'person_home' : 'person_away',
        personId: mapped.principalId,
      };
    }
    c.reasons.push({ code: 'non_home_zone', entityId: eid, detail: vals[0] });
    return null;
  }

  // `zone.home` -> anyone_home / everyone_away
  if (eid === 'zone.home') {
    const vals = valParsed.values.map((v) => v.trim());
    if (vals.length === 1 && vals[0] === '0') {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return { kind: 'presence', match: negated ? 'anyone_home' : 'everyone_away' };
    }
    c.reasons.push({ code: 'unsupported_condition', platform: 'zone.home', entityId: eid });
    return null;
  }

  // Mapped helper
  if (isHelperEntityId(eid)) {
    const found = lookupHelper(c, eid);
    if (!found) {
      c.reasons.push({ code: 'unmapped_entity', entityId: eid });
      return null;
    }
    if (found.blocked) return null;
    const { helper, def } = found;
    if (def.kind === 'mode') {
      if (valParsed.values.length !== 1) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid });
        return null;
      }
      const vl = (valParsed.values[0] as string).toLowerCase();
      let is: boolean | null = null;
      if (helper.selectOptionMap) {
        if (vl === helper.selectOptionMap.on.toLowerCase()) is = true;
        else if (vl === helper.selectOptionMap.off.toLowerCase()) is = false;
      } else {
        if (vl === 'on' || vl === 'true') is = true;
        else if (vl === 'off' || vl === 'false') is = false;
      }
      if (is === null) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid, detail: vl });
        return null;
      }
      return { kind: 'helper', helperId: def.id, check: 'mode', is: negated ? !is : is };
    }
    if (def.kind === 'timer') {
      if (valParsed.values.length !== 1) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid });
        return null;
      }
      const vl = (valParsed.values[0] as string).toLowerCase();
      const status = vl === 'active' ? 'running' : vl === 'idle' || vl === 'paused' ? vl : null;
      if (!status) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid, detail: vl });
        return null;
      }
      const base: HouseAutomationCondition = { kind: 'helper', helperId: def.id, check: 'timer', status };
      return negated ? { kind: 'not', condition: base } : base;
    }
    if (def.kind === 'number') {
      const n = valParsed.values.length === 1 ? finiteNum(valParsed.values[0]) : null;
      if (n === null) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid });
        return null;
      }
      const base: HouseAutomationCondition = { kind: 'helper', helperId: def.id, check: 'number', equals: n };
      return negated ? { kind: 'not', condition: base } : base;
    }
    return null;
  }

  const cap = c.index.byEntityId.get(eid);
  if (!cap) {
    c.reasons.push({
      code: 'unmapped_entity',
      entityId: eid,
      targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
    });
    return null;
  }

  const attrRes = mapStateAttribute(raw.attribute);
  if (!attrRes.ok) {
    c.reasons.push({
      code: 'unsupported_attribute',
      entityId: eid,
      targetName: cap.deviceName,
      detail: attrRes.name,
    });
    return null;
  }

  const token = valParsed.values.length === 1 ? valParsed.values[0] : valParsed.values;
  const parsed = HouseStateCondition.safeParse({
    kind: 'state',
    deviceId: cap.deviceId,
    capabilityId: cap.capabilityId,
    ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
    ...(negated ? { isNot: token } : { is: token }),
    ...(forSeconds ? { forSeconds } : {}),
  });
  if (!parsed.success) {
    c.reasons.push({ code: 'validation_failed', entityId: eid, targetName: cap.deviceName });
    return null;
  }
  return parsed.data;
}

function translateNumericConditionForEntity(
  eid: string,
  raw: Record<string, unknown>,
  c: TriggerConditionCollector,
): HouseAutomationCondition | null {
  if (raw.value_template !== undefined && raw.value_template !== null) {
    c.reasons.push({ code: 'unsupported_template', entityId: eid });
    return null;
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
    return null;
  }
  if (!belowRes.ok) {
    c.reasons.push({
      code: belowRes.templated ? 'unsupported_template' : 'dynamic_numeric_threshold',
      entityId: eid,
    });
    return null;
  }
  if (aboveRes.num === undefined && belowRes.num === undefined) {
    c.reasons.push({ code: 'unsupported_condition', platform: 'numeric_state', entityId: eid });
    return null;
  }

  if (eid === 'zone.home') {
    if (aboveRes.num === 0 && belowRes.num === undefined) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return { kind: 'presence', match: 'anyone_home' };
    }
    if (belowRes.num === 1 && aboveRes.num === undefined) {
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid });
      return { kind: 'presence', match: 'everyone_away' };
    }
    c.reasons.push({ code: 'unsupported_condition', platform: 'numeric_state:zone.home', entityId: eid });
    return null;
  }

  if (isHelperEntityId(eid)) {
    const found = lookupHelper(c, eid);
    if (!found) {
      c.reasons.push({ code: 'unmapped_entity', entityId: eid });
      return null;
    }
    if (found.blocked) return null;
    if (found.def.kind !== 'number') {
      c.reasons.push({ code: 'unsupported_condition', platform: 'numeric_state', entityId: eid });
      return null;
    }
    return {
      kind: 'helper',
      helperId: found.def.id,
      check: 'number',
      ...(aboveRes.num !== undefined ? { above: aboveRes.num } : {}),
      ...(belowRes.num !== undefined ? { below: belowRes.num } : {}),
    };
  }

  const cap = c.index.byEntityId.get(eid);
  if (!cap) {
    c.reasons.push({
      code: 'unmapped_entity',
      entityId: eid,
      targetName: c.index.ctx.snapshotMeta?.entityNames?.[eid] ?? eid,
    });
    return null;
  }

  const attrRes = mapNumericAttribute(raw.attribute, cap.kind);
  if (!attrRes.ok) {
    c.reasons.push({
      code: 'unsupported_attribute',
      entityId: eid,
      targetName: cap.deviceName,
      detail: attrRes.name,
    });
    return null;
  }
  const scale = (n: number | undefined) =>
    n !== undefined && attrRes.scaleBrightness255 ? Math.round((n / 255) * 100) : n;

  const parsed = HouseNumericCondition.safeParse({
    kind: 'numeric',
    deviceId: cap.deviceId,
    capabilityId: cap.capabilityId,
    ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
    ...(aboveRes.num !== undefined ? { above: scale(aboveRes.num) } : {}),
    ...(belowRes.num !== undefined ? { below: scale(belowRes.num) } : {}),
  });
  if (!parsed.success) {
    c.reasons.push({ code: 'validation_failed', entityId: eid, targetName: cap.deviceName });
    return null;
  }
  return parsed.data;
}

function translateSimpleTemplateAsCondition(
  expr: SimpleTemplateExpr,
  c: TriggerConditionCollector,
): HouseAutomationCondition | null {
  if (expr.kind === 'and' || expr.kind === 'or') {
    const nested: HouseAutomationCondition[] = [];
    for (const clause of expr.clauses) {
      const sub = translateSimpleTemplateAsCondition(clause, c);
      if (sub) nested.push(sub);
    }
    if (nested.length === 0) return null;
    if (nested.length === 1) return nested[0] as HouseAutomationCondition;
    return { kind: expr.kind === 'and' ? 'all' : 'any', conditions: nested };
  }
  if (expr.kind === 'state_eq') {
    return translateStateConditionForEntity(
      expr.entityId,
      {
        state: expr.values.length === 1 ? expr.values[0] : expr.values,
        ...(expr.attribute ? { attribute: expr.attribute } : {}),
      },
      undefined,
      expr.negated,
      c,
    );
  }
  const isAbove = expr.op === '>' || expr.op === '>=';
  if (expr.op === '>=' || expr.op === '<=') {
    c.changes.push({
      code: 'comparison_boundary_strict',
      entityId: expr.entityId,
      from: expr.op,
      to: isAbove ? '>' : '<',
    });
  }
  return translateNumericConditionForEntity(
    expr.entityId,
    {
      ...(isAbove ? { above: expr.threshold } : { below: expr.threshold }),
      ...(expr.attribute ? { attribute: expr.attribute } : {}),
    },
    c,
  );
}

export function translateSingleCondition(
  rawCond: unknown,
  c: TriggerConditionCollector,
): HouseAutomationCondition | null {
  // Shorthand template condition string: `"{{ is_state('light.hall', 'on') }}"`
  if (typeof rawCond === 'string') {
    const parsed = parseSimpleHaTemplate(rawCond);
    if (!parsed.ok) {
      c.reasons.push({ code: 'unsupported_template', platform: 'template' });
      return null;
    }
    return translateSimpleTemplateAsCondition(parsed.expr, c);
  }

  const raw = asRecord(rawCond);
  if (!raw) {
    c.reasons.push({ code: 'unsupported_condition' });
    return null;
  }
  // A switched-off condition never blocks a run in Home Assistant; leave it out.
  if (!haItemEnabled(raw, c)) return null;

  // Shorthand logical forms (`{ and: [...] }`, `{ or: [...] }`, `{ not: [...] }`)
  if (!('condition' in raw)) {
    if ('and' in raw) return translateSingleCondition({ condition: 'and', conditions: raw.and }, c);
    if ('or' in raw) return translateSingleCondition({ condition: 'or', conditions: raw.or }, c);
    if ('not' in raw) return translateSingleCondition({ condition: 'not', conditions: raw.not }, c);
  }

  const kind = typeof raw.condition === 'string' ? raw.condition.trim().toLowerCase() : '';

  if (kind === 'and' || kind === 'or') {
    const reasonsBefore = c.reasons.length;
    const subs = asList(raw.conditions)
      .map((item) => translateSingleCondition(item, c))
      .filter((x): x is HouseAutomationCondition => x !== null);
    if (subs.length === 0) {
      // An `or` with nothing left to test never passes in Home Assistant; dropping it would run every time.
      if (kind === 'or' && c.reasons.length === reasonsBefore) {
        c.reasons.push({ code: 'unsupported_condition', platform: 'or' });
      }
      return null;
    }
    if (subs.length === 1) return subs[0] as HouseAutomationCondition;
    return { kind: kind === 'and' ? 'all' : 'any', conditions: subs };
  }

  if (kind === 'not') {
    const subs = asList(raw.conditions)
      .map((item) => translateSingleCondition(item, c))
      .filter((x): x is HouseAutomationCondition => x !== null);
    if (subs.length === 0) return null;
    if (subs.length === 1) return { kind: 'not', condition: subs[0] as HouseAutomationCondition };
    // HA `not` with multiple conditions means `not (c1 or c2 ...)` (none of them true).
    return { kind: 'not', condition: { kind: 'any', conditions: subs } };
  }

  if (kind === 'state') {
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template' });
      return null;
    }
    if (eids.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_condition', platform: 'state' });
      return null;
    }
    const forSec = parseHoldSeconds(raw.for, c, eids.ids[0]);
    if (forSec === null) return null;
    const matchMode = typeof raw.match === 'string' ? raw.match.trim().toLowerCase() : 'all';
    const parts: HouseAutomationCondition[] = [];
    for (const eid of eids.ids) {
      const sub = translateStateConditionForEntity(eid, raw, forSec, false, c);
      if (sub) parts.push(sub);
    }
    if (parts.length === 0) return null;
    if (parts.length === 1) return parts[0] as HouseAutomationCondition;
    return { kind: matchMode === 'any' ? 'any' : 'all', conditions: parts };
  }

  if (kind === 'numeric_state') {
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated) {
      c.reasons.push({ code: 'unsupported_template' });
      return null;
    }
    if (eids.ids.length === 0) {
      c.reasons.push({ code: 'unsupported_condition', platform: 'numeric_state' });
      return null;
    }
    const parts: HouseAutomationCondition[] = [];
    for (const eid of eids.ids) {
      const sub = translateNumericConditionForEntity(eid, raw, c);
      if (sub) parts.push(sub);
    }
    if (parts.length === 0) return null;
    if (parts.length === 1) return parts[0] as HouseAutomationCondition;
    return { kind: 'all', conditions: parts };
  }

  if (kind === 'time') {
    let after: string | undefined;
    let before: string | undefined;
    if (raw.after !== undefined && raw.after !== null) {
      const p = parseHaClockTime(raw.after);
      if (!p.ok) {
        c.reasons.push({
          code: p.templated
            ? 'unsupported_template'
            : p.dynamic
              ? 'dynamic_time_trigger'
              : 'unsupported_condition',
          platform: 'time',
        });
        return null;
      }
      if (p.hadNonZeroSeconds)
        c.changes.push({ code: 'time_seconds_rounded', from: String(raw.after), to: p.hhmm });
      after = p.hhmm;
    }
    if (raw.before !== undefined && raw.before !== null) {
      const p = parseHaClockTime(raw.before);
      if (!p.ok) {
        c.reasons.push({
          code: p.templated
            ? 'unsupported_template'
            : p.dynamic
              ? 'dynamic_time_trigger'
              : 'unsupported_condition',
          platform: 'time',
        });
        return null;
      }
      if (p.hadNonZeroSeconds)
        c.changes.push({ code: 'time_seconds_rounded', from: String(raw.before), to: p.hhmm });
      before = p.hhmm;
    }
    let days: number[] | undefined;
    if (raw.weekday !== undefined && raw.weekday !== null) {
      const parsedDays = parseHaWeekdays(raw.weekday);
      if (!parsedDays) {
        c.reasons.push({ code: 'unsupported_condition', platform: 'time:weekday' });
        return null;
      }
      days = parsedDays;
    }
    const parsed = HouseTimeCondition.safeParse({
      kind: 'time',
      ...(after ? { after } : {}),
      ...(before ? { before } : {}),
      ...(days ? { days } : {}),
      timeZone: c.index.ctx.timeZone,
    });
    if (!parsed.success) {
      c.reasons.push({ code: 'unsupported_condition', platform: 'time' });
      return null;
    }
    return parsed.data;
  }

  if (kind === 'sun') {
    const after = typeof raw.after === 'string' ? raw.after.trim().toLowerCase() : undefined;
    const before = typeof raw.before === 'string' ? raw.before.trim().toLowerCase() : undefined;
    if (
      (after !== undefined && after !== 'sunrise' && after !== 'sunset') ||
      (before !== undefined && before !== 'sunrise' && before !== 'sunset') ||
      (!after && !before)
    ) {
      c.reasons.push({ code: 'unsupported_condition', platform: 'sun' });
      return null;
    }
    const parseOffset = (v: unknown): number | null => {
      if (v === undefined || v === null || v === '') return 0;
      const d = parseHaDurationSeconds(v, { allowNegative: true });
      if (!d.ok) {
        c.reasons.push({
          code: d.templated ? 'unsupported_template' : 'sun_offset_out_of_range',
          platform: 'sun',
        });
        return null;
      }
      const mins = Math.round(d.seconds / 60);
      if (Math.abs(mins) > MAX_SUN_OFFSET_MINUTES) {
        c.reasons.push({ code: 'sun_offset_out_of_range', platform: 'sun', detail: String(mins) });
        return null;
      }
      return mins;
    };
    const afterOffsetMinutes = parseOffset(raw.after_offset);
    const beforeOffsetMinutes = parseOffset(raw.before_offset);
    if (afterOffsetMinutes === null || beforeOffsetMinutes === null) return null;
    return HouseSunCondition.parse({
      kind: 'sun',
      ...(after ? { after, afterOffsetMinutes } : {}),
      ...(before ? { before, beforeOffsetMinutes } : {}),
    });
  }

  if (kind === 'zone') {
    const zone = typeof raw.zone === 'string' ? raw.zone.trim().toLowerCase() : '';
    if (zone !== 'zone.home') {
      c.reasons.push({ code: 'non_home_zone', platform: 'zone', detail: zone || undefined });
      return null;
    }
    const eids = parseEntityIdList(raw.entity_id);
    if (eids.templated || eids.ids.length === 0) {
      c.reasons.push({
        code: eids.templated ? 'unsupported_template' : 'unsupported_condition',
        platform: 'zone',
      });
      return null;
    }
    const parts: HouseAutomationCondition[] = [];
    for (const eid of eids.ids) {
      const mapped = c.index.personByEntityId.get(eid);
      if (!mapped) {
        c.reasons.push({ code: 'unmapped_person', entityId: eid });
        continue;
      }
      c.changes.push({ code: 'presence_uses_whombat_sharing', entityId: eid, targetName: mapped.name });
      parts.push({ kind: 'presence', match: 'person_home', personId: mapped.principalId });
    }
    if (parts.length === 0) return null;
    // Home Assistant's zone condition passes only when every listed person is in the zone.
    return parts.length === 1 ? (parts[0] as HouseAutomationCondition) : { kind: 'all', conditions: parts };
  }

  if (kind === 'template') {
    const exprStr = typeof raw.value_template === 'string' ? raw.value_template : '';
    const parsed = parseSimpleHaTemplate(exprStr);
    if (!parsed.ok) {
      c.reasons.push({ code: 'unsupported_template', platform: 'template' });
      return null;
    }
    return translateSimpleTemplateAsCondition(parsed.expr, c);
  }

  if (kind === 'trigger') {
    c.reasons.push({ code: 'unsupported_condition_trigger_id', platform: 'trigger' });
    return null;
  }

  if (kind === 'device') {
    const devId = typeof raw.device_id === 'string' ? raw.device_id.trim() : undefined;
    const eid = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : undefined;
    const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
    const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
    const cap = pickDeviceCapability(c.index, devId, eid, domain, type);
    if (!cap) {
      c.reasons.push({ code: 'unmapped_device', entityId: eid ?? devId, platform: domain || 'device' });
      return null;
    }

    if (raw.above !== undefined || raw.below !== undefined) {
      const above = finiteNum(raw.above) ?? undefined;
      const below = finiteNum(raw.below) ?? undefined;
      const parsed = HouseNumericCondition.safeParse({
        kind: 'numeric',
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        ...(above !== undefined ? { above } : {}),
        ...(below !== undefined ? { below } : {}),
      });
      if (!parsed.success) {
        c.reasons.push({
          code: 'unsupported_device_condition',
          platform: `${domain}:${type}`,
          targetName: cap.deviceName,
        });
        return null;
      }
      return parsed.data;
    }

    const stateMap: Readonly<Record<string, { is?: string; isNot?: string }>> = {
      is_on: { is: 'on' },
      is_off: { is: 'off' },
      is_motion: { is: 'on' },
      is_no_motion: { is: 'off' },
      is_occupied: { is: 'on' },
      is_not_occupied: { is: 'off' },
      is_open: { is: 'open' },
      is_not_open: { is: 'closed' },
      is_closed: { is: 'closed' },
      is_locked: { is: 'locked' },
      is_unlocked: { is: 'unlocked' },
      is_armed_home: { is: 'armed_home' },
      is_armed_away: { is: 'armed_away' },
      is_disarmed: { is: 'disarmed' },
      is_triggered: { is: 'triggered' },
    };
    const mapped = stateMap[type];
    if (mapped) {
      return {
        kind: 'state',
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        ...(mapped.is ? { is: mapped.is } : {}),
        ...(mapped.isNot ? { isNot: mapped.isNot } : {}),
      };
    }

    c.reasons.push({
      code: 'unsupported_device_condition',
      platform: `${domain}:${type}`,
      targetName: cap.deviceName,
    });
    return null;
  }

  c.reasons.push({ code: 'unsupported_condition', platform: kind || 'unknown' });
  return null;
}

export function translateHaConditions(
  rawConditions: unknown,
  c: TriggerConditionCollector,
): HouseAutomationCondition[] {
  const list = asList(rawConditions);
  const out: HouseAutomationCondition[] = [];
  for (const item of list) {
    const cond = translateSingleCondition(item, c);
    if (!cond) continue;
    if (conditionDepth(cond) > MAX_CONDITION_DEPTH) {
      c.reasons.push({ code: 'condition_depth_exceeded' });
      continue;
    }
    out.push(cond);
  }
  if (out.length > MAX_AUTOMATION_CONDITIONS) {
    c.reasons.push({ code: 'too_many_conditions', detail: String(out.length) });
  }
  return out;
}
