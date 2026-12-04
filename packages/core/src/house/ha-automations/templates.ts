/**
 * Pure, zero-eval parser for simple Home Assistant Jinja2 template comparisons.
 *
 * Accepts only safe, unambiguous state and numeric comparisons (`is_state`, `states(...) == ...`,
 * `is_state_attr`, `state_attr`, `states(...) | float > N`, simple `and`/`or`/`not`). Anything more
 * expressive (arithmetic, multi-entity comparisons, `now()`, loops, filters beyond `float`/`int`/`lower`/`trim`)
 * returns `{ ok: false }` so the automation stays in Home Assistant.
 */

export type SimpleTemplateExpr =
  | {
      kind: 'state_eq';
      entityId: string;
      attribute?: string;
      values: string[];
      negated: boolean;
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

function parseQuotedStringOrList(raw: string): string[] | null {
  const s = raw.trim();
  const single = unquote(s);
  if (single !== null) return [single];
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return null;
    const out: string[] = [];
    for (const part of inner.split(',')) {
      const val = unquote(part);
      if (val === null) return null;
      out.push(val);
    }
    return out.length > 0 && out.length <= 16 ? out : null;
  }
  return null;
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
    const num = /^(float|int)(?:\(\s*([+-]?\d+(?:\.\d+)?)\s*\))?$/i.exec(f);
    if (num) {
      const kind = (num[1] ?? '').toLowerCase() as 'float' | 'int';
      if (kind === 'int' || cast === 'int') {
        cast = 'int';
      } else if (cast === 'none') {
        cast = 'float';
        castDefault = num[2] !== undefined ? Number(num[2]) : undefined;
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

function parseAtomic(raw: string): SimpleTemplateExpr | null {
  let s = stripBalancedParens(raw);
  let negated = false;
  if (/^not\s+/i.test(s)) {
    negated = true;
    s = stripBalancedParens(s.replace(/^not\s+/i, ''));
  }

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

  // Equality / inequality: `<accessor> == 'val'` or `'val' == <accessor>` (and `!=`)
  const eqMatch = /^(.+?)\s*(==|!=)\s*(.+)$/.exec(s);
  if (eqMatch) {
    const lhs = eqMatch[1] ?? '';
    const op = eqMatch[2] as '==' | '!=';
    const rhs = eqMatch[3] ?? '';
    const effNeg = op === '!=' ? !negated : negated;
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
