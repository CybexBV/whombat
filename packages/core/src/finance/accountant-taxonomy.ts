/**
 * How Finance recognises the Dutch filing formats an accountant's documents come in, without fetching anything: the
 * Dutch taxonomy (NT) entry points the tax office (`bd`), the trade register (`kvk`) and the accountants' body (`nba`)
 * publish, the filing gateway's (Digipoort) answers, and which facts of each Finance compares. Pure.
 *
 * A filing names its entry point in `link:schemaRef/@xlink:href` (and its namespaces): the stream name says what it is,
 * the year in it is data, so a new taxonomy year needs no change here. The concept names are the taxonomy's own.
 *
 * Read on 2026-12-17 from nltaxonomie.nl (NT20 release 20251210, NT21 release 20261209, KvK 2026-12-31, NBA 2.1),
 * sbr-nl.nl (NT20 release notes and reporting rules, the KvK filing rules) and logius.nl (Digipoort statuses).
 *
 * Flagged for review: the taxonomy gives no box numbers, so which concept is which VAT box (`VAT_RETURN_CONCEPTS`) is
 * read from the concepts' Dutch labels and their order in the return, not from a table the tax office publishes. No
 * concept exists for boxes 5c–5f from NT18 on; a 5c–5f figure only ever comes from a printed return.
 */

import type { VatRubric } from '../domain/finance.js';
import type { AccountantDocKind, AccountantTopic } from '../domain/finance-accountant.js';

/** The day the facts here were read from the sources above. */
export const ACCOUNTANT_TAXONOMY_READ_ON = '2026-12-17';

/** Which VAT box mappings were inferred rather than published (shown to the owner beside such a comparison). */
export const ACCOUNTANT_VAT_BOXES_INFERRED = true;

// ---------------------------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------------------------

/** An entry point as a filing names it. */
export interface AccountantEntrypoint {
  /** Who publishes it: the tax office (`bd`), the trade register (`kvk`), the accountants' body (`nba`). */
  domain: 'bd' | 'kvk' | 'nba';
  /** The stream without its year: `ob-aangifte`, `vpb-aangifte`, `jaarverantwoording-nlgaap-micro`, `annual-report-nlgaap-ext`. */
  stream: string;
  /** The year in its name (`bd-rpt-ob-aangifte-2026`: the returns of 2026), or null when it has none. */
  year: number | null;
  /** The Dutch taxonomy release (`21` for NT21), or null for the dated KvK and NBA taxonomies. */
  nt: number | null;
}

// http://www.nltaxonomie.nl/nt21/bd/20261209/entrypoints/bd-rpt-ob-aangifte-2027.xsd (a patch adds `.a`).
const NT_ENTRYPOINT =
  /^https?:\/\/(?:www\.)?nltaxonomie\.nl\/nt(\d{2})\/(bd|kvk)\/\d{8}(?:\.[a-z])?\/entrypoints\/(?:bd|kvk)-rpt-([a-z0-9-]+?)(?:\.xsd)?$/i;
// https://www.nltaxonomie.nl/kvk/2026-12-31/kvk-annual-report-nlgaap-ext.xsd (inline XBRL from financial year 2025).
const KVK_DATED =
  /^https?:\/\/(?:www\.)?nltaxonomie\.nl\/kvk\/\d{4}-\d{2}-\d{2}\/kvk-([a-z0-9-]+?)(?:\.xsd)?$/i;
// http://www.nltaxonomie.nl/nba/2.1/entrypoints/nba-rpt-samenstellingsverklaring.xsd
const NBA =
  /^https?:\/\/(?:www\.)?nltaxonomie\.nl\/nba\/[\d.]+\/entrypoints\/nba-rpt-([a-z0-9-]+?)(?:\.xsd)?$/i;

/**
 * A stream name with its year taken out: `ob-aangifte-2027` is `ob-aangifte` of 2027, `jaarverantwoording-2026-nlgaap-
 * micro` is `jaarverantwoording-nlgaap-micro` of 2026; `div-aangifte` has no year.
 */
function streamAndYear(name: string): { stream: string; year: number | null } {
  const parts = name.toLowerCase().split('-');
  const at = parts.findIndex((p) => /^\d{4}$/.test(p));
  if (at <= 0) return { stream: parts.join('-'), year: null };
  return { stream: [...parts.slice(0, at), ...parts.slice(at + 1)].join('-'), year: Number(parts[at]) };
}

/**
 * The entry point a schema reference or namespace names, or null when it is none of the Dutch taxonomies. Only the
 * text is read: nothing is fetched.
 */
export function accountantEntrypoint(href: string): AccountantEntrypoint | null {
  const text = href.trim();
  if (text.length > 400) return null;
  const nt = NT_ENTRYPOINT.exec(text);
  if (nt) {
    const [, release, domain, name] = nt;
    return {
      domain: (domain as string).toLowerCase() as 'bd' | 'kvk',
      ...streamAndYear(name as string),
      nt: Number(release),
    };
  }
  const kvk = KVK_DATED.exec(text);
  if (kvk) return { domain: 'kvk', stream: (kvk[1] as string).toLowerCase(), year: null, nt: null };
  const nba = NBA.exec(text);
  if (nba) return { domain: 'nba', stream: (nba[1] as string).toLowerCase(), year: null, nt: null };
  return null;
}

/** What a filing of an entry point is, or null for one Finance doesn't know. */
export function accountantEntrypointKind(
  entry: AccountantEntrypoint,
): { kind: AccountantDocKind; topic: AccountantTopic } | null {
  const { domain, stream } = entry;
  if (domain === 'bd') {
    if (stream === 'ob-aangifte') return { kind: 'vat_return', topic: 'vat' };
    if (stream === 'ob-suppletie') return { kind: 'vat_correction', topic: 'vat' };
    if (stream === 'icp-opgaaf') return { kind: 'icp_return', topic: 'icp' };
    if (stream === 'vpb-aangifte') return { kind: 'corporate_tax_return', topic: 'corporate_tax' };
    if (stream.startsWith('vpb-')) return { kind: 'corporate_tax_other', topic: 'corporate_tax' };
    if (stream === 'div-aangifte') return { kind: 'dividend_tax_return', topic: 'dividend_tax' };
    if (stream.startsWith('ihz-') || stream.startsWith('ih-'))
      return { kind: 'income_tax_return', topic: 'income_tax' };
    return null;
  }
  if (domain === 'kvk') {
    if (stream.startsWith('jaarverantwoording'))
      return {
        kind: stream.endsWith('publicatiestukken') ? 'annual_accounts_public' : 'annual_accounts',
        topic: 'annual_accounts',
      };
    if (stream.startsWith('annual-report')) return { kind: 'annual_accounts', topic: 'annual_accounts' };
    return null;
  }
  if (stream.endsWith('verklaring') || stream.includes('verklaring'))
    return { kind: 'accountant_report', topic: 'annual_accounts' };
  return null;
}

/** Whether the entry point is a person's own income tax: its identifier is a citizen service number. */
export function accountantEntrypointIsPrivate(entry: AccountantEntrypoint): boolean {
  return entry.domain === 'bd' && (entry.stream.startsWith('ihz-') || entry.stream.startsWith('ih-'));
}

// ---------------------------------------------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------------------------------------------

/**
 * What a context's `identifier/@scheme` names. The tax office's `identificatie` is an RSIN for a legal entity and a
 * citizen service number for a person: which one follows from the entry point (`accountantEntrypointIsPrivate`).
 */
export function accountantIdentifierScheme(scheme: string): 'vat' | 'tax_number' | 'kvk' | 'lei' | null {
  const s = scheme
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '');
  if (s === 'www.belastingdienst.nl/omzetbelastingnummer') return 'vat';
  if (s === 'www.belastingdienst.nl/identificatie') return 'tax_number';
  if (s === 'www.kvk.nl/kvk-id' || s === 'www.kvk.nl/kvk') return 'kvk';
  if (s === 'standards.iso.org/iso/17442') return 'lei';
  return null;
}

/** Whether nine digits pass the eleven check RSINs, tax and citizen service numbers share. */
export function passesElevenCheck(digits: string): boolean {
  if (!/^\d{9}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(digits[i]) * (9 - i);
  sum -= Number(digits[8]);
  return sum % 11 === 0;
}

/** A Dutch VAT number as the tax office writes it: `NL`, nine digits, `B`, two digits other than `00`. */
export function isDutchVatNumber(text: string): boolean {
  const m = /^NL(\d{9})B(\d{2})$/.exec(text.replace(/[\s.]/g, '').toUpperCase());
  return m !== null && m[2] !== '00';
}

// ---------------------------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------------------------

/**
 * The VAT return's concepts (the `bd-i` dictionary) as the boxes Finance keeps the accountant's figures in. Inferred
 * from the concepts' labels (see the top of this file): reviewed with the owner's accountant's own printed return.
 */
export const VAT_RETURN_CONCEPTS: Readonly<Record<string, { rubric: VatRubric; column: 'base' | 'vat' }>> = {
  TaxedTurnoverSuppliesServicesGeneralTariff: { rubric: '1a', column: 'base' },
  ValueAddedTaxSuppliesServicesGeneralTariff: { rubric: '1a', column: 'vat' },
  TaxedTurnoverSuppliesServicesReducedTariff: { rubric: '1b', column: 'base' },
  ValueAddedTaxSuppliesServicesReducedTariff: { rubric: '1b', column: 'vat' },
  TaxedTurnoverSuppliesServicesOtherRates: { rubric: '1c', column: 'base' },
  ValueAddedTaxSuppliesServicesOtherRates: { rubric: '1c', column: 'vat' },
  TaxedTurnoverPrivateUse: { rubric: '1d', column: 'base' },
  ValueAddedTaxPrivateUse: { rubric: '1d', column: 'vat' },
  SuppliesServicesNotTaxed: { rubric: '1e', column: 'base' },
  TurnoverSuppliesServicesByWhichVATTaxationIsTransferred: { rubric: '2a', column: 'base' },
  ValueAddedTaxSuppliesServicesByWhichVATTaxationIsTransferred: { rubric: '2a', column: 'vat' },
  SuppliesToCountriesOutsideTheEC: { rubric: '3a', column: 'base' },
  SuppliesToCountriesWithinTheEC: { rubric: '3b', column: 'base' },
  InstallationDistanceSalesWithinTheEC: { rubric: '3c', column: 'base' },
  TurnoverFromTaxedSuppliesFromCountriesOutsideTheEC: { rubric: '4a', column: 'base' },
  ValueAddedTaxOnSuppliesFromCountriesOutsideTheEC: { rubric: '4a', column: 'vat' },
  TurnoverFromTaxedSuppliesFromCountriesWithinTheEC: { rubric: '4b', column: 'base' },
  ValueAddedTaxOnSuppliesFromCountriesWithinTheEC: { rubric: '4b', column: 'vat' },
  ValueAddedTaxOwed: { rubric: '5a', column: 'vat' },
  ValueAddedTaxOnInput: { rubric: '5b', column: 'vat' },
  ValueAddedTaxOwedToBePaidBack: { rubric: '5g', column: 'vat' },
};

/** A correction's own totals; its boxes use `VAT_RETURN_CONCEPTS`. */
export const VAT_CORRECTION_CONCEPTS: Readonly<Record<string, string>> = {
  ValueAddedTaxAmountTotalOld: 'vatcorr.total_old',
  ValueAddedTaxAmountTotalNew: 'vatcorr.total_new',
  ValueAddedTaxToBePaidAdditionalToBePaidBack: 'vatcorr.difference',
};

/** The EU sales list's totals (summed over its countries and VAT numbers). */
export const ICP_CONCEPTS: Readonly<Record<string, string>> = {
  SuppliesAmount: 'icp.supplies',
  ServicesAmount: 'icp.services',
  ABCSuppliesAmount: 'icp.abc_supplies',
};

/** The corporate tax return's facts Finance shows and compares (the declarant's own, not a fiscal unity's members). */
export const CORPORATE_TAX_CONCEPTS: Readonly<Record<string, string>> = {
  TaxableProfit: 'vpb.taxable_profit',
  CorporationTaxTaxableAmount: 'vpb.taxable_amount',
  TaxableAmountBaseForTaxCalculation: 'vpb.tax_base',
  TaxAccordingToOrdinaryRate: 'vpb.tax_ordinary',
  TaxAmountBalance: 'vpb.tax',
  TaxAmountIncludeTaxIncrease: 'vpb.tax_with_increase',
  AssetsTotalAmountFiscal: 'vpb.fiscal_assets',
  LiabilitiesTotalFiscal: 'vpb.fiscal_liabilities',
  EquityCapitalBusinessAssetsTotalFiscal: 'vpb.fiscal_equity',
  BalanceProfitCalculationForTaxPurposesFiscal: 'vpb.fiscal_profit',
};

/** The dividend tax return's facts. */
export const DIVIDEND_TAX_CONCEPTS: Readonly<Record<string, string>> = {
  DividendMadeAvailableDate: 'div.made_available_on',
  DividendPaymentTotal: 'div.dividend',
  DividendTaxToBePaid: 'div.tax',
  ExemptedDividendPaymentTotal: 'div.exempt',
};

/**
 * The annual accounts' facts (`jenv-bw2-i`, `nl-cd`, and their inline-XBRL twins of the same local name). A fact of the
 * year before (its context ends a year earlier) is kept under `annual.prev.<name>`.
 */
export const ANNUAL_ACCOUNTS_CONCEPTS: Readonly<Record<string, string>> = {
  Assets: 'annual.assets',
  AssetsNoncurrent: 'annual.assets_noncurrent',
  AssetsCurrent: 'annual.assets_current',
  Equity: 'annual.equity',
  EquityAndLiabilities: 'annual.equity_and_liabilities',
  Provisions: 'annual.provisions',
  Liabilities: 'annual.liabilities',
  LiabilitiesMaturityExceedingOneYear: 'annual.liabilities_long',
  LiabilitiesMaturityLessThanOneYear: 'annual.liabilities_short',
  CalledUpShareCapital: 'annual.share_capital',
  NetRevenue: 'annual.revenue',
  ResultBeforeTax: 'annual.result_before_tax',
  IncomeTaxExpense: 'annual.income_tax',
  ResultAfterTax: 'annual.result_after_tax',
  DocumentAdoptionDate: 'annual.adopted_on',
  DocumentAdoptionStatus: 'annual.adoption_status',
  FinancialReportingPeriodCurrentStartDate: 'annual.from',
  FinancialReportingPeriodCurrentEndDate: 'annual.to',
  FinancialReportingPeriodEndDate: 'annual.to',
  ChamberOfCommerceRegistrationNumber: 'annual.kvk',
  LegalEntityName: 'annual.name',
};

/** The message facts every tax office filing may carry. */
export const MESSAGE_CONCEPTS: Readonly<Record<string, string>> = {
  MessageReferenceSupplierVAT: 'message.reference',
  MessageReferenceSupplierICP: 'message.reference',
  DateTimeCreation: 'message.created_at',
};

/**
 * Every fact key Finance compares, with the type its value has. Keys outside it are kept and shown, compared with
 * nothing.
 */
export const ACCOUNTANT_FACT_KEYS: Readonly<Record<string, 'amount' | 'date' | 'text'>> = {
  ...Object.fromEntries(
    Object.values(VAT_RETURN_CONCEPTS).map((c) => [`vat.${c.rubric}.${c.column}`, 'amount' as const]),
  ),
  'vat.5c.vat': 'amount',
  'vat.5d.vat': 'amount',
  'vat.5e.vat': 'amount',
  'vat.5f.vat': 'amount',
  'vatcorr.total_old': 'amount',
  'vatcorr.total_new': 'amount',
  'vatcorr.difference': 'amount',
  'icp.supplies': 'amount',
  'icp.services': 'amount',
  'icp.abc_supplies': 'amount',
  'vpb.taxable_profit': 'amount',
  'vpb.taxable_amount': 'amount',
  'vpb.tax_base': 'amount',
  'vpb.tax_ordinary': 'amount',
  'vpb.tax': 'amount',
  'vpb.tax_with_increase': 'amount',
  'vpb.fiscal_assets': 'amount',
  'vpb.fiscal_liabilities': 'amount',
  'vpb.fiscal_equity': 'amount',
  'vpb.fiscal_profit': 'amount',
  'div.made_available_on': 'date',
  'div.dividend': 'amount',
  'div.tax': 'amount',
  'div.exempt': 'amount',
  'annual.assets': 'amount',
  'annual.assets_noncurrent': 'amount',
  'annual.assets_current': 'amount',
  'annual.equity': 'amount',
  'annual.equity_and_liabilities': 'amount',
  'annual.provisions': 'amount',
  'annual.liabilities': 'amount',
  'annual.liabilities_long': 'amount',
  'annual.liabilities_short': 'amount',
  'annual.share_capital': 'amount',
  'annual.revenue': 'amount',
  'annual.result_before_tax': 'amount',
  'annual.income_tax': 'amount',
  'annual.result_after_tax': 'amount',
  'annual.adopted_on': 'date',
  'annual.adoption_status': 'text',
  'annual.from': 'date',
  'annual.to': 'date',
  'annual.kvk': 'text',
  'annual.name': 'text',
  'message.reference': 'text',
  'message.created_at': 'text',
  'submission.status': 'text',
  'submission.status_code': 'text',
  'submission.at': 'text',
  'submission.reference': 'text',
  'submission.kind': 'text',
  'minutes.held_on': 'date',
  'minutes.adopts_accounts_of': 'text',
  'minutes.dividend': 'amount',
  'minutes.dividend_on': 'date',
  'approval.approved_on': 'date',
  'assessment.tax': 'amount',
  'assessment.kind': 'text',
};

// ---------------------------------------------------------------------------------------------------------------
// The filing gateway (Digipoort)
// ---------------------------------------------------------------------------------------------------------------

/** The namespace of the gateway's delivery and status messages. */
export const DIGIPOORT_NAMESPACE = /^https?:\/\/logius\.nl\/digipoort\/koppelvlakservices\/[\d.]+\/?$/i;

/**
 * What a gateway status code means for the filing: still on its way, accepted by the tax office or the trade register
 * (`500`, the only success that ends it), or refused (any other code that ends it).
 */
export function digipoortStatus(code: string): 'on_its_way' | 'accepted' | 'refused' | null {
  if (!/^\d{3,4}$/.test(code)) return null;
  if (code === '500') return 'accepted';
  if (['210', '311', '321', '410', '510'].includes(code)) return 'refused';
  const n = Number(code);
  if (n >= 100 && n <= 400) return 'on_its_way';
  // 1200–2620: checks of the delivery itself, all failures when they end a delivery; 4100–4140 belong to the
  // pre-filled income tax return.
  if (n >= 1200 && n <= 2620) return 'refused';
  return null;
}
