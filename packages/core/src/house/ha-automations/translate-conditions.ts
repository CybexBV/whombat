/**
 * Translates Home Assistant automation conditions (both classic singular and HA 2024.10+ plural forms) into Whombat
 * `HouseAutomationCondition` structures.
 */
import { normalizeHelperDatetimeValue } from '../automations/helpers.js';
import {
  conditionDepth,
  type HouseAutomationCondition,
  type HouseHelperId,
  HouseNumericCondition,
  HouseStateCondition,
  HouseSunCondition,
  HouseTimeCondition,
  HouseTriggerCondition,
  MAX_AUTOMATION_CONDITIONS,
  MAX_CONDITION_DEPTH,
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

  // `sun.sun` below the horizon is the night (sunset to sunrise), above it the day. A hold, an attribute or several
  // states mean something else and stay as they are.
  if (eid === 'sun.sun' && !forSeconds && (raw.attribute === undefined || raw.attribute === null)) {
    const value = valParsed.values.length === 1 ? valParsed.values[0]?.toLowerCase() : undefined;
    const night = value === 'below_horizon' ? true : value === 'above_horizon' ? false : null;
    if (night !== null) {
      return {
        kind: 'sun',
        is: night !== negated ? 'night' : 'day',
        sunriseOffsetMinutes: 0,
        sunsetOffsetMinutes: 0,
      };
    }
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
    if (def.kind === 'schedule') {
      if (valParsed.values.length !== 1) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid });
        return null;
      }
      const vl = (valParsed.values[0] as string).toLowerCase();
      const is = vl === 'on' || vl === 'true' ? true : vl === 'off' || vl === 'false' ? false : null;
      if (is === null) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid, detail: vl });
        return null;
      }
      return { kind: 'helper', helperId: def.id, check: 'schedule', is: negated ? !is : is };
    }
    if (def.kind === 'select') {
      const resolved: string[] = [];
      for (const v of valParsed.values) {
        const hit = def.options.find((o) => o.toLowerCase() === v.trim().toLowerCase());
        if (!hit) {
          c.reasons.push({ code: 'unsupported_condition', entityId: eid, detail: v });
          return null;
        }
        resolved.push(hit);
      }
      const token = resolved.length === 1 ? (resolved[0] as string) : resolved;
      return {
        kind: 'helper',
        helperId: def.id,
        check: 'select',
        ...(negated ? { isNot: token } : { is: token }),
      };
    }
    if (def.kind === 'text') {
      const vals = valParsed.values.map((v) => v.slice(0, 255));
      const token = vals.length === 1 ? (vals[0] as string) : vals;
      return {
        kind: 'helper',
        helperId: def.id,
        check: 'text',
        ...(negated ? { isNot: token } : { is: token }),
      };
    }
    if (def.kind === 'datetime') {
      if (valParsed.values.length !== 1) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid });
        return null;
      }
      const norm = normalizeHelperDatetimeValue(def.mode, valParsed.values[0] as string);
      if (!norm) {
        c.reasons.push({ code: 'unsupported_condition', entityId: eid, detail: valParsed.values[0] });
        return null;
      }
      return {
        kind: 'helper',
        helperId: def.id,
        check: 'datetime',
        ...(negated ? { isNot: norm } : { is: norm }),
      };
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
  const scale = (n: number | undefined, side: 'above' | 'below') =>
    n !== undefined && attrRes.scaleBrightness255 ? brightnessLimit(n, side, eid, cap.deviceName, c) : n;

  const parsed = HouseNumericCondition.safeParse({
    kind: 'numeric',
    deviceId: cap.deviceId,
    capabilityId: cap.capabilityId,
    ...(attrRes.attr ? { attribute: attrRes.attr } : {}),
    ...(aboveRes.num !== undefined ? { above: scale(aboveRes.num, 'above') } : {}),
    ...(belowRes.num !== undefined ? { below: scale(belowRes.num, 'below') } : {}),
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
  if (expr.kind === 'trigger_id') {
    const parsed = HouseTriggerCondition.safeParse({ kind: 'trigger', ids: expr.ids });
    if (!parsed.success) {
      c.reasons.push({ code: 'validation_failed', platform: 'trigger' });
      return null;
    }
    return expr.negated ? { kind: 'not', condition: parsed.data } : parsed.data;
  }
  if (expr.kind === 'month_in') {
    const parsed = HouseTimeCondition.safeParse({
      kind: 'time',
      months: expr.months,
      timeZone: c.index.ctx.timeZone,
    });
    if (!parsed.success) {
      c.reasons.push({ code: 'unsupported_condition', platform: 'time:months' });
      return null;
    }
    return expr.negated ? { kind: 'not', condition: parsed.data } : parsed.data;
  }
  if (expr.kind === 'entity_list_state') {
    if (expr.expanded) {
      for (const eid of expr.entityIds) {
        if (isHelperEntityId(eid)) continue;
        const cap = c.index.byEntityId.get(eid);
        if (!cap) continue;
        const platform = cap.meta.haPlatform?.trim().toLowerCase();
        // A YAML group without an entity registry entry has no `haPlatform`, yet HA's `expand()` still expands it.
        if (platform === 'group' || (cap.engine === 'homeassistant' && !platform)) {
          c.reasons.push({ code: 'unsupported_template', entityId: eid, detail: 'expand:group' });
          return null;
        }
      }
    }
    const parts: HouseAutomationCondition[] = [];
    for (const eid of expr.entityIds) {
      const sub = translateStateConditionForEntity(eid, { state: expr.value }, undefined, expr.wantNone, c);
      if (sub) parts.push(sub);
    }
    if (parts.length !== expr.entityIds.length) return null;
    if (parts.length === 1) return parts[0] as HouseAutomationCondition;
    return { kind: expr.wantNone ? 'all' : 'any', conditions: parts };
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
  const bound = resolveNumericTemplateBound(expr, c);
  if (!bound) return null;
  return translateNumericConditionForEntity(
    expr.entityId,
    {
      ...(bound.side === 'above' ? { above: bound.threshold } : { below: bound.threshold }),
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
    let afterHelperId: HouseHelperId | undefined;
    let beforeHelperId: HouseHelperId | undefined;
    if (raw.after !== undefined && raw.after !== null) {
      if (typeof raw.after === 'string' && raw.after.trim().toLowerCase().startsWith('input_datetime.')) {
        const eid = raw.after.trim().toLowerCase();
        const found = lookupHelper(c, eid);
        if (!found) {
          c.reasons.push({ code: 'unmapped_entity', entityId: eid, platform: 'time' });
          return null;
        }
        if (found.blocked) return null;
        if (found.def.kind !== 'datetime' || found.def.mode === 'date') {
          c.reasons.push({ code: 'unsupported_condition', platform: 'time', entityId: eid });
          return null;
        }
        afterHelperId = found.def.id;
      } else {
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
    }
    if (raw.before !== undefined && raw.before !== null) {
      if (typeof raw.before === 'string' && raw.before.trim().toLowerCase().startsWith('input_datetime.')) {
        const eid = raw.before.trim().toLowerCase();
        const found = lookupHelper(c, eid);
        if (!found) {
          c.reasons.push({ code: 'unmapped_entity', entityId: eid, platform: 'time' });
          return null;
        }
        if (found.blocked) return null;
        if (found.def.kind !== 'datetime' || found.def.mode === 'date') {
          c.reasons.push({ code: 'unsupported_condition', platform: 'time', entityId: eid });
          return null;
        }
        beforeHelperId = found.def.id;
      } else {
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
    if (after !== undefined && after === before) {
      // Home Assistant passes such a window at every time of day; keep it there rather than guess.
      c.reasons.push({ code: 'unsupported_condition', platform: 'time', detail: `${after}-${before}` });
      return null;
    }
    if (after !== undefined && before !== undefined && days && after > before) {
      // Home Assistant checks today's weekday on both sides of midnight; Whombat's overnight window counts the
      // small hours as the evening before. Two one-sided windows on the same days mean exactly Home Assistant's.
      const evening = HouseTimeCondition.safeParse({
        kind: 'time',
        after,
        days,
        timeZone: c.index.ctx.timeZone,
      });
      const morning = HouseTimeCondition.safeParse({
        kind: 'time',
        before,
        days,
        timeZone: c.index.ctx.timeZone,
      });
      if (!evening.success || !morning.success) {
        c.reasons.push({ code: 'unsupported_condition', platform: 'time' });
        return null;
      }
      return { kind: 'any', conditions: [evening.data, morning.data] };
    }
    const parsed = HouseTimeCondition.safeParse({
      kind: 'time',
      ...(after ? { after } : {}),
      ...(before ? { before } : {}),
      ...(afterHelperId ? { afterHelperId } : {}),
      ...(beforeHelperId ? { beforeHelperId } : {}),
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
    const idsParsed = parseStringOrList(raw.id);
    if (!idsParsed || idsParsed.templated || idsParsed.values.length === 0) {
      c.reasons.push({
        code: idsParsed?.templated ? 'unsupported_template' : 'unsupported_condition',
        platform: 'trigger',
      });
      return null;
    }
    const parsed = HouseTriggerCondition.safeParse({ kind: 'trigger', ids: idsParsed.values });
    if (!parsed.success) {
      c.reasons.push({ code: 'validation_failed', platform: 'trigger' });
      return null;
    }
    return parsed.data;
  }

  if (kind === 'device') {
    const devId = typeof raw.device_id === 'string' ? raw.device_id.trim() : undefined;
    const eid = typeof raw.entity_id === 'string' ? raw.entity_id.trim() : undefined;
    const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
    const type = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
    const cap = resolveDeviceEntity(c, eid, devId, domain || 'device');
    if (!cap) return null;
    const forSec = parseHoldSeconds(raw.for, c, cap.entityId ?? undefined);
    if (forSec === null) return null;

    if (raw.above !== undefined || raw.below !== undefined) {
      const above = finiteNum(raw.above) ?? undefined;
      const below = finiteNum(raw.below) ?? undefined;
      if (forSec !== undefined) {
        // Whombat's numeric check has no hold time.
        c.reasons.push({
          code: 'unsupported_device_condition',
          platform: `${domain}:${type}:for`,
          targetName: cap.deviceName,
        });
        return null;
      }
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
        ...(forSec ? { forSeconds: forSec } : {}),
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
