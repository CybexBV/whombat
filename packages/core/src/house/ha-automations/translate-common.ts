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
import { haBrightnessLimit } from './light-values.js';
import { hasTemplateSyntax, type SimpleTemplateNumericCmp } from './templates.js';
import type { HouseHaLookupIndex } from './types.js';

export interface TriggerConditionCollector {
  index: HouseHaLookupIndex;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  dependencies: Map<string, { kind: HouseHaItemKind; haEntityId: string }>;
  /**
   * Steps that start a script without waiting for it (`script.turn_on`); once the whole list is known, each is
   * checked against what follows it.
   */
  startedScripts?: Set<object>;
  /** True only for automations whose every trigger is a device state, numeric, or event trigger. */
  allowTriggerDevice?: boolean;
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
  if (a === 'event_type') return { ok: true, attr: 'lastEventKind' };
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

/**
 * A brightness limit on Home Assistant's 0–255 scale as Whombat's percent. When no percent splits the values the same
 * way, the nearest one is used and the change is named.
 */
export function brightnessLimit(
  limit: number,
  side: 'above' | 'below',
  entityId: string,
  targetName: string,
  c: TriggerConditionCollector,
): number {
  const { pct, exact } = haBrightnessLimit(limit, side);
  if (!exact) {
    c.changes.push({
      code: 'brightness_rounded',
      entityId,
      targetName,
      from: `${side} ${limit}/255`,
      to: `${side} ${pct} %`,
    });
  }
  return pct;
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
  // Home Assistant's editor writes a hold of nothing as zero hours, minutes and seconds: no hold at all.
  if (parsed.seconds === 0 && !parsed.rounded) return undefined;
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

/**
 * Finds the capability a device trigger, condition or action names. Home Assistant's editor stores the entity as
 * its registry id (older configs as an entity id); a registry id is looked up in the read's registry map. One that
 * isn't there, or a device-level reference with no entity at all, is refused: picking one of the device's parts
 * would act on the wrong relay or watch the wrong sensor on a device with several.
 */
export function resolveDeviceEntity(
  c: TriggerConditionCollector,
  entityRef: string | undefined,
  deviceId: string | undefined,
  platform: string,
): HouseAutomationCapabilityInfo | null {
  const ref = entityRef?.trim();
  if (!ref) {
    c.reasons.push({ code: 'unmapped_device', entityId: deviceId, platform });
    return null;
  }
  let eid = ref.toLowerCase();
  if (!eid.includes('.')) {
    const registry = c.index.ctx.snapshotMeta?.entityRegistryIds;
    const mapped = registry?.[ref] ?? registry?.[eid];
    if (!mapped) {
      c.reasons.push({ code: 'unknown_registry_entry', entityId: ref, platform });
      return null;
    }
    eid = mapped.trim().toLowerCase();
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
  return cap;
}

/**
 * Converts a numeric template comparison to Whombat's strict `above`/`below` bound when it means the same thing,
 * or records an `unsupported_template` reason and returns `null`.
 *
 * Whombat's check is false while the value isn't a number. Home Assistant's `| float(D)` and `| int(D)` fall back
 * to `D` then, so any `D` that passes the comparison is refused. Home Assistant's `| int` cuts toward zero, so for
 * non-negative whole thresholds `N`:
 * - `int(v) > N`  <=> `v >= N + 1`
 * - `int(v) >= N` <=> `v >= N`     (N >= 1)
 * - `int(v) < N`  <=> `v < N`      (N >= 1)
 * - `int(v) <= N` <=> `v < N + 1`
 * Negative or fractional `| int` thresholds, `| int >= 0` or `< 0`, and bare `states(...)` stay refused.
 */
export function resolveNumericTemplateBound(
  expr: SimpleTemplateNumericCmp,
  c: TriggerConditionCollector,
): { side: 'above' | 'below'; threshold: number } | null {
  const refuse = (detail: string) => {
    c.reasons.push({ code: 'unsupported_template', entityId: expr.entityId, detail });
    return null;
  };

  if (expr.cast === 'none' && !expr.attribute) return refuse('text');

  let effOp = expr.op;
  let effThreshold = expr.threshold;

  if (expr.cast === 'int') {
    if (!Number.isInteger(expr.threshold) || expr.threshold < 0) return refuse('int');
    if ((expr.op === '>=' || expr.op === '<') && expr.threshold < 1) return refuse('int');
    if (expr.castDefault !== undefined) {
      const d = expr.castDefault;
      const t = expr.threshold;
      const defaultPasses =
        expr.op === '>' ? d > t : expr.op === '>=' ? d >= t : expr.op === '<' ? d < t : d <= t;
      if (defaultPasses) return refuse(`int(${d})`);
    }
    if (expr.op === '>') {
      effOp = '>=';
      effThreshold = expr.threshold + 1;
    } else if (expr.op === '<=') {
      effOp = '<';
      effThreshold = expr.threshold + 1;
    }
  } else if (expr.cast === 'float' && expr.castDefault !== undefined) {
    const d = expr.castDefault;
    const t = expr.threshold;
    const defaultPasses =
      expr.op === '>' ? d > t : expr.op === '>=' ? d >= t : expr.op === '<' ? d < t : d <= t;
    if (defaultPasses) return refuse(`float(${d})`);
  }

  const side = effOp === '>' || effOp === '>=' ? 'above' : 'below';
  if (effOp === '>=' || effOp === '<=') {
    c.changes.push({
      code: 'comparison_boundary_strict',
      entityId: expr.entityId,
      from: expr.op,
      to: side === 'above' ? '>' : '<',
    });
  }
  return { side, threshold: effThreshold };
}
