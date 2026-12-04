/**
 * Tolerant decoding across session minor 35 → 36 (Finance release A1, step 1):
 * - Every answer that gained optional fields in minor 36 (FinanceTodoList, FinanceBankLinesList,
 *   FinanceProposalsList, FinanceProposalAnswer, FinanceProposalPosted, FinanceBankActAnswer,
 *   FinanceDossierAnswer, FinanceOpenItemsList) parses under minor 36's real endpoint schema AND
 *   decodes cleanly with minor 35's schemas through `decodeTolerant` and `decodeForUi` (the exact path
 *   `packages/client/src/http/client.ts` uses) with zero skipped items and every minor-35 field intact.
 * - Forward tolerance: a minor-36 client tolerantly decodes future unknown `DraftLookReason`,
 *   `BankLineNote` and `DraftOrigin` variants through `decodeForUi`.
 */
import {
  AccountRole,
  BankAnswerChoice,
  DraftLookReason,
  FinanceAccount,
  FinanceAdministration,
  FinanceBankAccountId,
  FinanceBankLine,
  FinanceBusinessFigures,
  FinanceDate,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceEntry,
  FinanceProposal,
  FinanceTodoCounts,
  FinanceTodoItem,
  newId,
  OpenItem,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeForUi } from '../tolerant';

const F = api.finance;

// Minor 35's schemas (before Finance release A1 step 1 added optional guard/origin/note/item fields).
const FinanceProposal35 = FinanceProposal.omit({
  origin: true,
  edited: true,
  lookReasons: true,
  readyNotes: true,
  refuses: true,
  items: true,
});
const FinanceBankLine35 = FinanceBankLine.omit({
  transactionCount: true,
  notes: true,
  canPaysItem: true,
});
const OpenItem35 = OpenItem.omit({
  documentKind: true,
  documentDate: true,
});
const FinanceTodoItem35 = FinanceTodoItem.omit({ draftAccount: true }).extend({
  bankLine: FinanceBankLine35.nullable(),
  proposal: FinanceProposal35.nullable(),
  related: z
    .object({ dossier: FinanceDossierSummary.nullable(), bankLine: FinanceBankLine35.nullable() })
    .nullable(),
});

const FinanceTodoList35 = z.object({
  items: z.array(FinanceTodoItem35),
  nextCursor: z.string().nullable(),
  counts: FinanceTodoCounts,
});
const FinanceBankLinesList35 = z.object({
  lines: z.array(FinanceBankLine35),
  nextCursor: z.string().nullable(),
  waiting: z
    .array(z.object({ bankAccountId: FinanceBankAccountId, count: z.number().int().min(0) }))
    .optional(),
  proposals: z.array(FinanceProposal35).optional(),
});
const FinanceProposalsList35 = z.object({
  proposals: z.array(FinanceProposal35),
  nextCursor: z.string().nullable(),
  total: z.number().int().min(0).optional(),
});
const FinanceProposalAnswer35 = z.object({ proposal: FinanceProposal35 });
const FinanceProposalPosted35 = z.object({
  proposal: FinanceProposal35,
  entry: FinanceEntry,
  replay: z.boolean(),
});
const FinanceBankActAnswer35 = z.object({
  line: FinanceBankLine35,
  proposal: FinanceProposal35.nullable(),
});
const FinanceDossierAnswer35 = z.object({
  dossier: FinanceDossier,
  payment: z
    .object({ bankLine: FinanceBankLine35, proposal: FinanceProposal35.nullable() })
    .nullable()
    .optional(),
});
const FinanceOpenItemsList35 = z.object({
  items: z.array(OpenItem35),
  nextCursor: z.string().nullable(),
});

const ADMIN_ID = newId('financeAdministration');
const BANK_ACC_ID = newId('financeBankAccount');
const STMT_ID = newId('financeStatement');
const LINE_ID = newId('financeBankLine');
const PROP_ID = newId('financeProposal');
const OTHER_PROP_ID = newId('financeProposal');
const DOSSIER_ID = newId('financeDossier');
const CP_ID = newId('financeCounterparty');
const ENTRY_ID = newId('financeEntry');
const LINE_ENTRY_ID_1 = newId('financeLine');
const LINE_ENTRY_ID_2 = newId('financeLine');
const ACCOUNT_ID_1 = newId('financeAccount');
const ACCOUNT_ID_2 = newId('financeAccount');
const USER_ID = newId('principal');
const NOW = '2026-12-03T10:00:00.000Z';

const proposal36 = {
  id: PROP_ID,
  administrationId: ADMIN_ID,
  dossierId: null,
  bankLineId: LINE_ID,
  kind: 'bank' as const,
  status: 'draft' as const,
  version: 1,
  entryDate: '2026-11-20',
  description: 'Pay INV-2026-031',
  counterpartyId: CP_ID,
  invoiceNumber: 'INV-2026-031',
  lines: [
    {
      accountCode: '1100',
      debit: 0,
      credit: 12100,
      description: 'Bank',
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
      bankLineId: LINE_ID,
    },
    {
      accountCode: '1600',
      debit: 12100,
      credit: 0,
      description: 'Payable',
      vatCode: null,
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: CP_ID,
      itemRef: `${CP_ID}:INV-2026-031`,
      documentId: null,
      bankLineId: null,
    },
  ],
  madeBy: 'rule' as const,
  origin: { kind: 'match' as const },
  edited: false,
  lookReasons: [
    {
      code: 'another_draft_first' as const,
      itemRef: `${CP_ID}:INV-2026-031`,
      side: 'payable' as const,
      byProposalId: OTHER_PROP_ID,
      byEntryDate: '2026-11-18',
    },
    { code: 'batch_line' as const, transactionCount: 3 },
  ],
  refuses: false,
  items: [
    {
      itemRef: `${CP_ID}:INV-2026-031`,
      side: 'payable' as const,
      invoiceNumber: 'INV-2026-031',
      counterpartyName: 'Acme B.V.',
      inBooks: true,
    },
  ],
  problems: [],
  entryId: null,
  approvedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const bankLine36 = {
  id: LINE_ID,
  administrationId: ADMIN_ID,
  bankAccountId: BANK_ACC_ID,
  statementId: STMT_ID,
  bookingDate: '2026-11-20',
  valueDate: '2026-11-20',
  amount: -12100,
  currency: 'EUR',
  counterpartyName: 'Acme B.V.',
  counterpartyIban: 'NL91ABNA0417164300',
  description: 'Payment INV-2026-031',
  endToEndId: 'E2E-1',
  status: 'proposed' as const,
  proposalId: PROP_ID,
  transactionCount: 3,
  notes: [
    { code: 'settled_reference' as const, itemRef: `${CP_ID}:INV-2026-031` },
    { code: 'batch_line' as const, transactionCount: 3 },
  ],
};

const entry36 = {
  id: ENTRY_ID,
  administrationId: ADMIN_ID,
  number: 42,
  entryDate: '2026-11-20',
  kind: 'bank' as const,
  description: 'Pay INV-2026-031',
  proposalId: PROP_ID,
  importId: null,
  reversesEntryId: null,
  reversedByEntryId: null,
  reason: null,
  at: NOW,
  by: USER_ID,
  createdAt: NOW,
  lines: [
    {
      id: LINE_ENTRY_ID_1,
      lineNo: 1,
      accountId: ACCOUNT_ID_1,
      accountCode: '1100',
      accountName: 'Bank',
      debit: 0,
      credit: 12100,
      description: 'Bank',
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
      bankLineId: LINE_ID,
    },
    {
      id: LINE_ENTRY_ID_2,
      lineNo: 2,
      accountId: ACCOUNT_ID_2,
      accountCode: '1600',
      accountName: 'Payables',
      debit: 12100,
      credit: 0,
      description: 'Payable',
      vatCode: null,
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: CP_ID,
      itemRef: `${CP_ID}:INV-2026-031`,
      documentId: null,
      bankLineId: null,
    },
  ],
};

const dossier36 = {
  id: DOSSIER_ID,
  administrationId: ADMIN_ID,
  counterpartyId: CP_ID,
  kind: 'purchase_invoice' as const,
  status: 'proposed' as const,
  version: 1,
  fields: {
    ...emptyInvoiceFields(),
    documentType: 'invoice' as const,
    supplier: {
      ...emptyInvoiceFields().supplier,
      name: 'Acme B.V.',
      iban: 'NL91ABNA0417164300',
    },
    buyer: {
      ...emptyInvoiceFields().buyer,
      name: 'Holding B.V.',
    },
    invoiceNumber: 'INV-2026-031',
    issueDate: '2026-11-01',
    dueDate: '2026-12-01',
    currency: 'EUR',
    totalNet: 10000,
    totalVat: 2100,
    totalGross: 12100,
    amountDue: 12100,
    paymentReference: 'INV-2026-031',
    vat: [{ vatCode: 'nl_high' as const, rate: '21', base: 10000, vat: 2100 }],
    lines: [{ description: 'Services', quantity: null, net: 10000, rate: '21' }],
  },
  evidence: {},
  checks: [],
  routing: null,
  problem: null,
  duplicateOf: null,
  relatedDossierId: null,
  proposalId: PROP_ID,
  entryId: null,
  documents: [],
  questions: [],
  createdAt: NOW,
  updatedAt: NOW,
};

const openItem36 = {
  side: 'payable' as const,
  itemRef: `${CP_ID}:INV-2026-031`,
  counterpartyId: CP_ID,
  counterpartyName: 'Acme B.V.',
  invoiceNumber: 'INV-2026-031',
  entryDate: '2026-11-01',
  original: 12100,
  open: 12100,
  dossierId: DOSSIER_ID,
  dueDate: '2026-12-01',
  documentKind: 'purchase_invoice' as const,
  documentDate: '2026-11-01',
};

describe('Finance minor 36 answers decoded with minor 35 schemas', () => {
  const cases = [
    {
      name: 'finance.todo',
      schema36: F.todo.response,
      schema35: FinanceTodoList35,
      payload: {
        items: [
          {
            key: `draft:${PROP_ID}`,
            group: 'look' as const,
            kind: 'draft' as const,
            administrationId: ADMIN_ID,
            date: '2026-11-20',
            question: null,
            dossier: null,
            bankLine: bankLine36,
            proposal: proposal36,
            difference: null,
            checksOk: null,
            suggestedAdministrationId: null,
            duplicateOf: null,
            related: null,
            draftAccount: { code: '1600', name: 'Crediteuren' },
          },
        ],
        nextCursor: null,
        counts: { ready: 0, choice: 0, look: 1, reading: 0 },
      },
    },
    {
      name: 'finance.bankLines',
      schema36: F.bankLines.response,
      schema35: FinanceBankLinesList35,
      payload: {
        lines: [bankLine36],
        nextCursor: null,
        waiting: [{ bankAccountId: BANK_ACC_ID, count: 1 }],
        proposals: [proposal36],
      },
    },
    {
      name: 'finance.proposalsList',
      schema36: F.proposalsList.response,
      schema35: FinanceProposalsList35,
      payload: { proposals: [proposal36], nextCursor: null, total: 1 },
    },
    {
      name: 'finance.proposalsGet',
      schema36: F.proposalsGet.response,
      schema35: FinanceProposalAnswer35,
      payload: { proposal: proposal36 },
    },
    {
      name: 'finance.proposalsApprove',
      schema36: F.proposalsApprove.response,
      schema35: FinanceProposalPosted35,
      payload: {
        proposal: { ...proposal36, status: 'posted' as const, entryId: ENTRY_ID },
        entry: entry36,
        replay: false,
      },
    },
    {
      name: 'finance.bankAct',
      schema36: F.bankAct.response,
      schema35: FinanceBankActAnswer35,
      payload: { line: bankLine36, proposal: proposal36 },
    },
    {
      name: 'finance.dossiersGet',
      schema36: F.dossiersGet.response,
      schema35: FinanceDossierAnswer35,
      payload: { dossier: dossier36, payment: { bankLine: bankLine36, proposal: proposal36 } },
    },
    {
      name: 'finance.reportsOpenItems',
      schema36: F.reportsOpenItems.response,
      schema35: FinanceOpenItemsList35,
      payload: { items: [openItem36], nextCursor: null },
    },
  ] as const;

  for (const c of cases) {
    it(`decodes ${c.name} minor-36 payload with minor-35 schema via decodeTolerant and decodeForUi`, () => {
      // First prove the payload is valid against the live minor-36 contract schema.
      const checked = c.schema36.safeParse(c.payload);
      expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

      const tolerant = decodeTolerant(c.schema35, c.payload);
      expect(tolerant.ok).toBe(true);
      if (tolerant.ok) expect(tolerant.skipped).toEqual([]);

      const ui = decodeForUi(c.schema35, c.payload);
      expect(ui.ok).toBe(true);
      if (ui.ok) expect(ui.skipped).toEqual([]);
    });
  }

  it('tolerantly drops unknown future lookReasons, line notes, and origin kinds on a minor-36 client', () => {
    const futureBankLines = {
      lines: [
        {
          ...bankLine36,
          notes: [...bankLine36.notes, { code: 'future_release_note', extra: 1 }],
        },
      ],
      nextCursor: null,
      waiting: [{ bankAccountId: BANK_ACC_ID, count: 1 }],
      proposals: [
        {
          ...proposal36,
          origin: { kind: 'future_origin_kind' },
          lookReasons: [...proposal36.lookReasons, { code: 'future_look_reason', value: 'x' }],
        },
      ],
    };

    const decoded = decodeForUi(F.bankLines.response, futureBankLines);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.data.lines[0]?.notes).toHaveLength(2);
    expect(decoded.data.proposals?.[0]?.lookReasons).toHaveLength(2);
    expect(decoded.data.proposals?.[0]?.origin).toBeUndefined();
    expect(decoded.skipped.map((s) => s.value)).toEqual(
      expect.arrayContaining(['future_release_note', 'future_origin_kind', 'future_look_reason']),
    );
  });
});

// Minor 36's schemas (before Finance release A1 step 2 added `canPaysItem`, `readyNotes` and 4 `pays_item` lookReasons).
const MINOR_37_LOOK_CODES = new Set([
  'other_counterparty_name',
  'same_amount_other_item',
  'part_payment_unlinked',
  'overpayment_suspense',
]);
const DraftLookReason36 = z.discriminatedUnion(
  'code',
  DraftLookReason.options.filter((opt) => !MINOR_37_LOOK_CODES.has(opt.shape.code.value)) as unknown as [
    (typeof DraftLookReason.options)[number],
    ...(typeof DraftLookReason.options)[number][],
  ],
);
const FinanceProposal36 = FinanceProposal.omit({ readyNotes: true }).extend({
  lookReasons: z.array(DraftLookReason36).optional(),
});
const FinanceBankLine36 = FinanceBankLine.omit({ canPaysItem: true });
const FinanceTodoItem36 = FinanceTodoItem.extend({
  bankLine: FinanceBankLine36.nullable(),
  proposal: FinanceProposal36.nullable(),
  related: z
    .object({ dossier: FinanceDossierSummary.nullable(), bankLine: FinanceBankLine36.nullable() })
    .nullable(),
});
const FinanceTodoList36 = z.object({
  items: z.array(FinanceTodoItem36),
  nextCursor: z.string().nullable(),
  counts: FinanceTodoCounts,
});
const FinanceBankLinesList36 = z.object({
  lines: z.array(FinanceBankLine36),
  nextCursor: z.string().nullable(),
  waiting: z
    .array(z.object({ bankAccountId: FinanceBankAccountId, count: z.number().int().min(0) }))
    .optional(),
  proposals: z.array(FinanceProposal36).optional(),
});
const FinanceProposalsList36 = z.object({
  proposals: z.array(FinanceProposal36),
  nextCursor: z.string().nullable(),
  total: z.number().int().min(0).optional(),
});
const FinanceProposalAnswer36 = z.object({ proposal: FinanceProposal36 });
const FinanceProposalPosted36 = z.object({
  proposal: FinanceProposal36,
  entry: FinanceEntry,
});
const FinanceBankActAnswer36 = z.object({
  line: FinanceBankLine36,
  proposal: FinanceProposal36.nullable(),
});
const FinanceDossierAnswer36 = z.object({
  dossier: FinanceDossier,
  payment: z
    .object({ bankLine: FinanceBankLine36, proposal: FinanceProposal36.nullable() })
    .nullable()
    .optional(),
});

const OTHER_CP_ID = newId('financeCounterparty');

const proposal37Clean = {
  ...proposal36,
  madeBy: 'person' as const,
  origin: { kind: 'pays_item' as const },
  readyNotes: [{ code: 'unseen_account' as const, side: 'payable' as const, direction: 'to' as const }],
};

const proposal37WithTapLook = {
  ...proposal37Clean,
  lookReasons: [
    ...proposal36.lookReasons,
    { code: 'other_counterparty_name' as const, counterpartyId: OTHER_CP_ID, counterpartyName: 'Beta B.V.' },
    { code: 'same_amount_other_item' as const },
    { code: 'part_payment_unlinked' as const },
    { code: 'overpayment_suspense' as const },
  ],
};

const bankLine37 = {
  ...bankLine36,
  canPaysItem: true,
};

describe('Finance minor 37 answers decoded with minor 36 schemas', () => {
  const cleanCases = [
    {
      name: 'finance.todo',
      schema37: F.todo.response,
      schema36: FinanceTodoList36,
      payload: {
        items: [
          {
            key: `p:${PROP_ID}`,
            group: 'ready' as const,
            kind: 'draft' as const,
            administrationId: ADMIN_ID,
            date: '2026-11-20',
            question: null,
            dossier: null,
            bankLine: bankLine37,
            proposal: proposal37Clean,
            difference: null,
            checksOk: null,
            suggestedAdministrationId: null,
            duplicateOf: null,
            related: null,
            draftAccount: { code: '1600', name: 'Crediteuren' },
          },
        ],
        nextCursor: null,
        counts: { ready: 1, choice: 0, look: 0, reading: 0 },
      },
    },
    {
      name: 'finance.bankLines',
      schema37: F.bankLines.response,
      schema36: FinanceBankLinesList36,
      payload: {
        lines: [bankLine37],
        nextCursor: null,
        waiting: [{ bankAccountId: BANK_ACC_ID, count: 1 }],
        proposals: [proposal37Clean],
      },
    },
    {
      name: 'finance.proposalsList',
      schema37: F.proposalsList.response,
      schema36: FinanceProposalsList36,
      payload: { proposals: [proposal37Clean], nextCursor: null, total: 1 },
    },
    {
      name: 'finance.proposalsGet',
      schema37: F.proposalsGet.response,
      schema36: FinanceProposalAnswer36,
      payload: { proposal: proposal37Clean },
    },
    {
      name: 'finance.proposalsApprove',
      schema37: F.proposalsApprove.response,
      schema36: FinanceProposalPosted36,
      payload: {
        proposal: { ...proposal37Clean, status: 'posted' as const, entryId: ENTRY_ID },
        entry: entry36,
      },
    },
    {
      name: 'finance.bankAct',
      schema37: F.bankAct.response,
      schema36: FinanceBankActAnswer36,
      payload: { line: bankLine37, proposal: proposal37Clean },
    },
    {
      name: 'finance.dossiersGet',
      schema37: F.dossiersGet.response,
      schema36: FinanceDossierAnswer36,
      payload: { dossier: dossier36, payment: { bankLine: bankLine37, proposal: proposal37Clean } },
    },
  ] as const;

  for (const c of cleanCases) {
    it(`decodes ${c.name} minor-37 payload (canPaysItem, readyNotes, pays_item origin) cleanly with minor-36 schema`, () => {
      const checked = c.schema37.safeParse(c.payload);
      expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

      const tolerant = decodeTolerant(c.schema36, c.payload);
      expect(tolerant.ok).toBe(true);
      if (tolerant.ok) expect(tolerant.skipped).toEqual([]);

      const ui = decodeForUi(c.schema36, c.payload);
      expect(ui.ok).toBe(true);
      if (ui.ok) expect(ui.skipped).toEqual([]);
    });
  }

  it('tolerantly drops minor-37 lookReasons on a minor-36 client while keeping proposals and minor-36 reasons intact', () => {
    const payload = {
      items: [
        {
          key: `p:${PROP_ID}`,
          group: 'look' as const,
          kind: 'draft' as const,
          administrationId: ADMIN_ID,
          date: '2026-11-20',
          question: null,
          dossier: null,
          bankLine: bankLine37,
          proposal: proposal37WithTapLook,
          difference: null,
          checksOk: null,
          suggestedAdministrationId: null,
          duplicateOf: null,
          related: null,
          draftAccount: { code: '1600', name: 'Crediteuren' },
        },
      ],
      nextCursor: null,
      counts: { ready: 0, choice: 0, look: 1, reading: 0 },
    };
    const checked = F.todo.response.safeParse(payload);
    expect(checked.success, checked.success ? '' : JSON.stringify(checked.error.issues)).toBe(true);

    for (const decode of [decodeTolerant, decodeForUi] as const) {
      const out = decode(FinanceTodoList36, payload);
      expect(out.ok).toBe(true);
      if (!out.ok) continue;
      expect(out.data.items).toHaveLength(1);
      expect(out.data.items[0]?.proposal?.origin).toEqual({ kind: 'pays_item' });
      expect(out.data.items[0]?.proposal?.lookReasons).toHaveLength(2);
      expect(out.skipped.map((s) => s.value)).toEqual(
        expect.arrayContaining([
          'other_counterparty_name',
          'same_amount_other_item',
          'part_payment_unlinked',
          'overpayment_suspense',
        ]),
      );
    }
  });

  it('parses finance.bankPayItems and finance.bankPayItem responses and tolerates future notes/reasons', () => {
    const picker = {
      bankLineId: LINE_ID,
      currency: 'EUR',
      currentDraft: null,
      total: 2,
      items: [
        {
          itemRef: `${CP_ID}:INV-2026-031`,
          side: 'payable' as const,
          counterpartyId: CP_ID,
          counterpartyName: 'Acme B.V.',
          invoiceNumber: 'INV-2026-031',
          dossierId: DOSSIER_ID,
          documentKind: 'purchase_invoice' as const,
          documentDate: '2026-11-01',
          entryDate: '2026-11-01',
          dueDate: '2026-12-01',
          journalOpen: 500_000,
          open: 500_000,
          applied: 5_000,
          overpayment: 0,
          documentCount: 1,
          takenByDraft: null,
          lookReasons: [{ code: 'part_payment_unlinked' as const }],
          readyNotes: [
            { code: 'unseen_account' as const, side: 'payable' as const, direction: 'to' as const },
          ],
        },
        {
          itemRef: `${CP_ID}:INV-2026-030`,
          side: 'payable' as const,
          counterpartyId: CP_ID,
          counterpartyName: 'Acme B.V.',
          invoiceNumber: 'INV-2026-030',
          dossierId: DOSSIER_ID,
          documentKind: 'purchase_invoice' as const,
          documentDate: '2026-10-15',
          entryDate: '2026-10-15',
          dueDate: '2026-11-15',
          journalOpen: 12_100,
          open: 0,
          applied: 0,
          overpayment: 0,
          documentCount: 1,
          takenByDraft: { proposalId: OTHER_PROP_ID, entryDate: '2026-11-12' },
          lookReasons: [],
          readyNotes: [],
        },
      ],
    };
    expect(F.bankPayItems.response.safeParse(picker).success).toBe(true);
    expect(F.bankPayItem.response.safeParse({ line: bankLine37, proposal: proposal37Clean }).success).toBe(
      true,
    );

    const firstChoice = picker.items[0];
    expect(firstChoice).toBeDefined();
    if (!firstChoice) return;
    const withFuture = {
      ...picker,
      items: [
        {
          ...firstChoice,
          lookReasons: [...firstChoice.lookReasons, { code: 'future_reason' }],
          readyNotes: [...firstChoice.readyNotes, { code: 'future_ready_note' }],
        },
      ],
    };
    const decoded = decodeForUi(F.bankPayItems.response, withFuture);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.data.items).toHaveLength(1);
    expect(decoded.data.items[0]?.lookReasons).toHaveLength(1);
    expect(decoded.data.items[0]?.readyNotes).toHaveLength(1);
  });
});

// Minor 38's schemas (before Finance release B added formKind, vatFiling, vatCashScheme, skippedRoles,
// optional Overview vat.due, strips, freedAnswerDrafts, leftBehindBalances, and release B look/note variants).
const FinanceAdministration38 = FinanceAdministration.omit({
  formKind: true,
  vatFiling: true,
  vatCashScheme: true,
  skippedRoles: true,
});
const FinanceAdministrationAnswer38 = z.object({ administration: FinanceAdministration38 });
const FinanceAccountsAnswer38 = z.object({
  administrationVersion: z.number().int().positive(),
  accounts: z.array(FinanceAccount),
});
const FinanceTodoList38 = z.object({
  items: z.array(FinanceTodoItem),
  nextCursor: z.string().nullable(),
  counts: FinanceTodoCounts,
});
const FinanceBusinessFigures38 = FinanceBusinessFigures.extend({
  vat: z
    .object({
      period: z.string(),
      amount: z.number().int(),
      due: FinanceDate,
      toReview: z.number().int().min(0),
    })
    .nullable(),
});
const FinanceOverview38 = z.object({ businesses: z.array(FinanceBusinessFigures38) });

describe('Finance release B (minor 38 → 39) tolerant decoding', () => {
  const admin39 = {
    id: ADMIN_ID,
    name: 'Voorbeeld',
    legalName: 'Voorbeeld B.V.',
    legalForm: 'B.V.',
    formKind: 'bv' as const,
    country: 'NL',
    registrationId: '12345678',
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2026-01-01',
    vatPeriod: 'quarter' as const,
    vatFiling: 'returns' as const,
    vatCashScheme: false,
    skippedRoles: ['transit' as const],
    ledgerOfRecord: { kind: 'whombat' as const },
    chartTemplate: 'nl_small_business',
    officialFiler: 'accountant' as const,
    officialFilerNote: null,
    version: 2,
    createdAt: NOW,
    updatedAt: NOW,
  };

  const account39 = {
    id: ACCOUNT_ID_1,
    administrationId: ADMIN_ID,
    code: '1190',
    name: 'Kruisposten',
    type: 'asset' as const,
    rgsCode: null,
    defaultVatCode: null,
    role: 'transit' as const,
    activeFrom: null,
    activeUntil: null,
  };

  const figuresBase = {
    administrationId: ADMIN_ID,
    currency: 'EUR',
    bank: null,
    result: { from: '2026-01-01', to: '2026-11-30', amount: 10000, lastYear: null },
    receivable: { amount: 0, invoices: 0, counterparties: 0 },
    payable: { amount: 0, invoices: 0, counterparties: 0 },
  };

  it('decodes minor-39 administration, accounts, and todo payloads with minor-38 schemas cleanly', () => {
    const adminPayload = { administration: admin39, freedAnswerDrafts: 2 };
    expect(F.administrationsUpdate.response.safeParse(adminPayload).success).toBe(true);
    const decodedAdmin = decodeTolerant(FinanceAdministrationAnswer38, adminPayload);
    expect(decodedAdmin.ok).toBe(true);
    if (decodedAdmin.ok) expect(decodedAdmin.skipped).toEqual([]);

    const accountsPayload = {
      administrationVersion: 3,
      accounts: [{ ...account39, role: null }],
      freedAnswerDrafts: 1,
      leftBehindBalances: [
        { role: 'transit' as const, accountCode: '1190', accountName: 'Kruisposten', balance: 5000 },
      ],
    };
    expect(F.accountsUpsert.response.safeParse(accountsPayload).success).toBe(true);
    const decodedAcc = decodeTolerant(FinanceAccountsAnswer38, accountsPayload);
    expect(decodedAcc.ok).toBe(true);
    if (decodedAcc.ok) expect(decodedAcc.skipped).toEqual([]);

    const todoPayload = {
      items: [],
      nextCursor: null,
      counts: { ready: 0, choice: 0, look: 1, reading: 0 },
      strips: [
        {
          administrationId: ADMIN_ID,
          name: 'Voorbeeld',
          needsForm: true,
          vatHeldCount: 1,
          missingRoles: [],
          rolesReady: true,
          vatBlockedCodes: [],
          bankMappedCodes: ['1100'],
        },
      ],
    };
    expect(F.todo.response.safeParse(todoPayload).success).toBe(true);
    const decodedTodo = decodeTolerant(FinanceTodoList38, todoPayload);
    expect(decodedTodo.ok).toBe(true);
    if (decodedTodo.ok) expect(decodedTodo.skipped).toEqual([]);
  });

  it('keeps overview valid at minor 38 (vat: null for unity/kor/exempt) and optional vat.due at minor 39', () => {
    const unityAt39 = {
      businesses: [{ ...figuresBase, vat: { period: '2026-Q4', amount: 4200, toReview: 0 } }],
    };
    expect(F.overview.response.safeParse(unityAt39).success).toBe(true);
    // Below minor 39 the server sends vat: null for unity, kor, and exempt, which minor 38 decodes cleanly.
    const unityAt38 = { businesses: [{ ...figuresBase, vat: null }] };
    expect(F.overview.response.safeParse(unityAt38).success).toBe(true);
    const decoded38 = decodeTolerant(FinanceOverview38, unityAt38);
    expect(decoded38.ok).toBe(true);
    if (decoded38.ok) {
      expect(decoded38.skipped).toEqual([]);
      expect(decoded38.data.businesses[0]?.vat).toBeNull();
    }
  });
});

// Minor 39's schemas (before Finance release C1 added quick-answer fields, notes, overview/VAT counts).
const FinanceBankLine39 = FinanceBankLine.omit({
  waitingSince: true,
  canAnswer: true,
  paidByOtherAnswer: true,
});
const FinanceBankLinesList39 = z.object({
  lines: z.array(FinanceBankLine39),
  nextCursor: z.string().nullable(),
  waiting: z
    .array(z.object({ bankAccountId: FinanceBankAccountId, count: z.number().int().min(0) }))
    .optional(),
  proposals: z.array(FinanceProposal).optional(),
});
const FinanceBusinessFigures39 = FinanceBusinessFigures.extend({
  result: z.object({
    from: FinanceDate,
    to: FinanceDate,
    amount: z.number().int(),
    lastYear: z.number().int().nullable(),
  }),
  vat: z
    .object({
      period: z.string(),
      amount: z.number().int(),
      due: FinanceDate.optional(),
      toReview: z.number().int().min(0),
    })
    .nullable(),
});
const FinanceOverview39 = z.object({ businesses: z.array(FinanceBusinessFigures39) });
const VatReport39 = F.reportsVat.response.omit({
  incomingWaiting: true,
  incomingOtherAnswers: true,
});

describe('Finance release C1 (minor 39 → 40) tolerant decoding', () => {
  it('decodes minor-40 bank lines, overview figures, VAT report and proposals through minor-39 schemas', () => {
    const bankLine40 = {
      id: LINE_ID,
      administrationId: ADMIN_ID,
      bankAccountId: BANK_ACC_ID,
      statementId: STMT_ID,
      bookingDate: '2026-11-20',
      valueDate: '2026-11-20',
      amount: -145000,
      currency: 'EUR',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Kenmerk 1234567890123456 OB 2026 Q3',
      endToEndId: null,
      status: 'new' as const,
      proposalId: null,
      entryId: null,
      createdAt: NOW,
      waitingSince: NOW,
      canPaysItem: true,
      canAnswer: true,
      paidByOtherAnswer: false,
    };
    const bankLinesPayload = { lines: [bankLine40], nextCursor: null };
    expect(F.bankLines.response.safeParse(bankLinesPayload).success).toBe(true);
    const decLines = decodeTolerant(FinanceBankLinesList39, bankLinesPayload);
    expect(decLines.ok).toBe(true);
    if (decLines.ok) {
      expect(decLines.skipped).toEqual([]);
      expect(decLines.data.lines[0]?.id).toBe(LINE_ID);
    }

    const overview40 = {
      businesses: [
        {
          administrationId: ADMIN_ID,
          currency: 'EUR',
          bank: null,
          result: {
            from: '2026-01-01',
            to: '2026-11-30',
            amount: 250000,
            lastYear: null,
            waitingPayments: 3,
            beforeCorporateTax: true,
          },
          vat: {
            period: '2026-Q4',
            amount: 42000,
            due: '2027-01-31',
            toReview: 0,
            incomingWaiting: 2,
            incomingOtherAnswers: 1,
          },
          receivable: { amount: 0, invoices: 0, counterparties: 0 },
          payable: { amount: 0, invoices: 0, counterparties: 0 },
        },
      ],
    };
    expect(F.overview.response.safeParse(overview40).success).toBe(true);
    const decOv = decodeTolerant(FinanceOverview39, overview40);
    expect(decOv.ok).toBe(true);
    if (decOv.ok) expect(decOv.skipped).toEqual([]);

    const vat40 = {
      administrationId: ADMIN_ID,
      period: '2026-Q4',
      from: '2026-10-01',
      to: '2026-12-31',
      rubrics: [],
      toReview: [],
      closed: false,
      incomingWaiting: 2,
      incomingOtherAnswers: 1,
    };
    expect(F.reportsVat.response.safeParse(vat40).success).toBe(true);
    const decVat = decodeTolerant(VatReport39, vat40);
    expect(decVat.ok).toBe(true);
    if (decVat.ok) expect(decVat.skipped).toEqual([]);

    const proposal40 = {
      ...proposal36,
      origin: { kind: 'answer' as const, answer: 'vat' as const, vatPeriod: '2026-Q3' },
      lookReasons: [
        { code: 'vat_amount_differs' as const, period: '2026-Q3', expected: 145000, actual: 150000 },
      ],
      readyNotes: [{ code: 'incoming_not_counted_vat' as const }],
    };
    expect(FinanceProposal.safeParse(proposal40).success).toBe(true);
    // Forward tolerance: an older minor-39 client tolerantly decodes unknown lookReason / readyNote items via decodeForUi.
    const Proposal39 = FinanceProposal.extend({
      lookReasons: z.array(z.object({ code: z.literal('vat_unconfirmed') })).optional(),
      readyNotes: z.array(z.object({ code: z.literal('unseen_account') })).optional(),
    });
    const decUi = decodeForUi(Proposal39, proposal40);
    expect(decUi.ok).toBe(true);
    if (decUi.ok) {
      expect(decUi.data.id).toBe(PROP_ID);
      expect(decUi.data.lookReasons).toEqual([]);
      expect(decUi.data.readyNotes).toEqual([]);
    }
  });
});

// Minor 40's schemas (before Finance eenmanszaak added `private_withdrawals`, `private_deposits`,
// `money_to_you`, and `money_from_you`).
const MINOR_42_ROLES = new Set(['private_withdrawals', 'private_deposits']);
const AccountRole40 = z.enum(
  AccountRole.options.filter((r) => !MINOR_42_ROLES.has(r)) as [string, ...string[]],
);
const FinanceAccount40 = FinanceAccount.extend({
  role: AccountRole40.nullable(),
});
const FinanceAdministration40 = FinanceAdministration.extend({
  skippedRoles: z.array(AccountRole40).optional(),
});
const MINOR_42_ANSWERS = new Set(['money_to_you', 'money_from_you']);
const BankAnswerChoice40 = z.discriminatedUnion(
  'answer',
  BankAnswerChoice.options.filter((opt) => !MINOR_42_ANSWERS.has(opt.shape.answer.value)) as unknown as [
    (typeof BankAnswerChoice.options)[number],
    ...(typeof BankAnswerChoice.options)[number][],
  ],
);
const FinanceBankAnswers40 = F.bankAnswers.response.extend({
  choices: z.array(BankAnswerChoice40),
});

describe('Finance eenmanszaak (minor 40 → 43) tolerant decoding', () => {
  it('decodes minor-43 eenmanszaak administration, proposals, and accountant private_movement cleanly with minor-40 schemas', () => {
    const ezAdmin42 = {
      id: ADMIN_ID,
      name: 'Studio Voorbeeld',
      legalName: 'Studio Voorbeeld',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak' as const,
      country: 'NL',
      registrationId: '12345678',
      vatId: 'NL000099998B57',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter' as const,
      vatFiling: 'returns' as const,
      vatCashScheme: false,
      // Below minor 43 the server masks private_withdrawals/private_deposits out of skippedRoles.
      skippedRoles: ['transit' as const],
      ledgerOfRecord: { kind: 'whombat' as const },
      chartTemplate: 'nl_eenmanszaak',
      officialFiler: 'accountant' as const,
      officialFilerNote: null,
      version: 2,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const adminPayload = { administration: ezAdmin42 };
    expect(F.administrationsCreate.response.safeParse(adminPayload).success).toBe(true);
    const decAdmin = decodeTolerant(z.object({ administration: FinanceAdministration40 }), adminPayload);
    expect(decAdmin.ok).toBe(true);
    if (decAdmin.ok) {
      expect(decAdmin.skipped).toEqual([]);
      expect(decAdmin.data.administration.chartTemplate).toBe('nl_eenmanszaak');
    }

    // Masked account at minor 40 (server sends role: null for private roles).
    const maskedAccount = {
      id: ACCOUNT_ID_1,
      administrationId: ADMIN_ID,
      code: '0560',
      name: 'Privé-opnamen',
      type: 'equity' as const,
      rgsCode: null,
      defaultVatCode: null,
      role: null,
      activeFrom: null,
      activeUntil: null,
    };
    const decMaskedAcc = decodeTolerant(z.object({ accounts: z.array(FinanceAccount40) }), {
      accounts: [maskedAccount],
    });
    expect(decMaskedAcc.ok).toBe(true);
    if (decMaskedAcc.ok) expect(decMaskedAcc.skipped).toEqual([]);

    // Proposals with money_to_you / money_from_you origins already existed in minor-40 schemas.
    for (const answer of ['money_to_you', 'money_from_you'] as const) {
      const prop = {
        ...proposal36,
        origin: { kind: 'answer' as const, answer },
        readyNotes: answer === 'money_from_you' ? [{ code: 'incoming_not_counted_vat' as const }] : [],
      };
      expect(FinanceProposal.safeParse(prop).success).toBe(true);
      const decProp = decodeTolerant(FinanceProposal, prop);
      expect(decProp.ok).toBe(true);
      if (decProp.ok) expect(decProp.skipped).toEqual([]);
    }

    // Accountant report with private_movement decodes cleanly (schema unchanged since minor 40).
    const report42 = {
      administrationId: ADMIN_ID,
      from: '2026-01-01',
      to: '2026-12-31',
      currency: 'EUR',
      formKind: 'eenmanszaak' as const,
      vatFiling: 'returns' as const,
      officialFiler: 'accountant' as const,
      suspenseZeroHint: false,
      suspensePairedByAmount: false,
      korTurnoverNote: false,
      items: [
        {
          kind: 'private_movement' as const,
          entryId: ENTRY_ID,
          entryNumber: 42,
          entryDate: '2026-11-20',
          bankLineId: LINE_ID,
          accountCode: '0560',
          accountName: 'Privé-opnamen',
          direction: 'to_you' as const,
          debit: 150000,
          credit: 0,
          description: 'Money to you · personal tax',
        },
      ],
    };
    expect(F.reportsAccountant.response.safeParse(report42).success).toBe(true);
    const decRep = decodeTolerant(F.reportsAccountant.response, report42);
    expect(decRep.ok).toBe(true);
    if (decRep.ok) expect(decRep.skipped).toEqual([]);
  });

  it('tolerantly drops minor-43 bank answer choices (money_to_you / money_from_you) on a minor-40 client', () => {
    const picker42 = {
      bankLineId: LINE_ID,
      administrationId: ADMIN_ID,
      administrationName: 'Studio Voorbeeld',
      currency: 'EUR',
      amount: -150000,
      bookingDate: '2026-11-20',
      formKind: 'eenmanszaak' as const,
      vatFiling: 'returns' as const,
      officialFiler: 'accountant' as const,
      isTaxOffice: true,
      isOwnAccount: false,
      paymentReference: null,
      currentDraft: null,
      hasUnbookedDocument: false,
      paidByOtherQuestionId: null,
      choices: [
        {
          answer: 'money_to_you' as const,
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '0560',
          accountName: 'Privé-opnamen',
        },
        {
          answer: 'vat' as const,
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '1540',
          accountName: 'Af te dragen BTW',
          defaultPeriod: '2026-Q3',
          periods: ['2026-Q3'],
          matched5g: false,
          matched5gAmount: null,
        },
        {
          answer: 'for_accountant' as const,
          available: true,
          missingRole: null,
          skippedRole: false,
          accountCode: '1900',
          accountName: 'Vraagposten',
        },
      ],
    };
    expect(F.bankAnswers.response.safeParse(picker42).success).toBe(true);
    for (const decode of [decodeTolerant, decodeForUi] as const) {
      const dec = decode(FinanceBankAnswers40, picker42);
      expect(dec.ok).toBe(true);
      if (!dec.ok) continue;
      expect(dec.data.choices.map((c) => c.answer)).toEqual(['vat', 'for_accountant']);
      expect(dec.skipped.map((s) => s.value)).toContain('money_to_you');
    }
  });
});

// Minor 42's schemas (before Finance dated VAT schemes added `vatSchemes`, `VatReport.vatScheme`,
// `Overview.vat.scheme`, and minor-43 `DraftLookReason` / `DraftReadyNote` variants).
const FinanceAdministration42 = FinanceAdministration.omit({ vatSchemes: true });
const FinanceAdministrationAnswer42 = z.object({ administration: FinanceAdministration42 });
const FinanceBusinessFigures42 = FinanceBusinessFigures.extend({
  vat: z
    .object({
      period: z.string(),
      amount: z.number().int(),
      due: FinanceDate.optional(),
      toReview: z.number().int().min(0),
      incomingWaiting: z.number().int().min(0).optional(),
      incomingOtherAnswers: z.number().int().min(0).optional(),
    })
    .nullable(),
});
const FinanceOverview42 = z.object({ businesses: z.array(FinanceBusinessFigures42) });
const VatReport42 = F.reportsVat.response.omit({ vatScheme: true });
const MINOR_43_LOOK_CODES = new Set([
  'vat_sale_in_no_returns',
  'vat_eu_goods_threshold',
  'vat_credit_note_scheme',
  'vat_gross_in_returns',
  'vat_credit_note_booking',
]);
const DraftLookReason42 = z.discriminatedUnion(
  'code',
  DraftLookReason.options.filter((opt) => !MINOR_43_LOOK_CODES.has(opt.shape.code.value)) as unknown as [
    (typeof DraftLookReason.options)[number],
    ...(typeof DraftLookReason.options)[number][],
  ],
);
const FinanceProposal42 = FinanceProposal.omit({ creditedBooking: true }).extend({
  lookReasons: z.array(DraftLookReason42).optional(),
  readyNotes: z.array(z.object({ code: z.literal('incoming_not_counted_vat') })).optional(),
});

describe('Finance dated VAT scheme (minor 42 → 43) tolerant decoding', () => {
  it('decodes minor-43 administration, overview, VAT report and proposals through minor-42 schemas', () => {
    const admin43 = {
      id: ADMIN_ID,
      name: 'Atelier',
      legalName: 'Atelier Voorbeeld',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak' as const,
      country: 'NL',
      registrationId: '12345678',
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter' as const,
      vatFiling: 'kor' as const,
      vatSchemes: [
        { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' as const },
        { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' as const },
      ],
      vatCashScheme: false,
      skippedRoles: [],
      ledgerOfRecord: { kind: 'whombat' as const },
      chartTemplate: 'nl_small_business',
      officialFiler: 'accountant' as const,
      officialFilerNote: null,
      version: 2,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(F.administrationsUpdate.response.safeParse({ administration: admin43 }).success).toBe(true);
    expect(F.administrationsList.response.safeParse({ administrations: [admin43] }).success).toBe(true);
    const decAdmin = decodeTolerant(FinanceAdministrationAnswer42, { administration: admin43 });
    expect(decAdmin.ok).toBe(true);
    if (decAdmin.ok) expect(decAdmin.skipped).toEqual([]);

    const overview43 = {
      businesses: [
        {
          administrationId: ADMIN_ID,
          currency: 'EUR',
          bank: null,
          result: { from: '2026-01-01', to: '2026-11-30', amount: 80000, lastYear: null },
          vat: { period: '2026-Q4', amount: -2100, toReview: 0, scheme: 'kor' as const, inputVat: 2100 },
          receivable: { amount: 0, invoices: 0, counterparties: 0 },
          payable: { amount: 0, invoices: 0, counterparties: 0 },
        },
      ],
    };
    expect(F.overview.response.safeParse(overview43).success).toBe(true);
    const decOv = decodeTolerant(FinanceOverview42, overview43);
    expect(decOv.ok).toBe(true);
    if (decOv.ok) expect(decOv.skipped).toEqual([]);

    const vat43 = {
      administrationId: ADMIN_ID,
      period: '2026-Q4',
      from: '2026-10-01',
      to: '2026-12-31',
      rubrics: [],
      toReview: [],
      closed: false,
      vatScheme: 'kor' as const,
    };
    expect(F.reportsVat.response.safeParse(vat43).success).toBe(true);
    const decVat = decodeTolerant(VatReport42, vat43);
    expect(decVat.ok).toBe(true);
    if (decVat.ok) expect(decVat.skipped).toEqual([]);
    // A quarter whose scheme changed, with the input VAT booked on its KOR days.
    const changed43 = {
      ...vat43,
      period: '2026-Q2',
      from: '2026-04-01',
      to: '2026-06-30',
      vatScheme: 'changed' as const,
      split: { regular: 21_000, incidental: 2_100, inputVat: 2_100 },
    };
    expect(F.reportsVat.response.safeParse(changed43).success).toBe(true);
    const decChanged = decodeTolerant(VatReport42, changed43);
    expect(decChanged.ok && decChanged.skipped).toEqual([]);

    const proposal43 = {
      ...proposal36,
      lookReasons: [
        { code: 'vat_sale_in_no_returns' as const, vatScheme: 'kor' as const },
        { code: 'vat_eu_goods_threshold' as const, vatScheme: 'kor' as const },
        {
          code: 'vat_credit_note_scheme' as const,
          vatScheme: 'kor' as const,
          why: 'booked_with_vat' as const,
        },
        { code: 'vat_gross_in_returns' as const },
        { code: 'vat_credit_note_booking' as const, why: 'booked_without_vat' as const },
      ],
      creditedBooking: 'gross' as const,
      readyNotes: [
        {
          code: 'incidental_vat_return' as const,
          vatScheme: 'kor' as const,
          kind: 'reverse_charge' as const,
        },
      ],
    };
    expect(FinanceProposal.safeParse(proposal43).success).toBe(true);
    const decProp = decodeForUi(FinanceProposal42, proposal43);
    expect(decProp.ok).toBe(true);
    if (decProp.ok) {
      expect(decProp.data.id).toBe(PROP_ID);
      expect(decProp.data.lookReasons).toEqual([]);
      expect(decProp.data.readyNotes).toEqual([]);
      expect('creditedBooking' in decProp.data).toBe(false);
    }
  });
});
