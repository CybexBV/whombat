// i18n-ignore-file: Finance fixture file names, folder names and test data
/**
 * The accountant's documents in fixture mode (`finance.accountant` and the endpoints beside it, and adding files with
 * purpose `accountant` or `accountant_zip`): made-up filings of the fixture's two businesses with their versions, copies,
 * approvals and receipts, files not sorted yet, findings with each suggestion, files waiting for their business, and a
 * portal's ZIP under review. Every name and number is a stand-in (example.com, the fixture's own businesses); no person
 * is named and no citizen service number appears. Kept in its own file so `financeFixtures.ts` stays readable.
 */
import type {
  AccountantBatchEntry,
  AccountantBatchFolder,
  AccountantDocKind,
  AccountantFact,
  AccountantFileRole,
  AccountantTopic,
  FinanceAccountantBatch,
  FinanceAccountantFile,
  FinanceAccountantFinding,
  FinanceAccountantGroup,
  FinanceTodoItem,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addMonths, DUTCH_DIVIDEND_TAX_IBANS } from '@whombat/core/finance';
import { addDocument, HOLD, TRADE, type World } from './financeFixtureWorld';

const f = api.finance;

interface Store {
  files: FinanceAccountantFile[];
  groups: Map<string, Omit<FinanceAccountantGroup, 'files'>>;
  facts: Map<string, AccountantFact[]>;
  findings: FinanceAccountantFinding[];
  batches: FinanceAccountantBatch[];
  aiOn: (administrationId: string) => boolean;
}

const stores = new WeakMap<World, Store>();

/** The switch for the accountant's seeded documents: `localStorage['whombat:fixture-finance-accountant']`. */
export const FINANCE_ACCOUNTANT_FIXTURE_KEY = 'whombat:fixture-finance-accountant';

/** `option`, else the switch in localStorage, else off: the seeded world's other screens stay as they were. */
export function financeAccountantSeeded(option?: boolean): boolean {
  if (option !== undefined) return option;
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_ACCOUNTANT_FIXTURE_KEY) === '1'
    );
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

const NONE = { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false };
const HOLD_IDS = {
  ...NONE,
  vatNumbers: ['NL000099998B57'],
  kvks: ['12345678'],
  names: ['Voorbeeld Holding B.V.'],
};
const TRADE_IDS = {
  ...NONE,
  vatNumbers: ['NL000099987B12'],
  kvks: ['87654321'],
  names: ['Example Trading B.V.'],
};

const q = (y: number, n: 1 | 2 | 3 | 4) => ({
  from: `${y}-${String(n * 3 - 2).padStart(2, '0')}-01`,
  to: `${y}-${String(n * 3).padStart(2, '0')}-${n === 1 || n === 4 ? '31' : '30'}`,
});
const year = (y: number) => ({ from: `${y}-01-01`, to: `${y}-12-31` });
const amount = (cents: number) => ({ type: 'amount' as const, amount: cents, currency: 'EUR' });
const date = (d: string) => ({ type: 'date' as const, date: d });
const text = (t: string) => ({ type: 'text' as const, text: t });
const xbrl = (concept: string) => ({ source: 'xbrl' as const, concept, context: 'Msg' });

/** The store of a world: empty until something is added, unless it was seeded. */
function accountantStore(world: World): Store {
  const had = stores.get(world);
  if (had) return had;
  const store: Store = {
    files: [],
    groups: new Map(),
    facts: new Map(),
    findings: [],
    batches: [],
    aiOn: (id) => world.admins.find((a) => a.id === id)?.aiReading?.enabled === true,
  };
  stores.set(world, store);
  return store;
}

/** Holding's payment of a dividend's tax, which a finding names. */
export const DIVIDEND_TAX_PAYMENT = 'fbn_fxdivtax';

/** The made-up documents of both businesses, their findings, three files waiting for a business and a ZIP in review. */
export function seedAccountant(world: World): void {
  const y = Number((world.admins.find((a) => a.id === HOLD)?.startDate ?? '2026-01-01').slice(0, 4));
  const store = accountantStore(world);
  const doc = (name: string, mediaType: string) => addDocument(world, name, mediaType, 'upload', null);
  const group = (
    id: string,
    administrationId: string,
    topic: AccountantTopic,
    period: { from: string; to: string } | null,
    periodKey: string | null,
    fiscalYear: number | null,
  ) => {
    store.groups.set(id, { id, administrationId, topic, period, periodKey, fiscalYear, mainFileId: null });
    return id;
  };
  const file = (
    id: string,
    administrationId: string | null,
    name: string,
    kind: AccountantDocKind,
    role: AccountantFileRole,
    topic: AccountantTopic,
    more: Partial<FinanceAccountantFile> = {},
    facts: AccountantFact[] = [],
  ) => {
    const mediaType = name.endsWith('.pdf')
      ? 'application/pdf'
      : name.endsWith('.html')
        ? 'text/html'
        : 'application/xml';
    store.files.push({
      id,
      administrationId,
      documentId: doc(name, mediaType),
      name,
      path: null,
      mediaType,
      size: 24_000 + store.files.length * 3_100,
      kind,
      role,
      topic,
      readSource: null,
      readState: 'read',
      period: null,
      periodKey: null,
      fiscalYear: null,
      groupId: null,
      supersededBy: null,
      reference: null,
      madeAt: null,
      identifiers: administrationId === TRADE ? TRADE_IDS : administrationId === HOLD ? HOLD_IDS : NONE,
      problems: [],
      factCount: facts.length,
      explanation: null,
      addedAt: `${y}-08-04T09:12:00.000Z`,
      version: 1,
      ...more,
    });
    if (facts.length) store.facts.set(id, facts);
    const g = more.groupId ? store.groups.get(more.groupId) : undefined;
    // As on the box: a print stands in for its filing until a filed version of its own is there.
    if (g && !more.supersededBy && (role === 'main' || (role === 'copy' && !g.mainFileId))) g.mainFileId = id;
  };

  // Voorbeeld Holding B.V.: VAT for the first two quarters of the books' year, with their papers.
  const q1 = q(y, 1);
  const g1 = group('fag_fxvatq1', HOLD, 'vat', q1, `${y}-Q1`, null);
  const vat1 = { period: q1, periodKey: `${y}-Q1`, groupId: g1 };
  file(
    'faf_fxvatq1',
    HOLD,
    `omzetbelasting-${y}-Q1.xbrl`,
    'vat_return',
    'main',
    'vat',
    {
      ...vat1,
      readSource: 'xbrl',
      reference: `OB-${y}-Q1-0001`,
      madeAt: `${y}-04-16T10:02:00.000Z`,
    },
    [
      {
        key: 'vat.1a.base',
        value: amount(1_260_000),
        evidence: xbrl('bd-i:TaxedTurnoverSuppliesServicesGeneralTariff'),
      },
      {
        key: 'vat.1a.vat',
        value: amount(264_600),
        evidence: xbrl('bd-i:ValueAddedTaxSuppliesServicesGeneralTariff'),
      },
      {
        key: 'vat.4b.base',
        value: amount(18_100),
        evidence: xbrl('bd-i:TurnoverFromTaxedSuppliesFromCountriesWithinTheEC'),
      },
      {
        key: 'vat.4b.vat',
        value: amount(3_800),
        evidence: xbrl('bd-i:ValueAddedTaxOnSuppliesFromCountriesWithinTheEC'),
      },
      { key: 'vat.5b.vat', value: amount(136_800), evidence: xbrl('bd-i:ValueAddedTaxOnInput') },
      { key: 'vat.5g.vat', value: amount(131_600), evidence: xbrl('bd-i:ValueAddedTaxOwedToBePaidBack') },
      {
        key: 'message.reference',
        value: text(`OB-${y}-Q1-0001`),
        evidence: xbrl('bd-i:MessageReferenceSupplierVAT'),
      },
    ],
  );
  file(
    'faf_fxvatq1ok',
    HOLD,
    `ontvangstbevestiging-${y}-Q1.xml`,
    'submission_receipt',
    'evidence',
    'vat',
    {
      ...vat1,
      readSource: 'digipoort',
      reference: `KNM-${y}0416-7781`,
      madeAt: `${y}-04-16T10:04:00.000Z`,
    },
    [
      {
        key: 'submission.status',
        value: text('Accepted'),
        evidence: { source: 'digipoort', element: 'statusinformatie/statuscode' },
      },
      {
        key: 'submission.at',
        value: date(`${y}-04-16`),
        evidence: { source: 'digipoort', element: 'statusinformatie/tijdstempelStatus' },
      },
      {
        key: 'submission.reference',
        value: text(`KNM-${y}0416-7781`),
        evidence: { source: 'digipoort', element: 'kenmerk' },
      },
    ],
  );
  file(
    'faf_fxvatq1yes',
    HOLD,
    `akkoord-btw-${y}-Q1.pdf`,
    'client_approval',
    'approval',
    'vat',
    { ...vat1, readSource: 'text' },
    [
      {
        key: 'approval.approved_on',
        value: date(`${y}-04-15`),
        evidence: {
          source: 'text',
          page: 1,
          quote: `Akkoord gegeven op 15 april ${y} voor de aangifte omzetbelasting Q1.`,
        },
      },
    ],
  );
  file('faf_fxvatq1pdf', HOLD, `omzetbelasting-${y}-Q1.pdf`, 'vat_return', 'copy', 'vat', {
    ...vat1,
    readSource: 'text',
    problems: [{ code: 'same_filing', at: null }],
  });
  const q2 = q(y, 2);
  const g2 = group('fag_fxvatq2', HOLD, 'vat', q2, `${y}-Q2`, null);
  const vat2 = { period: q2, periodKey: `${y}-Q2`, groupId: g2 };
  file(
    'faf_fxvatq2',
    HOLD,
    `omzetbelasting-${y}-Q2-v2.xbrl`,
    'vat_return',
    'main',
    'vat',
    {
      ...vat2,
      readSource: 'xbrl',
      reference: `OB-${y}-Q2-0002`,
      madeAt: `${y}-07-21T08:40:00.000Z`,
      version: 2,
    },
    [
      {
        key: 'vat.1a.base',
        value: amount(1_480_000),
        evidence: xbrl('bd-i:TaxedTurnoverSuppliesServicesGeneralTariff'),
      },
      {
        key: 'vat.1a.vat',
        value: amount(310_800),
        evidence: xbrl('bd-i:ValueAddedTaxSuppliesServicesGeneralTariff'),
      },
      { key: 'vat.5b.vat', value: amount(98_400), evidence: xbrl('bd-i:ValueAddedTaxOnInput') },
      { key: 'vat.5g.vat', value: amount(212_400), evidence: xbrl('bd-i:ValueAddedTaxOwedToBePaidBack') },
    ],
  );
  file('faf_fxvatq2v1', HOLD, `omzetbelasting-${y}-Q2-v1.xbrl`, 'vat_return', 'main', 'vat', {
    ...vat2,
    readSource: 'xbrl',
    reference: `OB-${y}-Q2-0001`,
    madeAt: `${y}-07-18T15:20:00.000Z`,
    supersededBy: 'faf_fxvatq2',
    problems: [{ code: 'superseded', at: null }],
  });

  // The year before the books: the annual accounts with the accountant's report, and the corporate tax.
  const p = y - 1;
  const g3 = group('fag_fxannual', HOLD, 'annual_accounts', year(p), null, p);
  file(
    'faf_fxannual',
    HOLD,
    `jaarrekening-${p}.html`,
    'annual_accounts',
    'main',
    'annual_accounts',
    {
      groupId: g3,
      period: year(p),
      fiscalYear: p,
      readSource: 'ixbrl',
    },
    [
      {
        key: 'annual.assets',
        value: amount(18_420_000),
        evidence: { source: 'ixbrl', concept: 'jenv-bw2-i:Assets', context: `FY${p}` },
      },
      {
        key: 'annual.equity',
        value: amount(12_310_000),
        evidence: { source: 'ixbrl', concept: 'jenv-bw2-i:Equity', context: `FY${p}` },
      },
      {
        key: 'annual.result_after_tax',
        value: amount(2_048_800),
        evidence: { source: 'ixbrl', concept: 'jenv-bw2-i:NetIncome', context: `FY${p}` },
      },
      {
        key: 'annual.kvk',
        value: text('12345678'),
        evidence: { source: 'ixbrl', concept: 'kvk-i:ChamberOfCommerceRegistrationNumber', context: null },
      },
    ],
  );
  file(
    'faf_fxreport',
    HOLD,
    `samenstellingsverklaring-${p}.pdf`,
    'accountant_report',
    'report',
    'annual_accounts',
    {
      groupId: g3,
      period: year(p),
      fiscalYear: p,
      readSource: 'text',
    },
  );
  const g4 = group('fag_fxvpb', HOLD, 'corporate_tax', year(p), null, p);
  file(
    'faf_fxvpb',
    HOLD,
    `vennootschapsbelasting-${p}.xbrl`,
    'corporate_tax_return',
    'main',
    'corporate_tax',
    {
      groupId: g4,
      period: year(p),
      fiscalYear: p,
      readSource: 'xbrl',
    },
    [
      { key: 'vpb.taxable_profit', value: amount(2_530_000), evidence: xbrl('bd-i:TaxableProfit') },
      { key: 'vpb.tax', value: amount(481_200), evidence: xbrl('bd-i:CorporationTax') },
    ],
  );
  file(
    'faf_fxvpbletter',
    HOLD,
    `aanslag-vpb-${p}.pdf`,
    'tax_assessment',
    'attachment',
    'corporate_tax',
    {
      groupId: g4,
      period: year(p),
      fiscalYear: p,
      readSource: 'ai',
      explanation: `A corporate tax assessment for ${p} from the tax office: €4,812 to pay by 31 October.`,
    },
    [
      {
        key: 'assessment.tax',
        value: amount(481_200),
        evidence: { source: 'ai', page: 1, quote: 'Te betalen bedrag € 4.812' },
      },
    ],
  );
  const g5 = group('fag_fxdiv', HOLD, 'dividend_tax', null, null, y);
  file(
    'faf_fxdiv',
    HOLD,
    `dividendbelasting-${y}.pdf`,
    'dividend_tax_return',
    'main',
    'dividend_tax',
    {
      groupId: g5,
      fiscalYear: y,
      period: { from: `${y}-06-30`, to: `${y}-06-30` },
      readSource: 'text',
    },
    [
      {
        key: 'div.dividend',
        value: amount(1_500_000),
        evidence: { source: 'text', page: 1, quote: 'Bruto dividend € 15.000,00' },
      },
      {
        key: 'div.tax',
        value: amount(225_000),
        evidence: { source: 'text', page: 1, quote: 'Ingehouden dividendbelasting € 2.250,00' },
      },
      {
        key: 'div.made_available_on',
        value: date(`${y}-06-30`),
        evidence: { source: 'text', page: 1, quote: `Datum van terbeschikkingstelling 30 juni ${y}` },
      },
    ],
  );
  // A second dividend, the month before Holding's statement: its tax left the bank on that statement, €300 short.
  const statement = world.statements.find((s) => s.administrationId === HOLD);
  const paidMonth = statement?.fromDate.slice(0, 7) ?? `${y}-08`;
  const divMonth = addMonths(paidMonth, -1);
  const divDay = `${divMonth}-15`;
  const g7 = group(
    'fag_fxdiv2',
    HOLD,
    'dividend_tax',
    { from: divDay, to: divDay },
    null,
    Number(divMonth.slice(0, 4)),
  );
  file(
    'faf_fxdiv2',
    HOLD,
    `dividendbelasting-${divMonth}.pdf`,
    'dividend_tax_return',
    'main',
    'dividend_tax',
    {
      groupId: g7,
      fiscalYear: Number(divMonth.slice(0, 4)),
      period: { from: divDay, to: divDay },
      readSource: 'text',
    },
    [
      {
        key: 'div.dividend',
        value: amount(1_000_000),
        evidence: { source: 'text', page: 1, quote: 'Bruto dividend € 10.000,00' },
      },
      {
        key: 'div.tax',
        value: amount(150_000),
        evidence: { source: 'text', page: 1, quote: 'Ingehouden dividendbelasting € 1.500,00' },
      },
      {
        key: 'div.made_available_on',
        value: date(divDay),
        evidence: {
          source: 'text',
          page: 1,
          quote: `Datum van terbeschikkingstelling 15-${divMonth.slice(5, 7)}-${divMonth.slice(0, 4)}`,
        },
      },
    ],
  );
  if (statement) {
    // The return's number as the tax office asks for it: the made-up RSIN of the fixture's VAT number, DIB, the month.
    const reference = `000099998DIB${divMonth.slice(2, 4)}${divMonth.slice(5, 7)}1001`;
    world.lines.push({
      id: DIVIDEND_TAX_PAYMENT,
      administrationId: HOLD,
      bankAccountId: statement.bankAccountId,
      statementId: statement.id,
      bookingDate: `${paidMonth}-09`,
      valueDate: `${paidMonth}-09`,
      amount: -120_000,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: DUTCH_DIVIDEND_TAX_IBANS[0] ?? null,
      description: reference,
      endToEndId: null,
      status: 'new',
      proposalId: null,
    });
    statement.lineCount += 1;
    statement.linesInFile = (statement.linesInFile ?? statement.lineCount - 1) + 1;
    statement.closingBalance -= 120_000;
  }
  // Not sorted yet: one waits for AI, one the rules couldn't place.
  file('faf_fxscan', HOLD, 'scan-brief-belastingdienst.pdf', 'other', 'main', 'other', {
    readState: 'waits_for_ai',
  });
  file('faf_fxloose', HOLD, 'overzicht-portaal.pdf', 'other', 'main', 'other', {
    readState: 'unread',
    problems: [{ code: 'ambiguous_period', at: null }],
  });
  // Waiting for their business: in none yet.
  file(
    'faf_fxheld1',
    null,
    'jaarrekening-zustermaatschappij.pdf',
    'annual_accounts',
    'main',
    'annual_accounts',
    {
      identifiers: { ...NONE, kvks: ['11223344'] },
      problems: [{ code: 'unknown_business', at: null }],
      fiscalYear: p,
    },
  );
  file('faf_fxheld2', null, `btw-${y}-Q1-andere-bv.xml`, 'vat_return', 'main', 'vat', {
    identifiers: { ...NONE, vatNumbers: ['NL000099987B12'] },
    problems: [{ code: 'other_business', at: null }],
    periodKey: `${y}-Q1`,
    period: q1,
  });
  // A person's own papers: both businesses are B.V.s, so it has no business to go to and waits until it is removed.
  file('faf_fxheld3', null, `aangifte-ib-${y - 1}.pdf`, 'income_tax_return', 'main', 'income_tax', {
    identifiers: { ...NONE, privatePerson: true },
    problems: [{ code: 'private_person', at: null }],
    readSource: 'text',
    fiscalYear: y - 1,
  });
  // Example Trading B.V.: one quarter, nothing to say.
  const g6 = group('fag_fxtradeq1', TRADE, 'vat', q1, `${y}-Q1`, null);
  file('faf_fxtradeq1', TRADE, `omzetbelasting-${y}-Q1-trading.xbrl`, 'vat_return', 'main', 'vat', {
    groupId: g6,
    period: q1,
    periodKey: `${y}-Q1`,
    readSource: 'xbrl',
  });

  const finding = (
    more: Partial<FinanceAccountantFinding> & Pick<FinanceAccountantFinding, 'key' | 'kind' | 'topic'>,
  ) =>
    store.findings.push({
      administrationId: HOLD,
      period: null,
      periodKey: null,
      fiscalYear: null,
      ours: null,
      theirs: null,
      difference: null,
      currency: 'EUR',
      rows: [],
      fileIds: [],
      groupId: null,
      suggestion: null,
      digest: 'fixture',
      state: 'open',
      ...more,
    });
  finding({
    key: `vat_differs:${y}-Q1`,
    kind: 'vat_differs',
    topic: 'vat',
    period: q1,
    periodKey: `${y}-Q1`,
    ours: 136_100,
    theirs: 131_600,
    difference: 4_500,
    rows: [
      { key: 'vat.1a.vat', ours: 264_600, theirs: 264_600, difference: 0 },
      { key: 'vat.5b.vat', ours: 128_500, theirs: 133_000, difference: -4_500 },
      { key: 'vat.5g.vat', ours: 136_100, theirs: 131_600, difference: 4_500 },
    ],
    fileIds: ['faf_fxvatq1'],
    groupId: g1,
  });
  // The same return isn't kept to compare with yet: its press puts their figures in place.
  finding({
    key: `vat_reference_missing:${y}-Q1`,
    kind: 'vat_reference_missing',
    topic: 'vat',
    period: q1,
    periodKey: `${y}-Q1`,
    theirs: 131_600,
    rows: [
      { key: 'vat.1a.vat', ours: null, theirs: 264_600, difference: null },
      { key: 'vat.5b.vat', ours: null, theirs: 133_000, difference: null },
    ],
    fileIds: ['faf_fxvatq1'],
    groupId: g1,
    suggestion: 'use_reference_vat',
  });
  finding({
    key: `vat_not_marked_filed:${y}-Q1`,
    kind: 'vat_not_marked_filed',
    topic: 'vat',
    period: q1,
    periodKey: `${y}-Q1`,
    fileIds: ['faf_fxvatq1ok'],
    groupId: g1,
    suggestion: 'mark_vat_filed',
  });
  finding({
    key: `return_without_receipt:${y}-Q2`,
    kind: 'return_without_receipt',
    topic: 'vat',
    period: q2,
    periodKey: `${y}-Q2`,
    fileIds: ['faf_fxvatq2'],
    groupId: g2,
  });
  finding({
    key: `corporate_tax_differs:${p}`,
    kind: 'corporate_tax_differs',
    topic: 'corporate_tax',
    fiscalYear: p,
    ours: 0,
    theirs: 481_200,
    difference: -481_200,
    fileIds: ['faf_fxvpb'],
    groupId: g4,
    suggestion: 'add_tax_assessment',
  });
  finding({
    key: `dividend_answer_missing:${y}`,
    kind: 'dividend_answer_missing',
    topic: 'dividend_tax',
    fiscalYear: y,
    theirs: 1_500_000,
    fileIds: ['faf_fxdiv'],
    groupId: g5,
    suggestion: 'save_dividend_answer',
  });
  // The June dividend's tax was due a month later, and Holding's bank shows no payment of it.
  finding({
    key: `dividend_tax_unpaid:${y}-06-30`,
    kind: 'dividend_tax_unpaid',
    topic: 'dividend_tax',
    period: { from: `${y}-06-30`, to: `${y}-06-30` },
    fiscalYear: y,
    ours: 0,
    theirs: 225_000,
    difference: -225_000,
    rows: [{ key: 'div.tax', ours: 0, theirs: 225_000, difference: -225_000 }],
    fileIds: ['faf_fxdiv'],
    groupId: g5,
  });
  finding({
    key: `dividend_tax_paid_differs:${divDay}`,
    kind: 'dividend_tax_paid_differs',
    topic: 'dividend_tax',
    period: { from: divDay, to: divDay },
    fiscalYear: Number(divMonth.slice(0, 4)),
    ours: 120_000,
    theirs: 150_000,
    difference: -30_000,
    rows: [{ key: 'div.tax', ours: 120_000, theirs: 150_000, difference: -30_000 }],
    fileIds: ['faf_fxdiv2'],
    ...(statement ? { bankLineIds: [DIVIDEND_TAX_PAYMENT] } : {}),
    groupId: g7,
  });
  finding({
    key: `annual_not_adopted:${p}`,
    kind: 'annual_not_adopted',
    topic: 'annual_accounts',
    fiscalYear: p,
    fileIds: ['faf_fxannual'],
    groupId: g3,
  });
  finding({
    key: `opening_differs:${p}`,
    kind: 'opening_differs',
    topic: 'annual_accounts',
    fiscalYear: p,
    ours: 12_290_000,
    theirs: 12_310_000,
    difference: -20_000,
    rows: [{ key: 'annual.equity', ours: 12_290_000, theirs: 12_310_000, difference: -20_000 }],
    fileIds: ['faf_fxannual'],
    groupId: g3,
    state: 'dismissed',
  });
  store.batches.push(portalBatch('fab_fxportal', `portaal-export-${y}.zip`, y));
}

/** A made-up hash per path, standing in for the one the box gives every file whose bytes it read. */
function madeUpSha256(path: string): string {
  let h = 0x811c9dc5;
  for (const c of path) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0').repeat(8);
}

/** Whether the box adds an entry as the choices stand: read, in itself, and its folder in with a business. */
function batchChosen(e: AccountantBatchEntry, folders: readonly AccountantBatchFolder[]): boolean {
  const folder = folders.find((x) => x.key === e.folderKey);
  return !!e.sha256 && e.include && !!folder?.administrationId && folder.include;
}

/** A portal's ZIP as the box reads it: a folder per business, a person's own papers, and one it can't place. */
function portalBatch(id: string, name: string, y: number): FinanceAccountantBatch {
  const p = y - 1;
  const folders: AccountantBatchFolder[] = [
    {
      key: 'Voorbeeld Holding BV/',
      label: 'Voorbeeld Holding BV',
      suggestedAdministrationId: HOLD,
      matchedBy: 'vat',
      privatePerson: false,
      administrationId: HOLD,
      include: true,
      files: 6,
      years: [p, y],
      conflicts: 0,
    },
    {
      key: 'Example Trading BV/',
      label: 'Example Trading BV',
      suggestedAdministrationId: TRADE,
      matchedBy: 'kvk',
      privatePerson: false,
      administrationId: TRADE,
      include: true,
      files: 3,
      years: [y],
      conflicts: 1,
    },
    {
      key: 'Prive/',
      label: 'Privé',
      suggestedAdministrationId: null,
      matchedBy: null,
      privatePerson: true,
      administrationId: null,
      include: false,
      files: 2,
      years: [p],
      conflicts: 0,
    },
    {
      key: 'Overig/',
      label: 'Overig',
      suggestedAdministrationId: null,
      matchedBy: null,
      privatePerson: false,
      administrationId: null,
      include: false,
      files: 2,
      years: [],
      conflicts: 0,
    },
  ];
  const entry = (
    path: string,
    kind: AccountantDocKind,
    topic: AccountantTopic,
    period: { from: string; to: string } | null,
    more: Partial<AccountantBatchEntry> = {},
  ): AccountantBatchEntry => ({
    path,
    folderKey: `${path.split('/')[0]}/`,
    size: 40_000 + path.length * 211,
    sha256: madeUpSha256(path),
    kind,
    topic,
    period,
    groupKey: null,
    identifiers: NONE,
    problems: [],
    known: false,
    include: true,
    ...more,
  });
  const entries: AccountantBatchEntry[] = [
    entry(`Voorbeeld Holding BV/${y}/omzetbelasting-${y}-Q1.xbrl`, 'vat_return', 'vat', q(y, 1), {
      known: true,
      include: false,
      identifiers: HOLD_IDS,
    }),
    entry(`Voorbeeld Holding BV/${y}/omzetbelasting-${y}-Q3.xbrl`, 'vat_return', 'vat', q(y, 3), {
      identifiers: HOLD_IDS,
    }),
    entry(`Voorbeeld Holding BV/${y}/ontvangstbevestiging-${y}-Q3.xml`, 'submission_receipt', 'vat', q(y, 3)),
    entry(
      `Voorbeeld Holding BV/${p}/jaarrekening-${p}-kvk.html`,
      'annual_accounts_public',
      'annual_accounts',
      year(p),
    ),
    entry(`Voorbeeld Holding BV/${p}/notulen-ava-${p}.pdf`, 'minutes', 'minutes', year(p)),
    entry('Voorbeeld Holding BV/.DS_Store', 'other', 'other', null, {
      size: 0,
      sha256: null,
      problems: [{ code: 'unreadable', at: 'junk' }],
      include: false,
    }),
    entry(`Example Trading BV/omzetbelasting-${y}-Q2.xbrl`, 'vat_return', 'vat', q(y, 2), {
      identifiers: TRADE_IDS,
    }),
    entry(`Example Trading BV/opgaaf-icp-${y}-Q2.xml`, 'icp_return', 'icp', q(y, 2)),
    entry(`Example Trading BV/btw-${y}-Q2-holding.xml`, 'vat_return', 'vat', q(y, 2), {
      identifiers: HOLD_IDS,
      problems: [{ code: 'other_business', at: null }],
      include: false,
    }),
    entry(`Prive/aangifte-ib-${p}.pdf`, 'income_tax_return', 'income_tax', year(p), {
      identifiers: { ...NONE, privatePerson: true },
      problems: [{ code: 'private_person', at: null }],
      include: false,
    }),
    entry(`Prive/voorlopige-aanslag-ib-${y}.pdf`, 'tax_assessment', 'income_tax', year(y), {
      identifiers: { ...NONE, privatePerson: true },
      problems: [{ code: 'private_person', at: null }],
      include: false,
    }),
    entry('Overig/index.csv', 'export_index', 'other', null),
    entry('Overig/logboek.pdf', 'audit_log', 'other', null),
  ];
  return {
    id,
    name,
    size: 18_400_000,
    status: 'review',
    problem: null,
    folders,
    entries,
    counts: {
      files: entries.length,
      included: entries.filter((e) => batchChosen(e, folders)).length,
      groups: 6,
      added: 0,
      known: entries.filter((e) => e.known).length,
    },
    expiresAt: new Date(Date.now() + 70 * 3_600_000).toISOString(),
    version: 1,
  };
}

/** A business's list as the box answers it: groups with their files, loose files, findings, years. */
function listOf(store: Store, administrationId: string, fiscalYear: number | null) {
  const ofYear = (x: { fiscalYear: number | null; period: { to: string } | null }) =>
    fiscalYear === null || (x.fiscalYear ?? Number(x.period?.to.slice(0, 4) ?? 0)) === fiscalYear;
  const files = store.files.filter((x) => x.administrationId === administrationId);
  const groups = [...store.groups.values()]
    .filter((g) => g.administrationId === administrationId && ofYear(g))
    .map((g) => ({ ...g, files: files.filter((x) => x.groupId === g.id) }))
    .filter((g) => g.files.length);
  const years = new Set<number>();
  for (const x of [...store.groups.values()].filter((g) => g.administrationId === administrationId))
    years.add(x.fiscalYear ?? Number(x.period?.to.slice(0, 4)));
  return {
    groups,
    loose: files.filter((x) => !x.groupId && ofYear(x)),
    findings: store.findings.filter((x) => x.administrationId === administrationId && ofYear(x)),
    years: [...years].filter(Boolean).sort((a, b) => b - a),
    // As the box counts them: every file in no business, a person's own papers included, as the held list shows.
    heldElsewhere: store.files.filter((x) => x.administrationId === null).length,
    aiReading: store.aiOn(administrationId),
    reviews: store.batches
      .filter((b) => b.status === 'reading' || b.status === 'review' || b.status === 'adding')
      .map((b) => ({ id: b.id, name: b.name, status: b.status, expiresAt: b.expiresAt }))
      .reverse()
      .slice(0, 20),
  };
}

/** A file the owner just added: not sorted yet until Whombat or the owner says what it is. */
function added(
  id: string,
  administrationId: string | null,
  documentId: string,
  name: string,
  more: Partial<FinanceAccountantFile>,
): FinanceAccountantFile {
  return {
    id,
    administrationId,
    documentId,
    name,
    path: null,
    mediaType: 'application/pdf',
    size: 1,
    kind: 'other',
    role: 'main',
    topic: 'other',
    readSource: null,
    readState: 'unread',
    period: null,
    periodKey: null,
    fiscalYear: null,
    groupId: null,
    supersededBy: null,
    reference: null,
    madeAt: null,
    identifiers: NONE,
    problems: [],
    factCount: 0,
    explanation: null,
    addedAt: new Date().toISOString(),
    version: 1,
    ...more,
  };
}

/** To do's rows for the open findings, as the box adds them (`a:<business>:<key>`). */
export function fixtureAccountantTodo(world: World): FinanceTodoItem[] {
  return accountantStore(world)
    .findings.filter((x) => x.state === 'open')
    .map((x) => ({
      key: `a:${x.administrationId}:${x.key}`,
      group: 'look' as const,
      kind: 'accountant' as const,
      administrationId: x.administrationId,
      date: x.period?.to ?? null,
      question: null,
      dossier: null,
      bankLine: null,
      proposal: null,
      difference: null,
      checksOk: null,
      suggestedAdministrationId: null,
      duplicateOf: null,
      related: null,
      accountantFinding: x,
    }));
}

/** An added file: one of the documents, or a ZIP held for review. Null for every other upload. */
export function fixtureAccountantUpload(
  world: World,
  b: { name: string; size: number; purpose: string; administrationId?: string },
) {
  if (b.purpose !== 'accountant' && b.purpose !== 'accountant_zip') return null;
  const store = accountantStore(world);
  const n = world.next++;
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  if (b.purpose === 'accountant_zip') {
    const y = Number((world.admins.find((a) => a.id === HOLD)?.startDate ?? '2026').slice(0, 4));
    const batch = portalBatch(`fab_fx${n}`, b.name, y);
    store.batches.push(batch);
    return {
      id: `fup_fx${n}`,
      name: b.name,
      size: b.size,
      received: 0,
      status: 'uploading',
      documentId: null,
      batchId: batch.id,
      expiresAt,
    };
  }
  const documentId = addDocument(world, b.name, 'application/pdf', 'upload', null);
  store.files.push(added(`faf_fx${n}`, b.administrationId ?? HOLD, documentId, b.name, { size: b.size }));
  return {
    id: `fup_fx${n}`,
    name: b.name,
    size: b.size,
    received: 0,
    status: 'uploading',
    documentId,
    expiresAt,
  };
}

/** Answers the accountant's endpoints; null for every other endpoint. */
export async function fixtureAccountant(
  world: World,
  id: string,
  params: Record<string, string>,
  query: URLSearchParams,
  req: Request,
  json: (body: unknown, status?: number) => Response,
  notFound: () => Response,
  stale: (current: unknown) => Response,
): Promise<Response | null> {
  if (!id.startsWith('finance.accountant')) return null;
  const store = accountantStore(world);
  const read = async <T>() => {
    const raw = await req.text();
    return (raw ? JSON.parse(raw) : {}) as T;
  };
  if (id === f.accountant.id) {
    const admin = query.get('administrationId') ?? '';
    const fy = query.get('fiscalYear');
    return json(listOf(store, admin, fy ? Number(fy) : null));
  }
  if (id === f.accountantHeld.id)
    return json({ files: store.files.filter((x) => x.administrationId === null) });
  if (id === f.accountantFile.id) {
    const file = store.files.find((x) => x.id === params.fileId);
    if (!file) return notFound();
    return json({
      file,
      facts: store.facts.get(file.id) ?? [],
      related: file.groupId ? store.files.filter((x) => x.groupId === file.groupId && x.id !== file.id) : [],
      findings: store.findings.filter((x) => x.fileIds.includes(file.id)),
    });
  }
  if (id === f.accountantFileAct.id) {
    const file = store.files.find((x) => x.id === params.fileId);
    if (!file) return notFound();
    const b = await read<{ expectedVersion: number; action: { type: string } & Record<string, unknown> }>();
    if (b.expectedVersion !== file.version) return stale(file);
    const a = b.action;
    if (a.type === 'assign') {
      file.administrationId = (a.administrationId as string | null) ?? null;
      file.problems = file.problems.filter(
        (x) => x.code !== 'other_business' && x.code !== 'unknown_business',
      );
    } else if (a.type === 'describe') {
      file.kind = a.kind as AccountantDocKind;
      if (a.role) file.role = a.role as AccountantFileRole;
      file.readSource = 'owner';
      file.readState = 'read';
    } else if (a.type === 'set_period') {
      file.period = a.period as { from: string; to: string };
      file.problems = file.problems.filter((x) => x.code !== 'ambiguous_period');
    } else if (a.type === 'make_current') {
      const current = store.files.find((x) => x.id === file.supersededBy);
      if (current) current.supersededBy = file.id;
      file.supersededBy = null;
      file.problems = file.problems.filter((x) => x.code !== 'superseded');
      const g = file.groupId ? store.groups.get(file.groupId) : undefined;
      if (g) g.mainFileId = file.id;
    } else if (a.type === 'read_with_ai') {
      file.readSource = 'ai';
      file.readState = 'read';
      file.explanation = 'A letter from the tax office about the corporate tax of this business.';
    } else if (a.type === 'private') {
      file.administrationId = null;
      file.problems = [{ code: 'private_person', at: 'owner' }];
    } else if (a.type === 'remove') {
      store.files = store.files.filter((x) => x.id !== file.id);
    }
    file.version += 1;
    return json({ file });
  }
  if (id === f.accountantFindingAct.id) {
    const b = await read<{
      administrationId: string;
      key: string;
      action: 'apply' | 'dismiss' | 'reopen';
      expected: { ours: number | null; theirs: number | null };
    }>();
    const found = store.findings.find((x) => x.administrationId === b.administrationId && x.key === b.key);
    if (!found) return notFound();
    if (found.ours !== b.expected.ours || found.theirs !== b.expected.theirs) return stale(found);
    found.state = b.action === 'apply' ? 'done' : b.action === 'dismiss' ? 'dismissed' : 'open';
    return json({ finding: found });
  }
  if (id === f.accountantBatch.id || id === f.accountantBatchDecide.id) {
    const batch = store.batches.find((x) => x.id === params.batchId);
    if (!batch) return notFound();
    if (id === f.accountantBatch.id) return json({ batch });
    const b = await read<{
      expectedVersion: number;
      decision: 'save' | 'add' | 'drop';
      folders?: { key: string; administrationId: string | null; include: boolean }[];
      exclude?: string[];
      include?: string[];
    }>();
    if (b.expectedVersion !== batch.version || batch.status !== 'review') return stale(batch);
    for (const choice of b.folders ?? []) {
      const folder = batch.folders.find((x) => x.key === choice.key);
      if (folder)
        Object.assign(folder, { administrationId: choice.administrationId, include: choice.include });
    }
    for (const e of batch.entries) {
      if (b.exclude?.includes(e.path)) e.include = false;
      if (b.include?.includes(e.path)) e.include = true;
    }
    const going = batch.entries.filter((e) => batchChosen(e, batch.folders));
    batch.counts = { ...batch.counts, included: going.length };
    if (b.decision === 'drop') batch.status = 'dropped';
    if (b.decision === 'add') {
      batch.status = 'added';
      const fresh = going.filter((e) => !e.known);
      batch.counts = { ...batch.counts, added: fresh.length };
      for (const e of fresh) {
        const folder = batch.folders.find((x) => x.key === e.folderKey);
        const name = e.path.split('/').pop() ?? e.path;
        const documentId = addDocument(world, name, 'application/pdf', 'upload', null);
        store.files.push(
          added(`faf_fx${world.next++}`, folder?.administrationId ?? null, documentId, name, {
            path: e.path,
            size: e.size,
            kind: e.kind,
            topic: e.topic,
            period: e.period,
            readState: e.kind === 'other' ? 'unread' : 'read',
            readSource: e.kind === 'other' ? null : 'text',
          }),
        );
      }
    }
    batch.version += 1;
    return json({ batch });
  }
  return null;
}
