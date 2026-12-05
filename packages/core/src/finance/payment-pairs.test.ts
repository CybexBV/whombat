import { describe, expect, it } from 'vitest';
import {
  collectedByProvider,
  type PairInvoiceFacts,
  type PairPaymentFacts,
  payeeName,
  paymentFits,
  paymentPairs,
} from './payment-pairs.js';

const payment = (over: Partial<PairPaymentFacts> = {}): PairPaymentFacts => ({
  id: 'fbl_1',
  administrationId: 'fad_a',
  amount: -11858,
  currency: 'EUR',
  bookingDate: '2027-05-18',
  counterpartyName: 'Paperclip Supplies B.V. via Stichting Mollie Payments',
  counterpartyIban: 'NL91ABNA0417164300',
  description: '8294c15e 8152855046825808 Order 462457',
  endToEndId: null,
  ...over,
});

const invoice = (over: Partial<PairInvoiceFacts> = {}): PairInvoiceFacts => ({
  id: 'fds_1',
  administrationId: 'fad_a',
  kind: 'purchase_invoice',
  amount: 11858,
  currency: 'EUR',
  date: '2027-05-18',
  counterpartyId: 'fcp_1',
  counterpartyName: 'Paperclip Supplies BV',
  counterpartyIbans: [],
  invoiceNumber: 'F-77001',
  paymentReference: null,
  ...over,
});

describe('paymentFits', () => {
  it('fits a payment of exactly the invoice by the same party’s name', () => {
    expect(paymentFits(payment(), invoice())).toBe(true);
  });

  it('fits a nameless card payment by its shop, dated by the card’s day', () => {
    const card = payment({
      counterpartyName: null,
      counterpartyIban: null,
      bookingDate: '2027-07-19',
      description:
        'PAPERCLIP SUPPLIES UTRECHT NLD 17-07-2027 22:04 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I1',
      endToEndId: null,
    });
    // The card was used on 17 July, 60 days after an invoice of 18 May, though the bank booked it on the 19th.
    expect(paymentFits(card, invoice({ date: '2027-05-18' }))).toBe(true);
    // A transfer booked that day is two days late for it.
    expect(
      paymentFits(
        { ...card, counterpartyName: 'Paperclip Supplies', description: 'Order 462457' },
        invoice({ date: '2027-05-18' }),
      ),
    ).toBe(false);
    // A shop that isn't the invoice's tells nothing: no pair on the amount alone.
    expect(paymentFits(card, invoice({ date: '2027-07-17', counterpartyName: 'Another Shop BV' }))).toBe(
      false,
    );
  });

  it('needs the exact amount, the right way and in the same currency', () => {
    expect(paymentFits(payment({ amount: -11857 }), invoice())).toBe(false);
    expect(paymentFits(payment({ amount: 11858 }), invoice())).toBe(false);
    expect(paymentFits(payment({ currency: 'USD' }), invoice())).toBe(false);
  });

  it('turns the money around for credit notes, sales and an invoice for less than nothing', () => {
    expect(paymentFits(payment({ amount: 11858 }), invoice({ kind: 'purchase_credit_note' }))).toBe(true);
    expect(paymentFits(payment({ amount: 11858 }), invoice({ kind: 'sales_invoice' }))).toBe(true);
    expect(paymentFits(payment(), invoice({ kind: 'sales_credit_note' }))).toBe(true);
    expect(paymentFits(payment({ amount: 11858 }), invoice({ amount: -11858 }))).toBe(true);
  });

  it('pairs no credit note read below zero', () => {
    expect(paymentFits(payment(), invoice({ kind: 'purchase_credit_note', amount: -11858 }))).toBe(false);
    expect(
      paymentFits(payment({ amount: 11858 }), invoice({ kind: 'sales_credit_note', amount: -11858 })),
    ).toBe(false);
  });

  it('never pairs a receipt', () => {
    expect(paymentFits(payment(), invoice({ kind: 'receipt' }))).toBe(false);
  });

  it('takes the payment from two weeks before to sixty days after the invoice’s date, and needs that date', () => {
    expect(paymentFits(payment({ bookingDate: '2027-05-04' }), invoice())).toBe(true);
    expect(paymentFits(payment({ bookingDate: '2027-05-03' }), invoice())).toBe(false);
    expect(paymentFits(payment({ bookingDate: '2027-07-17' }), invoice())).toBe(true);
    expect(paymentFits(payment({ bookingDate: '2027-07-18' }), invoice())).toBe(false);
    expect(paymentFits(payment(), invoice({ date: null }))).toBe(false);
  });

  it('needs the same party: another name or another known account never fits on the amount alone', () => {
    expect(paymentFits(payment({ counterpartyName: 'Gemeente Voorbeeld' }), invoice())).toBe(false);
    expect(paymentFits(payment({ counterpartyName: null }), invoice())).toBe(false);
    expect(
      paymentFits(
        payment({ counterpartyName: 'Someone Else', counterpartyIban: 'NL91ABNA0417164300' }),
        invoice({ counterpartyIbans: ['NL91ABNA0417164300'] }),
      ),
    ).toBe(true);
    // The invoice's number in full fits whatever name a payment provider collects under.
    expect(
      paymentFits(
        payment({ counterpartyName: 'Stichting Mollie Payments', description: 'Order F-77001' }),
        invoice(),
      ),
    ).toBe(true);
    // An account another supplier is known by is another supplier, whatever the words say.
    expect(paymentFits(payment({ ibanHolderIds: ['fcp_2'] }), invoice())).toBe(false);
  });

  it('keeps a business’s payment to its own invoices, and lets an invoice in no business take any', () => {
    expect(paymentFits(payment({ administrationId: 'fad_b' }), invoice())).toBe(false);
    expect(paymentFits(payment({ administrationId: 'fad_b' }), invoice({ administrationId: null }))).toBe(
      true,
    );
  });
});

describe('paymentPairs', () => {
  it('pairs a payment and an invoice that fit each other only', () => {
    const pairs = paymentPairs([payment()], [invoice()]);
    expect(pairs.invoiceOf.get('fbl_1')).toBe('fds_1');
    expect(pairs.paymentOf.get('fds_1')).toBe('fbl_1');
  });

  it('pairs nothing when two invoices of the same price could be the one', () => {
    const pairs = paymentPairs([payment()], [invoice(), invoice({ id: 'fds_2', invoiceNumber: 'F-77002' })]);
    expect(pairs.invoiceOf.size).toBe(0);
    expect(pairs.paymentOf.size).toBe(0);
  });

  it('pairs nothing when two payments could be the one, and leaves other pairs as they are', () => {
    const pairs = paymentPairs(
      [payment(), payment({ id: 'fbl_2' }), payment({ id: 'fbl_3', amount: -3835 })],
      [invoice(), invoice({ id: 'fds_3', amount: 3835, invoiceNumber: 'F-77003' })],
    );
    expect([...pairs.invoiceOf]).toEqual([['fbl_3', 'fds_3']]);
  });

  it('pairs nothing with a payment that names another of the party’s invoices', () => {
    // A part payment of a bigger invoice, the same amount as another of the supplier's.
    const bigger = invoice({ id: 'fds_big', amount: 23_716, invoiceNumber: 'INV-700100' });
    const part = payment({ description: 'Part payment INV-700100', counterpartyIban: null });
    expect(paymentPairs([part], [invoice(), bigger]).invoiceOf.size).toBe(0);
    expect(paymentPairs([payment({ counterpartyIban: null })], [invoice(), bigger]).invoiceOf.size).toBe(1);
  });

  it('pairs a payment under another known party’s name only by the invoice party’s own account', () => {
    // The line names F-77001, which another supplier's invoice also has; its name is a known cleaning company's.
    const cleaner = payment({
      counterpartyName: 'Voorbeeld Schoonmaak B.V.',
      counterpartyIban: 'NL02ABNA0123400003',
      description: 'Factuur F-77001',
      nameHolderIds: ['fcp_clean'],
    });
    expect(paymentFits(cleaner, invoice())).toBe(false);
    expect(paymentFits(cleaner, invoice({ counterpartyIbans: ['NL02ABNA0123400003'] }))).toBe(true);
    expect(paymentFits({ ...cleaner, nameHolderIds: ['fcp_1'] }, invoice())).toBe(true);
    // Two firms of that name: only the invoice party's own account says which one paid.
    expect(paymentFits({ ...cleaner, nameHolderIds: ['fcp_1', 'fcp_2'] }, invoice())).toBe(false);
    // A name that contains another party's, as bank lines compare names, is that party's too, also when it matches
    // the invoice party's as well (“Voorbeeld Print Holding B V” contains both firms' names).
    expect(paymentFits({ ...cleaner, nameHolderIds: [], nameMatchIds: ['fcp_clean'] }, invoice())).toBe(
      false,
    );
    expect(
      paymentFits({ ...cleaner, nameHolderIds: [], nameMatchIds: ['fcp_clean', 'fcp_1'] }, invoice()),
    ).toBe(false);
    expect(paymentFits({ ...cleaner, nameHolderIds: [], nameMatchIds: ['fcp_1'] }, invoice())).toBe(true);
  });

  it('takes an exact name over a name that only contains the invoice party’s', () => {
    // “Voorbeeld Print Holding” is a party of its own, though its name contains “Voorbeeld Print”.
    const holding = payment({
      counterpartyName: 'Voorbeeld Print Holding',
      counterpartyIban: null,
      description: 'Factuur F-77001',
      nameHolderIds: ['fcp_holding'],
      nameMatchIds: ['fcp_holding', 'fcp_1'],
    });
    expect(paymentFits(holding, invoice({ counterpartyName: 'Voorbeeld Print' }))).toBe(false);
    expect(
      paymentFits(
        holding,
        invoice({ counterpartyId: 'fcp_holding', counterpartyName: 'Voorbeeld Print Holding' }),
      ),
    ).toBe(true);
  });

  it('reads a payment a provider collected by the shop’s name before “via”, never by the provider’s', () => {
    // Mollie's own fee invoice, with the account Mollie collects through.
    const mollie = invoice({
      id: 'fds_mollie',
      counterpartyId: 'fcp_mollie',
      counterpartyName: 'Stichting Mollie Payments',
      counterpartyIbans: ['NL91ABNA0417164300'],
      invoiceNumber: 'MOL-2027-01',
    });
    const shop = payment({ counterpartyName: 'Voorbeeld Shop B.V. via Stichting Mollie Payments' });
    expect(paymentFits(shop, mollie)).toBe(false);
    expect(paymentFits(shop, invoice({ counterpartyName: 'Voorbeeld Shop B.V.' }))).toBe(true);
  });

  it('fits a payment from an account several parties hold only by its name or a reference', () => {
    // A factoring firm's account, known for two suppliers.
    const factor = payment({
      counterpartyName: 'Voorbeeld Factoring B.V.',
      counterpartyIban: 'NL02ABNA0123400003',
      description: 'Betaling',
      ibanHolderIds: ['fcp_1', 'fcp_2'],
    });
    const owned = invoice({ counterpartyIbans: ['NL02ABNA0123400003'] });
    expect(paymentFits(factor, owned)).toBe(false);
    expect(paymentFits({ ...factor, description: 'Factuur F-77001' }, owned)).toBe(true);
    expect(paymentFits({ ...factor, ibanHolderIds: ['fcp_1'] }, owned)).toBe(true);
  });

  it('pairs nothing with a payment that names two of the invoices it fits', () => {
    const glass = invoice({
      id: 'fds_glass',
      counterpartyId: 'fcp_glass',
      counterpartyName: 'Voorbeeld Glas B.V.',
      invoiceNumber: 'VG-1',
      paymentReference: 'VG-98765',
    });
    const both = payment({
      counterpartyName: 'Voorbeeld Bank',
      counterpartyIban: null,
      description: 'F-77001 VG-98765',
    });
    expect(paymentFits(both, invoice())).toBe(true);
    expect(paymentFits(both, glass)).toBe(true);
    expect(paymentPairs([both], [invoice(), glass]).invoiceOf.size).toBe(0);
  });

  it('counts an invoice in no business against every business’s payments', () => {
    const pairs = paymentPairs(
      [payment(), payment({ id: 'fbl_2', administrationId: 'fad_b' })],
      [invoice({ administrationId: null })],
    );
    expect(pairs.paymentOf.size).toBe(0);
  });

  describe('one supplier’s bills of the same amount', () => {
    const fee = (id: string, date: string) =>
      invoice({
        id,
        date,
        amount: 605,
        invoiceNumber: `PE-${date.replaceAll('-', '')}`,
        counterpartyName: 'Payroll Example B.V.',
      });
    const debit = (id: string, bookingDate: string) =>
      payment({
        id,
        bookingDate,
        amount: -605,
        counterpartyName: 'Payroll Example B.V.',
        counterpartyIban: null,
        description: 'Incasso',
      });
    const bills = [fee('fds_aug', '2027-08-12'), fee('fds_sep', '2027-09-11'), fee('fds_oct', '2027-10-13')];

    it('pairs each payment that names its bill, and leaves a payment that names none unpaired', () => {
      const pairs = paymentPairs(
        [
          { ...debit('fbl_aug', '2027-09-15'), description: 'Incasso factuur PE-20270812' },
          { ...debit('fbl_sep', '2027-10-13'), description: 'Incasso factuur PE-20270911' },
          debit('fbl_oct', '2027-11-09'),
        ],
        bills,
      );
      expect(Object.fromEntries(pairs.invoiceOf)).toEqual({ fbl_aug: 'fds_aug', fbl_sep: 'fds_sep' });
    });

    it('pairs none of them in date order when no payment names its bill', () => {
      expect(
        paymentPairs(
          [debit('fbl_oct', '2027-11-09'), debit('fbl_aug', '2027-09-15'), debit('fbl_sep', '2027-10-13')],
          bills,
        ).invoiceOf.size,
      ).toBe(0);
    });

    it('pairs nothing when a bill was skipped, so no payment shifts to the next one', () => {
      // August's bill went unpaid; September's and October's payments must not pair with August and September.
      expect(
        paymentPairs([debit('fbl_sep', '2027-09-15'), debit('fbl_oct', '2027-10-13')], bills.slice(0, 2))
          .invoiceOf.size,
      ).toBe(0);
    });

    it('pairs a lone bill that recurs only with a payment that names it', () => {
      // July's bill was paid, September's isn't in yet: September's payment fits only August's open bill.
      const paidJuly = { ...fee('fds_jul', '2027-07-12'), paid: true };
      const august = fee('fds_aug', '2027-08-12');
      expect(paymentPairs([debit('fbl_sep', '2027-09-15')], [paidJuly, august]).invoiceOf.size).toBe(0);
      const naming = { ...debit('fbl_aug', '2027-09-15'), description: 'Incasso PE-20270812' };
      expect(Object.fromEntries(paymentPairs([naming], [paidJuly, august]).invoiceOf)).toEqual({
        fbl_aug: 'fds_aug',
      });
    });

    it('sets no bill apart by a reference the others lack', () => {
      // A customer number read as August's payment reference only: September's payment names it too.
      const august = { ...fee('fds_aug', '2027-08-12'), paymentReference: '1234567' };
      const september = fee('fds_sep', '2027-09-11');
      const payment = { ...debit('fbl_sep', '2027-09-15'), description: 'Klant 1234567 termijn sep' };
      expect(paymentPairs([payment], [august, september]).invoiceOf.size).toBe(0);
    });

    it('counts a bill by what it came to, also one paid in part, and one nobody is known to have sent', () => {
      const august = fee('fds_aug', '2027-08-12');
      // An older bill of the same amount, 105 of it paid: what is left open is less.
      const partPaid = { ...fee('fds_jul', '2027-07-12'), amount: 500, billed: 605 };
      expect(paymentPairs([debit('fbl_sep', '2027-09-15')], [partPaid, august]).invoiceOf.size).toBe(0);
      // An open receipt of the same amount whose sender isn't known.
      const receipt = {
        ...fee('fds_bon', '2027-08-20'),
        counterpartyId: null,
        invoiceNumber: null,
        paid: true,
      };
      expect(paymentPairs([debit('fbl_sep', '2027-09-15')], [receipt, august]).invoiceOf.size).toBe(0);
      expect(
        paymentPairs([debit('fbl_sep', '2027-09-15')], [{ ...receipt, administrationId: 'fad_b' }, august])
          .invoiceOf.size,
      ).toBe(1);
    });

    it('sets no bill apart from one whose reference names nothing', () => {
      const august = { ...fee('fds_aug', '2027-08-12'), paymentReference: 'KLANT12345' };
      const september = { ...fee('fds_sep', '2027-09-11'), paymentReference: 'nvt' };
      const payment = { ...debit('fbl_sep', '2027-09-15'), description: 'KLANT12345 termijn sep' };
      expect(paymentPairs([payment], [august, september]).invoiceOf.size).toBe(0);
    });

    it('weighs only the payment’s own business’s bills for what recurs', () => {
      const paidElsewhere = { ...fee('fds_jul', '2027-07-12'), administrationId: 'fad_b', paid: true };
      const august = fee('fds_aug', '2027-08-12');
      expect(paymentPairs([debit('fbl_sep', '2027-09-15')], [paidElsewhere, august]).invoiceOf.size).toBe(1);
    });

    it('counts no bill of nothing as one that recurs', () => {
      // Two credit notes whose items came to nothing as read: neither holds back the other's refund.
      const note = (id: string, amount: number, invoiceNumber: string): PairInvoiceFacts =>
        invoice({
          id,
          kind: 'purchase_credit_note',
          amount,
          billed: 0,
          invoiceNumber,
          date: '2027-08-20',
          counterpartyName: 'Payroll Example B.V.',
        });
      const refund = { ...debit('fbl_cn', '2027-09-01'), amount: 605 };
      expect(
        paymentPairs([refund], [note('fds_cn1', 605, 'CN-1'), note('fds_cn2', 990, 'CN-2')]).invoiceOf.size,
      ).toBe(1);
    });

    it('pairs nothing when a payment names two of the bills', () => {
      expect(
        paymentPairs(
          [{ ...debit('fbl_aug', '2027-09-15'), description: 'PE-20270812 PE-20270911' }],
          [fee('fds_aug', '2027-08-12'), fee('fds_sep', '2027-09-11')],
        ).invoiceOf.size,
      ).toBe(0);
    });
  });
});

describe('payeeName', () => {
  it('takes the shop’s name before “via”, else the whole name', () => {
    expect(payeeName('Allekabels B.V. via Stichting Mollie Payments')).toBe('Allekabels B.V.');
    expect(payeeName('Stichting Mollie Payments')).toBe('Stichting Mollie Payments');
    expect(payeeName('Via Voorbeeld B.V.')).toBe('Via Voorbeeld B.V.');
    expect(payeeName(null)).toBe(null);
  });
});

describe('collectedByProvider', () => {
  it('tells a payment provider collecting for a shop from the shop itself', () => {
    expect(collectedByProvider('Paperclip Supplies B.V. via Stichting Mollie Payments')).toBe(true);
    expect(collectedByProvider('Stripe Technology Europe Ltd')).toBe(true);
    expect(collectedByProvider('Stichting Derdengelden Example')).toBe(true);
    expect(collectedByProvider('SumUp Payments Limited')).toBe(true);
    expect(collectedByProvider('Paperclip Supplies B.V.')).toBe(false);
    expect(collectedByProvider(null)).toBe(false);
  });
});
