/**
 * Finance's fixture world (`financeFixtures.ts` answers with it): two made-up businesses, the mock's documents and
 * questions, bank lines to book, a journal, reports, imports and a mailbox, and what reads them (the status, the
 * months, the trial balance, the comparison). The dates follow today: what the mock shows in April is last month here.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  AccountRole,
  AccountType,
  ComparisonRow,
  DossierKind,
  DossierStatus,
  FinanceAccount,
  FinanceAdministration,
  FinanceArchiveEntry,
  FinanceArchiveFolder,
  FinanceArchiveTree,
  FinanceBankAccount,
  FinanceBankLine,
  FinanceBankStatement,
  FinanceDocument,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceEntry,
  FinanceImport,
  FinanceMailSource,
  FinancePeriod,
  FinanceProposal,
  FinanceQuestion,
  FinanceRouting,
  ImportSummary,
  InvoiceFields,
  InvoiceParty,
  ProposalLine,
  QuestionReason,
  VatCode,
  VatRubricRow,
} from '@whombat/core';
import {
  addDays,
  addMonths,
  monthOf,
  monthsOfFiscalYear,
  periodRange,
  vatPeriodOf,
} from '@whombat/core/finance';

/** `seeded` is the mock's world with Finance on; `new` is Finance off with nothing yet; `off` isn't answered. */
export type FinanceFixtureKind = 'off' | 'seeded' | 'new';

export const HOLD = 'fad_fxholding';
export const TRADE = 'fad_fxtrading';
export const STAMP = (date: string) => `${date}T09:00:00.000Z`;
const pad = (n: number) => String(n).padStart(2, '0');
export const dayOf = (month: string, d: number) => `${month}-${pad(d)}`;

/* The world ------------------------------------------------------------------------------------------------------- */

export interface World {
  enabled: boolean;
  admins: FinanceAdministration[];
  accounts: FinanceAccount[];
  banks: FinanceBankAccount[];
  closed: Record<string, string | null>;
  reopened: Record<string, { period: string; at: string; reason: string } | null>;
  documents: FinanceDocument[];
  texts: Map<string, string>;
  dossiers: FinanceDossier[];
  /** Questions without a dossier (a payment from another business's bank for an invoice that has none). */
  questions: FinanceQuestion[];
  proposals: FinanceProposal[];
  entries: FinanceEntry[];
  statements: FinanceBankStatement[];
  lines: FinanceBankLine[];
  imports: FinanceImport[];
  mail: FinanceMailSource[];
  /** Explained differences by business and key (`fad_…:1520`). */
  explained: Map<string, { explanation: string; at: string }>;
  next: number;
  /**
   * What a purchase invoice's draft waits on before it can be booked, as the box holds it: the day it arrived, asked
   * on its page, or the mailbox's own date still looked up (`financeFixtureVatFiling.ts` answers it).
   */
  arrivalHold?: (dossierId: string) => 'arrival' | 'arrival_lookup' | null;
}

/** What a draft waits on while its invoice's arrival is asked or looked up; null for any other draft. */
export function fixtureArrivalHold(
  world: Pick<World, 'arrivalHold'>,
  p: Pick<FinanceProposal, 'status' | 'dossierId'>,
): 'arrival' | 'arrival_lookup' | null {
  return p.status === 'draft' && p.dossierId ? (world.arrivalHold?.(p.dossierId) ?? null) : null;
}

/** A draft as the box sends it: one held for its invoice's arrival is refused by approval until then. */
export function fixtureHeldDraft<P extends FinanceProposal>(world: Pick<World, 'arrivalHold'>, p: P): P {
  return fixtureArrivalHold(world, p) ? { ...p, refuses: true } : p;
}

type AccountSeed = readonly [
  code: string,
  name: string,
  type: AccountType,
  role?: AccountRole,
  vat?: VatCode,
];

/** The accounts both businesses book to, in plain English like the mock. */
export const CHART: readonly AccountSeed[] = [
  ['0100', 'Shares in Example Trading B.V.', 'asset'],
  ['0500', 'Share capital', 'equity'],
  ['0600', 'Retained profit', 'equity', 'retained_earnings'],
  ['0900', 'Opening balance', 'equity', 'opening_balance'],
  ['1100', 'Bank', 'asset', 'bank'],
  ['1190', 'Transfers between own accounts', 'asset', 'transit'],
  ['1300', 'Customers to receive', 'asset', 'receivables'],
  ['1520', 'VAT to claim back', 'asset', 'vat_receivable'],
  ['1530', 'VAT moved to you', 'liability', 'vat_reverse_charge'],
  ['1540', 'VAT to settle', 'liability', 'vat_settlement'],
  ['1600', 'Suppliers to pay', 'liability', 'payables'],
  ['1700', 'VAT to pay', 'liability', 'vat_payable'],
  ['1800', 'Current account Example Trading', 'asset', 'current_account'],
  ['1810', 'Corporate tax (VPB)', 'liability', 'vpb_payable'],
  ['1990', 'To sort out', 'asset', 'suspense'],
  ['4120', 'Office costs', 'expense', undefined, 'nl_high'],
  ['4300', 'Energy', 'expense', undefined, 'nl_high'],
  ['4400', 'Phone and internet', 'expense', undefined, 'nl_high'],
  ['4500', 'Printing and paper', 'expense', undefined, 'nl_high'],
  ['4600', 'Car lease', 'expense', undefined, 'nl_high'],
  ['4610', 'Bank costs', 'expense', undefined, 'none'],
  ['4990', 'Rounding', 'expense', 'rounding'],
  ['8000', 'Turnover', 'revenue', undefined, 'nl_high'],
];

export function seedWorld(now: number, kind: FinanceFixtureKind): World {
  const today = new Date(now).toISOString().slice(0, 10);
  const cur = monthOf(today);
  const last = addMonths(cur, -1);
  const start = `${addMonths(cur, -6).slice(0, 4)}-01-01`;
  const world: World = {
    enabled: kind === 'seeded',
    admins: [],
    accounts: [],
    banks: [],
    closed: {},
    reopened: {},
    documents: [],
    texts: new Map(),
    dossiers: [],
    questions: [],
    proposals: [],
    entries: [],
    statements: [],
    lines: [],
    imports: [],
    mail: [],
    explained: new Map(),
    next: 1,
  };
  if (kind !== 'seeded') return world;

  const admin = (
    id: string,
    name: string,
    legalName: string,
    kvk: string,
    vat: string,
    tax: string,
  ): FinanceAdministration => ({
    id,
    name,
    legalName,
    legalForm: 'B.V.',
    formKind: 'bv',
    country: 'NL',
    registrationId: kvk,
    vatId: vat,
    vatTaxNumber: tax,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames:
      id === HOLD ? [{ name: 'Voorbeeld Beheer B.V.', until: `${Number(start.slice(0, 4)) - 1}-12-31` }] : [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: start,
    endedOn: null,
    vatPeriod: 'quarter',
    vatFiling: 'returns',
    vatSchemes: [{ startsOn: start, endsOn: null, scheme: 'standard' }],
    vatCashScheme: false,
    skippedRoles: [],
    matchByAddress: false,
    ledgerOfRecord: { kind: 'whombat' },
    chartTemplate: 'nl_small_business',
    officialFiler: 'accountant',
    officialFilerNote: null,
    version: 1,
    createdAt: STAMP(start),
    updatedAt: STAMP(start),
  });
  world.admins = [
    admin(
      HOLD,
      'Voorbeeld Holding',
      'Voorbeeld Holding B.V.',
      '12345678',
      'NL000099998B57',
      '0000.99.998.B.01',
    ),
    admin(TRADE, 'Example Trading', 'Example Trading B.V.', '87654321', 'NL000099987B12', '0000.99.987.B.01'),
  ];
  for (const a of world.admins)
    CHART.forEach(([code, name, type, role, vat], i) => {
      world.accounts.push({
        id: `fac_fx${a.id.slice(6)}${i}`,
        administrationId: a.id,
        code,
        name: a.id === TRADE && code === '1800' ? 'Current account Voorbeeld Holding' : name,
        type,
        rgsCode: null,
        defaultVatCode: vat ?? null,
        role: role ?? null,
        activeFrom: null,
        activeUntil: null,
      });
    });
  world.banks = [
    {
      id: 'fbk_fxholding',
      administrationId: HOLD,
      iban: 'NL91ABNA0417164300',
      name: 'Current account',
      currency: 'EUR',
      accountCode: '1100',
    },
    {
      id: 'fbk_fxtrading',
      administrationId: TRADE,
      iban: 'NL02RABO0123456789',
      name: 'Current account',
      currency: 'EUR',
      accountCode: '1100',
    },
  ];
  // Holding is closed up to two months back, with one month before it open again; Trading up to last month's before.
  world.closed = { [HOLD]: addMonths(cur, -3), [TRADE]: addMonths(cur, -2) };
  const reopenedMonth = addMonths(cur, -4);
  world.reopened = {
    [HOLD]:
      reopenedMonth >= monthOf(start)
        ? { period: reopenedMonth, at: STAMP(dayOf(last, 3)), reason: 'Late invoice from Acme Supplies.' }
        : null,
    [TRADE]: null,
  };

  // Documents and dossiers, the mock's list, last month.
  const d = (n: number) => dayOf(last, n);
  const docs: DossierSeed[] = [
    {
      key: 'acme',
      sup: 'Acme Supplies B.V.',
      no: `${last.slice(0, 4)}-0412`,
      date: d(9),
      gross: 139150,
      rate: '21',
      admin: HOLD,
      status: 'needs_review',
      account: '4120',
    },
    {
      key: 'cloud',
      sup: 'Acme Cloud B.V.',
      no: 'AC-55120',
      date: d(8),
      gross: 12100,
      rate: '21',
      admin: null,
      ask: 'choose_administration',
      status: 'needs_review',
    },
    {
      key: 'tel',
      sup: 'Voorbeeld Telecom B.V.',
      no: '7781-04',
      date: d(6),
      gross: 5445,
      rate: '21',
      admin: null,
      ask: 'choose_administration',
      status: 'needs_review',
    },
    {
      key: 'print',
      sup: 'Example Print B.V.',
      no: `${last.slice(0, 4)}-31`,
      date: d(5),
      gross: 36300,
      rate: '21',
      admin: null,
      ask: 'choose_administration',
      status: 'needs_review',
    },
    {
      key: 'energy',
      sup: 'Voorbeeld Energie B.V.',
      no: '88123',
      date: d(3),
      gross: 24810,
      rate: '21',
      admin: HOLD,
      ask: 'amounts_mismatch',
      status: 'needs_review',
      account: '4300',
      off: 100,
    },
    {
      key: 'dup',
      sup: 'Acme Supplies B.V.',
      no: `${last.slice(0, 4)}-0398`,
      date: d(2),
      gross: 48400,
      rate: '21',
      admin: HOLD,
      ask: 'possible_duplicate',
      status: 'needs_review',
      account: '4120',
    },
    {
      key: 'cafe',
      sup: 'Example Catering B.V.',
      no: '2026-2291',
      date: d(4),
      gross: 9000,
      rate: null,
      admin: TRADE,
      status: 'proposed',
      account: '4120',
    },
    {
      key: 'lease',
      sup: 'Example Lease B.V.',
      no: `L-${last}`,
      date: d(1),
      gross: 72600,
      rate: '21',
      admin: TRADE,
      ask: 'unreadable',
      status: 'error',
      account: '4600',
    },
    {
      key: 'sale',
      sup: 'Example Customer B.V.',
      no: `VH-${last.slice(0, 4)}-018`,
      date: dayOf(addMonths(last, -1), 28),
      gross: 302500,
      rate: '21',
      admin: HOLD,
      status: 'booked',
      kind: 'sales_invoice',
      account: '8000',
    },
    {
      key: 'credit',
      sup: 'Acme Supplies B.V.',
      no: `CN-${last.slice(0, 4)}-007`,
      date: dayOf(addMonths(last, -1), 27),
      gross: -24200,
      rate: '21',
      admin: TRADE,
      status: 'booked',
      kind: 'purchase_credit_note',
      account: '4120',
    },
    {
      key: 'tel3',
      sup: 'Voorbeeld Telecom B.V.',
      no: '7781-03',
      date: dayOf(addMonths(last, -1), 6),
      gross: 5445,
      rate: '21',
      admin: HOLD,
      status: 'booked',
      account: '4400',
    },
    {
      key: 'news',
      sup: 'Acme Supplies B.V.',
      no: null,
      date: dayOf(addMonths(last, -1), 2),
      gross: null,
      rate: null,
      admin: null,
      status: 'not_invoice',
      kind: 'other',
    },
  ];
  for (const seed of docs) addDossier(world, seed);

  // The journal: an opening balance, then the mock's entries.
  const holdOpening: [string, number][] = [
    ['0100', 1800000],
    ['1100', 600000],
    ['0500', -1800000],
    ['0600', -313910],
    ['1800', 250000],
    ['1600', -536090],
  ];
  addEntry(
    world,
    HOLD,
    start,
    'opening',
    'Opening balance',
    holdOpening.map(([c, a]) => line(c, a)),
  );
  addEntry(world, TRADE, start, 'opening', 'Opening balance', [line('1100', 250000), line('1800', -250000)]);
  const sale = world.dossiers.find((x) => x.fields.invoiceNumber?.startsWith('VH-'));
  const saleLines = [line('1300', 302500), line('8000', -250000, 'nl_high', '21'), line('1700', -52500)];
  const saleEntry = addEntry(
    world,
    HOLD,
    sale?.fields.issueDate ?? d(1),
    'sales',
    `Example Customer B.V. · ${sale?.fields.invoiceNumber}`,
    saleLines,
  );
  // The sale came from its invoice's draft, approved by the owner: the entry's trail leads back to both.
  if (sale) {
    const p = addProposal(world, HOLD, 'sales', saleEntry.entryDate, saleEntry.description, saleLines);
    p.dossierId = sale.id;
    p.madeBy = 'assistant';
    p.invoiceNumber = sale.fields.invoiceNumber;
    p.status = 'posted';
    p.version = 2;
    p.entryId = saleEntry.id;
    p.approvedAt = STAMP(saleEntry.entryDate);
    saleEntry.proposalId = p.id;
    sale.proposalId = p.id;
  }
  const printOld = addEntry(world, HOLD, d(1), 'purchase', `Example Print B.V. · ${last.slice(0, 4)}-28`, [
    line('4500', 30000, 'nl_high', '21'),
    line('1520', 6300),
    line('1600', -36300),
  ]);
  addEntry(world, HOLD, d(2), 'purchase', `Acme Supplies B.V. · ${last.slice(0, 4)}-0398`, [
    line('4120', 40000, 'nl_high', '21'),
    line('1520', 8400),
    line('1600', -48400),
  ]);
  addEntry(world, HOLD, d(5), 'bank', `Bank costs ${monthNameEn(addMonths(last, -1))}`, [
    line('4610', 1240),
    line('1100', -1240),
  ]);
  const reversal = addEntry(world, HOLD, d(8), 'purchase', `Example Print B.V. · ${last.slice(0, 4)}-28`, [
    line('1600', 36300),
    line('4500', -30000, 'nl_high', '21'),
    line('1520', -6300),
  ]);
  reversal.reversesEntryId = printOld.id;
  reversal.reversesNumber = printOld.number;
  reversal.reason = 'it was for Example Trading';
  printOld.reversedByEntryId = reversal.id;
  printOld.reversedByNumber = reversal.number;
  addEntry(world, HOLD, d(9), 'bank', `Example Customer B.V. paid ${sale?.fields.invoiceNumber}`, [
    line('1100', 302500),
    line('1300', -302500),
  ]);

  // Drafts: the Acme invoice to check, and last month's bank costs.
  const acme = world.dossiers.find((x) => x.fields.invoiceNumber?.endsWith('-0412'));
  if (acme) {
    const p = addProposal(
      world,
      HOLD,
      'purchase',
      acme.fields.issueDate ?? d(9),
      `Acme Supplies B.V. · ${acme.fields.invoiceNumber}`,
      [line('4120', 115000, 'nl_high', '21'), line('1520', 24150), line('1600', -139150)],
    );
    p.dossierId = acme.id;
    p.madeBy = 'assistant';
    p.invoiceNumber = acme.fields.invoiceNumber;
    acme.proposalId = p.id;
    acme.status = 'proposed';
  }
  // The catering bill names no VAT rate: its draft waits for the owner to choose the VAT.
  const cafe = world.dossiers.find((x) => x.fields.invoiceNumber === '2026-2291');
  if (cafe) {
    const base = line('4120', 7438, 'review', null);
    const p = addProposal(
      world,
      TRADE,
      'purchase',
      cafe.fields.issueDate ?? d(4),
      'Example Catering B.V. · 2026-2291',
      [base, { ...line('1520', 1562, 'review', null), vatBase: base.vatBase }, line('1600', -9000)],
    );
    p.dossierId = cafe.id;
    p.madeBy = 'assistant';
    p.invoiceNumber = '2026-2291';
    cafe.proposalId = p.id;
  }
  // The energy invoice's first draft, turned down by the owner with a reason; its question still waits.
  const energy = world.dossiers.find((x) => x.fields.invoiceNumber === '88123');
  if (energy) {
    const p = addProposal(
      world,
      HOLD,
      'purchase',
      energy.fields.issueDate ?? d(3),
      `Voorbeeld Energie B.V. · 88123`,
      [line('4120', 20504, 'nl_high', '21'), line('1520', 4306), line('1600', -24810)],
    );
    p.dossierId = energy.id;
    p.madeBy = 'assistant';
    p.status = 'rejected';
    p.version = 2;
    p.rejectReason = 'Energy, not office costs.';
  }

  // Bank: last month's statement per business and its lines.
  const statement = (admin: string, bank: string, opening: number, rows: BankSeed[]) => {
    const id = `fsm_fx${admin.slice(6)}`;
    const docId = addDocument(
      world,
      `statement-${admin.slice(6)}-${last}.xml`,
      'application/xml',
      'upload',
      null,
    );
    const total = rows.reduce((s, r) => s + r.amount, 0);
    world.statements.push({
      id,
      administrationId: admin,
      bankAccountId: bank,
      documentId: docId,
      statementRef: `${last}-01`,
      fromDate: dayOf(last, 1),
      toDate: dayOf(last, 10),
      openingBalance: opening,
      closingBalance: opening + total,
      currency: 'EUR',
      balanced: true,
      lineCount: rows.length,
      linesInFile: rows.length,
      gap: null,
    });
    rows.forEach((r, i) => {
      const lineId = `fbn_fx${admin.slice(6)}${i}`;
      world.lines.push({
        id: lineId,
        administrationId: admin,
        bankAccountId: bank,
        statementId: id,
        bookingDate: dayOf(last, r.day),
        valueDate: dayOf(last, r.day),
        amount: r.amount,
        currency: 'EUR',
        counterpartyName: r.who,
        counterpartyIban: r.iban ?? null,
        description: r.ref,
        endToEndId: null,
        status: 'new',
        proposalId: null,
      });
      if (r.book) {
        const p = addProposal(world, admin, 'bank', dayOf(last, r.day), `${r.who} · ${r.ref}`, r.book);
        p.bankLineId = lineId;
        p.madeBy = 'rule';
        const l = world.lines.find((x) => x.id === lineId);
        if (l) {
          l.status = 'proposed';
          l.proposalId = p.id;
        }
      }
    });
  };
  statement(HOLD, 'fbk_fxholding', 931240, [
    // Acme's payment waits under its invoice, as on a box: it is paired once the invoice is booked.
    { day: 10, who: 'Acme Supplies B.V.', ref: acme?.fields.invoiceNumber ?? '', amount: -139150 },
    { day: 7, who: 'Example Trading B.V.', ref: 'Transfer', amount: -250000, iban: 'NL02RABO0123456789' },
    { day: 4, who: 'Voorbeeld Energie B.V.', ref: '88123', amount: -24810 },
    // Example Trading's lease, paid from Holding's account: Finance asks Trading about it.
    { day: 3, who: 'Example Lease B.V.', ref: `L-${addMonths(last, -1)}`, amount: -72600 },
    {
      day: 1,
      who: 'Bank costs',
      ref: monthNameEn(addMonths(last, -1)),
      amount: -1240,
      book: [line('4610', 1240), line('1100', -1240)],
    },
  ]);
  statement(TRADE, 'fbk_fxtrading', 250000, [
    { day: 2, who: 'Example Lease B.V.', ref: `L-${last}`, amount: -72600 },
  ]);
  // Trading's statement opens €45.00 below where the one before it closed: one in between is missing.
  const tradeStatement = world.statements.find((s) => s.administrationId === TRADE);
  if (tradeStatement) tradeStatement.gap = { amount: -4500, after: dayOf(addMonths(last, -1), 28) };
  const paidLine = world.lines.find(
    (l) => l.administrationId === HOLD && l.counterpartyName === 'Example Lease B.V.',
  );
  if (paidLine)
    world.questions.push({
      id: 'fqs_fxpaid',
      dossierId: null,
      administrationId: TRADE,
      bankLineId: paidLine.id,
      reason: 'paid_by_other',
      status: 'open',
      dossierVersion: null,
      createdAt: STAMP(paidLine.bookingDate),
      answeredAt: null,
    });

  // The bank costs the accountant booked a month later, explained once.
  world.explained.set(`${HOLD}:4610`, {
    explanation: `${monthOnly(addMonths(last, -1))} costs booked by the accountant in ${monthOnly(last)}.`,
    at: STAMP(dayOf(last, 11)),
  });

  // Imports done before, and the payroll run one of them brought.
  const imp = (
    kind: FinanceImport['kind'],
    admin: string,
    name: string,
    at: string,
    target: 'books' | 'reference',
    done: Partial<ImportSummary>,
  ) => {
    const documentId = addDocument(world, name, 'text/csv', 'import', null);
    const id = `fim_fx${world.next++}`;
    world.imports.push({
      id,
      administrationId: admin,
      kind,
      target,
      status: 'done',
      documentId,
      preview: null,
      progress: { done: 1, total: 1 },
      error: null,
      summary: importSummary(done),
      createdAt: STAMP(at),
      finishedAt: STAMP(at),
    });
    return id;
  };
  const opening = world.entries.find((e) => e.administrationId === HOLD && e.kind === 'opening');
  const audit = imp('xaf', HOLD, `audit-${Number(start.slice(0, 4)) - 1}.xaf`, start, 'books', {
    entries: 1,
    entryIds: opening ? [opening.id] : [],
    openItems: 5,
  });
  if (opening) opening.importId = audit;
  imp('camt053', HOLD, `statement-${addMonths(last, -1)}.xml`, dayOf(last, 2), 'books', {
    statements: 1,
    bankLines: 47,
  });
  imp(
    'reference_vat_csv',
    HOLD,
    `vat-${vatPeriodOf(dayOf(last, 1), 'quarter').toLowerCase()}.csv`,
    dayOf(last, 10),
    'reference',
    { referenceRows: 18 },
  );

  world.mail = [
    {
      id: 'fml_fxinvoices',
      connectionId: 'con_mara',
      provider: 'google',
      folderId: 'Label_invoices',
      folderName: 'Invoices',
      administrationIds: [HOLD, TRADE],
      activeFrom: start,
      enabled: true,
      lastAttemptAt: new Date(now - 10 * 60_000).toISOString(),
      lastSuccessAt: new Date(now - 10 * 60_000).toISOString(),
      problem: null,
      counts: { stored: 14, waiting: 0 },
    },
  ];
  return world;
}

/** What a finished import did; counts it doesn't name are none. */
export function importSummary(done: Partial<ImportSummary>): ImportSummary {
  return {
    entries: 0,
    entryIds: [],
    corrects: [],
    accountsAdded: 0,
    openItems: 0,
    statements: 0,
    statementsSkipped: 0,
    bankLines: 0,
    bankLinesSkipped: 0,
    payrollRuns: 0,
    payrollRunsSkipped: 0,
    proposals: 0,
    referenceRows: 0,
    ...done,
  };
}

export interface DossierSeed {
  key: string;
  sup: string | null;
  no: string | null;
  date: string;
  gross: number | null;
  rate: string | null;
  admin: string | null;
  ask?: QuestionReason;
  status: DossierStatus;
  kind?: DossierKind;
  account?: string;
  /** What the lines are off from the total by (an invoice that doesn't add up). */
  off?: number;
  /** Who it is billed to, over what the seed's business gives. */
  buyer?: Partial<InvoiceParty>;
  /** How Finance placed it, over the seed's own placing. */
  routing?: FinanceRouting;
  problem?: FinanceDossier['problem'];
}

/**
 * Extra waiting documents for shared-source AI reading tests and visual checks (`whombat:fixture-finance-ai-shared`):
 * two unrouted shared-mail documents (an unreadable scan and one without a supplier), one routed unreadable scan for
 * Holding, and one routed Trading document missing its invoice number.
 */
export function seedAiSharedExtras(world: World, now: number) {
  const today = new Date(now).toISOString().slice(0, 10);
  const last = addMonths(monthOf(today), -1);
  const d = (n: number) => dayOf(last, n);
  const extras: DossierSeed[] = [
    {
      key: 'scan_shared',
      sup: null,
      no: null,
      date: d(7),
      gross: null,
      rate: null,
      admin: null,
      ask: 'unreadable',
      status: 'needs_review',
      problem: 'no_text',
    },
    {
      key: 'nosup_shared',
      sup: null,
      no: `${last.slice(0, 4)}-8801`,
      date: d(6),
      gross: 18150,
      rate: '21',
      admin: null,
      ask: 'check_fields',
      status: 'needs_review',
    },
    {
      key: 'scan_hold',
      sup: 'Voorbeeld Bouw B.V.',
      no: null,
      date: d(5),
      gross: null,
      rate: null,
      admin: HOLD,
      ask: 'unreadable',
      status: 'needs_review',
      problem: 'no_text',
    },
    {
      key: 'missing_trade',
      sup: 'Voorbeeld Logistiek B.V.',
      no: null,
      date: d(4),
      gross: 42350,
      rate: '21',
      admin: TRADE,
      ask: 'check_fields',
      status: 'needs_review',
    },
  ];
  for (const seed of extras) addDossier(world, seed);
}

interface BankSeed {
  day: number;
  who: string;
  ref: string;
  amount: number;
  iban?: string;
  book?: ProposalLine[];
}

function monthOnly(month: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

function monthNameEn(month: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

/** A booking line from a signed amount: positive is debit. */
export function line(
  accountCode: string,
  amount: number,
  vatCode: VatCode | null = null,
  vatRate: string | null = null,
): ProposalLine {
  return {
    accountCode,
    debit: amount > 0 ? amount : 0,
    credit: amount < 0 ? -amount : 0,
    description: '',
    vatCode,
    vatRate,
    vatBase: vatCode ? Math.abs(amount) : null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  };
}

export function addDocument(
  world: World,
  name: string,
  mediaType: string,
  source: FinanceDocument['source'],
  text: string | null,
) {
  const id = `fdc_fx${world.next++}`;
  const receivedAt = new Date().toISOString();
  world.documents.push({
    id,
    sha256: id
      .replace(/[^0-9a-f]/g, '')
      .padEnd(64, '0')
      .slice(0, 64),
    size: 48_213,
    mediaType,
    name,
    source,
    receivedAt,
    pageCount: mediaType === 'application/pdf' ? 1 : null,
    // A mail Finance read as it came in: the mailbox's date is the day it was stored.
    ...(source === 'mail' ? { mailedAt: receivedAt } : {}),
  });
  if (text) world.texts.set(id, text);
  return id;
}

const PARTY = { vatId: null, registrationId: null, address: null, iban: null, email: null };

export function addDossier(world: World, seed: DossierSeed) {
  const buyerAdmin = world.admins.find((a) => a.id === seed.admin);
  const buyerName =
    seed.buyer && 'name' in seed.buyer
      ? (seed.buyer.name ?? null)
      : seed.admin === null && seed.ask === 'choose_administration'
        ? 'Voorbeeld B.V.'
        : (buyerAdmin?.legalName ?? null);
  const noText = seed.problem === 'no_text';
  const emptyRead = seed.status === 'error' || noText;
  const gross = seed.gross;
  const net = gross === null ? null : Math.round(gross / 1.21);
  const vat = gross === null || net === null ? null : gross - net;
  const text = noText
    ? [
        'Scanned invoice',
        seed.sup ?? 'Supplier details on scan',
        `Date ${seed.date}`,
        '(image-only scan — no embedded text)',
      ].join('\n')
    : [
        seed.sup ?? '',
        'Voorbeeldstraat 1, 1234 AB Utrecht',
        `Invoice ${seed.no ?? ''}`,
        `Date ${seed.date}`,
        `To ${buyerName ?? ''}`,
        ...(seed.buyer?.address
          ? [
              [seed.buyer.address.street, seed.buyer.address.postcode, seed.buyer.address.city]
                .filter(Boolean)
                .join(', '),
            ]
          : []),
        `Net EUR ${((net ?? 0) / 100).toFixed(2)}`,
        `VAT 21% EUR ${((vat ?? 0) / 100).toFixed(2)}`,
        `Total EUR ${((gross ?? 0) / 100).toFixed(2)}`,
      ].join('\n');
  const docId = addDocument(world, `${seed.key}-${seed.no ?? 'letter'}.pdf`, 'application/pdf', 'mail', text);
  const id = `fds_fx${seed.key}`;
  const fields: InvoiceFields = {
    documentType:
      seed.kind === 'other' ? 'unknown' : seed.kind?.includes('credit') ? 'credit_note' : 'invoice',
    invoiceNumber: seed.no,
    issueDate: emptyRead ? null : seed.date,
    dueDate: emptyRead ? null : addDays(seed.date, 30),
    currency: 'EUR',
    supplier: { ...PARTY, name: seed.sup, iban: emptyRead || !seed.sup ? null : 'NL02RABO0123456789' },
    buyer: { ...PARTY, vatId: buyerAdmin?.vatId ?? null, ...seed.buyer, name: buyerName },
    totalNet: net,
    totalVat: vat,
    totalGross: gross,
    amountDue: gross,
    vat:
      net === null || vat === null
        ? []
        : [{ vatCode: 'nl_high', rate: seed.rate, base: net + (seed.off ?? 0), vat }],
    lines:
      net === null
        ? []
        : [{ description: 'As agreed', quantity: '1', net: net + (seed.off ?? 0), rate: seed.rate }],
    paymentReference: null,
    creditedInvoiceNumber: null,
  };
  const ev = (val: string | null) => ({
    source: 'pdf_text' as const,
    documentId: docId,
    page: 1,
    path: null,
    text: val,
  });
  const evidence: FinanceDossier['evidence'] = emptyRead
    ? {}
    : {
        ...(seed.sup ? { 'supplier.name': ev(seed.sup) } : {}),
        ...(buyerName ? { 'buyer.name': ev(buyerName) } : {}),
        ...(seed.no ? { invoiceNumber: ev(seed.no) } : {}),
        issueDate: ev(seed.date),
        totalNet: ev(net === null ? null : (net / 100).toFixed(2)),
        totalVat: ev(vat === null ? null : (vat / 100).toFixed(2)),
        totalGross: ev(gross === null ? null : (gross / 100).toFixed(2)),
      };
  const at = STAMP(seed.date);
  const question: FinanceQuestion | null = seed.ask
    ? {
        id: `fqs_fx${seed.key}`,
        dossierId: id,
        administrationId: seed.admin,
        reason: seed.ask,
        status: 'open',
        dossierVersion: 1,
        createdAt: at,
        answeredAt: null,
      }
    : null;
  const requiredOk = !emptyRead && !!seed.sup && !!seed.no && gross !== null;
  world.dossiers.push({
    id,
    administrationId: seed.admin,
    kind: seed.kind ?? 'purchase_invoice',
    status: seed.status,
    version: 1,
    fields,
    evidence,
    checks: [
      { id: 'required', ok: requiredOk, fields: ['invoiceNumber', 'issueDate'] },
      { id: 'sums', ok: !seed.off, fields: ['totalNet', 'totalVat', 'totalGross'] },
      { id: 'vat_per_rate', ok: true, fields: ['vat'] },
      { id: 'dates', ok: !emptyRead, fields: ['issueDate', 'dueDate'] },
    ],
    counterpartyId: null,
    routing: seed.routing
      ? seed.routing
      : seed.admin === null && seed.ask === 'choose_administration'
        ? { decision: 'ask', rule: null, evidence: [], candidates: [HOLD, TRADE], reason: 'no_evidence' }
        : seed.admin
          ? {
              decision: 'assigned',
              rule: 'buyer_vat_id',
              evidence: [{ field: 'buyer.vatId', value: buyerAdmin?.vatId ?? '' }],
              candidates: [seed.admin],
              reason: null,
            }
          : null,
    relatedDossierId: null,
    duplicateOf: null,
    documents: [
      { document: world.documents[world.documents.length - 1] as FinanceDocument, role: 'original' },
    ],
    questions: question ? [question] : [],
    proposalId: null,
    problem: seed.problem ?? (seed.status === 'error' ? 'pdf_broken' : null),
    createdAt: at,
    updatedAt: at,
  });
}

export function addEntry(
  world: World,
  admin: string,
  date: string,
  kind: FinanceEntry['kind'],
  description: string,
  lines: ProposalLine[],
) {
  const number = world.entries.filter((e) => e.administrationId === admin).length + 1;
  const id = `fen_fx${world.next++}`;
  const entry: FinanceEntry = {
    id,
    administrationId: admin,
    number,
    entryDate: date,
    kind,
    description,
    reversesEntryId: null,
    reversedByEntryId: null,
    reason: null,
    proposalId: null,
    importId: null,
    createdAt: STAMP(date),
    lines: lines.map((l, i) => {
      const account = world.accounts.find((a) => a.administrationId === admin && a.code === l.accountCode);
      return {
        ...l,
        id: `fln_fx${world.next++}`,
        lineNo: i + 1,
        accountId: account?.id ?? 'fac_fxunknown',
        accountName: account?.name ?? l.accountCode,
      };
    }),
  };
  world.entries.push(entry);
  return entry;
}

export function addProposal(
  world: World,
  admin: string,
  kind: FinanceProposal['kind'],
  date: string,
  description: string,
  lines: ProposalLine[],
) {
  const p: FinanceProposal = {
    id: `fpp_fx${world.next++}`,
    administrationId: admin,
    dossierId: null,
    bankLineId: null,
    kind,
    status: 'draft',
    version: 1,
    entryDate: date,
    description,
    counterpartyId: null,
    invoiceNumber: null,
    lines,
    madeBy: 'person',
    problems: problemsOf(lines),
    approvedAt: null,
    entryId: null,
    createdAt: STAMP(date),
    updatedAt: STAMP(date),
  };
  world.proposals.push(p);
  return p;
}

export function problemsOf(lines: readonly ProposalLine[]): FinanceProposal['problems'] {
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  const out: FinanceProposal['problems'] = [];
  if (lines.length < 2) out.push('too_few_lines');
  if (debit !== credit) out.push('unbalanced');
  // As the box does: Whombat's guess on the suspense account waits for the owner to choose an account.
  if (lines.some((l) => l.placeholder && l.accountCode === '1990')) out.push('choose_account');
  if (lines.some((l) => l.vatCode === 'review')) out.push('vat_review');
  return out;
}

/* Reading the world ----------------------------------------------------------------------------------------------- */

export function periodsOf(world: World, admin: FinanceAdministration, year: number): FinancePeriod[] {
  const closed = world.closed[admin.id] ?? null;
  const reopened = world.reopened[admin.id] ?? null;
  // A fiscal year's twelve months, as the box lists them: from the business's start month.
  return monthsOfFiscalYear(year, admin.fiscalYearStartMonth).map((period) => {
    const range = periodRange(period);
    const isReopened = reopened?.period === period;
    const isClosed = !isReopened && closed !== null && period <= closed && period >= monthOf(admin.startDate);
    return {
      administrationId: admin.id,
      period,
      startsOn: range.from,
      endsOn: range.to,
      status: isReopened ? 'reopened' : isClosed ? 'closed' : 'open',
      closedAt: isClosed ? STAMP(addDays(range.to, 5)) : null,
      reopenedAt: isReopened ? reopened.at : null,
      reason: isReopened ? reopened.reason : null,
    };
  });
}

export function summary(d: FinanceDossier): FinanceDossierSummary {
  return {
    id: d.id,
    administrationId: d.administrationId,
    kind: d.kind,
    status: d.status,
    counterpartyName: d.fields.supplier.name,
    invoiceNumber: d.fields.invoiceNumber,
    issueDate: d.fields.issueDate,
    totalGross: d.fields.totalGross,
    currency: d.fields.currency,
    openQuestions: d.questions.filter((q) => q.status === 'open').length,
    openReason: d.questions.find((q) => q.status === 'open')?.reason ?? null,
    ...(d.setAside
      ? { setAside: true, ...(d.private ? { private: true } : {}), sender: null, fileName: null }
      : {}),
    ...(d.beforeStart ? { beforeStart: true } : {}),
    createdAt: d.createdAt,
  };
}

export function openQuestions(world: World): FinanceQuestion[] {
  return [...world.dossiers.flatMap((d) => d.questions), ...world.questions].filter(
    (q) => q.status === 'open',
  );
}

export function statusOf(world: World) {
  const questions = openQuestions(world);
  return {
    enabled: world.enabled,
    diskEncrypted: false,
    administrations: world.admins.map((a) => ({
      id: a.id,
      name: a.name,
      legalName: a.legalName,
      baseCurrency: a.baseCurrency,
      officialFiler: a.officialFiler,
      endedOn: a.endedOn ?? null,
      closedThrough: world.closed[a.id] ?? null,
      counts: {
        openQuestions: questions.filter((q) => q.administrationId === a.id).length,
        // Counted as the server counts them.
        dossiersToReview: world.dossiers.filter(
          (d) => d.administrationId === a.id && (d.status === 'new' || d.status === 'needs_review'),
        ).length,
        bankLinesToBook: world.lines.filter(
          (l) =>
            l.administrationId === a.id && l.status === 'new' && (!a.endedOn || l.bookingDate <= a.endedOn),
        ).length,
        draftProposals: world.proposals.filter((p) => p.administrationId === a.id && p.status === 'draft')
          .length,
        openDifferences: comparisonRows(world, a.id).filter((r) => r.status === 'open').length,
      },
    })),
    staging: {
      dossiers: world.dossiers.filter((d) => d.administrationId === null && d.status !== 'not_invoice')
        .length,
      openQuestions: questions.filter((q) => q.administrationId === null).length,
    },
  };
}

/** Each account's movements between two days (inclusive) and before them. */
export function trialBalance(world: World, admin: string, from: string, to: string) {
  const rows = world.accounts
    .filter((a) => a.administrationId === admin)
    .map((a) => {
      let opening = 0;
      let debit = 0;
      let credit = 0;
      for (const e of world.entries) {
        if (e.administrationId !== admin || e.entryDate > to) continue;
        for (const l of e.lines) {
          if (l.accountCode !== a.code) continue;
          if (e.entryDate < from) opening += l.debit - l.credit;
          else {
            debit += l.debit;
            credit += l.credit;
          }
        }
      }
      return {
        accountId: a.id,
        code: a.code,
        name: a.name,
        type: a.type,
        rgsCode: a.rgsCode,
        opening,
        debit,
        credit,
        closing: opening + debit - credit,
      };
    })
    .filter((r) => r.opening !== 0 || r.debit !== 0 || r.credit !== 0);
  return {
    administrationId: admin,
    from,
    to,
    rows,
    totals: {
      debit: rows.reduce((s, r) => s + Math.max(r.closing, 0), 0),
      credit: rows.reduce((s, r) => s + Math.max(-r.closing, 0), 0),
    },
  };
}

export const RUBRIC_ROWS: readonly [VatRubricRow['rubric'], number | null, number | null][] = [
  ['1a', 1260000, 264600],
  ['1b', 0, 0],
  ['1c', 0, 0],
  ['1d', 0, 0],
  ['1e', 0, 0],
  ['2a', 0, 0],
  ['3a', 0, null],
  ['3b', 0, null],
  ['3c', 0, 0],
  ['4a', 0, 0],
  ['4b', 18000, 3800],
  ['5a', null, 268400],
  ['5b', null, 132300],
  ['5c', null, 136100],
  ['5d', null, 0],
  ['5e', null, 0],
  ['5f', null, 0],
  ['5g', null, 136100],
];

/** The accountant's figures beside Whombat's, the mock's; a difference explained once stays explained. */
export function comparisonRows(world: World, admin: string): ComparisonRow[] {
  const row = (
    scope: ComparisonRow['scope'],
    key: string,
    name: string,
    ours: number,
    theirs: number,
  ): ComparisonRow => {
    const differenceId = ours === theirs ? null : `fdf_fx${admin.slice(6)}_${key}`;
    const explained = world.explained.get(`${admin}:${key}`);
    return {
      scope,
      key,
      name,
      ours,
      theirs,
      difference: ours - theirs,
      differenceId,
      status: ours === theirs ? 'same' : explained ? 'explained' : 'open',
      explanation: ours === theirs ? null : (explained?.explanation ?? null),
      explainedAt: ours === theirs ? null : (explained?.at ?? null),
    };
  };
  if (admin !== HOLD) return [];
  return [
    row('vat_rubric', '1a', 'Sales at 21 %', 264600, 264600),
    row('vat_rubric', '4b', 'From EU countries', 3800, 3800),
    row('vat_rubric', '5b', 'VAT you can claim back', 132300, 136800),
    row('account', '1100', 'Bank', 931240, 931240),
    row('account', '1520', 'VAT to claim back', 128460, 132960),
    row('account', '1600', 'Suppliers to pay', 215410, 215410),
    row('account', '4610', 'Bank costs', 3720, 2480),
  ];
}

/* A document's picture: a one-page PDF drawn from what it says ---------------------------------------------------- */

/** A small PDF whose text is the document's words, so the dossier shows a page and marks its evidence on it. */
export function fixturePdf(text: string): Uint8Array<ArrayBuffer> {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, '?');
  const rows = text.split('\n');
  const stream = rows
    .map(
      (r, i) =>
        `BT /F${i === 0 ? 2 : 1} ${i === 0 ? 18 : 11} Tf 56 ${770 - i * (i === 0 ? 0 : 22) - (i ? 24 : 0)} Td (${esc(r)}) Tj ET`,
    )
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/* Files → Finance ------------------------------------------------------------------------------------------------- */

const SHELF_ORDER: readonly FinanceArchiveFolder[] = ['purchases', 'sales', 'receipts', 'other', 'imports'];

interface Shelved {
  entry: FinanceArchiveEntry;
  admin: string | null;
  folder: FinanceArchiveFolder;
  addedAt: string;
}

/**
 * Every document placed as the box places it for Files: a dossier's documents by its business, kind and invoice day (a
 * duplicate's and what was put aside left out), an import's file in Imported files by the day it ran. Once per business, folder and document.
 */
function shelved(world: World): Shelved[] {
  const placed = new Map<string, Shelved>();
  const put = (s: Shelved) => {
    const key = `${s.admin}:${s.folder}:${s.entry.document.id}`;
    if (!placed.has(key)) placed.set(key, s);
  };
  for (const d of world.dossiers) {
    // A duplicate's copy, and mail Finance put aside, stay out of Files.
    if (d.status === 'duplicate' || (d.status === 'not_invoice' && d.setAside)) continue;
    const folder: FinanceArchiveFolder =
      (d.status === 'not_invoice' && !d.beforeStart) || d.kind === 'other'
        ? 'other'
        : d.kind.startsWith('purchase')
          ? 'purchases'
          : d.kind.startsWith('sales')
            ? 'sales'
            : 'receipts';
    const issue =
      d.fields.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(d.fields.issueDate) ? d.fields.issueDate : null;
    for (const { document } of d.documents)
      put({
        admin: d.administrationId,
        folder,
        addedAt: d.createdAt,
        entry: {
          document,
          day: issue ?? d.createdAt.slice(0, 10),
          dossierId: d.id,
          importId: null,
          counterpartyName:
            (d.kind.startsWith('sales') ? d.fields.buyer.name : d.fields.supplier.name) ?? null,
          invoiceNumber: d.fields.invoiceNumber,
          ...(d.beforeStart ? { beforeStart: true } : {}),
        },
      });
  }
  for (const i of world.imports) {
    const document = world.documents.find((x) => x.id === i.documentId);
    if (!document) continue;
    put({
      admin: i.administrationId,
      folder: 'imports',
      addedAt: i.createdAt,
      entry: {
        document,
        day: i.createdAt.slice(0, 10),
        dossierId: null,
        importId: i.id,
        counterpartyName: null,
        invoiceNumber: null,
      },
    });
  }
  return [...placed.values()];
}

const counted = (list: readonly Shelved[]) => ({
  count: list.length,
  bytes: list.reduce((n, s) => n + s.entry.document.size, 0),
  lastAddedAt: list.reduce((at, s) => (s.addedAt > at ? s.addedAt : at), ''),
});

/**
 * `finance.archiveTree`: every business, one without documents too (so a first one can be added there), and staging
 * when it holds any, last; each by year newest first and its folders.
 */
export function archiveTreeOf(world: World): FinanceArchiveTree {
  const all = shelved(world);
  const admins: (string | null)[] = [
    ...world.admins.map((a) => a.id),
    ...(all.some((s) => s.admin === null) ? [null] : []),
  ];
  const businesses = admins.map((admin) => {
    const mine = all.filter((s) => s.admin === admin);
    const years = [...new Set(mine.map((s) => Number(s.entry.day.slice(0, 4))))]
      .sort((a, b) => b - a)
      .map((year) => {
        const inYear = mine.filter((s) => Number(s.entry.day.slice(0, 4)) === year);
        const folders = SHELF_ORDER.flatMap((folder) => {
          const here = inYear.filter((s) => s.folder === folder);
          return here.length ? [{ folder, ...counted(here) }] : [];
        });
        return { year, ...counted(inYear), folders };
      });
    const totals = counted(mine);
    return {
      administrationId: admin,
      name: admin ? (world.admins.find((a) => a.id === admin)?.name ?? null) : null,
      ...totals,
      lastAddedAt: totals.lastAddedAt || null,
      years,
    };
  });
  businesses.sort((a, b) => {
    if (!a.administrationId) return 1;
    if (!b.administrationId) return -1;
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
  return { businesses };
}

/** `finance.archiveList`: one folder of a business's year (or staging's), newest day first, a page at a time. */
export function archiveListOf(
  world: World,
  query: { admin: string | null; year: number; folder: FinanceArchiveFolder; cursor: number; limit: number },
): { documents: FinanceArchiveEntry[]; nextCursor: string | null } {
  const rows = shelved(world)
    .filter(
      (s) => s.admin === query.admin && s.folder === query.folder && s.entry.day.startsWith(`${query.year}-`),
    )
    .sort(
      (a, b) =>
        b.entry.day.localeCompare(a.entry.day) || b.entry.document.id.localeCompare(a.entry.document.id),
    )
    .map((s) => s.entry);
  const documents = rows.slice(query.cursor, query.cursor + query.limit);
  const end = query.cursor + documents.length;
  return { documents, nextCursor: end < rows.length ? `p${end}` : null };
}
