/**
 * Reading KvK Inline XBRL (XHTML, FY >= 2025), standalone or inside a KvK report-package ZIP (`META-INF/`).
 *
 * Hostile content (`<script>`, `<base>`, `xml:base`, `on*` event-handler attributes, `<iframe/object/embed>`,
 * external URLs in attributes or styles, `<!DOCTYPE`) causes the whole file to be refused (`unsafe`): kind is still
 * reported from its entry point when known, `readSource` is null and no facts are kept.
 */
import { FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { accountantEntrypointKind, currencyExponent } from '@whombat/core/finance';
import { attr, descendants, localName, parseXml, type XmlElement, XmlError } from '../../formats/xml';
import {
  emptyRead,
  extractIsoDate,
  isValidFinanceDate,
  parseXbrlNumeric,
  peekEntrypointKind,
} from './common';
import type { AccountantRead } from './types';
import {
  buildXbrlRead,
  findEntrypointFromTree,
  parseXbrlContexts,
  parseXbrlUnits,
  type RawXbrlFact,
} from './xbrl';

const INLINE_XBRL_NS = [
  'http://www.xbrl.org/2013/inlineXBRL',
  'http://www.xbrl.org/2008/inlineXBRL',
] as const;

const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'base',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'foreignobject',
]);

const EXTERNAL_REF_ATTRS = new Set([
  'src',
  'href',
  'action',
  'formaction',
  'poster',
  'data',
  'cite',
  'background',
  'codebase',
  'manifest',
  'ping',
]);

const XBRL_URI_ELEMENTS = new Set(['schemaref', 'linkbaseref', 'roleref', 'arcroleref', 'identifier']);

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i;
const EXTERNAL_URL_PREFIX = /^(?:https?:|\/\/|ftp:|file:|javascript:|vbscript:)/i;
const UNSAFE_STYLE_RE =
  /@import\b|expression\s*\(|url\s*\(\s*['"]?\s*(?:https?:|\/\/|ftp:|file:|javascript:|data:)/i;

/** Whether raw text looks like an Inline XBRL XHTML document. */
export function looksLikeIxbrl(text: string): boolean {
  const sample = text.slice(0, 32_768);
  return (
    INLINE_XBRL_NS.some((ns) => sample.includes(ns)) ||
    /<ix:(?:header|nonFraction|nonNumeric)\b/i.test(sample)
  );
}

/** Walks the entire XHTML tree and returns the first hostile construct found, or null when clean. */
function findUnsafeConstruct(root: XmlElement): string | null {
  const stack: XmlElement[] = [root];
  while (stack.length > 0) {
    const el = stack.pop() as XmlElement;
    const tag = el.local.toLowerCase();
    if (FORBIDDEN_ELEMENTS.has(tag)) return tag;

    if (tag === 'meta') {
      const httpEquiv = attr(el, 'http-equiv')?.trim().toLowerCase();
      if (httpEquiv === 'refresh' || httpEquiv === 'set-cookie') return 'meta';
    }

    if (tag === 'style' && UNSAFE_STYLE_RE.test(el.text)) return 'style';

    for (const [rawName, rawValue] of Object.entries(el.attributes)) {
      const lowerName = rawName.toLowerCase();
      const lowerLocal = localName(lowerName);
      const value = rawValue.trim();

      if (lowerName === 'xml:base') return 'xml:base';
      if (/^on[a-z]+$/.test(lowerName) || /^on[a-z]+$/.test(lowerLocal)) return lowerName;
      if (lowerLocal === 'style' && UNSAFE_STYLE_RE.test(value)) return 'style';

      if (EXTERNAL_REF_ATTRS.has(lowerLocal) && !XBRL_URI_ELEMENTS.has(tag)) {
        if (!value || value.startsWith('#')) continue;
        if (tag === 'link') return 'external_ref';
        let compactUrl = '';
        for (let i = 0; i < value.length; i++) {
          if (value.charCodeAt(i) > 0x20) compactUrl += value[i];
        }
        if (EXTERNAL_URL_PREFIX.test(compactUrl)) return 'external_ref';
        if (/^data:/i.test(compactUrl)) {
          if (!(tag === 'img' && lowerLocal === 'src' && SAFE_DATA_IMAGE.test(value))) {
            return 'external_ref';
          }
        }
      }
    }

    for (let i = el.children.length - 1; i >= 0; i--) {
      stack.push(el.children[i] as XmlElement);
    }
  }
  return null;
}

/** Collects an inline XBRL element's visible text, skipping `<ix:exclude>` subtrees. */
function ixText(el: XmlElement): string {
  let out = el.text;
  for (const child of el.children) {
    if (child.local.toLowerCase() === 'exclude') continue;
    out += ixText(child);
  }
  return out;
}

/** Transforms an `ix:nonFraction` formatted string into a plain lexical decimal string (`1234.56`). */
function parseIxNumber(raw: string, formatAttr: string | null): string | null {
  const s = raw.replace(/\u00a0/g, ' ').trim();
  const fmt = formatAttr ? localName(formatAttr).toLowerCase() : '';

  if (fmt === 'zero-dash' || fmt === 'zerodash' || fmt === 'fixed-zero' || fmt === 'fixedzero') {
    return /^[-–—\s0.,]*$/.test(s) ? '0' : null;
  }

  if (fmt === 'num-dot-decimal' || fmt === 'numdotdecimal' || fmt === 'num-dot-decimal-apos') {
    const cleaned = s.replace(/[\s,']/g, '');
    return /^[+-]?\d+(?:\.\d+)?$/.test(cleaned) ? cleaned : null;
  }

  if (fmt === 'num-comma-decimal' || fmt === 'numcommadecimal' || fmt === 'num-comma-decimal-apos') {
    const cleaned = s.replace(/[\s.']/g, '').replace(',', '.');
    return /^[+-]?\d+(?:\.\d+)?$/.test(cleaned) ? cleaned : null;
  }

  if (fmt === 'num-unit-decimal' || fmt === 'numunitdecimal') {
    const m = /^([+-]?[\d\s.,']+?)[^\d\s.,'+-]+(\d+)$/.exec(s);
    if (!m) return null;
    const whole = (m[1] as string).replace(/[\s.,']/g, '');
    return /^[+-]?\d+$/.test(whole) ? `${whole}.${m[2]}` : null;
  }

  // No transformation format: standard XBRL decimal (digits with optional decimal dot).
  const plain = s.replace(/\s+/g, '');
  if (/^[+-]?\d+(?:\.\d+)?$/.test(plain)) return plain;
  return null;
}

const IX_MONTHS: Readonly<Record<string, number>> = {
  januari: 1,
  jan: 1,
  january: 1,
  februari: 2,
  feb: 2,
  february: 2,
  maart: 3,
  mrt: 3,
  mar: 3,
  march: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  jun: 6,
  june: 6,
  juli: 7,
  jul: 7,
  july: 7,
  augustus: 8,
  aug: 8,
  august: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  oct: 10,
  october: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

function formatDate(year: number, month: number, day: number): string | null {
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isValidFinanceDate(date) ? date : null;
}

/** Parses ISO or iXBRL-formatted dates (`31 december 2025`, `31-12-2025`, `December 31, 2025`). */
function parseIxDate(raw: string, formatAttr: string | null): string | null {
  const iso = extractIsoDate(raw);
  if (iso) return iso;
  const s = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const fmt = formatAttr ? localName(formatAttr).toLowerCase() : '';

  const mdy = fmt.includes('month-day-year') || fmt.includes('monthdayyear');
  const num = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (num) {
    const a = Number(num[1]);
    const b = Number(num[2]);
    const y = Number(num[3]);
    return mdy ? formatDate(y, a, b) : formatDate(y, b, a);
  }

  const dmyName = /^(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})$/i.exec(s);
  if (dmyName) {
    const month = IX_MONTHS[(dmyName[2] as string).toLowerCase()];
    if (month) return formatDate(Number(dmyName[3]), month, Number(dmyName[1]));
  }

  const mdyName = /^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s);
  if (mdyName) {
    const month = IX_MONTHS[(mdyName[1] as string).toLowerCase()];
    if (month) return formatDate(Number(mdyName[3]), month, Number(mdyName[2]));
  }
  return null;
}

/** Reads an Inline XBRL XHTML document from raw bytes. */
export function readIxbrlBytes(bytes: Uint8Array): AccountantRead {
  let root: XmlElement;
  try {
    root = parseXml(bytes, { maxBytes: FINANCE_DOCUMENT_MAX_BYTES });
  } catch (err) {
    if (err instanceof XmlError && err.code === 'doctype') {
      const hint = peekEntrypointKind(bytes);
      return emptyRead({
        ...(hint ?? {}),
        readSource: null,
        sure: false,
        problems: [{ code: 'unsafe', at: 'doctype' }],
      });
    }
    if (err instanceof XmlError && err.code === 'too_large') {
      return emptyRead({ problems: [{ code: 'too_large', at: null }] });
    }
    return emptyRead({ problems: [{ code: 'unreadable', at: 'ixbrl' }] });
  }

  const entrypoint = findEntrypointFromTree(root);
  const mapped = entrypoint ? accountantEntrypointKind(entrypoint) : null;

  // Check the entire tree for hostile constructs BEFORE returning any facts.
  const unsafeAt = findUnsafeConstruct(root);
  if (unsafeAt) {
    return emptyRead({
      kind: mapped?.kind ?? 'other',
      topic: mapped?.topic ?? 'other',
      role: mapped ? (mapped.kind === 'accountant_report' ? 'report' : 'main') : 'attachment',
      readSource: null,
      sure: false,
      problems: [{ code: 'unsafe', at: unsafeAt }],
    });
  }

  if (!entrypoint || !mapped) return emptyRead();

  const contexts = parseXbrlContexts(descendants(root, 'context'));
  const units = parseXbrlUnits(descendants(root, 'unit'));
  const rawFacts: RawXbrlFact[] = [];

  for (const el of descendants(root, 'nonFraction')) {
    if (attr(el, 'nil')?.toLowerCase() === 'true') continue;
    const nameAttr = attr(el, 'name')?.trim();
    const contextRef = attr(el, 'contextRef')?.trim() ?? null;
    if (!nameAttr || !contextRef) continue;

    const unitRef = attr(el, 'unitRef')?.trim() ?? null;
    const decimals = attr(el, 'decimals')?.trim() ?? null;
    const scaleAttr = attr(el, 'scale')?.trim();
    const scale = scaleAttr ? Number(scaleAttr) : 0;
    if (!Number.isInteger(scale)) continue;
    const negate = attr(el, 'sign')?.trim() === '-';
    const formatAttr = attr(el, 'format')?.trim() ?? null;

    const decimal = parseIxNumber(ixText(el), formatAttr);
    if (decimal === null) continue;
    const currency = (unitRef ? units.get(unitRef) : undefined) ?? 'EUR';
    const amountMinor = parseXbrlNumeric(decimal, {
      exponent: currencyExponent(currency),
      scale,
      decimals,
      negate,
    });
    if (amountMinor === null) continue;

    rawFacts.push({
      concept: localName(nameAttr),
      contextRef,
      unitRef,
      decimals,
      rawText: decimal,
      amountMinor,
    });
  }

  for (const el of descendants(root, 'nonNumeric')) {
    if (attr(el, 'nil')?.toLowerCase() === 'true') continue;
    const nameAttr = attr(el, 'name')?.trim();
    const contextRef = attr(el, 'contextRef')?.trim() ?? null;
    if (!nameAttr || !contextRef) continue;
    const formatAttr = attr(el, 'format')?.trim() ?? null;
    const text = ixText(el).trim();
    rawFacts.push({
      concept: localName(nameAttr),
      contextRef,
      unitRef: null,
      decimals: null,
      rawText: text,
      parsedDate: parseIxDate(text, formatAttr),
    });
  }

  return buildXbrlRead({ source: 'ixbrl', entrypoint, contexts, units, rawFacts });
}
