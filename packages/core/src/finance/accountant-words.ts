/**
 * Sorting an accountant's PDF, HTML or mail by its own words (and finding the business numbers and period it names),
 * without AI. Pure: no I/O, usable on the server and in the apps.
 *
 * A match here is always a guess (`sure: false`) that AI or the owner may correct. The file's name is only a hint for
 * topic or period when the text has words of its own — it is never trusted as a kind by itself. A citizen service
 * number (BSN) sets `privatePerson` and is never stored.
 */
import type {
  AccountantDocKind,
  AccountantFileRole,
  AccountantIdentifiers,
  AccountantPeriod,
  AccountantTopic,
} from '../domain/finance-accountant.js';
import { isDutchVatNumber, passesElevenCheck } from './accountant-taxonomy.js';

export interface AccountantWordClassification {
  kind: AccountantDocKind;
  topic: AccountantTopic;
  role: AccountantFileRole;
  sure: false;
  period: AccountantPeriod | null;
  fiscalYear: number | null;
}

/** The topic a document kind belongs to on its own, when no more specific filing topic is named. */
export function accountantTopicForKind(kind: AccountantDocKind): AccountantTopic {
  switch (kind) {
    case 'vat_return':
    case 'vat_correction':
      return 'vat';
    case 'icp_return':
      return 'icp';
    case 'corporate_tax_return':
    case 'corporate_tax_other':
      return 'corporate_tax';
    case 'dividend_tax_return':
      return 'dividend_tax';
    case 'income_tax_return':
      return 'income_tax';
    case 'annual_accounts':
    case 'annual_accounts_public':
    case 'accountant_report':
      return 'annual_accounts';
    case 'minutes':
      return 'minutes';
    default:
      return 'other';
  }
}

/** Lower-case words without accents, punctuation turned into single spaces. */
function normalizeText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function hasAnyPhrase(padded: string, phrases: readonly string[]): boolean {
  for (const phrase of phrases) {
    if (padded.includes(` ${phrase} `)) return true;
  }
  return false;
}

function hasAll(padded: string, groups: readonly (readonly string[])[]): boolean {
  return groups.every((group) => hasAnyPhrase(padded, group));
}

// ---------------------------------------------------------------------------------------------------------------
// Kind & topic rules (Dutch and English)
// ---------------------------------------------------------------------------------------------------------------

const AUDIT_LOG_PHRASES = [
  'audit trail',
  'audit log',
  'auditlog',
  'logboek',
  'activiteitenlog',
  'gebeurtenissenlog',
  'dossierlogboek',
  'proceslog',
  'verwerkingslog',
  'geschiedenis van acties',
] as const;

const MINUTES_STRONG = [
  'notulen',
  'algemene vergadering',
  'aandeelhoudersbesluit',
  'besluit buiten vergadering',
  'besluit van de algemene vergadering',
  'bestuursbesluit',
  'directiebesluit',
  'dividendbesluit',
  'minutes of the general meeting',
  'minutes of the annual general meeting',
  'minutes of the extraordinary general meeting',
  'shareholders resolution',
  'board resolution',
] as const;

const APPROVAL_STRONG = [
  'akkoordverklaring',
  'verklaring van akkoord',
  'akkoord voor indiening',
  'akkoord voor verzending',
  'akkoord voor deponering',
  'akkoord gegeven',
  'akkoord bevonden',
  'digitaal akkoord',
  'bevestiging akkoord',
  'ondertekend voor akkoord',
  'voor akkoord',
  'fiattering',
  'gefiateerd',
  'fiat',
  'client approval',
  'approval statement',
  'approved for filing',
  'approved by client',
] as const;

const APPROVAL_SOFT = ['akkoord', 'goedkeuring', 'goedgekeurd', 'approved', 'approval'] as const;

const RECEIPT_PHRASES = [
  'ontvangstbevestiging',
  'bevestiging van ontvangst',
  'verzendbevestiging',
  'afleverbevestiging',
  'aanleverbevestiging',
  'indieningsbewijs',
  'bewijs van indiening',
  'deponeringsbevestiging',
  'bevestiging deponering',
  'statusoverzicht digipoort',
  'processtatus digipoort',
  'digipoort',
  'submission receipt',
  'delivery receipt',
  'filing receipt',
  'receipt of filing',
  'filing confirmation',
] as const;

const ASSESSMENT_PHRASES = [
  'voorlopige aanslag',
  'definitieve aanslag',
  'navorderingsaanslag',
  'naheffingsaanslag',
  'aanslagbiljet',
  'aanslag vennootschapsbelasting',
  'aanslag inkomstenbelasting',
  'aanslag omzetbelasting',
  'aanslag dividendbelasting',
  'aanslag ib',
  'provisional assessment',
  'final tax assessment',
  'tax assessment',
] as const;

const ACCOUNTANT_REPORT_PHRASES = [
  'samenstellingsverklaring',
  'beoordelingsverklaring',
  'controleverklaring',
  'accountantsverklaring',
  'verklaring van de onafhankelijke accountant',
  'compilation report',
  'independent auditor s report',
  'independent auditors report',
] as const;

const VAT_CORRECTION_PHRASES = [
  'suppletie omzetbelasting',
  'suppletie btw',
  'suppletieaangifte',
  'btw suppletie',
  'ob suppletie',
  'correctie omzetbelasting',
  'correctie btw',
  'vat correction',
  'supplementary vat return',
  'vat supplementary',
] as const;

const VAT_RETURN_PHRASES = [
  'aangifte omzetbelasting',
  'omzetbelastingaangifte',
  'btw aangifte',
  'ob aangifte',
  'vat return',
  'value added tax return',
] as const;

const ICP_PHRASES = [
  'opgaaf icp',
  'icp opgaaf',
  'opgaaf intracommunautaire prestaties',
  'icp aangifte',
  'aangifte icp',
  'eu sales list',
  'ec sales list',
] as const;

const CORPORATE_TAX_PHRASES = [
  'aangifte vennootschapsbelasting',
  'vennootschapsbelastingaangifte',
  'vpb aangifte',
  'corporate income tax return',
  'corporate tax return',
] as const;

const DIVIDEND_TAX_PHRASES = [
  'aangifte dividendbelasting',
  'dividendbelastingaangifte',
  'div aangifte',
  'dividend tax return',
] as const;

const INCOME_TAX_PHRASES = [
  'aangifte inkomstenbelasting',
  'inkomstenbelastingaangifte',
  'aangifte ib',
  'ib aangifte',
  'aangifte ihz',
  'ihz aangifte',
  'vooraf ingevulde aangifte',
  'income tax return',
] as const;

const ANNUAL_PUBLIC_PHRASES = [
  'publicatiestukken',
  'publicatiebalans',
  'publicatiejaarrekening',
  'kvk publicatie',
  'deponeringsstukken',
  'deponering kvk',
  'publication accounts',
  'abridged annual accounts',
] as const;

const ANNUAL_PHRASES = [
  'jaarrekening',
  'jaarverantwoording',
  'jaarverslag',
  'annual accounts',
  'annual report',
  'financial statements',
] as const;

/** What a person's income tax return holds and nothing else does: its premiums and its kinds of income. */
const INCOME_TAX_CONTENT_WORDS = [
  'premie volksverzekeringen',
  'premies volksverzekeringen',
  'belastbaar inkomen',
  'verzamelinkomen',
  'inkomen uit werk en woning',
] as const;

/**
 * Words only a person's income tax has. Its boxes 1 and 3 count only beside a word of income tax: an English VAT form
 * has numbered boxes too.
 */
const INCOME_TAX_ONLY_WORDS = [...INCOME_TAX_CONTENT_WORDS, 'box 1', 'box 3'] as const;

/** Words of a person's income tax, wherever they stand in a paper. */
const INCOME_TAX_WORDS = [
  ...INCOME_TAX_PHRASES,
  ...INCOME_TAX_CONTENT_WORDS,
  'inkomstenbelasting',
  'aanslag ib',
  'ihz',
  'income tax',
] as const;

/** A filing of a person's income tax named as such, the way a title or a letter's opening names its subject. */
const INCOME_TAX_FILING_WORDS = [
  ...INCOME_TAX_PHRASES,
  'aanslag inkomstenbelasting',
  'aanslag ib',
  'income tax assessment',
] as const;

/** A year's income tax ("inkomstenbelasting 2025", "IB 2025") names that year's filing too. */
const INCOME_TAX_YEAR_RE = / (?:inkomstenbelasting|ib|ihz) (?:19|20)\d\d /;

/** A VAT return's or correction's own wording, more than a VAT number's label or a passing word. */
const VAT_OWN_PHRASES = [...VAT_RETURN_PHRASES, ...VAT_CORRECTION_PHRASES] as const;

/**
 * The boxes of a VAT return's own form. One alone can sit on a balance sheet ("voorbelasting"); a return has several.
 */
const VAT_FORM_WORDS = [
  'rubriek 1a',
  'rubriek 1b',
  'rubriek 1c',
  'rubriek 1d',
  'rubriek 1e',
  'rubriek 2a',
  'rubriek 3a',
  'rubriek 3b',
  'rubriek 3c',
  'rubriek 4a',
  'rubriek 4b',
  'rubriek 5a',
  'rubriek 5b',
  'prestaties binnenland',
  'belast met hoog tarief',
  'belast met laag tarief',
  'verlegd naar u',
  'verschuldigde omzetbelasting',
  'voorbelasting',
  'te betalen of terug te vragen',
  'box 1a',
  'box 5b',
  'input tax',
] as const;

function vatForm(padded: string): boolean {
  let found = 0;
  for (const word of VAT_FORM_WORDS) {
    if (padded.includes(` ${word} `)) found += 1;
    if (found >= 2) return true;
  }
  return false;
}

/** A paper's words, normalised once. */
interface PaperWords {
  /** All its words, with a space on both sides. */
  all: string;
  /** The words near its top (title, addressee, opening lines), padded the same way. */
  head: string;
  /** Whether a citizen service number's label stands anywhere in it. */
  bsnLabel: boolean;
}

/** A company's "corporate income tax" is no person's income tax. */
function withoutCorporateIncomeTax(padded: string): string {
  return padded.replace(/ corporate income tax(?= )/g, ' corporate tax');
}

/**
 * Whether a paper's income tax words decide over the VAT it names; the VAT words are then set aside and the other
 * returns' words decide, income tax after them. An eenmanszaak's letters carry its VAT number ("Btw-nummer NL…B01")
 * and talk of VAT in passing, so VAT named that way gives way to any word of the person's income tax. A real VAT return
 * stays one: its form (its boxes) gives way only to what only income tax has (box 1 or 3, the premiums, taxable
 * income, a citizen service number's label), so a letterhead or a passing word doesn't move it; its own wording near
 * the top gives way to that too, or to an income tax filing named near the top as well, as in a letter or an approval
 * about both returns.
 */
function incomeTaxOverVat(words: PaperWords): boolean {
  const all = withoutCorporateIncomeTax(words.all);
  if (!hasAnyPhrase(all, INCOME_TAX_WORDS)) return false;
  if (words.bsnLabel || hasAnyPhrase(all, INCOME_TAX_ONLY_WORDS)) return true;
  if (vatForm(words.all)) return false;
  if (!hasAnyPhrase(words.head, VAT_OWN_PHRASES)) return true;
  const head = withoutCorporateIncomeTax(words.head);
  return hasAnyPhrase(head, INCOME_TAX_FILING_WORDS) || INCOME_TAX_YEAR_RE.test(head);
}

/** VAT named by its returns and corrections; a bare "btw" is checked apart, after the other filings. */
const VAT_TOPIC_PHRASES = [
  'omzetbelasting',
  'btw aangifte',
  'btw suppletie',
  'ob aangifte',
  'ob suppletie',
  'vat return',
  'vat correction',
] as const;

/** Infers which filing topic a meta-document (approval, audit log, receipt, assessment) is about. */
function inferTopic(words: PaperWords, namePadded: string): AccountantTopic {
  const probe = (paper: PaperWords): AccountantTopic | null => {
    const padded = paper.all;
    if (
      hasAnyPhrase(padded, [
        'opgaaf icp',
        'icp opgaaf',
        'intracommunautaire prestaties',
        'eu sales list',
        'icp',
      ])
    )
      return 'icp';
    if (hasAnyPhrase(padded, VAT_TOPIC_PHRASES) && !incomeTaxOverVat(paper)) return 'vat';
    if (hasAnyPhrase(padded, ['vennootschapsbelasting', 'vpb', 'corporate tax', 'corporate income tax']))
      return 'corporate_tax';
    if (hasAnyPhrase(padded, ['dividendbelasting', 'dividend tax'])) return 'dividend_tax';
    if (hasAnyPhrase(withoutCorporateIncomeTax(padded), INCOME_TAX_WORDS)) return 'income_tax';
    if (
      hasAnyPhrase(padded, [
        'jaarrekening',
        'jaarverantwoording',
        'publicatiestukken',
        'annual accounts',
        'annual report',
        'financial statements',
        'samenstellingsverklaring',
      ])
    )
      return 'annual_accounts';
    // A bare "btw" is most often the VAT number on the letterhead, so it names VAT only when no other filing is named.
    if (hasAnyPhrase(padded, ['btw'])) return 'vat';
    if (hasAnyPhrase(padded, ['notulen', 'algemene vergadering', 'aandeelhoudersbesluit', 'minutes']))
      return 'minutes';
    return null;
  };
  return probe(words) ?? probe({ all: namePadded, head: namePadded, bsnLabel: false }) ?? 'other';
}

/** Whether the text looks like full financial statements (balance sheet + P&L), not just a standalone report. */
function looksLikeFinancialStatements(padded: string): boolean {
  const hasBalance =
    hasAnyPhrase(padded, ['balans', 'balance sheet']) || hasAll(padded, [['activa'], ['passiva']]);
  const hasPnl = hasAnyPhrase(padded, [
    'winst en verliesrekening',
    'resultatenrekening',
    'profit and loss',
    'income statement',
  ]);
  return hasBalance && hasPnl;
}

/**
 * Classifies an accountant's document by its page texts (and file name as a secondary hint for topic/period).
 * When the pages hold no text at all, the name alone never chooses a kind (`other`).
 */
export function classifyAccountantText(pages: readonly string[], name: string): AccountantWordClassification {
  const joined = pages.filter((p) => p.trim().length > 0).join('\n\n');
  if (!joined.trim()) {
    return {
      kind: 'other',
      topic: 'other',
      role: 'attachment',
      sure: false,
      period: null,
      fiscalYear: null,
    };
  }

  const normalized = normalizeText(joined);
  const padded = ` ${normalized} `;
  const headPadded = ` ${normalizeText(joined.slice(0, 1200))} `;
  const words: PaperWords = { all: padded, head: headPadded, bsnLabel: BSN_LABEL_RE.test(joined) };
  const namePadded = ` ${normalizeText(name.replace(/\.[^.]+$/, ''))} `;

  const { period, fiscalYear } = guessAccountantPeriod(joined, name);

  // 1. Audit logs mention every step (approval, Digipoort, return), so check them before approvals and receipts.
  if (hasAnyPhrase(padded, AUDIT_LOG_PHRASES)) {
    return {
      kind: 'audit_log',
      topic: inferTopic(words, namePadded),
      role: 'audit_log',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 2. Minutes and shareholder/board resolutions (often say "gaat akkoord", so check before generic approval).
  if (
    hasAnyPhrase(padded, MINUTES_STRONG) ||
    hasAll(padded, [
      ['besluit'],
      ['vergadering', 'aandeelhouder', 'aandeelhouders', 'vaststelling', 'dividend'],
    ])
  ) {
    return {
      kind: 'minutes',
      topic: 'minutes',
      role: 'main',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 3. Client approval / sign-off pages from an accountant portal.
  const isStrongApproval = hasAnyPhrase(padded, APPROVAL_STRONG);
  const isShortSoftApproval =
    joined.length < 15_000 &&
    hasAnyPhrase(headPadded, APPROVAL_SOFT) &&
    !looksLikeFinancialStatements(padded) &&
    !hasAnyPhrase(headPadded, RECEIPT_PHRASES) &&
    !hasAnyPhrase(headPadded, ASSESSMENT_PHRASES);
  if (isStrongApproval || isShortSoftApproval) {
    return {
      kind: 'client_approval',
      topic: inferTopic(words, namePadded),
      role: 'approval',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 4. Gateway / tax-office / trade-register filing receipts.
  if (hasAnyPhrase(padded, RECEIPT_PHRASES)) {
    return {
      kind: 'submission_receipt',
      topic: inferTopic(words, namePadded),
      role: 'evidence',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 5. Request to change a provisional corporate tax assessment (filing copy, not the assessment itself).
  if (
    hasAll(padded, [['verzoek'], ['wijziging', 'herziening'], ['voorlopige aanslag']]) &&
    hasAnyPhrase(padded, ['vennootschapsbelasting', 'vpb'])
  ) {
    return {
      kind: 'corporate_tax_other',
      topic: 'corporate_tax',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 6. Provisional or final tax assessments from the tax office.
  if (hasAnyPhrase(padded, ASSESSMENT_PHRASES)) {
    return {
      kind: 'tax_assessment',
      topic: inferTopic(words, namePadded),
      role: 'evidence',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 7. Standalone accountant's compilation, review or audit report (not a full annual accounts PDF that includes one).
  if (hasAnyPhrase(padded, ACCOUNTANT_REPORT_PHRASES) && !looksLikeFinancialStatements(padded)) {
    return {
      kind: 'accountant_report',
      topic: 'annual_accounts',
      role: 'report',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 8–9. VAT correction (suppletie) before the regular VAT return. When a person's income tax decides over the VAT
  // words (`incomeTaxOverVat`), they are set aside: the other returns decide (10–13), income tax after them.
  const vatCorrection =
    hasAnyPhrase(padded, VAT_CORRECTION_PHRASES) ||
    hasAll(padded, [
      ['suppletie', 'correctie'],
      ['omzetbelasting', 'voorbelasting'],
    ]);
  // "Correctie" beside a bare "btw" is often only the VAT number on the letterhead, so it decides last.
  const vatCorrectionByLabel = hasAll(padded, [['suppletie', 'correctie'], ['btw']]);
  const vatReturn =
    hasAnyPhrase(padded, VAT_RETURN_PHRASES) ||
    hasAll(padded, [['omzetbelasting'], ['voorbelasting', 'rubriek 1a', '1a']]);
  const vatSetAside = (vatCorrection || vatReturn || vatCorrectionByLabel) && incomeTaxOverVat(words);
  if (vatCorrection && !vatSetAside) {
    return {
      kind: 'vat_correction',
      topic: 'vat',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }
  if (vatReturn && !vatSetAside) {
    return {
      kind: 'vat_return',
      topic: 'vat',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 10. EU sales list (opgaaf ICP).
  if (
    hasAnyPhrase(padded, ICP_PHRASES) ||
    hasAll(padded, [['intracommunautaire'], ['leveringen', 'diensten']])
  ) {
    return {
      kind: 'icp_return',
      topic: 'icp',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 11. Corporate income tax (VPB).
  if (
    hasAnyPhrase(padded, CORPORATE_TAX_PHRASES) ||
    hasAll(padded, [['vennootschapsbelasting'], ['belastbaar bedrag', 'belastbare winst', 'fiscale winst']])
  ) {
    return {
      kind: 'corporate_tax_return',
      topic: 'corporate_tax',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 12. Dividend tax.
  if (
    hasAnyPhrase(padded, DIVIDEND_TAX_PHRASES) ||
    hasAll(padded, [['dividendbelasting'], ['beschikbaarstelling', 'inhoudingsplichtige']])
  ) {
    return {
      kind: 'dividend_tax_return',
      topic: 'dividend_tax',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 13. Personal income tax (IB / IHZ), and a person's income tax that set VAT words aside though no return above
  // claimed it.
  if (
    vatSetAside ||
    hasAnyPhrase(padded, INCOME_TAX_PHRASES) ||
    hasAll(padded, [['inkomstenbelasting'], ['box 2', ...INCOME_TAX_ONLY_WORDS]])
  ) {
    return {
      kind: 'income_tax_return',
      topic: 'income_tax',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 14. Public / abridged annual accounts for the trade register (before full annual accounts).
  if (hasAnyPhrase(padded, ANNUAL_PUBLIC_PHRASES)) {
    return {
      kind: 'annual_accounts_public',
      topic: 'annual_accounts',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 15. Full annual accounts.
  if (hasAnyPhrase(padded, ANNUAL_PHRASES) || looksLikeFinancialStatements(padded)) {
    return {
      kind: 'annual_accounts',
      topic: 'annual_accounts',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 16. Other corporate tax notices (service message).
  if (hasAll(padded, [['servicebericht'], ['vennootschapsbelasting', 'vpb', 'aanslag']])) {
    return {
      kind: 'corporate_tax_other',
      topic: 'corporate_tax',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // 17. A correction that names VAT only by a bare "btw", when nothing more specific named the paper.
  if (vatCorrectionByLabel) {
    return {
      kind: 'vat_correction',
      topic: 'vat',
      role: 'copy',
      sure: false,
      period,
      fiscalYear,
    };
  }

  // A paper no rule named that still speaks of a person's income tax (a correction of it, a note about it) is theirs.
  const incomeTax = hasAnyPhrase(withoutCorporateIncomeTax(padded), INCOME_TAX_WORDS);
  return {
    kind: 'other',
    topic: incomeTax ? 'income_tax' : 'other',
    role: 'attachment',
    sure: false,
    period,
    fiscalYear,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Period and fiscal year guessing
// ---------------------------------------------------------------------------------------------------------------

const MONTHS: Readonly<Record<string, number>> = {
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

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function makeDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1990 || year > 2099) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month)) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseSingleDate(raw: string): string | null {
  const s = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (iso) return makeDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (dmy) return makeDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  const named = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(s);
  if (named) {
    const month = MONTHS[(named[2] as string).toLowerCase()];
    if (month) return makeDate(Number(named[3]), month, Number(named[1]));
  }
  return null;
}

function quarterPeriod(year: number, quarter: number): AccountantPeriod | null {
  if (year < 1990 || year > 2099 || quarter < 1 || quarter > 4) return null;
  const startMonth = (quarter - 1) * 3 + 1;
  const endMonth = startMonth + 2;
  const from = makeDate(year, startMonth, 1);
  const to = makeDate(year, endMonth, daysInMonth(year, endMonth));
  return from && to ? { from, to } : null;
}

function monthPeriod(year: number, month: number): AccountantPeriod | null {
  const from = makeDate(year, month, 1);
  const to = makeDate(year, month, daysInMonth(year, month));
  return from && to ? { from, to } : null;
}

const DATE_PART =
  '(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}|\\d{1,2}\\s+[a-zA-Z]{3,9}\\s+\\d{4})';
const RANGE_RE = new RegExp(
  `(${DATE_PART})\\s*(?:t\\/m|tot\\s+en\\s+met|tot|to|[-–—])\\s*(${DATE_PART})`,
  'i',
);

const QUARTER_ORD: Readonly<Record<string, number>> = {
  '1': 1,
  '1e': 1,
  '1ste': 1,
  '1st': 1,
  eerste: 1,
  first: 1,
  '2': 2,
  '2e': 2,
  '2de': 2,
  '2nd': 2,
  tweede: 2,
  second: 2,
  '3': 3,
  '3e': 3,
  '3de': 3,
  '3rd': 3,
  derde: 3,
  third: 3,
  '4': 4,
  '4e': 4,
  '4de': 4,
  '4th': 4,
  vierde: 4,
  fourth: 4,
};

function findQuarter(text: string): AccountantPeriod | null {
  // Q1 2026 / Q3-2026 / 2026-Q3 / 2026 Q3
  const qFirst = /\bQ([1-4])[\s_-]*(20\d{2}|199\d)\b/i.exec(text);
  if (qFirst) return quarterPeriod(Number(qFirst[2]), Number(qFirst[1]));
  const yFirst = /\b(20\d{2}|199\d)[\s_-]*Q([1-4])\b/i.exec(text);
  if (yFirst) return quarterPeriod(Number(yFirst[1]), Number(yFirst[2]));
  // 1e kwartaal 2026 / kwartaal 3 2026 / 2nd quarter 2026
  const ordBefore =
    /\b(1e|1ste|1st|eerste|first|2e|2de|2nd|tweede|second|3e|3de|3rd|derde|third|4e|4de|4th|vierde|fourth|[1-4])\s+(?:kwartaal|quarter)(?:\s+(?:van|of))?\s+(20\d{2}|199\d)\b/i.exec(
      text,
    );
  if (ordBefore) {
    const q = QUARTER_ORD[(ordBefore[1] as string).toLowerCase()];
    if (q) return quarterPeriod(Number(ordBefore[2]), q);
  }
  const kwBefore = /\b(?:kwartaal|quarter)\s+([1-4])(?:\s+(?:van|of))?\s+(20\d{2}|199\d)\b/i.exec(text);
  if (kwBefore) return quarterPeriod(Number(kwBefore[2]), Number(kwBefore[1]));
  return null;
}

function findMonth(text: string): AccountantPeriod | null {
  const labeled = /\b(?:tijdvak|periode|period|maand|month)\s*:?\s*([a-z]{3,9})\s+(20\d{2}|199\d)\b/i.exec(
    text,
  );
  if (labeled) {
    const m = MONTHS[(labeled[1] as string).toLowerCase()];
    if (m) return monthPeriod(Number(labeled[2]), m);
  }
  const ym = /\b(?:tijdvak|periode|period)\s*:?\s*(20\d{2}|199\d)-(0[1-9]|1[0-2])\b/i.exec(text);
  if (ym) return monthPeriod(Number(ym[1]), Number(ym[2]));
  return null;
}

function findFiscalYear(text: string): number | null {
  const labeled =
    /\b(?:boekjaar|belastingjaar|jaar|financial\s+year|fiscal\s+year|annual\s+accounts|annual\s+report|financial\s+statements|jaarrekening|jaarverantwoording|publicatiestukken|vennootschapsbelasting|inkomstenbelasting|aangifte\s+vpb|aangifte\s+ib|tijdvak|over\s+het\s+jaar|over)\s*:?\s*(20\d{2}|199\d)\b/i.exec(
      text,
    );
  if (labeled) return Number(labeled[1]);
  const perEnd = /\bper\s+31[\s./-]*(?:12|december|dec)[\s./-]*(20\d{2}|199\d)\b/i.exec(text);
  if (perEnd) return Number(perEnd[1]);
  return null;
}

/** Guesses a document's period and fiscal year from its text (falling back to the file name when needed). */
export function guessAccountantPeriod(
  text: string,
  name = '',
): { period: AccountantPeriod | null; fiscalYear: number | null } {
  const sample = text.slice(0, 20_000);
  // 1. Explicit date range in text.
  const range = RANGE_RE.exec(sample);
  if (range) {
    const from = parseSingleDate(range[1] as string);
    const to = parseSingleDate(range[2] as string);
    if (from && to && from <= to) {
      return { period: { from, to }, fiscalYear: Number(from.slice(0, 4)) };
    }
  }
  // 2. Quarter in text or name.
  const quarter = findQuarter(sample) ?? (name ? findQuarter(name) : null);
  if (quarter) return { period: quarter, fiscalYear: Number(quarter.from.slice(0, 4)) };
  // 3. Labeled month in text (or YYYY-MM in name).
  const month = findMonth(sample);
  if (month) return { period: month, fiscalYear: Number(month.from.slice(0, 4)) };
  if (name) {
    const nameYm = /(?:^|[^0-9])(20\d{2}|199\d)[-_](0[1-9]|1[0-2])(?:[^0-9]|$)/.exec(name);
    if (nameYm) {
      const p = monthPeriod(Number(nameYm[1]), Number(nameYm[2]));
      if (p) return { period: p, fiscalYear: Number(nameYm[1]) };
    }
  }
  // 4. Labeled fiscal year in text, or a lone 4-digit year in name.
  const year = findFiscalYear(sample);
  if (year !== null) return { period: null, fiscalYear: year };
  if (name) {
    const nameYear = /(?:^|[^0-9])(20\d{2}|199\d)(?:[^0-9]|$)/.exec(name);
    if (nameYear) return { period: null, fiscalYear: Number(nameYear[1]) };
  }
  return { period: null, fiscalYear: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Identifier extraction from text (VAT, KvK, RSIN; BSN detected and discarded)
// ---------------------------------------------------------------------------------------------------------------

const VAT_RE = /\bNL(?:[ \t.]?\d){9}[ \t.]?B[ \t.]?\d{2}\b/gi;
const KVK_RE =
  /\b(?:k\.?v\.?k\.?|kamer\s+van\s+koophandel|handelsregister)(?:[ \t-]*(?:nummer|nr\.?|no\.?|inschrijving|inschrijfnummer))?[ \t:#-]*(\d(?:[ \t.]?\d){7})(?!\d)/gi;
/**
 * A citizen service number's label, then the number within a short stretch: other words (“/ fiscaal nummer”), a colon
 * or a line break may sit between them, as on tax letters and forms.
 */
const BSN_RE =
  /\b(?:b\.?s\.?n\.?|burgerservicenummer|burger[ \t-]?service[ \t-]?nummer|sofi[ \t-]?nummer)(?:[^\d]{0,60}?)(\d(?:[ \t.]?\d){8})(?!\d)/gi;
/** A citizen service number's label alone: a page with one is a person's own, whatever follows it. */
const BSN_LABEL_RE =
  /\b(?:b\.?s\.?n\b|burgerservicenummer|burger[ \t-]?service[ \t-]?nummer|sofi[ \t-]?nummer)/i;
const RSIN_RE =
  /\b(?:rsin|fiscaal[ \t-]?nummer|rechtspersonen\s+en\s+samenwerkingsverbanden\s+informatienummer)(?:[ \t-]*(?:nummer|nr\.?|no\.?))?[ \t:#-]*(\d(?:[ \t.]?\d){8})(?!\d)/gi;

/**
 * Finds Dutch VAT, trade-register (KvK) and RSIN numbers in page text. A nine-digit number next to BSN or
 * burgerservicenummer marks the document as a private person's and is never stored.
 */
export function extractAccountantIdentifiersFromText(pages: readonly string[]): AccountantIdentifiers {
  const vatSet = new Set<string>();
  const rsinSet = new Set<string>();
  const kvkSet = new Set<string>();
  const bsnDigits = new Set<string>();
  let privatePerson = false;

  for (const page of pages) {
    if (!page) continue;

    // Detect BSN first so a line like "BSN / fiscaal nummer: 111222333" is never stored as an RSIN. A label alone is
    // enough: the number may be laid out where no pattern finds it, and a business's own papers don't carry one.
    if (BSN_LABEL_RE.test(page)) privatePerson = true;
    BSN_RE.lastIndex = 0;
    for (let m = BSN_RE.exec(page); m !== null; m = BSN_RE.exec(page)) {
      const digits = (m[1] as string).replace(/[\s.]/g, '');
      if (/^\d{9}$/.test(digits)) {
        privatePerson = true;
        bsnDigits.add(digits);
      }
    }

    VAT_RE.lastIndex = 0;
    for (let m = VAT_RE.exec(page); m !== null; m = VAT_RE.exec(page)) {
      const cleaned = m[0].replace(/[\s.]/g, '').toUpperCase();
      if (isDutchVatNumber(cleaned) && vatSet.size < 10) vatSet.add(cleaned);
    }

    KVK_RE.lastIndex = 0;
    for (let m = KVK_RE.exec(page); m !== null; m = KVK_RE.exec(page)) {
      const digits = (m[1] as string).replace(/[\s.]/g, '');
      if (/^\d{8}$/.test(digits) && kvkSet.size < 10) kvkSet.add(digits);
    }

    RSIN_RE.lastIndex = 0;
    for (let m = RSIN_RE.exec(page); m !== null; m = RSIN_RE.exec(page)) {
      const digits = (m[1] as string).replace(/[\s.]/g, '');
      if (
        /^\d{9}$/.test(digits) &&
        !bsnDigits.has(digits) &&
        passesElevenCheck(digits) &&
        rsinSet.size < 10
      ) {
        rsinSet.add(digits);
      }
    }
  }

  return {
    vatNumbers: [...vatSet],
    rsins: [...rsinSet],
    kvks: [...kvkSet],
    names: [],
    privatePerson,
  };
}
