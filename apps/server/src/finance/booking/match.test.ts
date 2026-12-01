import type { BankLineFacts, OpenItemFacts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { bankCostsLines, decideBankLine, lessPending, looksLikeBankCosts } from './match';

const line = (over: Partial<BankLineFacts>): BankLineFacts => ({
  id: 'fbl_line',
  amount: -1500,
  currency: 'EUR',
  bookingDate: '2027-02-03',
  counterpartyName: null,
  counterpartyIban: null,
  description: '',
  endToEndId: null,
  ...over,
});

const item = (over: Partial<OpenItemFacts>): OpenItemFacts => ({
  itemRef: 'fcp_acme:2027-001',
  side: 'payable',
  counterpartyId: 'fcp_acme',
  counterpartyName: 'Acme Supplies B.V.',
  invoiceNumber: '2027-001',
  open: 12100,
  currency: 'EUR',
  counterpartyIbans: ['NL02RABO0123456789'],
  ...over,
});

describe('bank costs', () => {
  it('takes money out with a fee’s words and no counterparty account as costs', () => {
    expect(looksLikeBankCosts(line({ description: 'Kosten betaalverkeer januari' }))).toBe(true);
    expect(looksLikeBankCosts(line({ counterpartyName: 'Service fee' }))).toBe(true);
  });

  it('never takes money in, a paid supplier, or other words as costs', () => {
    expect(looksLikeBankCosts(line({ amount: 1500, description: 'Kosten' }))).toBe(false);
    expect(looksLikeBankCosts(line({ description: 'Kosten', counterpartyIban: 'NL02RABO0123456789' }))).toBe(
      false,
    );
    expect(looksLikeBankCosts(line({ description: 'Huur februari' }))).toBe(false);
  });

  it('books costs on the costs account against the bank, the other way round when given back', () => {
    const out = bankCostsLines({
      line: line({ description: 'Bankkosten' }),
      bankAccountCode: '1100',
      costsAccountCode: '4900',
      costsVatCode: 'nl_exempt',
    });
    expect(out.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode, l.vatBase])).toEqual([
      ['1100', 0, 1500, null, null],
      ['4900', 1500, 0, 'nl_exempt', 1500],
    ]);
    const back = bankCostsLines({
      line: line({ amount: 300, description: 'Kosten terug' }),
      bankAccountCode: '1100',
      costsAccountCode: '4900',
      costsVatCode: null,
    });
    expect(back.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([
      ['1100', 300, 0],
      ['4900', 0, 300],
    ]);
  });
});

describe('what to do with a line', () => {
  it('pays its own administration’s item first', () => {
    const own = [item({})];
    const decided = decideBankLine(
      line({ amount: -12100, description: 'Factuur 2027-001', counterpartyIban: 'NL02RABO0123456789' }),
      own,
      [item({ itemRef: 'fcp_acme:2027-009', invoiceNumber: '2027-009' })],
    );
    expect(decided).toMatchObject({ kind: 'item', item: { itemRef: 'fcp_acme:2027-001' } });
  });

  it('takes a part payment of an item named in the description', () => {
    const decided = decideBankLine(line({ amount: -5000, description: 'Deel factuur 2027-001' }), [item({})]);
    expect(decided).toMatchObject({ kind: 'item', match: { strength: 'strong' } });
  });

  it('takes a fee’s words over another administration’s item the line doesn’t name', () => {
    const decided = decideBankLine(line({ description: 'Kosten pakket' }), [], [item({ open: 1500 })]);
    expect(decided.kind).toBe('bank_costs');
  });

  it('asks the owner when a fee’s words come with another administration’s invoice the line names', () => {
    const both = line({ description: 'Kosten factuur 2027-001' });
    expect(looksLikeBankCosts(both)).toBe(true);
    expect(decideBankLine(both, [], [item({ open: 1500 })])).toMatchObject({
      kind: 'other_administration',
      item: { itemRef: 'fcp_acme:2027-001' },
    });
  });

  it('points at another administration only on a sure match', () => {
    const paid = line({ amount: -12100, description: 'Factuur 2027-001' });
    expect(decideBankLine(paid, [], [item({})])).toMatchObject({ kind: 'other_administration' });
    // A name and an amount are not enough to say another administration's invoice was paid.
    const vague = line({ amount: -12100, counterpartyName: 'Acme Supplies B.V.', description: 'Betaling' });
    expect(decideBankLine(vague, [], [item({})]).kind).toBe('none');
  });

  it('names the item that scored, when two businesses have one with the same reference', () => {
    type Item = OpenItemFacts & { administrationId: string };
    const at = (administrationId: string, open: number): Item => ({ ...item({ open }), administrationId });
    // The same supplier and invoice number in two businesses; the payment is exactly the second one's amount.
    const others = [at('fad_holding', 5000), at('fad_trading', 12100)];
    const decided = decideBankLine(line({ amount: -12100, description: 'Factuur 2027-001' }), [], others);
    expect(decided).toMatchObject({
      kind: 'other_administration',
      item: { administrationId: 'fad_trading', open: 12100 },
    });
    // A counterparty that is a customer too: the payment in pays the receivable, not the payable.
    const both = [item({ side: 'payable' }), item({ side: 'receivable' })];
    const paidIn = decideBankLine(line({ amount: 12100, description: 'Factuur 2027-001' }), both);
    expect(paidIn).toMatchObject({ kind: 'item', item: { side: 'receivable' } });
  });

  it('never asks another business about a foreign line that only has the same integer and IBAN', () => {
    // 12100 yen from the supplier's IBAN against a €121.00 invoice elsewhere: no reference, so nothing to ask.
    const yen = line({ amount: -12100, currency: 'JPY', counterpartyIban: 'NL02RABO0123456789' });
    expect(decideBankLine(yen, [item({})]).kind).toBe('none');
    expect(decideBankLine(yen, [], [item({})]).kind).toBe('none');
  });

  it('leaves two equally good items to the owner', () => {
    const decided = decideBankLine(line({ amount: -12100, counterpartyIban: 'NL02RABO0123456789' }), [
      item({}),
      item({ itemRef: 'fcp_acme:2027-002', invoiceNumber: '2027-002' }),
    ]);
    expect(decided).toMatchObject({ kind: 'none' });
    if (decided.kind === 'none') expect(decided.candidates).toHaveLength(2);
  });
});

describe('items while drafts wait', () => {
  it('takes off what drafts already settle, and leaves the read figures alone', () => {
    const read = [item({}), item({ itemRef: 'fcp_acme:2027-002', open: 500 })];
    const seen = lessPending(read, new Map([['fcp_acme:2027-001', 2100]]));
    expect(seen.map((i) => i.open)).toEqual([10000, 500]);
    expect(read[0]?.open).toBe(12100);
    expect(seen[1]).not.toBe(read[1]);
  });
});
