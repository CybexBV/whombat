/**
 * Reading Dutch SBR XBRL instances (`<xbrli:xbrl>`): tax office filings (OB return, OB suppletie, ICP, VPB, dividend
 * tax, private income tax), trade register annual accounts (NT) and NBA accountant reports.
 *
 * Uses Finance's strict XML parser (`formats/xml.ts`): no DOCTYPE, no entity declarations, no network fetches of
 * `schemaRef` or `linkbaseRef`, and ISO-8859-1 XML prologs decoded automatically.
 */
import type {
  AccountantDocKind,
  AccountantFact,
  AccountantFileProblem,
  AccountantPeriod,
} from '@whombat/core';
import {
  ACCOUNTANT_FACT_KEYS,
  type AccountantEntrypoint,
  ANNUAL_ACCOUNTS_CONCEPTS,
  accountantEntrypoint,
  accountantEntrypointIsPrivate,
  accountantEntrypointKind,
  accountantIdentifierScheme,
  CORPORATE_TAX_CONCEPTS,
  currencyExponent,
  DIVIDEND_TAX_CONCEPTS,
  ICP_CONCEPTS,
  MESSAGE_CONCEPTS,
  sumMinor,
  VAT_CORRECTION_CONCEPTS,
  VAT_RETURN_CONCEPTS,
} from '@whombat/core/finance';
import { attr, descendants, kid, kids, localName, textOf, type XmlElement } from '../../formats/xml';
import {
  addUnique,
  capFacts,
  emptyIdentifiers,
  emptyRead,
  extractIsoDate,
  normalizeStamp,
  normalizeVatNumber,
  parseXbrlNumeric,
} from './common';
import type { AccountantRead } from './types';

export interface XbrlContext {
  id: string;
  scheme: string;
  identifier: string;
  period: { type: 'duration'; start: string; end: string } | { type: 'instant'; date: string } | null;
  explicitDimensions: Map<string, string>;
  typedDimensions: Set<string>;
}

/** A normalized raw fact collected from either standard XBRL or Inline XBRL. */
export interface RawXbrlFact {
  concept: string;
  contextRef: string | null;
  unitRef: string | null;
  decimals: string | null;
  /** Numeric value already parsed into a plain decimal string (for iXBRL format transforms) or raw text. */
  rawText: string;
  /** Parsed minor amount (when already converted, e.g. from `ix:nonFraction` with scale/sign/format). */
  amountMinor?: number | null;
  /** Parsed date string (when already converted, e.g. from `ix:nonNumeric` date format). */
  parsedDate?: string | null;
}

/** Finds the Dutch taxonomy entry point named in `link:schemaRef/@xlink:href` or root namespaces. */
export function findEntrypointFromTree(root: XmlElement): AccountantEntrypoint | null {
  let firstKnown: AccountantEntrypoint | null = null;
  for (const ref of descendants(root, 'schemaRef')) {
    const href = attr(ref, 'href');
    if (!href) continue;
    const ep = accountantEntrypoint(href);
    if (!ep) continue;
    if (accountantEntrypointKind(ep)) return ep;
    firstKnown ??= ep;
  }
  for (const [key, value] of Object.entries(root.attributes)) {
    if (key !== 'xmlns' && !key.startsWith('xmlns:')) continue;
    const ep = accountantEntrypoint(value);
    if (!ep) continue;
    if (accountantEntrypointKind(ep)) return ep;
    firstKnown ??= ep;
  }
  return firstKnown;
}

/** Parses `<xbrli:context>` elements into a map keyed by context id. */
export function parseXbrlContexts(elements: readonly XmlElement[]): Map<string, XbrlContext> {
  const contexts = new Map<string, XbrlContext>();
  for (const el of elements) {
    const id = attr(el, 'id')?.trim();
    if (!id) continue;
    const entity = kid(el, 'entity');
    const ident = kid(entity, 'identifier');
    const scheme = attr(ident, 'scheme') ?? '';
    const identifier = textOf(ident) ?? '';

    const periodEl = kid(el, 'period');
    let period: XbrlContext['period'] = null;
    if (periodEl) {
      const start = extractIsoDate(textOf(kid(periodEl, 'startDate')));
      const end = extractIsoDate(textOf(kid(periodEl, 'endDate')));
      const instant = extractIsoDate(textOf(kid(periodEl, 'instant')));
      if (start && end && start <= end) period = { type: 'duration', start, end };
      else if (instant) period = { type: 'instant', date: instant };
    }

    const explicitDimensions = new Map<string, string>();
    const typedDimensions = new Set<string>();
    const dimContainers = [kid(entity, 'segment'), kid(el, 'scenario')].filter(
      (c): c is XmlElement => c !== null,
    );
    for (const container of dimContainers) {
      for (const m of descendants(container, 'explicitMember')) {
        const dim = localName(attr(m, 'dimension') ?? '');
        const member = localName(textOf(m) ?? '');
        if (dim && member) explicitDimensions.set(dim, member);
      }
      for (const m of descendants(container, 'typedMember')) {
        const dim = localName(attr(m, 'dimension') ?? '');
        if (dim) typedDimensions.add(dim);
      }
    }

    contexts.set(id, { id, scheme, identifier, period, explicitDimensions, typedDimensions });
  }
  return contexts;
}

/** Parses `<xbrli:unit>` elements into a map of unit id → ISO 4217 currency code. */
export function parseXbrlUnits(elements: readonly XmlElement[]): Map<string, string> {
  const units = new Map<string, string>();
  for (const el of elements) {
    const id = attr(el, 'id')?.trim();
    if (!id) continue;
    const measure = textOf(kid(el, 'measure')) ?? textOf(kid(el, 'divide', 'unitNumerator', 'measure'));
    if (!measure) continue;
    const m = /^(?:[a-z0-9_-]+:)?([A-Z]{3})$/i.exec(measure.trim());
    if (m) units.set(id, (m[1] as string).toUpperCase());
  }
  return units;
}

function contextEndDate(ctx: XbrlContext | undefined): string | null {
  if (!ctx?.period) return null;
  return ctx.period.type === 'duration' ? ctx.period.end : ctx.period.date;
}

function contextDimensionCount(ctx: XbrlContext | undefined): number {
  if (!ctx) return 0;
  return ctx.explicitDimensions.size + ctx.typedDimensions.size;
}

/** For VPB: only accept Declarant contexts (ignore HoldingCompany / SubsidiaryCompany in a fiscal unity). */
function isVpbDeclarantContext(ctx: XbrlContext | undefined): boolean {
  if (!ctx) return true;
  for (const [dim, member] of ctx.explicitDimensions) {
    if (dim === 'PartyDimension' || dim.endsWith('PartyDimension')) {
      if (member !== 'Declarant') return false;
    }
  }
  return true;
}

/** For VPB fiscal balance sheet items: skip opening (`Begin`) balances when closing (`End`) is reported. */
function isVpbBeginTimeContext(ctx: XbrlContext | undefined): boolean {
  if (!ctx) return false;
  for (const [dim, member] of ctx.explicitDimensions) {
    if ((dim === 'TimeDimension' || dim.endsWith('TimeDimension')) && member === 'Begin') {
      return true;
    }
  }
  return false;
}

const CONCEPT_MAP_CACHE = new Map<AccountantDocKind, ReadonlyMap<string, string>>();

function conceptMapForKind(kind: AccountantDocKind): ReadonlyMap<string, string> {
  const cached = CONCEPT_MAP_CACHE.get(kind);
  if (cached) return cached;
  const map = new Map<string, string>();
  const addMessage = () => {
    for (const [c, k] of Object.entries(MESSAGE_CONCEPTS)) map.set(c, k);
  };
  switch (kind) {
    case 'vat_return':
      for (const [c, v] of Object.entries(VAT_RETURN_CONCEPTS)) map.set(c, `vat.${v.rubric}.${v.column}`);
      addMessage();
      break;
    case 'vat_correction':
      for (const [c, v] of Object.entries(VAT_RETURN_CONCEPTS)) map.set(c, `vat.${v.rubric}.${v.column}`);
      for (const [c, k] of Object.entries(VAT_CORRECTION_CONCEPTS)) map.set(c, k);
      addMessage();
      break;
    case 'icp_return':
      for (const [c, k] of Object.entries(ICP_CONCEPTS)) map.set(c, k);
      addMessage();
      break;
    case 'corporate_tax_return':
    case 'corporate_tax_other':
      for (const [c, k] of Object.entries(CORPORATE_TAX_CONCEPTS)) map.set(c, k);
      addMessage();
      break;
    case 'dividend_tax_return':
      for (const [c, k] of Object.entries(DIVIDEND_TAX_CONCEPTS)) map.set(c, k);
      addMessage();
      break;
    case 'annual_accounts':
    case 'annual_accounts_public':
      for (const [c, k] of Object.entries(ANNUAL_ACCOUNTS_CONCEPTS)) map.set(c, k);
      break;
    default:
      break;
  }
  CONCEPT_MAP_CACHE.set(kind, map);
  return map;
}

/** Assembles an `AccountantRead` from parsed entry point, contexts, units and raw facts (shared by XBRL and iXBRL). */
export function buildXbrlRead(args: {
  source: 'xbrl' | 'ixbrl';
  entrypoint: AccountantEntrypoint;
  contexts: Map<string, XbrlContext>;
  units: Map<string, string>;
  rawFacts: readonly RawXbrlFact[];
}): AccountantRead {
  const { source, entrypoint, contexts, units, rawFacts } = args;
  const mapped = accountantEntrypointKind(entrypoint);
  if (!mapped) return emptyRead();

  const { kind, topic } = mapped;
  const role = kind === 'accountant_report' ? 'report' : 'main';

  // Private person income tax (IHZ / IH): never keep BSN, never extract facts.
  if (accountantEntrypointIsPrivate(entrypoint) || kind === 'income_tax_return') {
    const period = pickPrimaryDuration(contexts, null);
    return emptyRead({
      kind: 'income_tax_return',
      topic: 'income_tax',
      role: 'main',
      readSource: source,
      sure: true,
      period,
      fiscalYear: period ? Number(period.from.slice(0, 4)) : entrypoint.year,
      identifiers: { ...emptyIdentifiers(), privatePerson: true },
      problems: [{ code: 'private_person', at: null }],
    });
  }

  const isVpb = kind === 'corporate_tax_return' || kind === 'corporate_tax_other';
  const isAnnual = kind === 'annual_accounts' || kind === 'annual_accounts_public';
  const isIcp = kind === 'icp_return';

  // 1. Collect identifiers from contexts (for VPB, only from Declarant contexts).
  const identifiers = emptyIdentifiers();
  for (const ctx of contexts.values()) {
    if (isVpb && !isVpbDeclarantContext(ctx)) continue;
    const scheme = accountantIdentifierScheme(ctx.scheme);
    const val = ctx.identifier.trim();
    if (!scheme || !val) continue;
    if (scheme === 'vat') {
      const vat = normalizeVatNumber(val);
      if (vat) addUnique(identifiers.vatNumbers, vat, 10);
    } else if (scheme === 'tax_number') {
      const digits = val.replace(/[\s.]/g, '');
      if (/^\d{9}$/.test(digits)) addUnique(identifiers.rsins, digits, 10);
    } else if (scheme === 'kvk') {
      const digits = val.replace(/[\s.]/g, '');
      if (/^\d{8}$/.test(digits)) addUnique(identifiers.kvks, digits, 10);
    }
  }

  // Also collect entity identifiers carried in well-known facts (annual accounts, NBA report, dividend tax).
  let annualStartHint: string | null = null;
  let annualEndHint: string | null = null;
  let dividendDateHint: string | null = null;
  let reference: string | null = null;
  let stampedAt: string | null = null;

  for (const f of rawFacts) {
    const ctx = f.contextRef ? contexts.get(f.contextRef) : undefined;
    if (isVpb && !isVpbDeclarantContext(ctx)) continue;
    const trimmed = f.rawText.trim();
    if (!trimmed) continue;

    if (f.concept === 'ChamberOfCommerceRegistrationNumber') {
      const digits = trimmed.replace(/[\s.]/g, '');
      if (/^\d{8}$/.test(digits)) addUnique(identifiers.kvks, digits, 10);
    } else if (
      f.concept === 'LegalEntityName' ||
      f.concept === 'LegalPersonName' ||
      f.concept === 'BusinessName' ||
      f.concept === 'WithholdingAgentName'
    ) {
      addUnique(identifiers.names, trimmed.slice(0, 200), 5);
    } else if (f.concept === 'WithholdingAgentIdentificationNumber') {
      const digits = trimmed.replace(/[\s.]/g, '');
      if (/^\d{9}$/.test(digits)) addUnique(identifiers.rsins, digits, 10);
    } else if (f.concept === 'FinancialReportingPeriodCurrentStartDate') {
      annualStartHint ??= f.parsedDate ?? extractIsoDate(trimmed);
    } else if (
      f.concept === 'FinancialReportingPeriodCurrentEndDate' ||
      f.concept === 'FinancialReportingPeriodEndDate'
    ) {
      annualEndHint ??= f.parsedDate ?? extractIsoDate(trimmed);
    } else if (f.concept === 'DividendMadeAvailableDate') {
      dividendDateHint ??= f.parsedDate ?? extractIsoDate(trimmed);
    } else if (f.concept === 'MessageReferenceSupplierVAT' || f.concept === 'MessageReferenceSupplierICP') {
      reference ??= trimmed.slice(0, 120);
    } else if (f.concept === 'DateTimeCreation') {
      stampedAt ??= normalizeStamp(trimmed);
    }
  }

  const conceptMap = conceptMapForKind(kind);

  // 2. For annual accounts, find the current reporting end date so comparative facts go under `annual.prev.<name>`.
  let currentEndYear: number | null = annualEndHint ? Number(annualEndHint.slice(0, 4)) : null;
  let currentEndDate: string | null = annualEndHint;
  if (isAnnual && !currentEndDate) {
    for (const f of rawFacts) {
      if (!conceptMap.has(f.concept)) continue;
      const end = contextEndDate(f.contextRef ? contexts.get(f.contextRef) : undefined);
      if (end && (!currentEndDate || end > currentEndDate)) currentEndDate = end;
    }
    if (!currentEndDate) {
      for (const ctx of contexts.values()) {
        const end = contextEndDate(ctx);
        if (end && (!currentEndDate || end > currentEndDate)) currentEndDate = end;
      }
    }
    if (currentEndDate) currentEndYear = Number(currentEndDate.slice(0, 4));
  }

  // 3. Extract facts.
  const facts: AccountantFact[] = [];
  const problems: AccountantFileProblem[] = [];

  if (isIcp) {
    // ICP: sum per concept across all contexts (per currency).
    const sums = new Map<
      string,
      { concept: string; key: string; currency: string; amounts: number[]; contexts: Set<string> }
    >();
    const otherFacts: AccountantFact[] = [];

    for (const f of rawFacts) {
      const key = conceptMap.get(f.concept);
      if (!key) continue;
      const valueType = ACCOUNTANT_FACT_KEYS[key];
      if (!valueType) continue;
      if (valueType === 'amount') {
        const currency = (f.unitRef ? units.get(f.unitRef) : undefined) ?? 'EUR';
        const minor =
          f.amountMinor !== undefined
            ? f.amountMinor
            : parseXbrlNumeric(f.rawText, { exponent: currencyExponent(currency), decimals: f.decimals });
        if (minor === null) continue;
        const bucketKey = `${key}:${currency}`;
        let bucket = sums.get(bucketKey);
        if (!bucket) {
          bucket = { concept: f.concept, key, currency, amounts: [], contexts: new Set() };
          sums.set(bucketKey, bucket);
        }
        bucket.amounts.push(minor);
        if (f.contextRef) bucket.contexts.add(f.contextRef);
      } else if (valueType === 'text') {
        const text = f.rawText.trim().slice(0, 200);
        if (!text) continue;
        otherFacts.push({
          key,
          value: { type: 'text', text },
          evidence: {
            source,
            concept: f.concept.slice(0, 200),
            context: f.contextRef ? f.contextRef.slice(0, 200) : null,
          },
        });
      }
    }

    for (const bucket of sums.values()) {
      let total: number;
      try {
        total = sumMinor(bucket.amounts);
      } catch {
        problems.push({ code: 'unreadable', at: bucket.key });
        continue;
      }
      const singleCtx = bucket.contexts.size === 1 ? ([...bucket.contexts][0] ?? null) : null;
      facts.push({
        key: bucket.key,
        value: { type: 'amount', amount: total, currency: bucket.currency },
        evidence: {
          source,
          concept: bucket.concept.slice(0, 200),
          context: singleCtx ? singleCtx.slice(0, 200) : null,
        },
      });
    }
    facts.push(...otherFacts);
  } else {
    // Non-ICP filings: keep one fact per key, preferring plain contexts (fewer dimensions) on collisions.
    const chosen = new Map<string, { fact: AccountantFact; dimCount: number }>();

    for (const f of rawFacts) {
      const baseKey = conceptMap.get(f.concept);
      if (!baseKey) continue;
      const valueType = ACCOUNTANT_FACT_KEYS[baseKey];
      if (!valueType) continue;

      const ctx = f.contextRef ? contexts.get(f.contextRef) : undefined;
      if (isVpb && (!isVpbDeclarantContext(ctx) || isVpbBeginTimeContext(ctx))) continue;

      let key = baseKey;
      if (isAnnual && valueType === 'amount' && currentEndYear !== null && currentEndDate !== null) {
        const end = contextEndDate(ctx)?.slice(0, 10);
        if (end) {
          // The year's own figures stand at its very last day: in a short first year the opening also falls in the
          // same calendar year, and must never pass for the closing.
          if (end !== currentEndDate.slice(0, 10)) {
            if (Number(end.slice(0, 4)) !== currentEndYear - 1) continue;
            key = baseKey.replace(/^annual\./, 'annual.prev.');
          }
        }
      }

      const evidence = {
        source,
        concept: f.concept.slice(0, 200),
        context: f.contextRef ? f.contextRef.slice(0, 200) : null,
      } as const;

      let fact: AccountantFact | null = null;
      if (valueType === 'amount') {
        const currency = (f.unitRef ? units.get(f.unitRef) : undefined) ?? 'EUR';
        const minor =
          f.amountMinor !== undefined
            ? f.amountMinor
            : parseXbrlNumeric(f.rawText, { exponent: currencyExponent(currency), decimals: f.decimals });
        if (minor === null) continue;
        fact = { key, value: { type: 'amount', amount: minor, currency }, evidence };
      } else if (valueType === 'date') {
        const date = f.parsedDate ?? extractIsoDate(f.rawText);
        if (!date) continue;
        fact = { key, value: { type: 'date', date }, evidence };
      } else {
        const text = f.rawText.trim().slice(0, 200);
        if (!text) continue;
        fact = { key, value: { type: 'text', text }, evidence };
      }

      const dimCount = contextDimensionCount(ctx);
      const existing = chosen.get(key);
      if (!existing || dimCount < existing.dimCount) {
        chosen.set(key, { fact, dimCount });
      }
    }

    for (const entry of chosen.values()) facts.push(entry.fact);
  }

  // 4. Determine period and fiscal year.
  let period: AccountantPeriod | null = null;
  if (isAnnual) {
    if (annualStartHint && annualEndHint && annualStartHint <= annualEndHint) {
      period = { from: annualStartHint, to: annualEndHint };
    } else {
      period = pickLatestDuration(contexts, currentEndDate);
    }
  } else if (kind === 'dividend_tax_return') {
    period =
      pickPrimaryDuration(contexts, null) ??
      (dividendDateHint ? { from: dividendDateHint, to: dividendDateHint } : null);
  } else {
    const filter = isVpb ? isVpbDeclarantContext : null;
    period = pickPrimaryDuration(contexts, filter);
  }

  const fiscalYear = period
    ? Number(period.from.slice(0, 4))
    : (currentEndYear ?? (dividendDateHint ? Number(dividendDateHint.slice(0, 4)) : entrypoint.year));

  const capped = capFacts(facts, problems);

  return emptyRead({
    kind,
    topic,
    role,
    readSource: source,
    sure: true,
    period,
    fiscalYear,
    reference,
    stampedAt,
    identifiers,
    facts: capped.facts,
    problems: capped.problems,
  });
}

function pickPrimaryDuration(
  contexts: Map<string, XbrlContext>,
  filter: ((ctx: XbrlContext) => boolean) | null,
): AccountantPeriod | null {
  let best: { period: AccountantPeriod; dimCount: number } | null = null;
  for (const ctx of contexts.values()) {
    if (filter && !filter(ctx)) continue;
    if (ctx.period?.type !== 'duration') continue;
    const dimCount = contextDimensionCount(ctx);
    if (!best || dimCount < best.dimCount) {
      best = { period: { from: ctx.period.start, to: ctx.period.end }, dimCount };
    }
  }
  return best?.period ?? null;
}

function pickLatestDuration(
  contexts: Map<string, XbrlContext>,
  preferEnd: string | null,
): AccountantPeriod | null {
  let best: AccountantPeriod | null = null;
  for (const ctx of contexts.values()) {
    if (ctx.period?.type !== 'duration') continue;
    const candidate = { from: ctx.period.start, to: ctx.period.end };
    if (preferEnd && candidate.to === preferEnd) return candidate;
    if (!best || candidate.to > best.to) best = candidate;
  }
  return best;
}

const XBRL_INFRA_LOCALS = new Set([
  'schemaRef',
  'linkbaseRef',
  'roleRef',
  'arcroleRef',
  'context',
  'unit',
  'footnoteLink',
]);

const XBRL_METADATA_CONCEPTS = new Set([
  'ChamberOfCommerceRegistrationNumber',
  'LegalEntityName',
  'LegalPersonName',
  'BusinessName',
  'WithholdingAgentName',
  'WithholdingAgentIdentificationNumber',
  'FinancialReportingPeriodCurrentStartDate',
  'FinancialReportingPeriodCurrentEndDate',
  'FinancialReportingPeriodEndDate',
  'DividendMadeAvailableDate',
  'MessageReferenceSupplierVAT',
  'MessageReferenceSupplierICP',
  'DateTimeCreation',
]);

/** Collects raw facts from an `<xbrli:xbrl>` element, descending into tuple wrappers if present. */
function collectXbrlFacts(root: XmlElement, conceptMap: ReadonlyMap<string, string>): RawXbrlFact[] {
  const out: RawXbrlFact[] = [];
  const walk = (parent: XmlElement, depth: number) => {
    if (depth > 20) return;
    for (const child of parent.children) {
      if (depth === 0 && XBRL_INFRA_LOCALS.has(child.local)) continue;
      const contextRef = attr(child, 'contextRef')?.trim() ?? null;
      if (contextRef !== null) {
        if (!conceptMap.has(child.local) && !XBRL_METADATA_CONCEPTS.has(child.local)) continue;
        if (attr(child, 'nil')?.toLowerCase() === 'true') continue;
        out.push({
          concept: child.local,
          contextRef,
          unitRef: attr(child, 'unitRef')?.trim() ?? null,
          decimals: attr(child, 'decimals')?.trim() ?? null,
          rawText: child.text,
        });
      } else if (child.children.length > 0) {
        // XBRL tuples contain nested facts without carrying a contextRef on the tuple itself.
        walk(child, depth + 1);
      }
    }
  };
  walk(root, 0);
  return out;
}

/** Reads a parsed `<xbrli:xbrl>` tree. */
export function readXbrlTree(root: XmlElement): AccountantRead {
  const entrypoint = findEntrypointFromTree(root);
  const mapped = entrypoint ? accountantEntrypointKind(entrypoint) : null;
  if (!entrypoint || !mapped) return emptyRead();
  const contexts = parseXbrlContexts(kids(root, 'context'));
  const units = parseXbrlUnits(kids(root, 'unit'));
  const rawFacts = accountantEntrypointIsPrivate(entrypoint)
    ? []
    : collectXbrlFacts(root, conceptMapForKind(mapped.kind));
  return buildXbrlRead({ source: 'xbrl', entrypoint, contexts, units, rawFacts });
}
