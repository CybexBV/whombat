/**
 * Finance in the phone's demo world (Whombat docs/decisions/finance.md, “Finance on the phone”): Mara's two made-up
 * businesses, their money at a glance and a To do with one of each question the phone answers in place, plus one it
 * sends to the web; a party's payments as a group with its last answer and one without, a payment whose last answer
 * goes first, and what the owner's rules booked lately. Its counts are the box's: rows only, the cards counted by the app (`todoCountsShown`). Answers take the item off To do, as the box does; the offers to answer the rest the same way come
 * back as the box sends them. Off unless asked for (`EXPO_PUBLIC_WHOMBAT_FINANCE=1`, or the `finance` option), so the
 * rest of the demo world's screens stay as drawn.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  BankAnswerChoice,
  FinanceAdministration,
  FinanceBankAnswers,
  FinanceBankLine,
  FinanceBusinessFigures,
  FinanceBusinessGroup,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceEntry,
  FinanceInvoiceGroup,
  FinanceItemAsk,
  FinancePaymentGroup,
  FinanceProposal,
  FinanceReceiptGroup,
  FinanceSupplierCard,
  FinanceTodoItem,
} from '@whombat/core';
import { periodRange, todoCounts } from '@whombat/core/finance';
import { burrow, mara } from '@whombat/fixtures';

export const DEMO_HOLDING = 'fad_demoholding';
/** The “Which business?” group of the documents addressed to Mara herself, which the demo Chat asks about too. */
export const DEMO_ADDRESSEE_GROUP = {
  key: 'addressee:mara okafor',
  dossierIds: ['fds_demoenergy1', 'fds_demoenergy2', 'fds_demonet'],
} as const;
export const DEMO_TRADING = 'fad_demotrading';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function shift(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDay(d);
}

/** The last day of the month after the quarter that holds `day`: when its VAT return is due. */
function vatDue(day: string): string {
  const year = Number(day.slice(0, 4));
  const quarter = Math.floor((Number(day.slice(5, 7)) - 1) / 3);
  const month = quarter * 3 + 4; // the month after the quarter, 1-based (13 is next January)
  const end = new Date(Date.UTC(month > 12 ? year + 1 : year, (month > 12 ? month - 12 : month) % 12, 0));
  return isoDay(end);
}

function quarterOf(day: string, back = 0): string {
  let year = Number(day.slice(0, 4));
  let q = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 - back;
  while (q < 1) {
    q += 4;
    year -= 1;
  }
  return `${year}-Q${q}`;
}

export interface FinancePhoneFixtures {
  handle(
    id: string | undefined,
    params: Record<string, string>,
    init: RequestInit | undefined,
    url: URL,
  ): Response | null;
}

/** Whether the demo world shows Finance: asked for in the build, or by a test. */
export function financeFromEnv(): boolean {
  return process.env.EXPO_PUBLIC_WHOMBAT_FINANCE === '1';
}

export function createFinancePhoneFixtures(options: { now: () => Date }): FinancePhoneFixtures {
  const today = isoDay(options.now());
  const at = `${today}T08:00:00.000Z`;
  const yearStart = `${today.slice(0, 4)}-01-01`;
  let next = 1;
  const nextId = (prefix: string) => `${prefix}_demo${next++}`;

  const admin = (id: string, name: string, legalName: string, kvk: string): FinanceAdministration => ({
    id,
    name,
    legalName,
    legalForm: 'B.V.',
    formKind: 'bv',
    country: 'NL',
    registrationId: kvk,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: `${Number(today.slice(0, 4)) - 1}-01-01`,
    endedOn: null,
    vatPeriod: 'quarter',
    vatFiling: 'returns',
    ledgerOfRecord: { kind: 'whombat' },
    officialFiler: 'accountant',
    officialFilerNote: null,
    chartTemplate: 'nl_small_business',
    version: 1,
    createdAt: at,
    updatedAt: at,
  });
  const admins = [
    admin(DEMO_HOLDING, 'Voorbeeld Holding', 'Voorbeeld Holding B.V.', '12345678'),
    admin(DEMO_TRADING, 'Example Trading', 'Example Trading B.V.', '87654321'),
  ];

  const figures: FinanceBusinessFigures[] = [
    {
      administrationId: DEMO_HOLDING,
      currency: 'EUR',
      bank: { amount: 818540, at: shift(today, -1), accounts: 1, unexplained: null, withoutStatements: 0 },
      result: { from: yearStart, to: today, amount: 927000, lastYear: 613000 },
      vat: { period: quarterOf(today), amount: 23100, due: vatDue(today), toReview: 0 },
      receivable: { amount: 181500, invoices: 1, counterparties: 1 },
      payable: { amount: 80100, invoices: 3, counterparties: 3 },
      // A profit and no tax bill entered yet: part of what to keep aside is a rough corporate-tax estimate.
      setAside: {
        amount: 199200,
        vat: 23100,
        vatRefund: 0,
        assessments: [],
        estimate: {
          kind: 'vpb',
          from: yearStart,
          to: `${today.slice(0, 4)}-12-31`,
          profit: 927000,
          amount: 176100,
          paid: 0,
        },
      },
    },
    {
      administrationId: DEMO_TRADING,
      currency: 'EUR',
      bank: { amount: 693525, at: shift(today, -2), accounts: 1, unexplained: 4500, withoutStatements: 0 },
      result: { from: yearStart, to: today, amount: -86000, lastYear: null },
      vat: { period: quarterOf(today), amount: -12600, due: vatDue(today), toReview: 1 },
      receivable: { amount: 242000, invoices: 1, counterparties: 1 },
      payable: { amount: 60000, invoices: 1, counterparties: 1 },
      setAside: null,
    },
  ];

  const dossier = (
    id: string,
    administrationId: string | null,
    counterpartyName: string,
    invoiceNumber: string | null,
    issueDate: string,
    totalGross: number,
    kind: FinanceDossierSummary['kind'] = 'purchase_invoice',
    status: FinanceDossierSummary['status'] = 'needs_review',
  ): FinanceDossierSummary => ({
    id,
    administrationId,
    kind,
    status,
    counterpartyName,
    invoiceNumber,
    issueDate,
    totalGross,
    currency: 'EUR',
    openQuestions: status === 'needs_review' ? 1 : 0,
    createdAt: `${issueDate}T09:00:00.000Z`,
  });

  const line = (
    id: string,
    administrationId: string,
    bookingDate: string,
    amount: number,
    counterpartyName: string | null,
    description: string,
  ): FinanceBankLine => ({
    id,
    administrationId,
    bankAccountId: administrationId === DEMO_HOLDING ? 'fbk_demoholding' : 'fbk_demotrading',
    statementId: 'fsm_demo',
    bookingDate,
    valueDate: bookingDate,
    amount,
    currency: 'EUR',
    counterpartyName,
    counterpartyIban: null,
    description,
    endToEndId: null,
    status: 'new',
    proposalId: null,
    notes: [],
    canAnswer: true,
  });

  const proposal = (
    id: string,
    administrationId: string,
    entryDate: string,
    description: string,
    amount: number,
    code: string,
    kind: FinanceProposal['kind'],
    links: { dossierId?: string; bankLineId?: string } = {},
  ): FinanceProposal => ({
    id,
    administrationId,
    dossierId: links.dossierId ?? null,
    bankLineId: links.bankLineId ?? null,
    kind,
    status: 'draft',
    version: 1,
    entryDate,
    description,
    counterpartyId: null,
    invoiceNumber: null,
    lines: [
      {
        accountCode: code,
        debit: amount,
        credit: 0,
        description,
        vatCode: null,
        vatRate: null,
        vatBase: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
        counterpartyId: null,
        itemRef: null,
        documentId: null,
        bankLineId: null,
      },
      {
        accountCode: kind === 'bank' ? '1100' : '1600',
        debit: 0,
        credit: amount,
        description,
        vatCode: null,
        vatRate: null,
        vatBase: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
        counterpartyId: null,
        itemRef: null,
        documentId: null,
        bankLineId: null,
      },
    ],
    madeBy: 'rule',
    problems: [],
    approvedAt: null,
    entryId: null,
    createdAt: at,
    updatedAt: at,
  });

  const item = (
    fields: Partial<FinanceTodoItem> & Pick<FinanceTodoItem, 'key' | 'group' | 'kind'>,
  ): FinanceTodoItem => ({
    administrationId: null,
    date: null,
    question: null,
    dossier: null,
    bankLine: null,
    proposal: null,
    difference: null,
    checksOk: null,
    suggestedAdministrationId: null,
    duplicateOf: null,
    related: null,
    ...fields,
  });

  const question = (id: string, dossierId: string, reason: 'choose_administration' | 'unreadable') => ({
    id,
    dossierId,
    administrationId: null,
    reason,
    status: 'open' as const,
    dossierVersion: 1,
    createdAt: at,
    answeredAt: null,
  });

  const hostingLine = line(
    'fbn_demohosting',
    DEMO_TRADING,
    shift(today, -6),
    -2420,
    'Example Hosting B.V.',
    'Hosting',
  );
  const acme = dossier(
    'fds_demoacme',
    DEMO_HOLDING,
    'Acme Supplies B.V.',
    '2027-0412',
    shift(today, -9),
    139150,
  );
  const telecom = dossier(
    'fds_demotelecom',
    null,
    'Voorbeeld Telecom B.V.',
    '7781-04',
    shift(today, -12),
    5445,
  );
  const parking = dossier(
    'fds_demoparking',
    DEMO_HOLDING,
    'Example Parking B.V.',
    'P-4471',
    shift(today, -4),
    1850,
    'receipt',
    'proposed',
  );
  const lease = dossier(
    'fds_demolease',
    null,
    'Example Lease B.V.',
    'L-2027-04',
    shift(today, -15),
    72600,
    'purchase_invoice',
    'error',
  );
  const taxLine = line(
    'fbn_demotax',
    DEMO_HOLDING,
    shift(today, -3),
    -23100,
    'Belastingdienst',
    'Omzetbelasting betalingskenmerk 0000 0000 0000 0000',
  );
  const ownLine = line(
    'fbn_demoown',
    DEMO_HOLDING,
    shift(today, -7),
    -250000,
    'Example Trading B.V.',
    'Loan',
  );

  // A party's last answer that goes first on its payment's card (a box from minor 107 sends `paymentHint`).
  const softwareLine = line(
    'fbn_demosoftware',
    DEMO_HOLDING,
    shift(today, -2),
    -1199,
    'Example Software B.V.',
    'Subscription',
  );
  const softwareHint = {
    bankLineId: softwareLine.id,
    last: {
      answer: { answer: 'no_receipt_kind' as const, accountCode: '4510' },
      accountName: 'Software',
      on: shift(today, -33),
    },
    rule: null,
    invoice: null,
  };

  let items: FinanceTodoItem[] = [
    item({
      key: 'p:fpp_demohosting',
      group: 'ready',
      kind: 'draft',
      administrationId: DEMO_TRADING,
      date: hostingLine.bookingDate,
      bankLine: hostingLine,
      proposal: proposal(
        'fpp_demohosting',
        DEMO_TRADING,
        hostingLine.bookingDate,
        'Paid Example Hosting B.V.',
        2420,
        '4500',
        'bank',
        { bankLineId: hostingLine.id },
      ),
      draftAccount: { code: '4500', name: 'Hosting' },
    }),
    item({
      key: 'd:fds_democatering',
      group: 'ready',
      kind: 'dossier',
      administrationId: DEMO_TRADING,
      date: shift(today, -5),
      dossier: dossier(
        'fds_democatering',
        DEMO_TRADING,
        'Example Catering B.V.',
        '2027-0107',
        shift(today, -5),
        9000,
        'purchase_invoice',
        'proposed',
      ),
      proposal: proposal(
        'fpp_democatering',
        DEMO_TRADING,
        shift(today, -5),
        'Example Catering B.V. 2027-0107',
        9000,
        '4300',
        'purchase',
        { dossierId: 'fds_democatering' },
      ),
      draftAccount: { code: '4300', name: 'Food and drinks' },
      checksOk: true,
    }),
    item({
      key: 'd:fds_demoacme',
      group: 'ready',
      kind: 'dossier',
      administrationId: DEMO_HOLDING,
      date: acme.issueDate,
      dossier: { ...acme, status: 'proposed', openQuestions: 0 },
      proposal: proposal(
        'fpp_demoacme',
        DEMO_HOLDING,
        acme.issueDate as string,
        'Acme Supplies B.V. 2027-0412',
        139150,
        '4100',
        'purchase',
        { dossierId: acme.id },
      ),
      draftAccount: { code: '4100', name: 'Office supplies' },
      checksOk: true,
      bookAfter: [{ id: 'fpp_demoacmepaid', version: 1, description: 'Paid Acme Supplies B.V.' }],
    }),
    item({
      key: 'q:fqs_demotelecom',
      group: 'choice',
      kind: 'question',
      date: telecom.issueDate,
      // A row's document with the version To do showed, which its Private sends back.
      dossier: { ...telecom, version: 1 },
      question: question('fqs_demotelecom', telecom.id, 'choose_administration'),
      suggestedAdministrationId: DEMO_HOLDING,
    }),
    item({
      key: 'i:fds_demoparking',
      group: 'choice',
      kind: 'item',
      administrationId: DEMO_HOLDING,
      date: parking.issueDate,
      itemAsk: {
        itemRef: 'fcp_demoparking:P-4471',
        dossierId: parking.id,
        documentKind: 'receipt',
        counterpartyName: 'Example Parking B.V.',
        invoiceNumber: 'P-4471',
        documentDate: parking.issueDate,
        dueDate: null,
        open: 1850,
        currency: 'EUR',
        ownMoney: {
          role: 'current_account',
          accountCode: '1800',
          accountName: 'Money between you and the business',
        },
        ownMoneyBlocked: null,
        cashAccount: null,
        canNotReceipt: true,
        fuelVat: null,
        putOff: false,
        paidBy: null,
        // The last day the business's statements cover, which the card's sentence names.
        statementsThrough: shift(today, -2),
      },
    }),
    item({
      key: 'b:fbn_demotax',
      group: 'choice',
      kind: 'bank_line',
      administrationId: DEMO_HOLDING,
      date: taxLine.bookingDate,
      bankLine: taxLine,
      sureAnswer: { answer: 'vat', vatPeriod: quarterOf(today, 1), refund: false },
    }),
    item({
      key: 'b:fbn_demoown',
      group: 'choice',
      kind: 'bank_line',
      administrationId: DEMO_HOLDING,
      date: ownLine.bookingDate,
      bankLine: ownLine,
    }),
    item({
      key: `b:${softwareLine.id}`,
      group: 'choice',
      kind: 'bank_line',
      administrationId: DEMO_HOLDING,
      date: softwareLine.bookingDate,
      bankLine: softwareLine,
      paymentHint: softwareHint,
    }),
    item({
      key: 'q:fqs_demolease',
      group: 'look',
      kind: 'question',
      date: lease.issueDate,
      dossier: lease,
      question: question('fqs_demolease', lease.id, 'unreadable'),
    }),
  ];

  let supplierCards: FinanceSupplierCard[] = [
    {
      administrationId: DEMO_TRADING,
      counterpartyId: 'fcp_democloud',
      name: 'Acme Cloud B.V.',
      documents: 3,
      payments: 2,
      firstDay: shift(today, -70),
      lastDay: shift(today, -10),
      chosen: null,
      suggested: 'hosting',
      suggestedAccountCode: null,
      // A box from minor 108 says where its suggestion comes from: here the words on the supplier's invoices.
      suggestedFrom: 'invoice_words',
      suggestedWord: 'Hosting',
      options: (
        [
          ['software', '4510', 'Software'],
          ['hosting', '4500', 'Hosting'],
          ['phone_internet', '4520', 'Phone and internet'],
          ['office', '4100', 'Office supplies'],
          ['for_accountant', '2990', 'To sort out with your accountant'],
        ] as const
      ).map(([choice, accountCode, accountName]) => ({ choice, accountCode, accountName })),
    },
  ];

  // Three documents addressed to Mara herself, which one answer files: the “Which business?” group, which the demo
  // Chat's question card (`chatChannel.ts`) asks too. Kept after the answer, so the card still lists them.
  const addressedToMara: FinanceBusinessGroup['dossiers'] = [
    ['fds_demoenergy1', 'Voorbeeld Energie B.V.', '88123', -40, 24810],
    ['fds_demoenergy2', 'Voorbeeld Energie B.V.', '88190', -10, 24810],
    ['fds_demonet', 'Example Internet B.V.', 'EI-2207', -8, 4995],
  ].map(([id, supplierName, invoiceNumber, days, total]) => ({
    id: id as string,
    version: 1,
    counterpartyId: null,
    supplierName: supplierName as string,
    invoiceNumber: invoiceNumber as string,
    issueDate: shift(today, days as number),
    totalGross: total as number,
    currency: 'EUR',
    paidFromAdministrationId: null,
  }));
  let businessGroups: FinanceBusinessGroup[] = [
    {
      by: 'addressee',
      key: DEMO_ADDRESSEE_GROUP.key,
      name: 'Mara Okafor',
      waiting: 3,
      dossiers: addressedToMara,
    },
  ];

  // Four receipts of one business that ask how they were paid: one card for all four (a box from minor 108).
  const receipt = (
    dossierId: string,
    counterpartyName: string,
    days: number,
    open: number,
    fuelVat: number | null = null,
  ): FinanceItemAsk => ({
    itemRef: `fcp_${dossierId.slice(4)}:${dossierId}`,
    dossierId,
    documentKind: 'receipt',
    counterpartyName,
    invoiceNumber: null,
    documentDate: shift(today, days),
    dueDate: null,
    open,
    currency: 'EUR',
    ownMoney: {
      role: 'current_account',
      accountCode: '1800',
      accountName: 'Money between you and the business',
    },
    ownMoneyBlocked: null,
    cashAccount: null,
    canNotReceipt: true,
    fuelVat,
    putOff: false,
    paidBy: null,
  });
  let receiptGroups: FinanceReceiptGroup[] = [
    {
      administrationId: DEMO_TRADING,
      count: 4,
      receipts: [
        receipt('fds_demofuel', 'Example Fuel B.V.', -20, 6240, 1083),
        receipt('fds_democoffee', 'Voorbeeld Koffie', -18, 875),
        receipt('fds_demooffice', 'Example Office Store B.V.', -14, 2399),
        receipt('fds_demogarage', 'Example Parking B.V.', -11, 650),
      ],
    },
  ];

  // Five invoices of one supplier whose payments aren't in Holding's statements: one card for all five (a box from
  // minor 113), with own money, no cash box, and *Not paid yet*.
  const hosting = (n: number, days: number, open: number): FinanceItemAsk => ({
    ...receipt(`fds_demohosting${n}`, 'Example Hosting GmbH', days, open),
    itemRef: `fcp_demohosting:EH-${2026_000 + n}`,
    documentKind: 'purchase_invoice',
    invoiceNumber: `EH-${2026_000 + n}`,
    dueDate: shift(today, days + 14),
    canNotReceipt: false,
  });
  let invoiceGroups: FinanceInvoiceGroup[] = [
    {
      administrationId: DEMO_HOLDING,
      counterpartyId: 'fcp_demohosting',
      name: 'Example Hosting GmbH',
      count: 5,
      invoices: [
        hosting(1, -150, 3025),
        hosting(2, -120, 3025),
        hosting(3, -90, 3146),
        hosting(4, -60, 3146),
        hosting(5, -30, 3267),
      ],
    },
  ];

  // A party's waiting payments as one group (a box from minor 107): one whose last answer goes in one press, and one of
  // card payments at a shop with nothing known yet, which the phone opens on the web.
  const groupLine = (id: string, days: number, amount: number, description: string) => ({
    id,
    bookingDate: shift(today, days),
    amount,
    description,
  });
  const mobileLines = [
    groupLine('fbn_demomobile1', -95, -4840, 'Mobiel abonnement'),
    groupLine('fbn_demomobile2', -65, -4840, 'Mobiel abonnement'),
    groupLine('fbn_demomobile3', -35, -4840, 'Mobiel abonnement'),
    groupLine('fbn_demomobile4', -5, -5265, 'Mobiel abonnement'),
  ];
  const cardWords = (days: number, time: string) => {
    const [y, m, d] = shift(today, days).split('-');
    return `VOORBEELD BAKKERIJ     UTRECHT      NLD ${d}-${m}-${y} ${time} TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001`;
  };
  const bakeryLines = [
    groupLine('fbn_demobakery1', -26, -1475, cardWords(-26, '08:12')),
    groupLine('fbn_demobakery2', -12, -2230, cardWords(-13, '17:45')),
    groupLine('fbn_demobakery3', -4, -1890, cardWords(-4, '08:05')),
  ];
  const paymentGroup = (
    key: string,
    administrationId: string,
    name: string | null,
    lines: { id: string; bookingDate: string; amount: number; description: string }[],
    counterpartyName: string | null,
    hint: FinancePaymentGroup['hint'],
  ): FinancePaymentGroup => {
    const newest = lines[lines.length - 1] as (typeof lines)[number];
    return {
      key,
      administrationId,
      name,
      direction: 'out',
      currency: 'EUR',
      waiting: lines.length,
      total: lines.reduce((n, l) => n + l.amount, 0),
      from: (lines[0] as (typeof lines)[number]).bookingDate,
      to: newest.bookingDate,
      line: {
        ...line(
          newest.id,
          administrationId,
          newest.bookingDate,
          newest.amount,
          counterpartyName,
          newest.description,
        ),
      },
      lines,
      hint: { ...hint, bankLineId: newest.id },
    };
  };
  let paymentGroups: FinancePaymentGroup[] = [
    paymentGroup(
      'fad_demotrading|out|EUR|name:example mobile',
      DEMO_TRADING,
      'Example Mobile B.V.',
      mobileLines,
      'Example Mobile B.V.',
      {
        bankLineId: '',
        last: {
          answer: { answer: 'no_receipt_kind', accountCode: '4520' },
          accountName: 'Phone and internet',
          on: shift(today, -125),
        },
        rule: null,
        invoice: null,
      },
    ),
    paymentGroup(
      'fad_demoholding|out|EUR|shop:voorbeeld bakkerij',
      DEMO_HOLDING,
      'VOORBEELD BAKKERIJ',
      bakeryLines,
      null,
      {
        bankLineId: '',
        last: null,
        rule: null,
        invoice: null,
      },
    ),
  ];

  // The box's counts are its rows, and a payment group as one: what another card stands for is left out, and the app
  // counts each such card once.
  const counts = () => ({
    ready: items.filter((i) => i.group === 'ready').length,
    choice: items.filter((i) => i.group === 'choice').length + paymentGroups.length,
    look: items.filter((i) => i.group === 'look').length,
    reading: 1,
  });

  const drop = (match: (i: FinanceTodoItem) => boolean) => {
    items = items.filter((i) => !match(i));
  };

  const fullDossier = (summary: FinanceDossierSummary): FinanceDossier => ({
    id: summary.id,
    administrationId: summary.administrationId,
    kind: summary.kind,
    status: summary.status,
    version: 1,
    fields: {
      documentType: summary.kind === 'receipt' ? 'receipt' : 'invoice',
      invoiceNumber: summary.invoiceNumber,
      issueDate: summary.issueDate,
      dueDate: null,
      currency: summary.currency,
      supplier: {
        name: summary.counterpartyName,
        vatId: null,
        registrationId: null,
        address: null,
        iban: null,
        email: null,
      },
      buyer: { name: null, vatId: null, registrationId: null, address: null, iban: null, email: null },
      totalNet: null,
      totalVat: null,
      totalGross: summary.totalGross,
      amountDue: summary.totalGross,
      vat: [],
      lines: [],
      paymentReference: null,
      creditedInvoiceNumber: null,
    },
    evidence: {},
    checks: [],
    counterpartyId: null,
    routing: null,
    relatedDossierId: null,
    duplicateOf: null,
    // The file it came as, so a document opens where the phone opens one.
    documents: [
      {
        role: 'original',
        document: {
          id: `fdc_${summary.id.replace(/^fds_/, '')}`,
          sha256: '0'.repeat(64),
          size: 48_213,
          mediaType: 'application/pdf',
          name: `${summary.invoiceNumber ?? summary.id}.pdf`,
          source: 'mail',
          receivedAt: summary.createdAt,
          pageCount: 1,
        },
      },
    ],
    questions: [],
    proposalId: null,
    createdAt: summary.createdAt,
    updatedAt: summary.createdAt,
  });

  const summaryOf = (dossierId: string): FinanceDossierSummary => {
    const found = items.find((i) => i.dossier?.id === dossierId)?.dossier;
    if (found) return found;
    const grouped = addressedToMara.find((d) => d.id === dossierId);
    return grouped
      ? dossier(
          grouped.id,
          null,
          grouped.supplierName ?? 'Example Supplier B.V.',
          grouped.invoiceNumber,
          grouped.issueDate ?? today,
          grouped.totalGross ?? 0,
        )
      : dossier(dossierId, null, 'Example Supplier B.V.', null, today, 1000);
  };

  const posted = (p: FinanceProposal): { proposal: FinanceProposal; entry: FinanceEntry } => {
    const entryId = nextId('fen');
    return {
      proposal: { ...p, status: 'posted', version: p.version + 1, approvedAt: at, entryId },
      entry: {
        id: entryId,
        administrationId: p.administrationId,
        number: next,
        entryDate: p.entryDate,
        kind: p.kind,
        description: p.description,
        reversesEntryId: null,
        reversedByEntryId: null,
        proposalId: p.id,
        importId: null,
        createdAt: at,
        lines: p.lines.map((l, i) => ({
          ...l,
          id: nextId('fln'),
          lineNo: i + 1,
          accountId: nextId('fac'),
          accountName: l.accountCode,
        })),
      },
    };
  };

  const plain = (answer: BankAnswerChoice['answer']) =>
    ({
      answer,
      available: true,
      missingRole: null,
      skippedRole: false,
      accountCode: null,
      accountName: null,
    }) as BankAnswerChoice;

  const bankAnswers = (lineId: string): FinanceBankAnswers | null => {
    const found = items.find((i) => i.bankLine?.id === lineId)?.bankLine;
    if (!found) return null;
    return {
      bankLineId: found.id,
      administrationId: found.administrationId,
      administrationName: admins.find((a) => a.id === found.administrationId)?.name ?? 'Business',
      currency: found.currency,
      amount: found.amount,
      bookingDate: found.bookingDate,
      formKind: 'bv',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      isTaxOffice: found.counterpartyName === 'Belastingdienst',
      isOwnAccount: false,
      paymentReference: null,
      currentDraft: null,
      hasUnbookedDocument: false,
      paidByOtherQuestionId: null,
      choices: [
        plain('own_transfer'),
        {
          ...plain('current_account'),
          answer: 'current_account',
          balanceBefore: 0,
          balanceAfter: -found.amount,
          interestNote: false,
          limitWarning: null,
        } as BankAnswerChoice,
        // A cost without a receipt, on the category this party's payments usually go to.
        {
          answer: 'no_receipt_kind',
          available: found.amount < 0,
          accountCode: '4510',
          accountName: 'Software',
          accounts: [
            { code: '4510', name: 'Software' },
            { code: '4520', name: 'Phone and internet' },
            { code: '4100', name: 'Office supplies' },
          ],
        } as BankAnswerChoice,
        plain('for_accountant'),
        plain('decide_later'),
      ],
    };
  };

  const body = <T>(init: RequestInit | undefined): T => JSON.parse(String(init?.body ?? '{}')) as T;

  return {
    handle(id, params, init, url) {
      // Finance is the owner's: the demo's REST world has no `/me`, so Mara is said to be this burrow's owner here.
      if (id === 'me.get')
        return json({
          account: {
            id: 'acc_demomara',
            email: mara.email,
            name: mara.name,
            title: '',
            createdAt: '2026-10-24T09:00:00.000Z',
          },
          memberships: [
            {
              burrowId: burrow.id,
              burrowSlug: burrow.slug,
              burrowName: burrow.name,
              principalId: mara.id,
              role: 'owner',
            },
          ],
          preferences: { theme: 'system', timeZone: null },
        });
      if (!id?.startsWith('finance.')) return null;
      switch (id) {
        case 'finance.status':
          return json({
            enabled: true,
            diskEncrypted: true,
            administrations: admins.map((a) => ({
              id: a.id,
              name: a.name,
              legalName: a.legalName,
              baseCurrency: a.baseCurrency,
              officialFiler: a.officialFiler,
              endedOn: null,
              closedThrough: null,
              counts: {
                openQuestions: 0,
                dossiersToReview: 0,
                bankLinesToBook: 0,
                draftProposals: 0,
                openDifferences: 0,
              },
            })),
            staging: { dossiers: 2, openQuestions: 2 },
          });
        case 'finance.administrationsList':
          return json({ administrations: admins });
        case 'finance.overview': {
          const only = url.searchParams.get('administrationId');
          return json({ businesses: figures.filter((f) => !only || f.administrationId === only) });
        }
        case 'finance.todo': {
          const period = url.searchParams.get('period');
          if (period) {
            const admin = url.searchParams.get('administrationId');
            const { from, to } = periodRange(period);
            const inPeriod = items.filter(
              (i) => (!admin || i.administrationId === admin) && i.date && i.date >= from && i.date <= to,
            );
            return json({ items: inPeriod, nextCursor: null, counts: todoCounts(inPeriod, 0) });
          }
          // One page holds everything in this small world; a later page is empty.
          if (url.searchParams.get('cursor')) return json({ items: [], nextCursor: null, counts: counts() });
          return json({
            items,
            nextCursor: null,
            counts: counts(),
            supplierCards,
            businessGroups,
            receiptGroups,
            invoiceGroups,
            paymentGroups,
            // What Whombat booked by itself in the last 30 days: the rules' three and a payment paired with its invoice.
            ruleBooked: { count: 4, since: shift(today, -24), paired: 1 },
          });
        }
        case 'finance.bankAnswers': {
          const answers = bankAnswers(params.bankLineId ?? '');
          return answers ? json(answers) : json({ error: { code: 'not_found', message: 'Not found' } }, 404);
        }
        case 'finance.proposalsApprove': {
          const proposalId = params.proposalId ?? '';
          const found = items.find((i) => i.proposal?.id === proposalId)?.proposal;
          const after = items.find((i) => i.bookAfter?.some((b) => b.id === proposalId));
          const p =
            found ??
            proposal(
              proposalId,
              after?.administrationId ?? DEMO_HOLDING,
              today,
              'Payment',
              1000,
              '1600',
              'bank',
            );
          drop((i) => i.proposal?.id === proposalId);
          return json(posted(p));
        }
        case 'finance.bookPair': {
          const lineId = params.bankLineId ?? '';
          const found = items.find((i) => i.bankLine?.id === lineId || i.pair?.bankLine.id === lineId);
          drop((i) => i.bankLine?.id === lineId || i.pair?.bankLine.id === lineId);
          const bank =
            found?.bankLine ?? found?.pair?.bankLine ?? line(lineId, DEMO_HOLDING, today, -1000, null, '');
          return json({
            invoice: null,
            payment: posted(
              proposal(
                nextId('fpp'),
                bank.administrationId,
                bank.bookingDate,
                'Payment',
                1000,
                '1600',
                'bank',
              ),
            ).proposal,
            line: { ...bank, status: 'booked' },
          });
        }
        case 'finance.dossiersGet': {
          const summary = summaryOf(params.dossierId ?? '');
          return json({ dossier: fullDossier(summary) });
        }
        case 'finance.dossiersRoute':
        case 'finance.dossiersAct': {
          const dossierId = params.dossierId ?? '';
          const summary = summaryOf(dossierId);
          const action = id === 'finance.dossiersAct' ? body<{ action: string }>(init).action : 'route';
          drop((i) => i.dossier?.id === dossierId);
          // The supplier's other invoice waits for the same question: the box offers to do the same.
          const offered =
            (action === 'route' || action === 'private') &&
            summary.counterpartyName === 'Voorbeeld Telecom B.V.';
          const answer =
            action === 'route'
              ? {
                  to: 'business' as const,
                  administrationId: body<{ administrationId: string }>(init).administrationId,
                }
              : { to: 'private' as const };
          return json({
            dossier: {
              ...fullDossier(summary),
              version: 2,
              status: action === 'not_invoice' ? 'not_invoice' : 'ready',
            },
            ...(offered
              ? {
                  sameSupplier: {
                    counterpartyId: 'fcp_demotelecom',
                    name: 'Voorbeeld Telecom B.V.',
                    answer,
                    dossierIds: ['fds_demotelecom2'],
                    versions: [1],
                    waiting: 1,
                  },
                }
              : {}),
          });
        }
        case 'finance.dossiersSameSupplier':
          return json({ done: body<{ dossierIds: string[] }>(init).dossierIds.length, left: 0 });
        case 'finance.dossiersAnswerGroup': {
          const answered = body<{ key: string; dossiers: { id: string }[] }>(init);
          businessGroups = businessGroups.filter((g) => g.key !== answered.key);
          return json({ done: answered.dossiers.length, changed: 0, supplierPrivate: false });
        }
        case 'finance.supplierChoice': {
          const counterpartyId = params.counterpartyId ?? '';
          const card = supplierCards.find((c) => c.counterpartyId === counterpartyId);
          supplierCards = supplierCards.filter((c) => c.counterpartyId !== counterpartyId);
          return json({ redrafted: card?.documents ?? 0, ready: card?.documents ?? 0, card: null });
        }
        case 'finance.itemAnswer': {
          const answered = body<{ dossierId: string }>(init);
          drop((i) => i.itemAsk?.dossierId === answered.dossierId);
          return json({ proposal: null });
        }
        case 'finance.itemAnswers': {
          const sent = body<{ answer: string; items: { dossierId: string }[] }>(init);
          const answered = new Set(sent.items.map((i) => i.dossierId));
          // A card keeps only what is left, and goes once fewer than two still ask.
          receiptGroups = receiptGroups
            .map((g) => ({ ...g, receipts: g.receipts.filter((r) => !answered.has(r.dossierId)) }))
            .map((g) => ({ ...g, count: g.receipts.length }))
            .filter((g) => g.receipts.length >= 2);
          invoiceGroups = invoiceGroups
            .map((g) => ({ ...g, invoices: g.invoices.filter((r) => !answered.has(r.dossierId)) }))
            .map((g) => ({ ...g, count: g.invoices.length }))
            .filter((g) => g.invoices.length >= 2);
          return json({
            done: answered.size,
            drafted: sent.answer === 'card' || sent.answer === 'later' ? 0 : answered.size,
            refused: [],
          });
        }
        case 'finance.bankAnswer': {
          const lineId = params.bankLineId ?? '';
          const found = items.find((i) => i.bankLine?.id === lineId)?.bankLine;
          const answer = body<{ answer: string }>(init).answer;
          drop((i) => i.bankLine?.id === lineId);
          const bank = found ?? line(lineId, DEMO_HOLDING, today, -1000, null, '');
          return json({
            line: { ...bank, status: 'proposed' },
            proposal: null,
            // Two more transfers to the other business wait: the box offers the same answer for them.
            ...(found?.counterpartyName === 'Example Trading B.V.' && answer === 'own_transfer'
              ? {
                  sameWay: {
                    bankLineId: lineId,
                    name: 'Example Trading B.V.',
                    answer: { answer: 'own_transfer' },
                    tax: null,
                    bankLineIds: ['fbn_demoown2', 'fbn_demoown3'],
                    waiting: 2,
                  },
                }
              : {}),
          });
        }
        case 'finance.bankAnswerGroup': {
          const sent = body<{ bankLineIds: string[]; remember?: boolean }>(init);
          const answered = new Set(sent.bankLineIds);
          const group = paymentGroups.find((g) => g.lines.some((l) => answered.has(l.id)));
          paymentGroups = paymentGroups.filter((g) => g !== group);
          // The mobile company's oldest payment has an invoice that fits it now: it stays in To do as a row.
          const fits = group?.lines.find((l) => l.id === 'fbn_demomobile1' && answered.has(l.id));
          if (fits && group)
            items = [
              ...items,
              item({
                key: `b:${fits.id}`,
                group: 'choice',
                kind: 'bank_line',
                administrationId: group.administrationId,
                date: fits.bookingDate,
                bankLine: line(
                  fits.id,
                  group.administrationId,
                  fits.bookingDate,
                  fits.amount,
                  group.name,
                  fits.description,
                ),
                // The invoice that fits it: pairing them is a choice the web asks.
                related: {
                  dossier: dossier(
                    'fds_demomobileinv',
                    group.administrationId,
                    'Example Mobile B.V.',
                    'EM-0912',
                    fits.bookingDate,
                    -fits.amount,
                  ),
                  bankLine: null,
                },
              }),
            ];
          const at = `${today}T08:00:00.000Z`;
          return json({
            done: answered.size - (fits ? 1 : 0),
            refused: fits ? [{ bankLineId: fits.id, code: 'not_ready', reason: 'document_fits' }] : [],
            rule:
              sent.remember && group
                ? {
                    id: nextId('frl'),
                    administrationId: group.administrationId,
                    partyIban: null,
                    name: group.name,
                    direction: group.direction,
                    currency: group.currency,
                    answer: group.hint.last?.answer ?? { answer: 'for_accountant' },
                    accountName: group.hint.last?.accountName ?? null,
                    largest: Math.max(...group.lines.map((l) => Math.abs(l.amount))),
                    madeAt: at,
                    uses: 0,
                    lastUsedAt: null,
                    stoppedAt: null,
                  }
                : null,
          });
        }
        case 'finance.bankAnswerSame':
          return json({
            done: body<{ bankLineIds: string[] }>(init).bankLineIds.length,
            refused: [],
            left: 0,
          });
        case 'finance.documentsUpload': {
          const reserved = body<{ name: string; size: number }>(init);
          return json({
            upload: {
              id: nextId('fup'),
              name: reserved.name,
              size: reserved.size,
              received: 0,
              status: 'uploading',
              documentId: null,
              expiresAt: new Date(options.now().getTime() + 3_600_000).toISOString(),
            },
          });
        }
        default:
          return null;
      }
    },
  };
}
