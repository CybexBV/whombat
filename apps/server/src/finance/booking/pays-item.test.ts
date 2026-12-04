/**
 * Unit tests for *Pays an invoice* (`booking/pays-item.ts` and `evaluatePaysItemChoice` in `booking/match.ts`):
 * - eligibility rules (new lines, unedited `fallback`, pre-A1 v1 owner 2-line bank+suspense placeholder, unedited
 *   `answer`, and every exclusion: own account, foreign currency, before start, closed month, open question, edited
 *   or non-replaceable drafts);
 * - pre-tap / live `look` reasons and `ready` notes (`other_counterparty_iban`, `other_counterparty_name` with and
 *   without >6-char reference, unknown name getting only `unseen_account`, `same_amount_other_item`,
 *   `part_payment_unlinked`, `overpayment_suspense`, `two_documents`);
 * - picker direction filtering (credit notes waiting for refund and receipts included), reservations subtracted,
 *   greyed fully-reserved items, ranking order, cap at 20 and search `q`.
 */
import type { ProposalLine } from '@whombat/core';
import type { BankLineFacts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import type { OwnBankAccount } from '../bank/own-accounts';
import type { CounterpartyIbanHolder, OpenItemRow, PostingBounds } from './facts';
import {
  buildBankPayItemChoices,
  evaluatePaysItemChoice,
  isReplaceableDraftForPaysItem,
  lineCanPaysItem,
  otherCounterpartyForName,
  PAYS_ITEM_PICKER_LIMIT,
} from './pays-item';
import { type ReservationResult, reserveOpenItems } from './reservations';

const ADMIN = 'fad_admin_1';
const BANK_ACC_MAIN = 'fba_main';
const BANK_ACC_SAVINGS = 'fba_savings';
const MAIN_IBAN = 'NL91ABNA0417164300';
const SAVINGS_IBAN = 'NL55INGB0001234567';
const CP_1 = 'fcp_acme';
const CP_2 = 'fcp_beta';
const CP_1_IBAN = 'NL02BANK0111111111';
const CP_2_IBAN = 'NL03BANK0222222222';
const UNKNOWN_IBAN = 'NL04BANK0999999999';

function pLine(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: '',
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
    ...extra,
  };
}

const ownAccounts: OwnBankAccount[] = [
  {
    id: BANK_ACC_MAIN,
    administrationId: ADMIN,
    iban: MAIN_IBAN,
    name: 'Main',
    accountId: 'fac_1100',
    hasStatements: true,
  },
  {
    id: BANK_ACC_SAVINGS,
    administrationId: ADMIN,
    iban: SAVINGS_IBAN,
    name: 'Savings',
    accountId: 'fac_1110',
    hasStatements: false,
  },
];

const openBounds: PostingBounds = { startDate: '2026-01-01', closedMonths: new Set(['2026-01']) };
const suspenseCodes = new Set(['1999']);

function bankLineRow(extra: Partial<Parameters<typeof lineCanPaysItem>[0]['line']> = {}) {
  return {
    id: 'fbn_line_1',
    adminId: ADMIN,
    bankAccountId: BANK_ACC_MAIN,
    bookingDate: '2026-04-10',
    amount: -10_000,
    currency: 'EUR',
    counterpartyIban: UNKNOWN_IBAN,
    status: 'new' as const,
    proposalId: null as string | null,
    ...extra,
  };
}

function lineFacts(extra: Partial<BankLineFacts> = {}): BankLineFacts {
  return {
    id: 'fbn_line_1',
    amount: -10_000,
    currency: 'EUR',
    bookingDate: '2026-04-10',
    counterpartyName: 'Acme B.V.',
    counterpartyIban: UNKNOWN_IBAN,
    description: 'Payment',
    endToEndId: null,
    ...extra,
  };
}

function openItem(extra: Partial<OpenItemRow> = {}): OpenItemRow {
  return {
    administrationId: ADMIN,
    itemRef: `${CP_1}:INV2026001`,
    side: 'payable',
    counterpartyId: CP_1,
    counterpartyName: 'Acme B.V.',
    invoiceNumber: 'INV-2026-001',
    open: 10_000,
    currency: 'EUR',
    original: 10_000,
    paymentReference: null,
    counterpartyIbans: [CP_1_IBAN],
    endToEndId: null,
    entryDate: '2026-03-15',
    dossierId: 'fds_1',
    dueDate: '2026-04-15',
    documentKind: 'purchase_invoice',
    documentDate: '2026-03-15',
    documentCount: 1,
    ...extra,
  };
}

const emptyRes: ReservationResult = { byItem: new Map(), takenByOlder: new Map() };
const allCps = [
  { id: CP_1, name: 'Acme B.V.' },
  { id: CP_2, name: 'Beta Studio B.V.' },
];
const holdersByIban = new Map<string, CounterpartyIbanHolder[]>([
  [CP_1_IBAN, [{ id: CP_1, name: 'Acme B.V.' }]],
  [CP_2_IBAN, [{ id: CP_2, name: 'Beta Studio B.V.' }]],
]);

describe('isReplaceableDraftForPaysItem & lineCanPaysItem', () => {
  it('allows an eligible new line and excludes blocked, foreign, own-account and question lines', () => {
    const base = {
      line: bankLineRow(),
      baseCurrency: 'EUR',
      bounds: openBounds,
      ownAccounts,
      hasOpenQuestion: false,
      liveDrafts: [],
      bankAccountCode: '1100',
      suspenseAccountCodes: suspenseCodes,
    };
    expect(lineCanPaysItem(base)).toBe(true);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ currency: 'USD' }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ bookingDate: '2025-12-31' }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ bookingDate: '2026-01-15' }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ counterpartyIban: SAVINGS_IBAN }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, hasOpenQuestion: true })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ status: 'booked' }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ status: 'ignored' }) })).toBe(false);
    expect(lineCanPaysItem({ ...base, line: bankLineRow({ amount: 0 }) })).toBe(false);
  });

  it('allows unedited fallback, pre-A1 owner 2-line bank+suspense placeholder, and unedited answer drafts only', () => {
    const bankAndSuspense = [
      pLine('1100', 0, 10_000, { bankLineId: 'fbn_line_1' }),
      pLine('1999', 10_000, 0, { bankLineId: 'fbn_line_1', placeholder: true }),
    ];

    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'fallback' },
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(true);

    // Edited or bumped fallback is no longer replaceable.
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'fallback' },
          edited: true,
          version: 1,
          madeBy: 'person',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'fallback' },
          edited: false,
          version: 2,
          madeBy: 'person',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);

    // Pre-A1 fallback (no origin, v1, owner-made, exactly bank + suspense placeholder).
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: null,
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(true);

    // Pre-A1 exclusions: assistant-made, 3-line overpayment, non-placeholder suspense, or edited/v2.
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: null,
          edited: false,
          version: 1,
          madeBy: 'assistant',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: null,
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: [...bankAndSuspense, pLine('1600', 5_000, 0, { itemRef: `${CP_1}:INV1` })],
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: null,
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: [pLine('1100', 0, 10_000), pLine('1999', 10_000, 0, { placeholder: false })],
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);

    // Unedited quick answer (C1).
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'answer', answer: 'for_accountant' },
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: [pLine('1100', 0, 10_000), pLine('1999', 10_000, 0)],
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(true);
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'answer', answer: 'for_accountant' },
          edited: true,
          version: 2,
          madeBy: 'person',
          lines: [pLine('1100', 0, 10_000), pLine('1999', 10_000, 0)],
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);

    // Match, pays_item, manual drafts are never replaceable.
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'match' },
          edited: false,
          version: 1,
          madeBy: 'rule',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);
    expect(
      isReplaceableDraftForPaysItem(
        {
          status: 'draft',
          origin: { kind: 'pays_item' },
          edited: false,
          version: 1,
          madeBy: 'person',
          lines: bankAndSuspense,
        },
        '1100',
        suspenseCodes,
      ),
    ).toBe(false);
  });
});

describe('evaluatePaysItemChoice', () => {
  it('stays clean for a known IBAN exact payment and attaches unseen_account ready note for unknown IBAN / unknown collector name', () => {
    const known = evaluatePaysItemChoice({
      line: lineFacts({ counterpartyIban: CP_1_IBAN }),
      item: openItem(),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(known).toEqual({ lookReasons: [], readyNotes: [] });

    // Unknown payment provider name + no IBAN -> only ready note, no lookReasons.
    const collector = evaluatePaysItemChoice({
      line: lineFacts({ counterpartyIban: null, counterpartyName: 'Mollie Payments' }),
      item: openItem(),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(collector.lookReasons).toEqual([]);
    expect(collector.readyNotes).toEqual([{ code: 'unseen_account', side: 'payable', direction: 'to' }]);

    // Customer payment from unseen account uses direction 'from'.
    const customer = evaluatePaysItemChoice({
      line: lineFacts({ amount: 10_000, counterpartyIban: null, counterpartyName: 'Stripe' }),
      item: openItem({ side: 'receivable' }),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(customer.lookReasons).toEqual([]);
    expect(customer.readyNotes).toEqual([{ code: 'unseen_account', side: 'receivable', direction: 'from' }]);
  });

  it('flags other_counterparty_name unless a >6-char reference hits the item, and suppresses duplicate when IBAN blames the same party', () => {
    expect(otherCounterpartyForName('Beta Studio', CP_1, 'Acme B.V.', allCps)?.id).toBe(CP_2);
    expect(otherCounterpartyForName('Mollie Payments', CP_1, 'Acme B.V.', allCps)).toBeNull();

    // Another known party's name, unknown IBAN, short 4-char ref -> still flagged.
    const shortRef = evaluatePaysItemChoice({
      line: lineFacts({
        counterpartyName: 'Beta Studio B.V.',
        counterpartyIban: UNKNOWN_IBAN,
        description: 'Payment 2026',
      }),
      item: openItem({ invoiceNumber: '2026' }),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(shortRef.lookReasons).toContainEqual({
      code: 'other_counterparty_name',
      counterpartyId: CP_2,
      counterpartyName: 'Beta Studio B.V.',
    });

    // Long (>6-char) invoice reference hitting the item clears other_counterparty_name.
    const longRef = evaluatePaysItemChoice({
      line: lineFacts({
        counterpartyName: 'Beta Studio B.V.',
        counterpartyIban: UNKNOWN_IBAN,
        description: 'Factuur INV-2026-001',
      }),
      item: openItem({ invoiceNumber: 'INV-2026-001' }),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(longRef.lookReasons.map((r) => r.code)).not.toContain('other_counterparty_name');

    // When IBAN already belongs to Beta, other_counterparty_iban fires without duplicating other_counterparty_name.
    const otherIban = evaluatePaysItemChoice({
      line: lineFacts({
        counterpartyName: 'Beta Studio B.V.',
        counterpartyIban: CP_2_IBAN,
        description: 'Payment',
      }),
      item: openItem(),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(otherIban.lookReasons.map((r) => r.code)).toEqual(['other_counterparty_iban']);
    expect(otherIban.readyNotes).toEqual([]);
  });

  it('flags same_amount_other_item, part_payment_unlinked and overpayment_suspense accurately', () => {
    const sameAmt = evaluatePaysItemChoice({
      line: lineFacts({ counterpartyIban: null, description: 'PIN' }),
      item: openItem(),
      availableOpen: 10_000,
      hasOtherExactAmountItem: true,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(sameAmt.lookReasons.map((r) => r.code)).toContain('same_amount_other_item');

    const unlinkedPart = evaluatePaysItemChoice({
      line: lineFacts({ amount: -5_000, counterpartyIban: null, description: 'Deposit' }),
      item: openItem({ open: 50_000 }),
      availableOpen: 50_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(unlinkedPart.lookReasons.map((r) => r.code)).toContain('part_payment_unlinked');

    // Part payment with known IBAN or hitting reference stays ready (no part_payment_unlinked).
    const linkedPart = evaluatePaysItemChoice({
      line: lineFacts({ amount: -5_000, counterpartyIban: CP_1_IBAN, description: 'Deposit' }),
      item: openItem({ open: 50_000 }),
      availableOpen: 50_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: false,
      includeSharedReasons: true,
    });
    expect(linkedPart.lookReasons).toEqual([]);

    const overpay = evaluatePaysItemChoice({
      line: lineFacts({ amount: -12_000, counterpartyIban: CP_1_IBAN }),
      item: openItem({ open: 10_000 }),
      availableOpen: 10_000,
      hasOtherExactAmountItem: false,
      holdersByIban,
      allCounterparties: allCps,
      hasOverpaymentPlaceholder: true,
      includeSharedReasons: true,
    });
    expect(overpay.lookReasons.map((r) => r.code)).toContain('overpayment_suspense');
  });
});

describe('buildBankPayItemChoices', () => {
  it('filters by direction (including credit notes waiting for refund and receipts), subtracts reservations, ranks, caps at 20 and searches', () => {
    const items: OpenItemRow[] = [
      // Purchase invoice (payable, +100) — eligible for money out
      openItem({
        itemRef: `${CP_1}:INV-DUE-LATE`,
        invoiceNumber: 'INV-LATE',
        open: 10_000,
        dueDate: '2026-05-01',
      }),
      // Receipt (payable, +100) — eligible, earlier due date
      openItem({
        itemRef: `${CP_1}:REC-001`,
        invoiceNumber: 'REC-001',
        documentKind: 'receipt',
        open: 10_000,
        dueDate: '2026-04-05',
      }),
      // Sales credit note waiting for refund (receivable, -100) — eligible for money out!
      openItem({
        itemRef: `${CP_2}:CREDIT-900`,
        side: 'receivable',
        counterpartyId: CP_2,
        counterpartyName: 'Beta Studio B.V.',
        counterpartyIbans: [CP_2_IBAN],
        invoiceNumber: 'CREDIT-900',
        documentKind: 'sales_credit_note',
        open: -10_000,
        dueDate: '2026-04-01',
      }),
      // Sales invoice (receivable, +100) — wrong direction for money out, excluded!
      openItem({ itemRef: `${CP_2}:SALES-1`, side: 'receivable', open: 10_000 }),
      // Item matching short ref in description — sorts FIRST by matcher score!
      openItem({ itemRef: `${CP_1}:2026`, invoiceNumber: '2026', open: 25_000, dueDate: '2026-06-01' }),
      // Fully reserved by another pending draft — shown greyed naming the draft
      openItem({ itemRef: `${CP_1}:TAKEN-1`, invoiceNumber: 'TAKEN-1', open: 10_000, dueDate: '2026-03-20' }),
    ];

    const reservations = reserveOpenItems(
      items,
      [
        {
          id: 'fpr_existing',
          adminId: ADMIN,
          status: 'draft',
          entryDate: '2026-03-12',
          bankLineId: 'fbn_other',
          dossierId: null,
          lines: [pLine('1100', 0, 10_000), pLine('1600', 10_000, 0, { itemRef: `${CP_1}:TAKEN-1` })],
          createdAt: new Date('2026-03-12T00:00:00Z'),
        },
      ],
      {
        startDateByAdmin: new Map([[ADMIN, '2026-01-01']]),
        closedPeriods: [],
        itemSidesByAdmin: new Map([
          [
            ADMIN,
            new Map([
              ['1300', 'receivable'],
              ['1600', 'payable'],
            ]),
          ],
        ]),
      },
    );

    const out = buildBankPayItemChoices({
      line: lineFacts({
        amount: -10_000,
        counterpartyName: null,
        counterpartyIban: null,
        description: 'Ref 2026',
      }),
      currency: 'EUR',
      openItems: items,
      reservations,
      holdersByIban,
      allCounterparties: allCps,
    });

    // Wrong-direction sales invoice excluded; 5 remaining.
    expect(out.total).toBe(5);
    expect(out.items.map((i) => i.itemRef)).toEqual([
      `${CP_1}:2026`, // short ref in text sorts first
      `${CP_2}:CREDIT-900`, // equal amount, earliest due date (sales credit note refund included!)
      `${CP_1}:REC-001`, // equal amount, receipt included
      `${CP_1}:INV-DUE-LATE`, // equal amount, later due date
      `${CP_1}:TAKEN-1`, // greyed, taken in full
    ]);
    const taken = out.items.find((i) => i.itemRef === `${CP_1}:TAKEN-1`);
    expect(taken?.open).toBe(0);
    expect(taken?.applied).toBe(0);
    expect(taken?.takenByDraft).toEqual({ proposalId: 'fpr_existing', entryDate: '2026-03-12' });

    // Search filters by invoice number, party name or amount.
    const byName = buildBankPayItemChoices({
      line: lineFacts({ amount: -10_000 }),
      currency: 'EUR',
      openItems: items,
      reservations,
      holdersByIban,
      allCounterparties: allCps,
      q: 'Beta',
    });
    expect(byName.items.map((i) => i.itemRef)).toEqual([`${CP_2}:CREDIT-900`]);

    const byAmount = buildBankPayItemChoices({
      line: lineFacts({ amount: -10_000 }),
      currency: 'EUR',
      openItems: items,
      reservations,
      holdersByIban,
      allCounterparties: allCps,
      q: '250,00',
    });
    expect(byAmount.items.map((i) => i.itemRef)).toEqual([`${CP_1}:2026`]);

    // Cap at PAYS_ITEM_PICKER_LIMIT (20).
    const many = Array.from({ length: 25 }, (_, i) =>
      openItem({ itemRef: `${CP_1}:MANY-${i}`, invoiceNumber: `MANY-${i}`, open: 15_000 }),
    );
    const capped = buildBankPayItemChoices({
      line: lineFacts({ amount: -10_000 }),
      currency: 'EUR',
      openItems: many,
      reservations: emptyRes,
      holdersByIban,
      allCounterparties: allCps,
    });
    expect(capped.items.length).toBe(PAYS_ITEM_PICKER_LIMIT);
    expect(capped.total).toBe(25);
  });

  it('lists the item the owner came for first when it ranks past the cap', () => {
    // Twenty-one items ranked by due date: the one To do named comes last.
    const items = Array.from({ length: 21 }, (_, i) =>
      openItem({
        itemRef: `${CP_1}:RANK-${i}`,
        invoiceNumber: `RANK-${i}`,
        open: 15_000,
        dueDate: `2026-04-${String(i + 1).padStart(2, '0')}`,
      }),
    );
    const input = {
      line: lineFacts({ amount: -10_000 }),
      currency: 'EUR',
      openItems: items,
      reservations: emptyRes,
      holdersByIban,
      allCounterparties: allCps,
    };
    const wanted = `${CP_1}:RANK-20`;
    expect(buildBankPayItemChoices(input).items.map((i) => i.itemRef)).not.toContain(wanted);
    const out = buildBankPayItemChoices({ ...input, itemRef: wanted });
    expect(out.items).toHaveLength(PAYS_ITEM_PICKER_LIMIT);
    expect(out.items[0]?.itemRef).toBe(wanted);
    expect(out.total).toBe(21);
    // One that doesn't fit the line isn't brought in.
    const away = buildBankPayItemChoices({ ...input, itemRef: `${CP_1}:NOT-OPEN` });
    expect(away.items.map((i) => i.itemRef)).not.toContain(`${CP_1}:NOT-OPEN`);
  });
});
