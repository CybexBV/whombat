import type { ProposalLine } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { BankLineRow } from './bank/views';
import type { OpenItemRow } from './booking/facts';
import { itemReservationKey, type ReservationResult } from './booking/reservations';
import type { SettledItemFacts } from './booking/settled';
import {
  draftSettledBy,
  findTodoPairs,
  type PairDossier,
  type PairWorld,
  waitingPayments,
} from './todo-pairs';

const at = new Date('2027-05-20T10:00:00Z');

/** A card payment's words, in the shape the bank writes them, for a made-up shop. */
const cardWords = (shop: string) =>
  `${shop} 16-05-2027 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;

const line = (over: Partial<BankLineRow> = {}): BankLineRow => ({
  id: 'fbl_1',
  burrowId: 'brw_1',
  statementId: 'fst_1',
  bankAccountId: 'fba_1',
  adminId: 'fad_a',
  bookingDate: '2027-05-18',
  valueDate: null,
  amount: -11_858,
  currency: 'EUR',
  counterpartyName: 'Paperclip Supplies B.V.',
  counterpartyIban: null,
  description: 'Order 462457',
  endToEndId: null,
  bankRef: null,
  transactionCount: null,
  lineHash: 'h1',
  status: 'new',
  proposalId: null,
  ignoredAt: null,
  waitingSince: null,
  providerTxId: null,
  providerRef: null,
  createdAt: at,
  updatedAt: at,
  ...over,
});

const dossier = (over: Partial<PairDossier> = {}): PairDossier => ({
  id: 'fds_1',
  administrationId: 'fad_a',
  status: 'proposed',
  kind: 'purchase_invoice',
  setAside: false,
  totalGross: 11_858,
  currency: 'EUR',
  issueDate: '2027-05-15',
  createdAt: at.toISOString(),
  counterpartyId: 'fcp_1',
  counterpartyName: 'Paperclip Supplies BV',
  counterpartyIbans: [],
  invoiceNumber: 'F-77001',
  paymentReference: null,
  ...over,
});

const item = (over: Partial<OpenItemRow> = {}): OpenItemRow => ({
  administrationId: 'fad_a',
  itemRef: 'fcp_1:F-77001',
  side: 'payable',
  counterpartyId: 'fcp_1',
  counterpartyName: 'Paperclip Supplies BV',
  invoiceNumber: 'F-77001',
  open: 11_858,
  currency: 'EUR',
  entryDate: '2027-05-15',
  original: 11_858,
  dossierId: 'fds_1',
  dueDate: null,
  documentKind: 'purchase_invoice',
  documentDate: '2027-05-15',
  documentCount: 1,
  ...over,
});

const world = (over: Partial<PairWorld> = {}): PairWorld => ({
  lines: [line()],
  counterLines: [],
  dossiers: [],
  items: [],
  reservations: undefined,
  ownAccounts: new Map(),
  bounds: new Map([['fad_a', { startDate: '2027-01-01', closedMonths: new Set<string>() }]]),
  baseCurrency: new Map([['fad_a', 'EUR']]),
  askedLineIds: new Set(),
  ibanHolders: new Map(),
  heldLineIds: new Set(),
  settled: [],
  nameHolders: new Map(),
  counterparties: [{ id: 'fcp_1', name: 'Paperclip Supplies BV' }],
  cardReceipts: new Set(),
  ...over,
});

const paidItem = (over: Partial<SettledItemFacts> = {}): SettledItemFacts => ({
  administrationId: 'fad_a',
  itemRef: 'fcp_1:F-76000',
  side: 'payable',
  counterpartyId: 'fcp_1',
  counterpartyName: 'Paperclip Supplies BV',
  counterpartyIbans: [],
  invoiceNumber: 'F-76000',
  paymentReference: null,
  currency: 'EUR',
  original: 11_858,
  lastDate: '2027-04-20',
  ...over,
});

describe('waitingPayments', () => {
  it('keeps only a payment that waits for an answer the books can take', () => {
    expect(waitingPayments(world())).toHaveLength(1);
    expect(waitingPayments(world({ lines: [line({ proposalId: 'fpp_1' })] }))).toHaveLength(0);
    expect(waitingPayments(world({ askedLineIds: new Set(['fbl_1']) }))).toHaveLength(0);
    expect(waitingPayments(world({ heldLineIds: new Set(['fbl_1']) }))).toHaveLength(0);
    expect(waitingPayments(world({ lines: [line({ transactionCount: 3 })] }))).toHaveLength(0);
    expect(waitingPayments(world({ lines: [line({ currency: 'USD' })] }))).toHaveLength(0);
    expect(waitingPayments(world({ lines: [line({ bookingDate: '2026-12-31' })] }))).toHaveLength(0);
  });
});

describe('findTodoPairs', () => {
  it('pairs a payment with an invoice not booked yet, each way', () => {
    const pairs = findTodoPairs(world({ dossiers: [dossier()] }));
    expect(pairs.ofLine.get('fbl_1')).toEqual({ kind: 'dossier', dossierId: 'fds_1' });
    expect(pairs.paymentOfDossier.get('fds_1')).toEqual({
      bankLineId: 'fbl_1',
      administrationId: 'fad_a',
      amount: -11_858,
    });
  });

  it('pairs a payment with what is open on a booked invoice, after what drafts take', () => {
    expect(findTodoPairs(world({ items: [item()] })).ofLine.get('fbl_1')).toMatchObject({
      kind: 'item',
      itemRef: 'fcp_1:F-77001',
      side: 'payable',
      open: 11_858,
    });
    const taken: ReservationResult = {
      byItem: new Map([
        [
          itemReservationKey('fad_a', 'payable', 'fcp_1:F-77001'),
          {
            adminId: 'fad_a',
            side: 'payable',
            itemRef: 'fcp_1:F-77001',
            open: 11_858,
            remaining: 0,
            reserved: 11_858,
            holders: [],
          },
        ],
      ]),
      takenByOlder: new Map(),
    };
    expect(findTodoPairs(world({ items: [item()], reservations: taken })).ofLine.size).toBe(0);
  });

  it('leaves out receipts and an item two documents share', () => {
    expect(findTodoPairs(world({ items: [item({ documentKind: 'receipt' })] })).ofLine.size).toBe(0);
    expect(findTodoPairs(world({ items: [item({ documentCount: 2 })] })).ofLine.size).toBe(0);
  });

  it('pairs a booked receipt the owner said the card paid with its card payment, by the shop', () => {
    const receipt = item({ documentKind: 'receipt', invoiceNumber: null, itemRef: 'fcp_1:~r1' });
    const card = line({ counterpartyName: null, description: cardWords('PAPERCLIP SUPPLIES UTRECHT NLD') });
    const said = new Set([`fad_a\0fcp_1:~r1`]);
    expect(
      findTodoPairs(world({ lines: [card], items: [receipt], cardReceipts: said })).ofLine.get('fbl_1'),
    ).toMatchObject({
      kind: 'item',
      itemRef: 'fcp_1:~r1',
    });
    // Not said, or another shop: no pair.
    expect(findTodoPairs(world({ lines: [card], items: [receipt] })).ofLine.size).toBe(0);
    const other = line({ counterpartyName: null, description: cardWords('VOORBEELD BAKKERIJ UTRECHT NLD') });
    expect(findTodoPairs(world({ lines: [other], items: [receipt], cardReceipts: said })).ofLine.size).toBe(
      0,
    );
  });

  it('pairs nothing for a payment that names a bill paid already', () => {
    const paid = paidItem({ itemRef: 'fcp_1:F-7700000', invoiceNumber: 'F-7700000', original: 9_000 });
    const twice = world({ lines: [line({ description: 'Factuur F-7700000' })], dossiers: [dossier()] });
    expect(findTodoPairs(twice).ofLine.size).toBe(1);
    expect(findTodoPairs({ ...twice, settled: [paid] }).ofLine.size).toBe(0);
  });

  it('pairs nothing for a second refund of a credit note refunded already', () => {
    const refund = line({ amount: 5_000, description: 'Refund CREDIT-1001' });
    const credit = dossier({ kind: 'purchase_credit_note', totalGross: 5_000, invoiceNumber: 'CREDIT-1002' });
    const twice = world({ lines: [refund], dossiers: [credit] });
    expect(findTodoPairs(twice).ofLine.size).toBe(1);
    // The refund of the first credit note took it off what is owed to the supplier: the payable side.
    const refunded = paidItem({ counterpartyId: null, invoiceNumber: 'CREDIT-1001', original: 5_000 });
    expect(findTodoPairs({ ...twice, settled: [refunded] }).ofLine.size).toBe(0);
  });

  it('pairs nothing for a direct debit the bank reversed', () => {
    const back = line({ id: 'fbl_2', amount: 11_858, bookingDate: '2027-05-21' });
    expect(findTodoPairs(world({ lines: [line(), back], dossiers: [dossier()] })).ofLine.size).toBe(0);
  });

  it('pairs nothing while the supplier has a receipt of the same amount, booked or not', () => {
    const open = item({
      itemRef: 'fcp_1:~bon1',
      invoiceNumber: null,
      documentKind: 'receipt',
      dossierId: null,
    });
    expect(findTodoPairs(world({ dossiers: [dossier()], items: [open] })).ofLine.size).toBe(0);
    const unbooked = dossier({ id: 'fds_bon', kind: 'receipt', invoiceNumber: null });
    expect(findTodoPairs(world({ dossiers: [dossier(), unbooked] })).ofLine.size).toBe(0);
  });

  it('pairs nothing for a payment a booked line of the opposite amount undid', () => {
    const back = line({ id: 'fbl_2', amount: 11_858, bookingDate: '2027-05-21', status: 'booked' });
    expect(findTodoPairs(world({ dossiers: [dossier()], counterLines: [back] })).ofLine.size).toBe(0);
    const later = { ...back, bookingDate: '2027-06-20' };
    expect(findTodoPairs(world({ dossiers: [dossier()], counterLines: [later] })).ofLine.size).toBe(1);
  });

  it('pairs nothing for a debit whose return carries no account, by the sender’s name', () => {
    const debit = line({ counterpartyIban: 'NL96ABNA0123400001' });
    const back = line({ id: 'fbl_2', amount: 11_858, bookingDate: '2027-05-21', counterpartyIban: null });
    expect(findTodoPairs(world({ lines: [debit, back], dossiers: [dossier()] })).ofLine.size).toBe(0);
  });

  it('pairs a payment under another party’s name, as bank lines compare names, only by the invoice party’s account', () => {
    const named = world({
      lines: [line({ counterpartyName: 'Voorbeeld Glas B V', description: 'Factuur F-7700001' })],
      dossiers: [dossier({ invoiceNumber: 'F-7700001' })],
    });
    expect(findTodoPairs(named).ofLine.size).toBe(1);
    const known = [...named.counterparties, { id: 'fcp_2', name: 'Voorbeeld Glas B.V.' }];
    expect(findTodoPairs({ ...named, counterparties: known }).ofLine.size).toBe(0);
  });

  it('pairs nothing the payment’s own check would hold for a look: another party’s name and a short number', () => {
    const glass = world({
      lines: [line({ counterpartyName: 'Voorbeeld Glas Holding', description: 'F-77001' })],
      dossiers: [dossier()],
    });
    expect(findTodoPairs(glass).ofLine.size).toBe(1);
    const known = [...glass.counterparties, { id: 'fcp_2', name: 'Voorbeeld Glas' }];
    expect(findTodoPairs({ ...glass, counterparties: known }).ofLine.size).toBe(0);
  });

  it('pairs a bill of an amount its supplier was paid before only with a payment that names it', () => {
    const recurs = world({ dossiers: [dossier()], settled: [paidItem()] });
    expect(findTodoPairs(recurs).ofLine.size).toBe(0);
    const naming = { ...recurs, lines: [line({ description: 'Factuur F-77001' })] };
    expect(findTodoPairs(naming).ofLine.get('fbl_1')).toEqual({ kind: 'dossier', dossierId: 'fds_1' });
  });

  it('pairs nothing when an invoice and a booked one of the same price could both be the one', () => {
    const pairs = findTodoPairs(world({ dossiers: [dossier({ id: 'fds_2' })], items: [item()] }));
    expect(pairs.ofLine.size).toBe(0);
  });
});

describe('draftSettledBy', () => {
  const pl = (debit: number, credit: number, itemRef: string | null): ProposalLine => ({
    accountCode: itemRef ? '1600' : '4000',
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
    itemRef,
    documentId: null,
    bankLineId: null,
  });

  it('holds when booking the draft leaves exactly what the payment settles open', () => {
    const draft = { bankLineId: null, lines: [pl(11_858, 0, null), pl(0, 11_858, 'fcp_1:F-77001')] };
    expect(draftSettledBy(draft, 'purchase_invoice', -11_858)).toBe(true);
    expect(draftSettledBy(draft, 'purchase_invoice', -11_000)).toBe(false);
    expect(draftSettledBy(draft, 'purchase_invoice', 11_858)).toBe(false);
    expect(draftSettledBy({ ...draft, bankLineId: 'fbl_1' }, 'purchase_invoice', -11_858)).toBe(false);
  });
});
