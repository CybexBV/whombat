/**
 * Pure, zero-eval parser for simple Home Assistant Jinja2 template comparisons.
 *
 * Accepts only safe, unambiguous state and numeric comparisons (`is_state`, `states(...) == ...`,
 * `is_state_attr`, `state_attr`, `states(...) | float > N`, simple `and`/`or`/`not`). Anything more
 * expressive (arithmetic, multi-entity comparisons, `now()`, loops, filters beyond `float`/`int`/`lower`/`trim`)
 * returns `{ ok: false }` so the automation stays in Home Assistant.
 */

/** Every Home Assistant `alarm_control_panel` state that starts with `armed_`. */
export const HA_ALARM_ARMED_STATES = [
  'armed_away',
  'armed_home',
  'armed_night',
  'armed_vacation',
  'armed_custom_bypass',
] as const;

export type SimpleTemplateExpr =
  | {
      kind: 'state_eq';
      entityId: string;
      attribute?: string;
      values: string[];
      negated: boolean;
      /** True for forms (such as `startswith('armed_')`) that translate as a condition but not a state trigger. */
      conditionOnly?: true;
    }
  | {
      kind: 'entity_list_state';
      entityIds: string[];
      value: string;
      wantNone: boolean;
      expanded: boolean;
    }
  | {
      kind: 'numeric_cmp';
      entityId: string;
      attribute?: string;
      op: '>' | '>=' | '<' | '<=';
      threshold: number;
      /** How the value was made a number first: not at all (`none`), `| float` (with its default) or `| int`. */
      cast: 'none' | 'float' | 'int';
      castDefault?: number;
    }
  | {
      kind: 'trigger_id';
      ids: string[];
      negated: boolean;
    }
  | {
      kind: 'month_in';
      months: number[];
      negated: boolean;
    }
  | {
      kind: 'and';
      clauses: SimpleTemplateExpr[];
    }
  | {
      kind: 'or';
      clauses: SimpleTemplateExpr[];
    };

export type SimpleTemplateNumericCmp = Extract<SimpleTemplateExpr, { kind: 'numeric_cmp' }>;

export type ParseSimpleTemplateResult = { ok: true; expr: SimpleTemplateExpr } | { ok: false };

/** True when a string (or any nested value inside an object/array) contains Jinja2 template markers. */
export function hasTemplateSyntax(value: unknown, depth = 0): boolean {
  if (depth > 16 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return value.includes('{{') || value.includes('{%') || value.includes('{#');
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasTemplateSyntax(item, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) => hasTemplateSyntax(v, depth + 1));
  }
  return false;
}

const ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const ATTR_RE = /^[a-zA-Z0-9_]+$/;

function stripOuterTemplate(raw: string): string | null {
  const s = raw.trim();
  if (s.includes('{%') || s.includes('{#')) return null;
  const open = s.indexOf('{{');
  const close = s.lastIndexOf('}}');
  if (open !== 0 || close !== s.length - 2) return null;
  const inner = s.slice(2, -2).trim();
  // Reject multiple template blocks glued together.
  if (inner.includes('{{') || inner.includes('}}')) return null;
  return inner.length > 0 ? inner : null;
}

function unquote(token: string): string | null {
  const t = token.trim();
  if (t.length < 2) return null;
  const q = t[0];
  if ((q !== "'" && q !== '"') || t[t.length - 1] !== q) return null;
  const body = t.slice(1, -1);
  // Reject unescaped inner quotes or escape tricks.
  if (body.includes(q) || body.includes('\\')) return null;
  return body;
}

function stripBalancedParens(s: string): string {
  let out = s.trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0;
    let inQuote: string | null = null;
    let wrapsWhole = true;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        inQuote = ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < out.length - 1) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (!wrapsWhole || depth !== 0) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

/** Splits `expr` on a top-level keyword (`and` or `or`) outside quotes and parentheses/brackets. */
function splitTopLevelKeyword(expr: string, keyword: 'and' | 'or'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote: string | null = null;
  let start = 0;
  const kwLen = keyword.length;

  const isBoundary = (ch: string | undefined) => !ch || !/[A-Za-z0-9_]/.test(ch);

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inQuote = ch;
      continue;
    }
    if (ch === '(' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth--;
      continue;
    }
    if (
      depth === 0 &&
      expr.slice(i, i + kwLen).toLowerCase() === keyword &&
      isBoundary(expr[i - 1]) &&
      isBoundary(expr[i + kwLen])
    ) {
      parts.push(expr.slice(start, i).trim());
      start = i + kwLen;
      i += kwLen - 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function parseQuotedStringList(raw: string): string[] | null {
  const s = raw.trim();
  if (!((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('(') && s.endsWith(')')))) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return null;
  const out: string[] = [];
  for (const part of inner.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const val = unquote(trimmed);
    if (val === null) return null;
    out.push(val);
  }
  return out.length > 0 && out.length <= 16 ? out : null;
}

function parseQuotedStringOrList(raw: string): string[] | null {
  const s = raw.trim();
  const single = unquote(s);
  if (single !== null) return [single];
  return parseQuotedStringList(s);
}

function parseMonthNumber(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
}

function parseMonthList(raw: string): number[] | null {
  const s = raw.trim();
  if (!((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('(') && s.endsWith(')')))) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return null;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of inner.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = parseMonthNumber(trimmed);
    if (m === null) return null;
    if (!seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out.length > 0 && out.length <= 12 ? out : null;
}

interface ParsedAccessor {
  entityId: string;
  attribute?: string;
  cast: 'none' | 'float' | 'int';
  castDefault?: number;
}

function parseAccessor(raw: string): ParsedAccessor | null {
  const s = stripBalancedParens(raw);
  // Split optional filters: `| float`, `| float(0)`, `| int`, `| int(0)`, `| lower`, `| trim`, `| string`, in order:
  // what the value is at the end (text or a number, and how it got there) decides what the comparison means.
  const pipeParts = s.split('|').map((p) => p.trim());
  const base = stripBalancedParens(pipeParts[0] ?? '');
  let cast: ParsedAccessor['cast'] = 'none';
  let castDefault: number | undefined;
  for (let i = 1; i < pipeParts.length; i++) {
    const f = pipeParts[i] ?? '';
    const num = /^(float|int)(?:\(\s*(?:default\s*=\s*)?([+-]?\d+(?:\.\d+)?)\s*\))?$/i.exec(f);
    if (num) {
      const kind = (num[1] ?? '').toLowerCase() as 'float' | 'int';
      const nextDefault = num[2] !== undefined ? Number(num[2]) : undefined;
      if (cast === 'none') {
        cast = kind;
        castDefault = nextDefault;
      } else if (kind === 'int') {
        const truncPrev = castDefault !== undefined ? Math.trunc(castDefault) : undefined;
        // On `nan`/`inf`, an earlier `float` succeeds and a later `int(D2)` falls back to `D2`.
        if (cast === 'float' && nextDefault !== undefined && nextDefault !== truncPrev) {
          return null;
        }
        cast = 'int';
        castDefault = truncPrev;
      }
    } else if (/^string$/i.test(f)) {
      cast = 'none';
      castDefault = undefined;
    } else if (/^(?:lower|trim)$/i.test(f)) {
      // Text normalization; on a number it is an error in Home Assistant, so that stays there.
      if (cast !== 'none') return null;
    } else {
      return null;
    }
  }

  const statesMatch = /^states\(\s*(['"][^'"]+['"])\s*\)$/.exec(base);
  if (statesMatch) {
    const eid = unquote(statesMatch[1] ?? '')?.toLowerCase();
    if (!eid || !ENTITY_RE.test(eid)) return null;
    return { entityId: eid, cast, ...(castDefault !== undefined ? { castDefault } : {}) };
  }

  const attrMatch = /^state_attr\(\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(base);
  if (attrMatch) {
    const eid = unquote(attrMatch[1] ?? '')?.toLowerCase();
    const attr = unquote(attrMatch[2] ?? '');
    if (!eid || !ENTITY_RE.test(eid) || !attr || !ATTR_RE.test(attr)) return null;
    return { entityId: eid, attribute: attr, cast, ...(castDefault !== undefined ? { castDefault } : {}) };
  }

  return null;
}

function parseLiteralEntityList(raw: string, expanded: boolean): string[] | null {
  const s = raw.trim();
  if (!s.startsWith('[') || !s.endsWith(']')) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return null;
  const parts = inner.split(',');
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const trimmed = (parts[i] ?? '').trim();
    if (!trimmed) {
      // Allow a single trailing comma, never an empty slot in the middle.
      if (i === parts.length - 1) continue;
      return null;
    }
    const val = unquote(trimmed)?.toLowerCase();
    if (!val || !ENTITY_RE.test(val) || val.startsWith('group.') || (expanded && val.startsWith('zone.'))) {
      return null;
    }
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out.length > 0 && out.length <= 32 ? out : null;
}

/** Splits `expr` on top-level `|` outside quotes and parentheses/brackets. */
function splitTopLevelPipe(expr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote: string | null = null;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuote) {
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inQuote = ch;
      continue;
    }
    if (ch === '(' || ch === '[') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      depth--;
      continue;
    }
    if (depth === 0 && ch === '|') {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

/**
 * Matches only literal entity-list state-count checks:
 * - `expand([...entity ids...]) | selectattr('state', 'eq', 'on') | list | count == 0` (and `!= 0` / `> 0`)
 * - `[...entity ids...] | select('is_state', 'on') | list | count == 0` (and `!= 0` / `> 0`)
 * Rejects `expand` of a group, an area, or any non-literal list, and any threshold other than 0.
 */
function parseEntityListStateCount(s: string, negated: boolean): SimpleTemplateExpr | null {
  let rawPipeline: string;
  let zeroMatch: boolean;

  const trailing = /^([\s\S]+?)\s*(?<![<>!=])(==|!=|>)\s*0$/.exec(s);
  const leading = !trailing ? /^0\s*(==|!=|<(?!=))\s*([\s\S]+)$/.exec(s) : null;
  if (trailing) {
    rawPipeline = (trailing[1] ?? '').trim();
    zeroMatch = trailing[2] === '==';
  } else if (leading) {
    rawPipeline = (leading[2] ?? '').trim();
    zeroMatch = leading[1] === '==';
  } else {
    return null;
  }

  const pipeParts = splitTopLevelPipe(stripBalancedParens(rawPipeline));
  if (pipeParts.length !== 4) return null;
  const [sourcePart, filterPart, listPart, countPart] = pipeParts as [string, string, string, string];
  if (!/^list$/i.test(listPart) || !/^(?:count|length)$/i.test(countPart)) return null;

  const wantNone = negated ? !zeroMatch : zeroMatch;

  const expandMatch = /^expand\(\s*(\[[\s\S]*\])\s*\)$/.exec(sourcePart);
  if (expandMatch) {
    const entityIds = parseLiteralEntityList(expandMatch[1] ?? '', true);
    if (!entityIds) return null;
    const sel = /^selectattr\(\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(
      filterPart,
    );
    if (!sel) return null;
    const attr = unquote(sel[1] ?? '');
    const testOp = unquote(sel[2] ?? '');
    const value = unquote(sel[3] ?? '');
    if (attr !== 'state' || (testOp !== 'eq' && testOp !== 'equalto' && testOp !== '==')) return null;
    if (value === null || value.length === 0) return null;
    return { kind: 'entity_list_state', entityIds, value, wantNone, expanded: true };
  }

  const entityIds = parseLiteralEntityList(sourcePart, false);
  if (entityIds) {
    const sel = /^select\(\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(filterPart);
    if (!sel) return null;
    const testName = unquote(sel[1] ?? '');
    const value = unquote(sel[2] ?? '');
    if (testName !== 'is_state' || value === null || value.length === 0) return null;
    return { kind: 'entity_list_state', entityIds, value, wantNone, expanded: false };
  }

  return null;
}

function parseAtomic(raw: string): SimpleTemplateExpr | null {
  let s = stripBalancedParens(raw);
  let negated = false;
  if (/^not\s+/i.test(s)) {
    negated = true;
    s = stripBalancedParens(s.replace(/^not\s+/i, ''));
  }

  // `states('alarm_control_panel.x').startswith('armed_')` (and its `not` twin)
  const startswithMatch = /^states\(\s*(['"][^'"]+['"])\s*\)\.startswith\(\s*(['"][^'"]+['"])\s*\)$/.exec(s);
  if (startswithMatch) {
    const eid = unquote(startswithMatch[1] ?? '')?.toLowerCase();
    const prefix = unquote(startswithMatch[2] ?? '');
    if (!eid || !ENTITY_RE.test(eid) || !eid.startsWith('alarm_control_panel.') || prefix !== 'armed_') {
      return null;
    }
    return {
      kind: 'state_eq',
      entityId: eid,
      values: [...HA_ALARM_ARMED_STATES],
      negated,
      conditionOnly: true,
    };
  }

  const listCount = parseEntityListStateCount(s, negated);
  if (listCount) return listCount;

  // `is_state('entity.id', 'on')` or `is_state('entity.id', ['a', 'b'])`
  const isStateMatch = /^is_state\(\s*(['"][^'"]+['"])\s*,\s*(.+)\s*\)$/.exec(s);
  if (isStateMatch) {
    const eid = unquote(isStateMatch[1] ?? '')?.toLowerCase();
    const values = parseQuotedStringOrList(isStateMatch[2] ?? '');
    if (!eid || !ENTITY_RE.test(eid) || !values) return null;
    return { kind: 'state_eq', entityId: eid, values, negated };
  }

  // `is_state_attr('entity.id', 'attr', 'val')`
  const isAttrMatch = /^is_state_attr\(\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*,\s*(.+)\s*\)$/.exec(s);
  if (isAttrMatch) {
    const eid = unquote(isAttrMatch[1] ?? '')?.toLowerCase();
    const attr = unquote(isAttrMatch[2] ?? '');
    const rawVal = (isAttrMatch[3] ?? '').trim();
    if (!eid || !ENTITY_RE.test(eid) || !attr || !ATTR_RE.test(attr)) return null;
    const strVal = unquote(rawVal);
    if (strVal !== null) {
      return { kind: 'state_eq', entityId: eid, attribute: attr, values: [strVal], negated };
    }
    if (rawVal === 'true' || rawVal === 'True' || rawVal === 'false' || rawVal === 'False') {
      return {
        kind: 'state_eq',
        entityId: eid,
        attribute: attr,
        values: [rawVal.toLowerCase() === 'true' ? 'on' : 'off'],
        negated,
      };
    }
    return null;
  }

  // `trigger.id in [...]` / `trigger.id not in [...]`
  const trigInMatch = /^trigger\.id\s+(not\s+in|in)\s+(.+)$/i.exec(s);
  if (trigInMatch) {
    const isNotIn = /^not\s+in$/i.test(trigInMatch[1] ?? '');
    const ids = parseQuotedStringList(trigInMatch[2] ?? '');
    if (!ids) return null;
    return { kind: 'trigger_id', ids, negated: isNotIn ? !negated : negated };
  }

  // `now().month in [...]` / `now().month not in [...]`
  const monthInMatch = /^now\(\s*\)\.month\s+(not\s+in|in)\s+(.+)$/i.exec(s);
  if (monthInMatch) {
    const isNotIn = /^not\s+in$/i.test(monthInMatch[1] ?? '');
    const months = parseMonthList(monthInMatch[2] ?? '');
    if (!months) return null;
    return { kind: 'month_in', months, negated: isNotIn ? !negated : negated };
  }

  // Equality / inequality: `<accessor> == 'val'` or `'val' == <accessor>` (and `!=`),
  // `trigger.id == 'x'`, and `now().month == N`
  const eqMatch = /^(.+?)\s*(==|!=)\s*(.+)$/.exec(s);
  if (eqMatch) {
    const lhs = eqMatch[1] ?? '';
    const op = eqMatch[2] as '==' | '!=';
    const rhs = eqMatch[3] ?? '';
    const effNeg = op === '!=' ? !negated : negated;
    const lhsClean = stripBalancedParens(lhs);
    const rhsClean = stripBalancedParens(rhs);
    if (lhsClean === 'trigger.id') {
      const id = unquote(rhsClean);
      if (id !== null && id.trim().length > 0) return { kind: 'trigger_id', ids: [id], negated: effNeg };
      return null;
    }
    if (rhsClean === 'trigger.id') {
      const id = unquote(lhsClean);
      if (id !== null && id.trim().length > 0) return { kind: 'trigger_id', ids: [id], negated: effNeg };
      return null;
    }
    if (/^now\(\s*\)\.month$/i.test(lhsClean)) {
      const m = parseMonthNumber(rhsClean);
      if (m !== null) return { kind: 'month_in', months: [m], negated: effNeg };
      return null;
    }
    if (/^now\(\s*\)\.month$/i.test(rhsClean)) {
      const m = parseMonthNumber(lhsClean);
      if (m !== null) return { kind: 'month_in', months: [m], negated: effNeg };
      return null;
    }
    const accL = parseAccessor(lhs);
    const strR = unquote(rhs);
    if (accL && strR !== null && accL.cast === 'none') {
      return {
        kind: 'state_eq',
        entityId: accL.entityId,
        ...(accL.attribute ? { attribute: accL.attribute } : {}),
        values: [strR],
        negated: effNeg,
      };
    }
    const accR = parseAccessor(rhs);
    const strL = unquote(lhs);
    if (accR && strL !== null && accR.cast === 'none') {
      return {
        kind: 'state_eq',
        entityId: accR.entityId,
        ...(accR.attribute ? { attribute: accR.attribute } : {}),
        values: [strL],
        negated: effNeg,
      };
    }
    return null;
  }

  // Numeric comparison: `<accessor> > 21.5` (and `>=`, `<`, `<=`, or reversed `21.5 < <accessor>`)
  if (!negated) {
    const cmpMatch = /^(.+?)\s*(>=|<=|>|<)\s*(.+)$/.exec(s);
    if (cmpMatch) {
      const lhs = (cmpMatch[1] ?? '').trim();
      const op = cmpMatch[2] as '>' | '>=' | '<' | '<=';
      const rhs = (cmpMatch[3] ?? '').trim();
      const numRe = /^[+-]?\d+(?:\.\d+)?$/;

      const accL = parseAccessor(lhs);
      if (accL && numRe.test(rhs)) {
        const threshold = Number(rhs);
        if (!Number.isFinite(threshold)) return null;
        return {
          kind: 'numeric_cmp',
          entityId: accL.entityId,
          ...(accL.attribute ? { attribute: accL.attribute } : {}),
          op,
          threshold,
          cast: accL.cast,
          ...(accL.castDefault !== undefined ? { castDefault: accL.castDefault } : {}),
        };
      }
      const accR = parseAccessor(rhs);
      if (accR && numRe.test(lhs)) {
        const threshold = Number(lhs);
        if (!Number.isFinite(threshold)) return null;
        const flipped: Record<'>' | '>=' | '<' | '<=', '>' | '>=' | '<' | '<='> = {
          '>': '<',
          '>=': '<=',
          '<': '>',
          '<=': '>=',
        };
        return {
          kind: 'numeric_cmp',
          entityId: accR.entityId,
          ...(accR.attribute ? { attribute: accR.attribute } : {}),
          op: flipped[op],
          threshold,
          cast: accR.cast,
          ...(accR.castDefault !== undefined ? { castDefault: accR.castDefault } : {}),
        };
      }
    }
  }

  return null;
}

function parseCompound(raw: string, depth: number): SimpleTemplateExpr | null {
  if (depth > 3) return null;
  const s = stripBalancedParens(raw);
  if (!s) return null;

  const orParts = splitTopLevelKeyword(s, 'or');
  if (orParts.length > 1) {
    if (orParts.length > 4) return null;
    const clauses: SimpleTemplateExpr[] = [];
    for (const part of orParts) {
      const parsed = parseCompound(part, depth + 1);
      if (!parsed) return null;
      clauses.push(parsed);
    }
    return { kind: 'or', clauses };
  }

  const andParts = splitTopLevelKeyword(s, 'and');
  if (andParts.length > 1) {
    if (andParts.length > 4) return null;
    const clauses: SimpleTemplateExpr[] = [];
    for (const part of andParts) {
      const parsed = parseCompound(part, depth + 1);
      if (!parsed) return null;
      clauses.push(parsed);
    }
    return { kind: 'and', clauses };
  }

  return parseAtomic(s);
}

/**
 * Parses a simple Home Assistant Jinja2 template (`{{ ... }}`) into a structured comparison AST.
 * Returns `{ ok: false }` for anything beyond simple state/numeric comparisons.
 */
export function parseSimpleHaTemplate(raw: string): ParseSimpleTemplateResult {
  const inner = stripOuterTemplate(raw);
  if (!inner) return { ok: false };
  const expr = parseCompound(inner, 0);
  if (!expr) return { ok: false };
  return { ok: true, expr };
}

export type ParsedNotifyTemplatePart =
  | { kind: 'text'; text: string }
  | {
      kind: 'reading';
      entityId: string;
      attribute?: string;
      round?: number;
      asInt?: boolean;
    }
  | {
      kind: 'trigger_device';
      field: 'name' | 'room' | 'name_and_room';
    };

export type ParseNotifyMessageTemplateResult =
  | { ok: true; parts: ParsedNotifyTemplatePart[] }
  | { ok: false };

const TRIGGER_ENTITY_REF = /^trigger(?:\.(?:to_state|from_state))?\.entity_id$/;

function isTriggerNameAtom(raw: string): boolean {
  const s = stripBalancedParens(raw);
  if (
    s === 'trigger.to_state.name' ||
    s === 'trigger.from_state.name' ||
    s === 'trigger.to_state.attributes.friendly_name' ||
    s === 'trigger.from_state.attributes.friendly_name'
  ) {
    return true;
  }
  const attrMatch = /^state_attr\(\s*([^,]+?)\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(s);
  if (attrMatch) {
    const ref = stripBalancedParens(attrMatch[1] ?? '');
    const attr = unquote(attrMatch[2] ?? '');
    if (TRIGGER_ENTITY_REF.test(ref) && attr === 'friendly_name') return true;
  }
  const devMatch = /^device_attr\(\s*([^,]+?)\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(s);
  if (devMatch) {
    const ref = stripBalancedParens(devMatch[1] ?? '');
    const attr = unquote(devMatch[2] ?? '');
    if (TRIGGER_ENTITY_REF.test(ref) && (attr === 'name' || attr === 'name_by_user')) return true;
  }
  return false;
}

function isTriggerRoomAtom(raw: string): boolean {
  const s = stripBalancedParens(raw);
  const areaMatch = /^area_name\(\s*([^)]+?)\s*\)$/.exec(s);
  if (!areaMatch) return false;
  return TRIGGER_ENTITY_REF.test(stripBalancedParens(areaMatch[1] ?? ''));
}

function parseNotifyTriggerDeviceExpr(
  raw: string,
): Extract<ParsedNotifyTemplatePart, { kind: 'trigger_device' }> | null {
  const s = stripBalancedParens(raw);
  if (!s) return null;
  const pipeParts = splitTopLevelPipe(s);
  const base = stripBalancedParens(pipeParts[0] ?? '');
  for (let i = 1; i < pipeParts.length; i++) {
    const f = (pipeParts[i] ?? '').trim();
    if (!/^(?:string|trim)$/i.test(f)) return null;
  }
  const orParts = splitTopLevelKeyword(base, 'or');
  if (orParts.length > 3) return null;
  if (orParts.every((p) => isTriggerRoomAtom(p))) {
    return { kind: 'trigger_device', field: 'room' };
  }
  const first = orParts[0] ?? '';
  if (
    isTriggerNameAtom(first) &&
    orParts.slice(1).every((p) => {
      const clean = stripBalancedParens(p);
      return isTriggerNameAtom(clean) || TRIGGER_ENTITY_REF.test(clean);
    })
  ) {
    return { kind: 'trigger_device', field: 'name' };
  }
  return null;
}

function parseNotifyReadingExpr(raw: string): Extract<ParsedNotifyTemplatePart, { kind: 'reading' }> | null {
  const s = stripBalancedParens(raw);
  if (!s) return null;
  const pipeParts = s.split('|').map((p) => p.trim());
  const base = stripBalancedParens(pipeParts[0] ?? '');

  let entityId: string | undefined;
  let attribute: string | undefined;

  const statesMatch = /^states\(\s*(['"][^'"]+['"])\s*\)$/.exec(base);
  if (statesMatch) {
    const eid = unquote(statesMatch[1] ?? '')?.toLowerCase();
    if (!eid || !ENTITY_RE.test(eid)) return null;
    entityId = eid;
  } else {
    const attrMatch = /^state_attr\(\s*(['"][^'"]+['"])\s*,\s*(['"][^'"]+['"])\s*\)$/.exec(base);
    if (!attrMatch) return null;
    const eid = unquote(attrMatch[1] ?? '')?.toLowerCase();
    const attr = unquote(attrMatch[2] ?? '');
    if (!eid || !ENTITY_RE.test(eid) || !attr || !ATTR_RE.test(attr)) return null;
    entityId = eid;
    attribute = attr;
  }

  let round: number | undefined;
  let asInt = false;
  let seenFloat = false;
  for (let i = 1; i < pipeParts.length; i++) {
    const f = pipeParts[i] ?? '';
    if (/^float$/i.test(f)) {
      if (seenFloat || round !== undefined || asInt) return null;
      seenFloat = true;
      continue;
    }
    const roundMatch = /^round(?:\(\s*(\d)\s*\))?$/i.exec(f);
    if (roundMatch) {
      if (round !== undefined || asInt) return null;
      const digits = roundMatch[1] !== undefined ? Number(roundMatch[1]) : 0;
      if (!Number.isInteger(digits) || digits < 0 || digits > 6) return null;
      round = digits;
      continue;
    }
    if (/^int$/i.test(f)) {
      if (round !== undefined || asInt) return null;
      asInt = true;
      continue;
    }
    return null;
  }

  return {
    kind: 'reading',
    entityId,
    ...(attribute ? { attribute } : {}),
    ...(round !== undefined ? { round } : {}),
    ...(asInt ? { asInt: true } : {}),
  };
}

/**
 * Parses a notify message template containing plain `states('entity.id')`, `state_attr('entity.id', 'attr')`
 * expressions (optionally piped through `| float`, `| round(n)` or `| int`), or trigger-device name/area
 * references (`trigger.to_state.name`, `area_name(trigger.entity_id)`, etc.). Anything more expressive returns
 * `{ ok: false }` so the automation stays in Home Assistant.
 */
export function parseNotifyMessageTemplate(raw: string): ParseNotifyMessageTemplateResult {
  if (raw.includes('{%') || raw.includes('{#')) return { ok: false };
  const parts: ParsedNotifyTemplatePart[] = [];
  let cursor = 0;
  let readingCount = 0;

  while (cursor < raw.length) {
    const open = raw.indexOf('{{', cursor);
    const strayClose = raw.indexOf('}}', cursor);
    if (strayClose !== -1 && (open === -1 || strayClose < open)) return { ok: false };
    if (open === -1) {
      const tail = raw.slice(cursor);
      if (tail.length > 0) parts.push({ kind: 'text', text: tail });
      break;
    }
    if (open > cursor) {
      parts.push({ kind: 'text', text: raw.slice(cursor, open) });
    }
    const close = raw.indexOf('}}', open + 2);
    if (close === -1) return { ok: false };
    const inner = raw.slice(open + 2, close);
    if (inner.includes('{{')) return { ok: false };
    const part = parseNotifyTriggerDeviceExpr(inner) ?? parseNotifyReadingExpr(inner);
    if (!part) return { ok: false };
    readingCount += 1;
    if (readingCount > 8) return { ok: false };
    parts.push(part);
    cursor = close + 2;
  }

  if (readingCount === 0 || parts.length === 0 || parts.length > 17) return { ok: false };
  return { ok: true, parts };
}
