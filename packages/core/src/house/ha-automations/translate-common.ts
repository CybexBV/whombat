/**
 * What translating Home Assistant triggers and conditions shares: the collector of changes, reasons and
 * dependencies, list and record readers, attribute mapping, hold durations, helper lookups and device picking.
 */
import type { HouseHaChange, HouseHaItemKind, HouseHaReason } from '../../domain/house-ha-automations.js';
import {
  type HouseAutomationCapabilityInfo,
  type HouseNumericAttribute,
  type HouseStateAttribute,
  MAX_HOLD_SECONDS,
} from '../automations/model.js';
import { parseHaDurationSeconds } from './duration.js';
import { hasTemplateSyntax } from './templates.js';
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

export function parseStringOrList(raw: unknown): { values: string[]; templated: boolean } | null {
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

export function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function mapStateAttribute(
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

export function mapNumericAttribute(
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

export function parseHoldSeconds(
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

export function recordDep(c: TriggerConditionCollector, kind: HouseHaItemKind, haEntityId: string): void {
  c.dependencies.set(`${kind}:${haEntityId}`, { kind, haEntityId });
}

export function lookupHelper(c: TriggerConditionCollector, eid: string) {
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

export function isHelperEntityId(eid: string): boolean {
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

export function pickDeviceCapability(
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
