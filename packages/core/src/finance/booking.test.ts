import { describe, expect, it } from 'vitest';
import { type InvoiceFields, ProposalLine, type VatCode } from '../domain/finance.js';
import {
  type BankLineFacts,
  type BookingAccount,
  type BookingCounterparty,
  bestBankMatch,
  buildInvoiceProposal,
  buildMemorialLines,
  buildPaymentProposal,
  fxMisfits,
  type InvoiceBookingInput,
  itemRefFor,
  type OpenItemFacts,
  openAmountOf,
  proposalLine,
  proposalProblems,
  reverseChargeMisfits,
  reverseChargePair,
  scoreBankMatch,
  settlesPastOpen,
  signedAmount,
  withReverseChargeVat,
} from './booking.js';
import { emptyInvoiceFields } from './fields.js';
import { ALL_NON_PURCHASE_ROLES, vatItemFromLedgerLine, vatLineMisfits, vatReturn } from './vat-nl.js';

const account = (
  code: string,
  type: BookingAccount['type'],
  role: BookingAccount['role'] = null,
): BookingAccount => ({
  code,
  type,
  role,
  activeFrom: null,
  activeUntil: null,
});

const ACCOUNTS: BookingAccount[] = [
  account('1100', 'asset', 'bank'),
  account('1300', 'asset', 'receivables'),
  account('1600', 'liability', 'payables'),
  account('1510', 'liability', 'vat_payable'),
  account('1520', 'asset', 'vat_receivable'),
  account('1530', 'liability', 'vat_reverse_charge'),
  account('2000', 'liability', 'suspense'),
  account('8990', 'expense', 'rounding'),
  account('4500', 'expense'),
  account('8000', 'revenue'),
  account('0400', 'asset'),
];

const SUPPLIER: BookingCounterparty = {
  id: 'fcp_acmesupplies1',
  name: 'Acme Supplies B.V.',
  defaultAccountCode: '4500',
  defaultVatCode: null,
};

const CUSTOMER: BookingCounterparty = {
  id: 'fcp_customer00001',
  name: 'Example Trading B.V.',
  defaultAccountCode: '8000',
  defaultVatCode: null,
};

function fields(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    invoiceNumber: 'INV-2027-001',
    issueDate: '2027-01-12',
    currency: 'EUR',
    supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.', vatId: 'NL000099991B11' },
    totalNet: 15000,
    totalVat: 2550,
    totalGross: 17550,
    vat: [
      { vatCode: null, rate: '21', base: 10000, vat: 2100 },
      { vatCode: null, rate: '9', base: 5000, vat: 450 },
    ],
    ...overrides,
  };
}

const book = (input: Partial<InvoiceBookingInput> = {}) =>
  buildInvoiceProposal({
    kind: 'purchase_invoice',
    fields: fields(),
    accounts: ACCOUNTS,
    baseCurrency: 'EUR',
    counterparty: SUPPLIER,
    documentId: 'fdc_document00001',
    ...input,
  });

/** The lines as `[account, debit, credit, vatCode]`, the facts a booking is about. */
const brief = (lines: readonly ProposalLine[]) =>
  lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode]);

const balanced = (lines: readonly ProposalLine[]) =>
  lines.reduce((a, l) => a + l.debit, 0) === lines.reduce((a, l) => a + l.credit, 0);

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error(`not built: ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
}

describe('a purchase invoice', () => {
  it('debits the expense and input VAT per rate and credits the payable as an open item', () => {
    const result = ok(book());
    expect(result.kind).toBe('purchase');
    expect(result.entryDate).toBe('2027-01-12');
    expect(brief(result.lines)).toEqual([
      ['4500', 10000, 0, 'nl_high'],
      ['1520', 2100, 0, 'nl_high'],
      ['4500', 5000, 0, 'nl_low'],
      ['1520', 450, 0, 'nl_low'],
      ['1600', 0, 17550, null],
    ]);
    const payable = result.lines.at(-1);
    expect(payable).toMatchObject({ itemRef: 'fcp_acmesupplies1:INV2027001', counterpartyId: SUPPLIER.id });
    expect(result.lines.every((l) => l.documentId === 'fdc_document00001')).toBe(true);
    expect(result.lines.every((l) => ProposalLine.safeParse(l).success)).toBe(true);
    expect(result.notes).toEqual([]);
    expect(
      proposalProblems({ lines: result.lines, entryDate: result.entryDate, accounts: ACCOUNTS }),
    ).toEqual([]);
  });

  it('books the reverse of a credit note against the invoice it corrects', () => {
    const result = ok(
      book({
        kind: 'purchase_credit_note',
        fields: fields({
          documentType: 'credit_note',
          invoiceNumber: 'CN-7',
          creditedInvoiceNumber: 'INV-2027-001',
        }),
      }),
    );
    expect(result.kind).toBe('credit_note');
    expect(brief(result.lines)).toEqual([
      ['4500', 0, 10000, 'nl_high'],
      ['1520', 0, 2100, 'nl_high'],
      ['4500', 0, 5000, 'nl_low'],
      ['1520', 0, 450, 'nl_low'],
      ['1600', 17550, 0, null],
    ]);
    expect(result.lines.at(-1)?.itemRef).toBe('fcp_acmesupplies1:INV2027001');
    expect(result.lines[0]?.vatBase).toBe(-10000);
  });

  it('books a linked credit note on its invoice’s item, whatever number it names', () => {
    const credit = fields({
      documentType: 'credit_note',
      invoiceNumber: 'CRN/9',
      creditedInvoiceNumber: 'INV-2027-001',
    });
    const linked = ok(
      book({ kind: 'purchase_credit_note', fields: credit, creditedItemRef: 'fcp_acmesupplies1:INV2027002' }),
    );
    expect(linked.lines.filter((l) => l.itemRef).map((l) => [l.accountCode, l.itemRef])).toEqual([
      ['1600', 'fcp_acmesupplies1:INV2027002'],
    ]);
    // The number stays the credit note's own; an invoice ignores a link.
    expect(linked.invoiceNumber).toBe('CRN/9');
    const invoice = ok(
      book({ kind: 'purchase_invoice', fields: fields(), creditedItemRef: 'fcp_acmesupplies1:INV2027002' }),
    );
    expect(invoice.lines.at(-1)?.itemRef).toBe('fcp_acmesupplies1:INV2027001');
  });

  it('refuses a credit note whose amounts carry a minus sign, which would book it as an invoice', () => {
    const minus = fields({
      documentType: 'credit_note',
      invoiceNumber: 'CN-8',
      totalNet: -15000,
      totalVat: -2550,
      totalGross: -17550,
      vat: [
        { vatCode: null, rate: '21', base: -10000, vat: -2100 },
        { vatCode: null, rate: '9', base: -5000, vat: -450 },
      ],
    });
    expect(book({ kind: 'purchase_credit_note', fields: minus })).toMatchObject({
      ok: false,
      missing: ['amounts'],
    });
    // An invoice may come to less than nothing: only a credit note turns its amounts round.
    expect(book({ fields: minus }).ok).toBe(true);
  });

  it('books reverse charge as VAT due and input VAT at once', () => {
    const eu = fields({
      supplier: { ...fields().supplier, vatId: 'DE000099998', address: null },
      totalVat: 0,
      totalGross: 10000,
      totalNet: 10000,
      vat: [{ vatCode: 'eu_services', rate: '0', base: 10000, vat: 0 }],
    });
    const result = ok(book({ fields: eu, reverseChargeRate: '21' }));
    expect(brief(result.lines)).toEqual([
      ['4500', 10000, 0, 'eu_services'],
      ['1520', 2100, 0, 'eu_services'],
      ['1530', 0, 2100, 'eu_services'],
      ['1600', 0, 10000, null],
    ]);
    expect(result.lines[1]?.vatRate).toBe('21');
  });

  it('leaves reverse charge for review when no rate is known', () => {
    const eu = fields({
      totalVat: 0,
      totalGross: 10000,
      totalNet: 10000,
      vat: [{ vatCode: 'eu_services', rate: '0', base: 10000, vat: 0 }],
    });
    const result = ok(book({ fields: eu }));
    expect(brief(result.lines)).toEqual([
      ['4500', 10000, 0, 'review'],
      ['1600', 0, 10000, null],
    ]);
    expect(result.notes).toContain('vat_review');
    expect(
      proposalProblems({ lines: result.lines, entryDate: result.entryDate, accounts: ACCOUNTS }),
    ).toEqual(['vat_review']);
  });

  it('uses the counterparty’s VAT code, and reviews what it can’t place', () => {
    const zero = fields({
      totalVat: 0,
      totalGross: 10000,
      totalNet: 10000,
      vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
    });
    expect(ok(book({ fields: zero })).lines[0]?.vatCode).toBe('review');
    expect(
      ok(book({ fields: zero, counterparty: { ...SUPPLIER, defaultVatCode: 'nl_exempt' } })).lines[0]
        ?.vatCode,
    ).toBe('nl_exempt');
    // A German supplier’s own 19% is not Dutch input VAT.
    const german = fields({
      supplier: { ...fields().supplier, vatId: 'DE000099998' },
      totalVat: 1900,
      totalGross: 11900,
      totalNet: 10000,
      vat: [{ vatCode: null, rate: '19', base: 10000, vat: 1900 }],
    });
    expect(brief(ok(book({ fields: german })).lines)).toEqual([
      ['4500', 10000, 0, 'review'],
      ['1520', 1900, 0, 'review'],
      ['1600', 0, 11900, null],
    ]);
  });

  it('takes the rate the invoice names over the code the counterparty taught', () => {
    // A supplier last booked at 21% sends an invoice at 9%: as read, a PDF leaves the code blank.
    const low = fields({
      totalNet: 10000,
      totalVat: 900,
      totalGross: 10900,
      vat: [{ vatCode: null, rate: '9', base: 10000, vat: 900 }],
    });
    const learned = { ...SUPPLIER, defaultVatCode: 'nl_high' as const };
    const own = ok(book({ fields: low, counterparty: learned }));
    expect(brief(own.lines)).toEqual([
      ['4500', 10000, 0, 'nl_low'],
      ['1520', 900, 0, 'nl_low'],
      ['1600', 0, 10900, null],
    ]);
    expect(own.notes).not.toContain('vat_review');
    // The same rate as taught, a learned 0%, or nothing taught: the invoice's rate.
    for (const defaultVatCode of ['nl_low', 'nl_zero', null] as const)
      expect(ok(book({ fields: low, counterparty: { ...SUPPLIER, defaultVatCode } })).lines[0]?.vatCode).toBe(
        'nl_low',
      );
    // The same for a rate worked out from the totals alone.
    const totals = fields({ vat: [], totalNet: 10000, totalVat: 900, totalGross: 10900 });
    expect(ok(book({ fields: totals, counterparty: learned })).lines[0]?.vatCode).toBe('nl_low');
    // A rate named against a learned code that is no rate (VAT-free, reverse charge) is the owner's to decide.
    for (const defaultVatCode of ['nl_exempt', 'nl_reverse_charge'] as const) {
      const asked = ok(book({ fields: low, counterparty: { ...SUPPLIER, defaultVatCode } }));
      expect(asked.lines[0]?.vatCode).toBe('review');
      expect(asked.notes).toContain('vat_review');
    }
  });

  it('applies a learned reverse-charge code only where the other party is from: EU, outside the EU, or the Netherlands', () => {
    const noVat = { totalNet: 10000, totalVat: 0, totalGross: 10000 };
    const from = (vatId: string | null, country: string | null, vatCode: VatCode | null = null) =>
      fields({
        ...noVat,
        supplier: {
          ...fields().supplier,
          vatId,
          address: country ? { street: null, postcode: null, city: null, country } : null,
        },
        vat: [{ vatCode, rate: '0', base: 10000, vat: 0 }],
      });
    const code = (f: InvoiceFields, defaultVatCode: VatCode, saved: Partial<BookingCounterparty> = {}) =>
      ok(
        book({ fields: f, counterparty: { ...SUPPLIER, defaultVatCode, ...saved }, reverseChargeRate: '21' }),
      ).lines[0]?.vatCode;
    const belgian = from('BE0123456789', 'BE');
    const swiss = from('CHE123456789', 'CH');
    // Most invoices were Belgian and taught `eu_services`: the Swiss one is 4a, not 4b, so it asks.
    expect(code(belgian, 'eu_services')).toBe('eu_services');
    expect(code(swiss, 'eu_services')).toBe('review');
    expect(code(from(null, 'CH'), 'eu_goods')).toBe('review');
    // The same when the reader left the VAT for review (reverse-charge words with a party abroad).
    expect(code(from('BE0123456789', 'BE', 'review'), 'eu_services')).toBe('eu_services');
    expect(code(from('CHE123456789', 'CH', 'review'), 'eu_services')).toBe('review');
    // The other way round: a code for outside the EU fits a Swiss supplier, not a German one.
    expect(code(swiss, 'non_eu_services')).toBe('non_eu_services');
    expect(code(from('DE000099998', 'DE'), 'non_eu_services')).toBe('review');
    expect(code(from('DE000099998', 'DE', 'review'), 'non_eu_services')).toBe('review');
    // Neither code fits a Dutch supplier, and where nothing places the supplier the owner decides.
    expect(code(from('NL000099991B11', 'NL'), 'eu_services')).toBe('review');
    expect(code(from(null, null), 'eu_services')).toBe('review');
    // What is saved of the supplier places it when the invoice doesn't.
    expect(code(from(null, null), 'eu_services', { vatId: 'BE0123456789' })).toBe('eu_services');
    // What the invoice shows beats what is saved: a Swiss address with no VAT id is outside the EU, also for a supplier
    // saved with a Belgian VAT id, and a Belgian address fits a supplier saved as Swiss.
    expect(code(from(null, 'CH'), 'eu_services', { vatId: 'BE0123456789' })).toBe('review');
    expect(code(from(null, 'CH'), 'non_eu_services', { vatId: 'BE0123456789' })).toBe('non_eu_services');
    expect(code(from(null, 'BE'), 'eu_services', { vatId: 'CHE123456789', country: 'CH' })).toBe(
      'eu_services',
    );
    // A sale likewise, by where the buyer is.
    const sale = (vatId: string) =>
      ok(
        book({
          kind: 'sales_invoice',
          counterparty: { ...CUSTOMER, defaultVatCode: 'eu_services', vatId },
          fields: fields({ ...noVat, vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }] }),
        }),
      ).lines[0]?.vatCode;
    expect(sale('BE0123456789')).toBe('eu_services');
    expect(sale('CHE123456789')).toBe('review');
  });

  it('asks when the code a counterparty taught doesn’t fit the invoice: no VAT, or a rate the code isn’t', () => {
    const learned = { ...SUPPLIER, defaultVatCode: 'nl_high' as const };
    const codes = (over: Partial<InvoiceFields>, input: Partial<InvoiceBookingInput> = {}) =>
      brief(ok(book({ fields: fields(over), counterparty: learned, ...input })).lines).map((l) => l[3]);
    // An invoice at 0% without VAT, from a supplier last booked at 21%.
    const zero = { totalNet: 10000, totalVat: 0, totalGross: 10000 };
    expect(codes({ ...zero, vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }] })).toEqual([
      'review',
      null,
    ]);
    expect(codes({ ...zero, vat: [] })).toEqual(['review', null]);
    // A German supplier's 19%, which is no Dutch 21%.
    const german = {
      supplier: { ...fields().supplier, vatId: 'DE000099998', address: null },
      totalNet: 10000,
      totalVat: 1900,
      totalGross: 11900,
      vat: [{ vatCode: null, rate: '19', base: 10000, vat: 1900 }],
    };
    expect(codes(german)).toEqual(['review', 'review', null]);
    // A customer last invoiced at 21%, invoiced without VAT now: 1a would show turnover with no VAT.
    const sale = ok(
      book({
        kind: 'sales_invoice',
        counterparty: { ...CUSTOMER, defaultVatCode: 'nl_high' },
        fields: fields({ ...zero, vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }] }),
      }),
    );
    expect(brief(sale.lines)[0]).toEqual(['8000', 0, 10000, 'review']);
    // A code without VAT of its own on an invoice that names 21%.
    const exempt = { ...SUPPLIER, defaultVatCode: 'nl_exempt' as const };
    const named = fields({ ...zero, vat: [{ vatCode: null, rate: '21', base: 10000, vat: 0 }] });
    expect(ok(book({ fields: named, counterparty: exempt })).lines[0]?.vatCode).toBe('review');
    // What fits still comes from what was taught: 21% in another currency, VAT with no rate named.
    const usd = { currency: 'USD', totalNet: 10000, totalVat: 2100, totalGross: 12100 };
    expect(
      codes(
        { ...usd, vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }] },
        { fx: { rate: '0.9', source: 'document' } },
      )[0],
    ).toBe('nl_high');
    expect(codes({ totalNet: 10000, totalVat: 2000, totalGross: 12000, vat: [] })[0]).toBe('nl_high');
  });

  it('reuses a learned Dutch code only for an invoice that shows a Dutch supplier', () => {
    const learned = { ...SUPPLIER, defaultVatCode: 'nl_high' as const };
    const belgian = { ...fields().supplier, vatId: 'BE0000099998', address: null };
    // A Belgian 21%, as UBL reads it (category S from a supplier outside the Netherlands: no code).
    const ubl = fields({
      supplier: belgian,
      totalNet: 10000,
      totalVat: 2100,
      totalGross: 12100,
      vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
    });
    expect(brief(ok(book({ fields: ubl, counterparty: learned })).lines).map((l) => l[3])).toEqual([
      'review',
      'review',
      null,
    ]);
    // Without VAT from abroad: a learned Dutch exemption doesn't say what it is either.
    const exempt = { ...SUPPLIER, defaultVatCode: 'nl_exempt' as const };
    const noVat = fields({
      supplier: belgian,
      totalNet: 10000,
      totalVat: 0,
      totalGross: 10000,
      vat: [{ vatCode: null, rate: null, base: 10000, vat: 0 }],
    });
    expect(ok(book({ fields: noVat, counterparty: exempt })).lines[0]?.vatCode).toBe('review');
    // The same invoices shown Dutch, by VAT id or by address, keep what was taught.
    const dutch = { ...belgian, vatId: 'NL000099991B11' };
    expect(
      ok(
        book({
          fields: { ...ubl, supplier: dutch, vat: [{ vatCode: null, rate: null, base: 10000, vat: 2100 }] },
          counterparty: learned,
        }),
      ).lines[0]?.vatCode,
    ).toBe('nl_high');
    const byAddress = {
      ...belgian,
      vatId: null,
      address: { street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' },
    };
    expect(
      ok(book({ fields: { ...noVat, supplier: byAddress }, counterparty: exempt })).lines[0]?.vatCode,
    ).toBe('nl_exempt');
  });

  it('books Dutch VAT on a purchase only when the invoice or the saved supplier shows it is Dutch', () => {
    const nothing = { ...fields().supplier, vatId: null, address: null };
    const at21 = (supplier: InvoiceFields['supplier'], counterparty: BookingCounterparty | null = SUPPLIER) =>
      brief(
        ok(
          book({
            counterparty,
            fallbackAccountCode: '4500',
            fields: fields({
              supplier,
              totalNet: 10000,
              totalVat: 2100,
              totalGross: 12100,
              vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }],
            }),
          }),
        ).lines,
      ).map((l) => l[3]);
    // A 21% from a supplier nothing places (a Belgian invoice in euros, say) is the owner's to decide.
    expect(at21(nothing)).toEqual(['review', 'review', null]);
    // A Belgian VAT id at a Dutch address charges Belgian VAT, also against what was learned.
    const dutchAddress = { street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' };
    const belgian = { ...nothing, vatId: 'BE0000099998', address: dutchAddress };
    expect(at21(belgian)).toEqual(['review', 'review', null]);
    expect(at21(belgian, { ...SUPPLIER, defaultVatCode: 'nl_high' })).toEqual(['review', 'review', null]);
    // The common case books: a Dutch VAT id or country, on the invoice or saved with the supplier.
    expect(at21({ ...nothing, vatId: 'NL000099991B11' })).toEqual(['nl_high', 'nl_high', null]);
    expect(at21({ ...nothing, address: dutchAddress })).toEqual(['nl_high', 'nl_high', null]);
    expect(at21(nothing, { ...SUPPLIER, vatId: 'NL000099991B11' })).toEqual(['nl_high', 'nl_high', null]);
    expect(at21(nothing, { ...SUPPLIER, country: 'NL' })).toEqual(['nl_high', 'nl_high', null]);
    // A learned Dutch code needs the same evidence.
    expect(at21(nothing, { ...SUPPLIER, defaultVatCode: 'nl_high' })).toEqual(['review', 'review', null]);
    expect(at21(nothing, { ...SUPPLIER, defaultVatCode: 'nl_high', country: 'NL' })).toEqual([
      'nl_high',
      'nl_high',
      null,
    ]);
  });

  it('takes no account or VAT code a counterparty taught on the other side', () => {
    // A supplier the business now sells to: its purchases taught an expense account and exempt VAT.
    const supplier = { ...SUPPLIER, defaultAccountCode: '4500', defaultVatCode: 'nl_exempt' as const };
    const noVat = { totalNet: 10000, totalVat: 0, totalGross: 10000 };
    const sale = ok(
      book({
        kind: 'sales_invoice',
        counterparty: supplier,
        fields: fields({ ...noVat, vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }] }),
      }),
    );
    expect(brief(sale.lines)[0]).toEqual(['2000', 0, 10000, 'review']);
    expect(sale.notes).toContain('fallback_account');
    // A customer the business now buys from: its sales taught a revenue account.
    const customer = { ...CUSTOMER, defaultAccountCode: '8000', defaultVatCode: 'nl_high' as const };
    expect(ok(book({ counterparty: customer })).lines[0]?.accountCode).toBe('2000');
    // Each side's own account still counts.
    expect(ok(book({ kind: 'sales_invoice', counterparty: CUSTOMER })).lines[0]?.accountCode).toBe('8000');
    expect(ok(book({ counterparty: supplier })).lines[0]?.accountCode).toBe('4500');
  });

  it('skips a learned default on an account that has a role, including a future role like transit', () => {
    const accounts = [
      ...ACCOUNTS,
      account('1190', 'asset', 'transit'),
      account('4900', 'expense', 'bank_costs'),
    ];
    for (const code of ['1190', '1100', '4900']) {
      const party = { ...SUPPLIER, defaultAccountCode: code, defaultVatCode: 'nl_exempt' as const };
      const draft = ok(
        book({
          accounts,
          counterparty: party,
          fields: fields({
            totalNet: 10000,
            totalVat: 0,
            totalGross: 10000,
            vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
          }),
        }),
      );
      expect(draft.lines[0]?.accountCode, code).toBe('2000');
      expect(draft.lines[0]?.placeholder, code).toBe(true);
      expect(draft.lines[0]?.vatCode, code).toBe('review');
      expect(draft.notes, code).toContain('fallback_account');
    }
  });

  it('books from the totals when there is no VAT breakdown', () => {
    const result = ok(
      book({ fields: fields({ vat: [], totalNet: 10000, totalVat: 2100, totalGross: 12100 }) }),
    );
    expect(brief(result.lines)).toEqual([
      ['4500', 10000, 0, 'nl_high'],
      ['1520', 2100, 0, 'nl_high'],
      ['1600', 0, 12100, null],
    ]);
    // VAT that is no Dutch rate of the net is left for review, still booked so the entry balances.
    const odd = ok(book({ fields: fields({ vat: [], totalNet: 10000, totalVat: 1500, totalGross: 11500 }) }));
    expect(brief(odd.lines)).toEqual([
      ['4500', 10000, 0, 'review'],
      ['1520', 1500, 0, 'review'],
      ['1600', 0, 11500, null],
    ]);
  });

  it('puts a cent of difference on rounding and more on suspense', () => {
    const cent = ok(book({ fields: fields({ totalGross: 17551 }) }));
    expect(cent.lines.at(-1)).toMatchObject({ accountCode: '8990', debit: 1 });
    expect(cent.notes).toEqual([]);
    const more = ok(book({ fields: fields({ totalGross: 18000 }) }));
    expect(more.lines.at(-1)).toMatchObject({ accountCode: '2000', debit: 450 });
    expect(more.notes).toContain('totals_differ');
    expect(balanced(more.lines)).toBe(true);
  });

  it('falls back to suspense without a default account and says so', () => {
    const result = ok(book({ counterparty: { ...SUPPLIER, defaultAccountCode: null } }));
    expect(result.lines[0]?.accountCode).toBe('2000');
    expect(result.notes).toContain('fallback_account');
    expect(ok(book({ counterparty: null })).notes).toEqual(['fallback_account', 'no_item_ref']);
  });

  it('marks what it put on suspense as a placeholder that keeps the draft from approval', () => {
    const result = ok(book({ counterparty: { ...SUPPLIER, defaultAccountCode: null } }));
    const guessed = result.lines.filter((l) => l.placeholder);
    expect(guessed.map((l) => l.accountCode)).toEqual(['2000', '2000']);
    const check = (lines: ProposalLine[]) =>
      proposalProblems({ lines, entryDate: result.entryDate, accounts: ACCOUNTS });
    expect(check(result.lines)).toEqual(['choose_account']);
    // Moved to an expense, or kept on suspense once a person chose it, it no longer waits.
    const moved = result.lines.map((l) => (l.placeholder ? { ...l, accountCode: '4500' } : l));
    expect(check(moved)).toEqual([]);
    const chosen = result.lines.map(({ placeholder: _, ...l }) => l);
    expect(check(chosen)).toEqual([]);
    // A known account and a difference to look at: only the difference waits.
    const differs = ok(book({ fields: fields({ totalGross: 18000 }) }));
    expect(differs.lines.filter((l) => l.placeholder).map((l) => [l.accountCode, l.debit])).toEqual([
      ['2000', 450],
    ]);
    expect(ok(book()).lines.some((l) => l.placeholder)).toBe(false);
  });

  it('says what is missing', () => {
    expect(book({ fields: fields({ issueDate: null }) })).toEqual({ ok: false, missing: ['issue_date'] });
    expect(
      book({ accounts: ACCOUNTS.filter((a) => a.role !== 'payables' && a.role !== 'vat_receivable') }),
    ).toEqual({
      ok: false,
      missing: ['role:payables', 'role:vat_receivable'],
    });
    expect(book({ fields: fields({ vat: [], totalNet: null, totalGross: null }) })).toEqual({
      ok: false,
      missing: ['amounts'],
    });
    expect(book({ kind: 'other' })).toEqual({ ok: false, missing: ['kind'] });
    expect(book({ fields: fields({ currency: 'USD' }) })).toEqual({ ok: false, missing: ['fx_rate'] });
  });
});

describe('a sales invoice', () => {
  it('debits the receivable and credits revenue and VAT per rate', () => {
    const result = ok(
      book({
        kind: 'sales_invoice',
        counterparty: CUSTOMER,
        fields: fields({
          supplier: { ...fields().supplier, vatId: 'NL000099998B57' },
          invoiceNumber: '2027-0042',
        }),
      }),
    );
    expect(result.kind).toBe('sales');
    expect(brief(result.lines)).toEqual([
      ['8000', 0, 10000, 'nl_high'],
      ['1510', 0, 2100, 'nl_high'],
      ['8000', 0, 5000, 'nl_low'],
      ['1510', 0, 450, 'nl_low'],
      ['1300', 17550, 0, null],
    ]);
    expect(result.lines.at(-1)?.itemRef).toBe('fcp_customer00001:20270042');
  });

  it('books a credit note to a customer the other way round', () => {
    const result = ok(book({ kind: 'sales_credit_note', counterparty: CUSTOMER }));
    expect(brief(result.lines).at(-1)).toEqual(['1300', 0, 17550, null]);
    expect(brief(result.lines)[0]).toEqual(['8000', 10000, 0, 'nl_high']);
  });

  it('books an EU service sale without VAT', () => {
    const result = ok(
      book({
        kind: 'sales_invoice',
        counterparty: { ...CUSTOMER, defaultVatCode: 'eu_services', vatId: 'BE0123456789' },
        fields: fields({
          totalNet: 10000,
          totalVat: 0,
          totalGross: 10000,
          vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
        }),
      }),
    );
    expect(brief(result.lines)).toEqual([
      ['8000', 0, 10000, 'eu_services'],
      ['1300', 10000, 0, null],
    ]);
  });

  it('is posted as drafted, and held back once its VAT isn’t its rate of the turnover', () => {
    const check = (lines: readonly ProposalLine[], invoiceLines?: (code: VatCode) => number) =>
      proposalProblems({ lines, entryDate: '2027-01-12', accounts: ACCOUNTS, invoiceLines });
    const sale = ok(book({ kind: 'sales_invoice', counterparty: CUSTOMER }));
    expect(check(sale.lines)).toEqual([]);
    expect(check(ok(book({ kind: 'sales_credit_note', counterparty: CUSTOMER })).lines)).toEqual([]);
    // The 21% turnover's VAT gone, or halved: 1a would count too little VAT on it.
    const noVat = sale.lines.filter((l) => !(l.accountCode === '1510' && l.vatCode === 'nl_high'));
    expect(check([...noVat, proposalLine('8990', -2100)])).toEqual(['vat_review']);
    const halved = sale.lines.map((l) =>
      l.accountCode === '1510' && l.vatCode === 'nl_high' ? { ...l, credit: 1050 } : l,
    );
    expect(check([...halved, proposalLine('8990', -1050)])).toEqual(['vat_review']);
    // An invoice whose ten lines each had their VAT rounded: four cents off its total fit.
    const perLine = ok(
      book({
        kind: 'sales_invoice',
        counterparty: CUSTOMER,
        fields: fields({
          totalNet: 123400,
          totalVat: 25910,
          totalGross: 149310,
          vat: [{ vatCode: null, rate: '21', base: 123400, vat: 25910 }],
          lines: Array.from({ length: 10 }, () => ({
            description: 'Uren',
            quantity: '1',
            net: 12340,
            rate: '21',
          })),
        }),
      }),
    );
    expect(check(perLine.lines)).toEqual(['vat_review']);
    expect(check(perLine.lines, (code) => (code === 'nl_high' ? 10 : 0))).toEqual([]);
  });
});

describe('another currency', () => {
  it('converts each line, keeps the source amount and rate, and rounds into the rounding account', () => {
    const usd = fields({
      currency: 'USD',
      supplier: { ...fields().supplier, vatId: null },
      totalNet: 101,
      totalVat: 21,
      totalGross: 122,
      vat: [{ vatCode: 'nl_high', rate: '21', base: 101, vat: 21 }],
    });
    const result = ok(book({ fields: usd, fx: { rate: '0.5', source: 'document' } }));
    expect(brief(result.lines)).toEqual([
      ['4500', 51, 0, 'nl_high'],
      ['1520', 11, 0, 'nl_high'],
      ['1600', 0, 61, null],
      ['8990', 0, 1, null],
    ]);
    expect(result.lines[0]).toMatchObject({
      sourceCurrency: 'USD',
      sourceAmount: 101,
      fxRate: '0.5',
      fxSource: 'document',
    });
    expect(balanced(result.lines)).toBe(true);
  });

  it('puts the cent on the largest line when there is no rounding account', () => {
    const usd = fields({
      currency: 'USD',
      totalNet: 101,
      totalVat: 21,
      totalGross: 122,
      vat: [{ vatCode: 'nl_high', rate: '21', base: 101, vat: 21 }],
    });
    const result = ok(
      book({
        fields: usd,
        fx: { rate: '0.5', source: 'manual' },
        accounts: ACCOUNTS.filter((a) => a.role !== 'rounding'),
      }),
    );
    // The cent goes on a line of its own beside the largest, so the foreign line stays $1.01 at 0.5.
    expect(brief(result.lines)).toEqual([
      ['4500', 51, 0, 'nl_high'],
      ['1520', 11, 0, 'nl_high'],
      ['1600', 0, 61, null],
      ['4500', 0, 1, 'nl_high'],
    ]);
    expect(result.lines[3]).toMatchObject({ sourceCurrency: null, sourceAmount: null, fxRate: null });
    expect(fxMisfits(result.lines, 'EUR')).toEqual([]);
    expect(result.notes).toContain('rounding_on_line');
  });
});

describe('a payment', () => {
  const invoiceLines = ok(book()).lines;
  const ref = itemRefFor(SUPPLIER.id, 'INV-2027-001') as string;
  const payable: OpenItemFacts = {
    itemRef: ref,
    side: 'payable',
    counterpartyId: SUPPLIER.id,
    counterpartyName: SUPPLIER.name,
    invoiceNumber: 'INV-2027-001',
    open: openAmountOf(
      'payable',
      invoiceLines.filter((l) => l.itemRef === ref),
    ),
    currency: 'EUR',
    counterpartyIbans: ['NL91ABNA0417164300'],
  };
  const line = (amount: number, extra: Partial<BankLineFacts> = {}): BankLineFacts => ({
    id: 'fbn_bankline00001',
    amount,
    currency: 'EUR',
    bookingDate: '2027-01-20',
    counterpartyName: 'ACME SUPPLIES BV',
    counterpartyIban: 'NL91ABNA0417164300',
    description: 'Betaling factuur INV-2027-001',
    endToEndId: null,
    ...extra,
  });
  const pay = (amount: number, item: OpenItemFacts | null = payable, extra: Partial<BankLineFacts> = {}) =>
    buildPaymentProposal({
      bankLine: line(amount, extra),
      bankAccountCode: '1100',
      item,
      accounts: ACCOUNTS,
      baseCurrency: 'EUR',
    });

  it('knows what is open', () => {
    expect(payable.open).toBe(17550);
  });

  it('pays part of an item and leaves the rest open', () => {
    const result = ok(pay(-10000));
    expect(brief(result.lines)).toEqual([
      ['1100', 0, 10000, null],
      ['1600', 10000, 0, null],
    ]);
    expect(result.lines[1]).toMatchObject({
      itemRef: ref,
      counterpartyId: SUPPLIER.id,
      bankLineId: 'fbn_bankline00001',
    });
    expect(result).toMatchObject({ kind: 'bank', applied: 10000, rest: 0, entryDate: '2027-01-20' });
    const after = [...invoiceLines, ...result.lines].filter((l) => l.itemRef === ref);
    expect(openAmountOf('payable', after)).toBe(7550);
  });

  it('puts what was paid beyond the item on suspense', () => {
    const result = ok(pay(-20000));
    expect(brief(result.lines)).toEqual([
      ['1100', 0, 20000, null],
      ['1600', 17550, 0, null],
      ['2000', 2450, 0, null],
    ]);
    expect(result.notes).toEqual(['overpaid']);
  });

  it('receives a customer’s payment on the receivable', () => {
    const receivable: OpenItemFacts = {
      ...payable,
      side: 'receivable',
      itemRef: 'fcp_customer00001:20270042',
      open: 12100,
    };
    const result = ok(pay(12100, receivable));
    expect(brief(result.lines)).toEqual([
      ['1100', 12100, 0, null],
      ['1300', 0, 12100, null],
    ]);
  });

  it('takes a refund on a credited item', () => {
    const credited: OpenItemFacts = { ...payable, open: -2000 };
    const result = ok(pay(2000, credited));
    expect(brief(result.lines)).toEqual([
      ['1100', 2000, 0, null],
      ['1600', 0, 2000, null],
    ]);
  });

  it('books an unmatched line on suspense', () => {
    const result = ok(pay(-4250, null));
    expect(brief(result.lines)).toEqual([
      ['1100', 0, 4250, null],
      ['2000', 4250, 0, null],
    ]);
    expect(result.notes).toEqual(['unmatched']);
    // Whombat's guess, for the owner to replace.
    expect(result.lines.map((l) => !!l.placeholder)).toEqual([false, true]);
    expect(ok(pay(-20000)).lines.map((l) => !!l.placeholder)).toEqual([false, false, true]);
  });

  it('converts a payment in another currency without touching the bank amount', () => {
    const result = ok(
      buildPaymentProposal({
        bankLine: line(-3333, { currency: 'USD' }),
        bankAccountCode: '1100',
        item: { ...payable, open: 1000 },
        accounts: ACCOUNTS,
        baseCurrency: 'EUR',
        fx: { rate: '0.5', source: 'bank' },
      }),
    );
    expect(brief(result.lines)).toEqual([
      ['1100', 0, 1667, null],
      ['1600', 1000, 0, null],
      ['2000', 667, 0, null],
    ]);
    expect(result).toMatchObject({ applied: 1000, rest: 667 });
    expect(result.lines[0]).toMatchObject({ sourceCurrency: 'USD', sourceAmount: 3333, fxRate: '0.5' });
    expect(result.lines[1]?.sourceCurrency).toBeNull();
  });

  it('says what is missing', () => {
    expect(
      buildPaymentProposal({
        bankLine: line(-100),
        bankAccountCode: '1100',
        item: null,
        accounts: ACCOUNTS.filter((a) => a.role !== 'suspense'),
        baseCurrency: 'EUR',
      }),
    ).toEqual({ ok: false, missing: ['role:suspense'] });
    expect(pay(-100, payable, { currency: 'USD' })).toEqual({ ok: false, missing: ['fx_rate'] });
  });
});

describe('matching bank lines to open items', () => {
  const item: OpenItemFacts = {
    itemRef: 'fcp_acmesupplies1:INV2027001',
    side: 'payable',
    counterpartyId: 'fcp_acmesupplies1',
    counterpartyName: 'Acme Supplies B.V.',
    invoiceNumber: 'INV-2027-001',
    open: 12100,
    currency: 'EUR',
    paymentReference: '1234 5678 9012 3456',
    counterpartyIbans: ['NL91ABNA0417164300'],
  };
  const line = (extra: Partial<BankLineFacts>): BankLineFacts => ({
    id: null,
    amount: -12100,
    currency: 'EUR',
    bookingDate: '2027-01-20',
    counterpartyName: null,
    counterpartyIban: null,
    description: '',
    endToEndId: null,
    ...extra,
  });

  it('matches strongly on the invoice number or the payment reference', () => {
    expect(scoreBankMatch(line({ description: 'Factuur INV-2027-001' }), item)).toMatchObject({
      strength: 'strong',
      signals: ['invoice_number', 'amount_exact'],
    });
    expect(scoreBankMatch(line({ description: 'INV2027001' }), item).strength).toBe('strong');
    expect(
      scoreBankMatch(line({ description: 'Betalingskenmerk 1234567890123456' }), item).signals,
    ).toContain('payment_reference');
    expect(
      scoreBankMatch(line({ endToEndId: 'E2E-77', description: '' }), { ...item, endToEndId: 'e2e 77' })
        .signals,
    ).toContain('end_to_end_id');
  });

  it('is likely on the IBAN and the exact amount, weak on a name and an amount', () => {
    expect(scoreBankMatch(line({ counterpartyIban: 'NL91 ABNA 0417 1643 00' }), item)).toMatchObject({
      strength: 'likely',
      signals: ['iban', 'amount_exact'],
    });
    expect(scoreBankMatch(line({ counterpartyName: 'ACME SUPPLIES' }), item)).toMatchObject({
      strength: 'weak',
      signals: ['amount_exact', 'name'],
    });
    expect(
      scoreBankMatch(line({ amount: -5000, counterpartyIban: 'NL91ABNA0417164300' }), item).signals,
    ).toEqual(['iban', 'amount_partial']);
  });

  it('never matches on the amount alone, or the wrong way', () => {
    expect(scoreBankMatch(line({ description: 'Payment' }), item)).toMatchObject({
      strength: 'none',
      score: 0,
    });
    expect(scoreBankMatch(line({ amount: 12100, description: 'INV-2027-001' }), item).strength).toBe('none');
    // A number inside a longer one is not the invoice number.
    expect(
      scoreBankMatch(line({ description: 'ref 20270011' }), { ...item, invoiceNumber: '2027001' }).strength,
    ).toBe('none');
  });

  it('compares amounts only in one currency, and matches a foreign line by a reference alone', () => {
    // 12100 yen and €121.00 are the same integer, not the same money.
    const yen = { currency: 'JPY', counterpartyIban: 'NL91ABNA0417164300' };
    expect(scoreBankMatch(line(yen), item)).toMatchObject({ strength: 'none', signals: ['iban'] });
    expect(bestBankMatch(line(yen), [item]).match).toBeNull();
    expect(scoreBankMatch(line({ ...yen, description: 'INV-2027-001' }), item)).toMatchObject({
      strength: 'strong',
      signals: ['invoice_number', 'iban'],
    });
  });

  it('picks the item that stands out, and asks on a tie', () => {
    const other: OpenItemFacts = {
      ...item,
      itemRef: 'fcp_acmesupplies1:INV2027002',
      invoiceNumber: 'INV-2027-002',
    };
    const found = bestBankMatch(line({ description: 'INV-2027-002' }), [item, other]);
    expect(found.match?.itemRef).toBe(other.itemRef);
    const tie = bestBankMatch(line({ counterpartyIban: 'NL91ABNA0417164300' }), [item, other]);
    expect(tie.match).toBeNull();
    expect(tie.candidates).toHaveLength(2);
    expect(bestBankMatch(line({ counterpartyName: 'Acme Supplies' }), [item]).match).toBeNull();
  });

  it('hands back the very item that scored, not another with the same reference', () => {
    const elsewhere = { ...item, open: 5000, administrationId: 'fad_holding' };
    const exact = { ...item, administrationId: 'fad_trading' };
    const found = bestBankMatch(line({ description: 'INV-2027-001' }), [elsewhere, exact]);
    expect(found.item).toBe(exact);
    expect(bestBankMatch(line({ description: 'Payment' }), [exact]).item).toBeNull();
  });

  it('matches numbered receipts by reference only, never on IBAN and exact amount alone', () => {
    const receipt: OpenItemFacts = { ...item, documentKind: 'receipt', documentDate: '2027-02-01' };
    // Known IBAN + exact amount without a reference drops to weak and drafts nothing.
    expect(
      scoreBankMatch(line({ counterpartyIban: 'NL91ABNA0417164300', description: 'Pinbetaling' }), receipt),
    ).toMatchObject({ strength: 'weak', signals: ['iban', 'amount_exact'] });
    expect(
      bestBankMatch(line({ counterpartyIban: 'NL91ABNA0417164300', description: 'Pinbetaling' }), [receipt])
        .match,
    ).toBeNull();
    // With its invoice number in the description, it is still a strong match.
    expect(bestBankMatch(line({ description: 'Bon INV-2027-001' }), [receipt]).match).toMatchObject({
      strength: 'strong',
      itemRef: receipt.itemRef,
    });
  });

  it('requires corroboration for short references (4 chars needs IBAN; 5-6 chars needs IBAN or exact amount)', () => {
    // 4-char invoice number (e.g. a year): "Huur 2026" from a landlord must not match another supplier's invoice 2026.
    const yearInvoice: OpenItemFacts = {
      ...item,
      itemRef: 'fcp_acmesupplies1:2026',
      invoiceNumber: '2026',
      paymentReference: null,
    };
    const landlordExact = line({
      amount: -12100,
      description: 'Huur 2026',
      counterpartyIban: 'NL02RABO0999999999',
      counterpartyName: 'Verhuurder B.V.',
    });
    expect(scoreBankMatch(landlordExact, yearInvoice)).toMatchObject({
      strength: 'weak',
      signals: ['invoice_number', 'amount_exact'],
    });
    expect(bestBankMatch(landlordExact, [yearInvoice]).match).toBeNull();
    expect(bestBankMatch(landlordExact, [yearInvoice]).candidates[0]?.itemRef).toBe(yearInvoice.itemRef);
    // With the supplier's own IBAN, 4-char number becomes strong (even on a partial payment).
    expect(
      scoreBankMatch(
        line({ amount: -5000, description: 'Factuur 2026', counterpartyIban: 'NL91ABNA0417164300' }),
        yearInvoice,
      ).strength,
    ).toBe('strong');

    // 5-6 char invoice number or 6-char payment reference: strong only with IBAN or exact open amount.
    const shortNum: OpenItemFacts = {
      ...item,
      itemRef: 'fcp_acmesupplies1:JAN26',
      invoiceNumber: 'JAN26',
      paymentReference: '987654',
    };
    // Neither IBAN nor exact amount → weak (puts it first in picker, drafts nothing).
    expect(scoreBankMatch(line({ amount: -5000, description: 'Betaling JAN26' }), shortNum)).toMatchObject({
      strength: 'weak',
      signals: ['invoice_number', 'amount_partial'],
    });
    expect(
      bestBankMatch(line({ amount: -5000, description: 'Betaling JAN26' }), [shortNum]).match,
    ).toBeNull();
    expect(scoreBankMatch(line({ amount: -5000, description: 'Ref 987654' }), shortNum)).toMatchObject({
      strength: 'weak',
      signals: ['payment_reference', 'amount_partial'],
    });
    // Exact open amount → strong.
    expect(scoreBankMatch(line({ amount: -12100, description: 'Betaling JAN26' }), shortNum).strength).toBe(
      'strong',
    );
    expect(scoreBankMatch(line({ amount: -12100, description: 'Ref 987654' }), shortNum).strength).toBe(
      'strong',
    );
    // Known IBAN with partial amount → strong.
    expect(
      scoreBankMatch(
        line({ amount: -5000, description: 'Betaling JAN26', counterpartyIban: 'NL91ABNA0417164300' }),
        shortNum,
      ).strength,
    ).toBe('strong');
  });
});

describe('a payment against what is open now', () => {
  it('may settle part or all of what is open', () => {
    expect(settlesPastOpen(12100, 5000)).toBe(false);
    expect(settlesPastOpen(12100, 12100)).toBe(false);
    expect(settlesPastOpen(-3000, -3000)).toBe(false);
  });

  it('may not settle an item that is settled already, or more than is left', () => {
    expect(settlesPastOpen(0, 12100)).toBe(true);
    expect(settlesPastOpen(5000, 12100)).toBe(true);
    expect(settlesPastOpen(-3000, -4000)).toBe(true);
  });

  it('leaves a payment that moves the item away from zero alone', () => {
    expect(settlesPastOpen(12100, -2000)).toBe(false);
    expect(settlesPastOpen(12100, 0)).toBe(false);
  });
});

describe('memorial entries and problems', () => {
  it('builds lines from signed amounts or sides', () => {
    const lines = buildMemorialLines(
      [
        { accountCode: '4500', amount: 2500 },
        { accountCode: '2000', debit: 0, credit: 2500, description: 'Correction' },
      ],
      'Depreciation',
    );
    expect(brief(lines)).toEqual([
      ['4500', 2500, 0, null],
      ['2000', 0, 2500, null],
    ]);
    expect(lines.map((l) => l.description)).toEqual(['Depreciation', 'Correction']);
    expect(signedAmount(lines[1] as ProposalLine)).toBe(-2500);
  });

  it('names every problem that keeps a proposal from approval', () => {
    const accounts = [...ACCOUNTS, { ...account('4999', 'expense'), activeUntil: '2026-12-31' }];
    const check = (lines: ProposalLine[], extra: { startDate?: string; closedMonths?: string[] } = {}) =>
      proposalProblems({ lines, entryDate: '2027-01-12', accounts, ...extra });
    const good = [proposalLine('4500', 100), proposalLine('2000', -100)];
    expect(check(good)).toEqual([]);
    expect(check([proposalLine('4500', 100), proposalLine('2000', -99)])).toEqual(['unbalanced']);
    expect(check([proposalLine('4500', 0)])).toEqual(['too_few_lines', 'zero_line']);
    expect(check([proposalLine('9999', 100), proposalLine('2000', -100)])).toEqual(['unknown_account']);
    expect(check([proposalLine('4999', 100), proposalLine('2000', -100)])).toEqual(['inactive_account']);
    expect(check(good, { closedMonths: ['2027-01'] })).toEqual(['closed_period']);
    expect(check(good, { startDate: '2027-02-01' })).toEqual(['before_start']);
    expect(check([proposalLine('4500', 100, { vatCode: 'review' }), proposalLine('2000', -100)])).toEqual([
      'vat_review',
    ]);
    const both = buildMemorialLines([
      { accountCode: '4500', debit: 100, credit: 50 },
      { accountCode: '2000', credit: 50 },
    ]);
    expect(check(both)).toEqual(['both_sides']);
    // Money from the bank on a VAT account: its VAT waits for the owner, `none` for a return paid back.
    const refund = (vatCode: ProposalLine['vatCode']) => [
      proposalLine('1100', 3000, { bankLineId: 'fbn_refund' }),
      proposalLine('1520', -3000, { vatCode }),
    ];
    expect(check(refund(null))).toEqual(['vat_review']);
    expect(check(refund('none'))).toEqual([]);
    // Lines without a link of their own: the proposal's bank line or kind still makes it a bank line's booking.
    const bare = [proposalLine('1100', 3000), proposalLine('1520', -3000)];
    expect(check(bare)).toEqual([]);
    expect(
      proposalProblems({ lines: bare, entryDate: '2027-01-12', accounts, bankLineId: 'fbn_refund' }),
    ).toEqual(['vat_review']);
    expect(proposalProblems({ lines: bare, entryDate: '2027-01-12', accounts, kind: 'bank' })).toEqual([
      'vat_review',
    ]);
  });
});

describe('VAT the owner chooses', () => {
  const eu = fields({
    supplier: { ...fields().supplier, vatId: 'DE000099998', address: null },
    totalVat: 0,
    totalGross: 10000,
    totalNet: 10000,
    vat: [{ vatCode: 'eu_services', rate: '0', base: 10000, vat: 0 }],
  });
  /** The return's VAT boxes in cents from booked lines, as the report counts them. */
  const boxes = (lines: readonly ProposalLine[]) => {
    const byCode = new Map(ACCOUNTS.map((a) => [a.code, a]));
    const items = lines.flatMap((l, i) => {
      const a = byCode.get(l.accountCode);
      const item = a ? vatItemFromLedgerLine({ ref: `l${i}`, ...l }, a) : null;
      return item ? [item] : [];
    });
    const out = vatReturn(items);
    const row = (r: string) => out.rubrics.find((x) => x.rubric === r);
    return {
      '4b': [row('4b')?.base, row('4b')?.vat],
      '5b': row('5b')?.vat,
      toReview: out.toReview.length,
    };
  };
  const choose = (lines: ProposalLine[], index: number, code: ProposalLine['vatCode']) =>
    lines.map((l, i) => (i === index ? { ...l, vatCode: code } : l));

  it('adds the VAT due and input VAT under reverse charge, so the return shows both', () => {
    // An EU service at 0% with no rate known: Whombat leaves its VAT for review.
    const draft = ok(book({ fields: eu })).lines;
    expect(brief(draft)).toEqual([
      ['4500', 10000, 0, 'review'],
      ['1600', 0, 10000, null],
    ]);
    // Only the code changed, the return would show the purchase and no VAT.
    expect(boxes(choose(draft, 0, 'eu_services'))).toMatchObject({ '4b': [10000, 0], '5b': 0 });
    const out = withReverseChargeVat(choose(draft, 0, 'eu_services'), 0, { accounts: ACCOUNTS, rate: '21' });
    if (!out.ok) throw new Error('not added');
    expect(brief(out.lines)).toEqual([
      ['4500', 10000, 0, 'eu_services'],
      ['1520', 2100, 0, 'eu_services'],
      ['1530', 0, 2100, 'eu_services'],
      ['1600', 0, 10000, null],
    ]);
    expect(out.lines[0]?.vatRate).toBe('21');
    expect(balanced(out.lines)).toBe(true);
    expect(boxes(out.lines)).toEqual({ '4b': [10000, 2100], '5b': 2100, toReview: 0 });
    // The same as Whombat books it when it knows the rate itself.
    expect(brief(ok(book({ fields: eu, reverseChargeRate: '21' })).lines)).toEqual(brief(out.lines));
  });

  it('adds them once, the other way round on a credit note, and not on a sale', () => {
    const draft = ok(book({ fields: eu, reverseChargeRate: '21' })).lines;
    expect(withReverseChargeVat(draft, 0, { accounts: ACCOUNTS })).toEqual({ ok: true, lines: draft });
    const credit = ok(book({ kind: 'purchase_credit_note', fields: eu })).lines;
    const out = withReverseChargeVat(choose(credit, 0, 'nl_reverse_charge'), 0, {
      accounts: ACCOUNTS,
      rate: '9',
    });
    if (!out.ok) throw new Error('not added');
    expect(brief(out.lines)).toEqual([
      ['4500', 0, 10000, 'nl_reverse_charge'],
      ['1520', 0, 900, 'nl_reverse_charge'],
      ['1530', 900, 0, 'nl_reverse_charge'],
      ['1600', 10000, 0, null],
    ]);
    const sale = [proposalLine('1300', 10000), proposalLine('8000', -10000, { vatCode: 'eu_services' })];
    expect(withReverseChargeVat(sale, 1, { accounts: ACCOUNTS, rate: '21' })).toEqual({
      ok: true,
      lines: sale,
    });
    // A sale Whombat parked on suspense is still a sale: its receivable says so.
    const parked = [proposalLine('1300', 10000), proposalLine('2000', -10000, { vatCode: 'eu_services' })];
    expect(withReverseChargeVat(parked, 1, { accounts: ACCOUNTS, rate: '21' })).toEqual({
      ok: true,
      lines: parked,
    });
    // Money out of the bank to suspense pays for something: a purchase.
    const paid = [proposalLine('1100', -10000), proposalLine('2000', 10000, { vatCode: 'non_eu_services' })];
    const bought = withReverseChargeVat(paid, 1, { accounts: ACCOUNTS, rate: '21' });
    expect(bought.ok && bought.lines.length).toBe(4);
  });

  it('counts the pair only when input VAT and VAT due share the base and code, and sends the supplier’s VAT to review', () => {
    // The document charged VAT on an EU service, so Whombat left both lines for review; the owner chose eu_services,
    // which takes both review lines of that base and rate along.
    const charged = [
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -12100),
    ];
    // Counted as it was: the supplier's VAT in 5b and nothing due in 4b.
    expect(boxes(charged)).toMatchObject({ '4b': [10000, 0], '5b': 2100 });
    const out = withReverseChargeVat(charged, 0, { accounts: ACCOUNTS, rate: '21' });
    if (!out.ok) throw new Error('not added');
    expect(brief(out.lines)).toEqual([
      ['4500', 10000, 0, 'eu_services'],
      ['1520', 2100, 0, 'eu_services'],
      ['1530', 0, 2100, 'eu_services'],
      ['1520', 2100, 0, 'review'],
      ['1600', 0, 12100, null],
    ]);
    expect(balanced(out.lines)).toBe(true);
    expect(boxes(out.lines)).toEqual({ '4b': [10000, 2100], '5b': 2100, toReview: 1 });
    // Once there, the pair is found again and nothing more is added.
    expect(withReverseChargeVat(out.lines, 0, { accounts: ACCOUNTS, rate: '21' })).toEqual(out);

    // A Dutch 21% line switched to reverse charge leaves its VAT line without a line of its code: the supplier's too.
    const domestic = [
      proposalLine('4500', 10000, { vatCode: 'nl_reverse_charge', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -12100),
    ];
    const switched = withReverseChargeVat(domestic, 0, { accounts: ACCOUNTS });
    expect(switched.ok && brief(switched.lines).map((l) => l[3])).toEqual([
      'nl_reverse_charge',
      'nl_reverse_charge',
      'nl_reverse_charge',
      'review',
      null,
    ]);
  });

  it('gives a second line of the same base and code its own pair, and leaves another line’s VAT alone', () => {
    const once = withReverseChargeVat(choose(ok(book({ fields: eu })).lines, 0, 'eu_services'), 0, {
      accounts: ACCOUNTS,
      rate: '21',
    });
    if (!once.ok) throw new Error('not added');
    // The owner adds a second service of the same amount: the first one's pair isn't the second one's.
    const second = [
      ...once.lines,
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    const twice = withReverseChargeVat(second, 4, { accounts: ACCOUNTS });
    if (!twice.ok) throw new Error('not added');
    expect(twice.lines).toHaveLength(8);
    expect(boxes(twice.lines)).toEqual({ '4b': [20000, 4200], '5b': 4200, toReview: 0 });
    // A Dutch 21% line of the same base keeps its own input VAT.
    const mixed = [
      proposalLine('4500', 10000, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1600', -22100),
    ];
    const both = withReverseChargeVat(mixed, 2, { accounts: ACCOUNTS });
    expect(both.ok && brief(both.lines).map((l) => l[3])).toEqual([
      'nl_high',
      'nl_high',
      'eu_services',
      'eu_services',
      'eu_services',
      null,
    ]);
  });

  it('holds back a purchase under reverse charge whose VAT doesn’t fit its amount and rate', () => {
    const draft = ok(book({ fields: eu, reverseChargeRate: '21' })).lines;
    const check = (lines: ProposalLine[]) =>
      proposalProblems({ lines, entryDate: '2027-01-12', accounts: ACCOUNTS });
    expect(reverseChargeMisfits(draft, ACCOUNTS)).toEqual([]);
    expect(check(draft)).toEqual([]);
    const amount = (lines: ProposalLine[], debit: number, over: Partial<ProposalLine> = {}) =>
      lines.map((l, i) =>
        i === 0 ? { ...l, debit, ...over } : l.accountCode === '1600' ? { ...l, credit: debit } : l,
      );
    // The amount doubled and the VAT stayed: 4b would show €200 with €21 VAT.
    const doubled = amount(draft, 20000, { vatBase: null });
    // The purchase, and the pair it left behind.
    expect(reverseChargeMisfits(doubled, ACCOUNTS)).toEqual([0, 1, 2]);
    expect(check(doubled)).toEqual(['vat_review']);
    // The same with the old base kept on the line: no longer its own amount.
    expect(reverseChargeMisfits(amount(draft, 20000), ACCOUNTS)).toEqual([0]);
    // A pair typed over, both ways so the entry still balances.
    const typed = draft.map((l) =>
      l.accountCode === '1520'
        ? { ...l, debit: 1900 }
        : l.accountCode === '1530'
          ? { ...l, credit: 1900 }
          : l,
    );
    expect(reverseChargeMisfits(typed, ACCOUNTS)).toEqual([0]);
    // Only the code chosen, no pair at all.
    expect(reverseChargeMisfits(choose(ok(book({ fields: eu })).lines, 0, 'eu_services'), ACCOUNTS)).toEqual([
      0,
    ]);
    // Worked out again from the new amount, it fits.
    const redone = withReverseChargeVat(
      doubled.filter((l) => l.accountCode !== '1520' && l.accountCode !== '1530'),
      0,
      { accounts: ACCOUNTS },
    );
    expect(redone.ok && reverseChargeMisfits(redone.lines, ACCOUNTS)).toEqual([]);
    // A sale under a reverse-charge code has no pair to check.
    expect(
      reverseChargeMisfits(
        [proposalLine('1300', 10000), proposalLine('8000', -10000, { vatCode: 'eu_services' })],
        ACCOUNTS,
      ),
    ).toEqual([]);
  });

  it('holds money back from a purchase under reverse charge to the rule the return counts it by', () => {
    // A refund of an EU service booked on an asset by hand: the bank in, the asset credited.
    const refund = [proposalLine('1100', 10000), proposalLine('0400', -10000, { vatCode: 'eu_services' })];
    // The return lowers 4b's base with no VAT beside it, so it isn't posted like this.
    expect(boxes(refund)).toMatchObject({ '4b': [-10000, 0], '5b': 0 });
    expect(reverseChargeMisfits(refund, ACCOUNTS)).toEqual([1]);
    expect(proposalProblems({ lines: refund, entryDate: '2027-01-12', accounts: ACCOUNTS })).toEqual([
      'vat_review',
    ]);
    // Its VAT worked out, the other way round: 4b and 5b both go down by the same.
    const paired = withReverseChargeVat(refund, 1, { accounts: ACCOUNTS, rate: '21' });
    if (!paired.ok) throw new Error('not added');
    expect(brief(paired.lines).map((l) => l.slice(0, 3))).toEqual([
      ['1100', 10000, 0],
      ['0400', 0, 10000],
      ['1520', 0, 2100],
      ['1530', 2100, 0],
    ]);
    expect(reverseChargeMisfits(paired.lines, ACCOUNTS)).toEqual([]);
    expect(boxes(paired.lines)).toMatchObject({ '4b': [-10000, -2100], '5b': -2100 });
    // An asset credited in a sale under such a code gets no pair from Whombat: the owner looks at it.
    const sale = [proposalLine('1300', 10000), proposalLine('0400', -10000, { vatCode: 'eu_goods' })];
    expect(withReverseChargeVat(sale, 1, { accounts: ACCOUNTS, rate: '21' })).toEqual({
      ok: true,
      lines: sale,
    });
    expect(reverseChargeMisfits(sale, ACCOUNTS)).toEqual([1]);
  });

  it('checks a foreign purchase’s pair in its own currency, so a converted cent never counts', () => {
    const foreign = fields({
      ...eu,
      currency: 'USD',
      totalNet: 7,
      totalGross: 7,
      vat: [{ vatCode: 'eu_services', rate: '21', base: 7, vat: 0 }],
    });
    const lines = ok(book({ fields: foreign, fx: { rate: '3', source: 'document' } })).lines;
    // 21% of the converted base is a cent more than the converted 21%: in dollars the pair is right.
    const main = lines[0] as ProposalLine;
    const input = lines.find((l) => l.accountCode === '1520') as ProposalLine;
    expect(input.debit).not.toBe(Math.round((main.debit * 21) / 100));
    expect(reverseChargeMisfits(lines, ACCOUNTS, 'EUR')).toEqual([]);
  });

  it('holds back a foreign purchase’s pair at another rate than the purchase’s', () => {
    // $100 at 0.90 is €90.00, so its VAT under reverse charge is $21 = €18.90 each way.
    const usd = (amount: number, rate: string, over: Partial<ProposalLine> = {}) =>
      proposalLine('', Math.round(amount * Number(rate)), {
        sourceCurrency: 'USD',
        sourceAmount: Math.abs(amount),
        fxRate: rate,
        fxSource: 'manual',
        ...over,
      });
    const vat = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 9000 };
    const at = (rate: string, inputRate = rate) => [
      { ...usd(10000, '0.90', vat), accountCode: '4500' },
      { ...usd(2100, inputRate, vat), accountCode: '1520' },
      { ...usd(-2100, rate, vat), accountCode: '1530' },
      { ...usd(-10000, '0.90'), accountCode: '1600' },
    ];
    const check = (lines: ProposalLine[]) =>
      proposalProblems({ lines, entryDate: '2027-01-12', accounts: ACCOUNTS, baseCurrency: 'EUR' });
    // At the purchase's rate, however it is written, the pair fits and the return shows €18.90.
    expect(reverseChargeMisfits(at('0.9'), ACCOUNTS, 'EUR')).toEqual([]);
    expect(check(at('0.9000'))).toEqual([]);
    expect(boxes(at('0.90'))).toMatchObject({ '4b': [9000, 1890], '5b': 1890 });
    // At 1.00 every line is its own dollars at its own rate and the dollars are 21%, but the return would show €21.
    const other = at('1.00');
    expect(fxMisfits(other, 'EUR')).toEqual([]);
    expect(boxes(other)).toMatchObject({ '4b': [9000, 2100], '5b': 2100 });
    expect(reverseChargeMisfits(other, ACCOUNTS, 'EUR')).toEqual([0]);
    expect(check(other)).toEqual(['vat_review']);
    // One side of the pair at another rate: its euros no longer pair, so both are VAT no purchase holds.
    expect(reverseChargeMisfits(at('0.90', '1.00'), ACCOUNTS, 'EUR')).not.toEqual([]);
    // Without the books' currency the rate alone still holds it back.
    expect(reverseChargeMisfits(other, ACCOUNTS)).toEqual([0]);
    // Euros typed over at the purchase's rate: the dollars are 21%, the euros aren't those dollars at the rate.
    const typed = at('0.90').map((l) =>
      l.accountCode === '1520'
        ? { ...l, debit: 2000 }
        : l.accountCode === '1530'
          ? { ...l, credit: 2000 }
          : l,
    );
    expect(reverseChargeMisfits(typed, ACCOUNTS, 'EUR')).toEqual([0]);
    // A pair kept in euros is checked in euros: 21% of the purchase's €90.00.
    const euros = (amount: number) =>
      at('0.90').map((l) =>
        l.accountCode === '1520' || l.accountCode === '1530'
          ? {
              ...proposalLine(l.accountCode, l.accountCode === '1520' ? amount : -amount, vat),
            }
          : l,
      );
    expect(reverseChargeMisfits(euros(1890), ACCOUNTS, 'EUR')).toEqual([]);
    expect(reverseChargeMisfits(euros(2100), ACCOUNTS, 'EUR')).toEqual([0]);
  });

  it('checks a foreign purchase’s pair kept in euros against its booked euros, whatever base the lines name', () => {
    // $100 at 0.90 is €90.00 in the books; each line says €100.00 is the base.
    const named = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 10000 };
    const purchase = {
      ...proposalLine('4500', 9000, {
        ...named,
        sourceCurrency: 'USD',
        sourceAmount: 10000,
        fxRate: '0.90',
        fxSource: 'manual' as const,
      }),
    };
    const payable = {
      ...proposalLine('1600', -9000, {
        sourceCurrency: 'USD',
        sourceAmount: 10000,
        fxRate: '0.90',
        fxSource: 'manual' as const,
      }),
    };
    const withPair = (vat: number) => [
      purchase,
      proposalLine('1520', vat, named),
      proposalLine('1530', -vat, named),
      payable,
    ];
    const check = (lines: ProposalLine[]) =>
      proposalProblems({ lines, entryDate: '2027-01-12', accounts: ACCOUNTS, baseCurrency: 'EUR' });
    // 21% of the €100.00 the lines name would put €21 in 4b and 5b on a purchase of €90.00.
    const named21 = withPair(2100);
    expect(boxes(named21)).toMatchObject({ '4b': [9000, 2100], '5b': 2100 });
    expect(reverseChargeMisfits(named21, ACCOUNTS, 'EUR')).toEqual([0]);
    expect(check(named21)).toEqual(['vat_review']);
    // 21% of the booked €90.00 fits, and the return's base is the booked euros, not the base the lines name.
    const booked = withPair(1890);
    expect(check(booked)).toEqual([]);
    expect(boxes(booked)).toMatchObject({ '4b': [9000, 1890], '5b': 1890 });
    // A base named so small its VAT rounds to nothing doesn't excuse a purchase of €90.00 from its pair.
    const tiny = { ...purchase, vatBase: 1 };
    expect(reverseChargeMisfits([tiny, payable], ACCOUNTS, 'EUR')).toEqual([0]);
    // Adding the pair to such a line charges 21% of what it books.
    const added = withReverseChargeVat([{ ...purchase, vatCode: 'eu_services' }, payable], 0, {
      accounts: ACCOUNTS,
    });
    expect(added.ok && added.lines.filter((l) => l.accountCode === '1520').map((l) => l.debit)).toEqual([
      1890,
    ]);
    expect(added.ok && check(added.lines)).toEqual([]);
  });

  it('charges VAT under reverse charge at a Dutch rate only, and holds back VAT no purchase’s pair holds', () => {
    // The supplier's own 19% is no rate the buyer charges themselves.
    const german = fields({
      ...eu,
      vat: [{ vatCode: 'eu_services', rate: '19', base: 10000, vat: 0 }],
    });
    expect(brief(ok(book({ fields: german })).lines)[0]).toEqual(['4500', 10000, 0, 'review']);
    expect(brief(ok(book({ fields: german, reverseChargeRate: '21' })).lines).map((l) => l[1])).toEqual([
      10000, 2100, 0, 0,
    ]);
    const at19 = [
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '19', vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    expect(withReverseChargeVat(at19, 0, { accounts: ACCOUNTS })).toEqual({ ok: false, missing: ['rate'] });
    const at21 = withReverseChargeVat(at19, 0, { accounts: ACCOUNTS, rate: '21' });
    expect(at21.ok && brief(at21.lines).map((l) => l[1] || l[2])).toEqual([10000, 2100, 2100, 10000]);
    // A line naming no rate may carry either Dutch rate, and no other.
    const unnamed = (vat: number) => [
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatBase: 10000 }),
      proposalLine('1520', vat, { vatCode: 'eu_services', vatBase: 10000 }),
      proposalLine('1530', -vat, { vatCode: 'eu_services', vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    expect(reverseChargeMisfits(unnamed(2100), ACCOUNTS)).toEqual([]);
    expect(reverseChargeMisfits(unnamed(900), ACCOUNTS)).toEqual([]);
    expect(reverseChargeMisfits(unnamed(1900), ACCOUNTS)).toEqual([0]);
    // A pair worked out at 19% is held back.
    const pair19 = [
      at19[0] as ProposalLine,
      proposalLine('1520', 1900, { vatCode: 'eu_services', vatRate: '19', vatBase: 10000 }),
      proposalLine('1530', -1900, { vatCode: 'eu_services', vatRate: '19', vatBase: 10000 }),
      proposalLine('1600', -10000),
    ];
    expect(reverseChargeMisfits(pair19, ACCOUNTS)).toEqual([0]);
    // The supplier's VAT line given the purchase's reverse-charge code would be deducted in 5b: held back.
    const stray = [
      proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1530', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
      proposalLine('1520', 1900, { vatCode: 'eu_services', vatRate: '19', vatBase: 10000 }),
      proposalLine('1600', -11900),
    ];
    expect(reverseChargeMisfits(stray, ACCOUNTS)).toEqual([3]);
    expect(proposalProblems({ lines: stray, entryDate: '2027-01-12', accounts: ACCOUNTS })).toEqual([
      'vat_review',
    ]);
  });

  it('says what it needs when it can’t add them', () => {
    const draft = choose(ok(book({ fields: eu })).lines, 0, 'non_eu_services');
    expect(withReverseChargeVat(draft, 0, { accounts: ACCOUNTS })).toEqual({ ok: false, missing: ['rate'] });
    expect(
      withReverseChargeVat(draft, 0, {
        accounts: ACCOUNTS.filter((a) => a.role !== 'vat_reverse_charge' && a.role !== 'vat_payable'),
        rate: '21',
      }),
    ).toEqual({ ok: false, missing: ['role:vat_reverse_charge'] });
  });

  it('leaves the non-purchase roles out of reverse-charge drafting, pairing and misfits', () => {
    for (const role of ALL_NON_PURCHASE_ROLES) {
      for (const type of ['asset', 'expense', 'liability', 'equity'] as const) {
        const extra = account('1190', type, role);
        const chart = [...ACCOUNTS, extra];
        const lines = [
          proposalLine('1190', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
          proposalLine('1600', -10000),
        ];
        // isPurchaseLine & withReverseChargeVat skip it: no VAT pair is added.
        expect(withReverseChargeVat(lines, 0, { accounts: chart, rate: '21' }), `${role} ${type}`).toEqual({
          ok: true,
          lines,
        });
        // reverseChargeMisfits skips it too: not a purchase line and not a purchase base account.
        expect(reverseChargeMisfits(lines, chart), `${role} ${type}`).toEqual([]);
        // reverseChargePair never treats it as a main purchase line.
        const withPair = [
          lines[0] as ProposalLine,
          proposalLine('1520', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
          proposalLine('1530', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
          lines[1] as ProposalLine,
        ];
        expect(reverseChargePair(withPair, 0, chart), `${role} ${type}`).toBeNull();
      }
    }
  });

  it('leaves receivables and payables out on every type, and current_account on any type other than expense', () => {
    const cases: { type: BookingAccount['type']; role: BookingAccount['role']; purchase: boolean }[] = [
      { type: 'asset', role: 'receivables', purchase: false },
      { type: 'expense', role: 'receivables', purchase: false },
      { type: 'liability', role: 'payables', purchase: false },
      { type: 'expense', role: 'payables', purchase: false },
      { type: 'asset', role: 'current_account', purchase: false },
      { type: 'liability', role: 'current_account', purchase: false },
      { type: 'equity', role: 'current_account', purchase: false },
      { type: 'expense', role: 'current_account', purchase: true },
    ];
    for (const { type, role, purchase } of cases) {
      const target = account('0700', type, role);
      const chart = [...ACCOUNTS, target];
      const lines = [
        proposalLine('0700', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        proposalLine('1100', -10000),
      ];
      const out = withReverseChargeVat(lines, 0, { accounts: chart, rate: '21' });
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.lines.length, `${role} on ${type}`).toBe(purchase ? 4 : 2);
        const pair = reverseChargePair(out.lines, 0, chart);
        expect(pair !== null, `${role} on ${type}`).toBe(purchase);
      }
    }
    // In withReverseChargeVat's domestic-VAT check, an asset current_account or transit line never shields
    // stray supplier input VAT from going to review.
    const chart = [
      ...ACCOUNTS,
      account('0700', 'asset', 'current_account'),
      account('1190', 'asset', 'transit'),
    ];
    for (const code of ['0700', '1190']) {
      const mixed = [
        proposalLine('4500', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        proposalLine(code, 10000, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        proposalLine('1520', 2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        proposalLine('1600', -22100),
      ];
      const res = withReverseChargeVat(mixed, 0, { accounts: chart, rate: '21' });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const supplierVat = res.lines.find((l) => l.accountCode === '1520' && l.vatCode !== 'eu_services');
        expect(supplierVat?.vatCode, code).toBe('review');
      }
    }
  });

  it('keeps the VAT return unchanged for coded lines on receivables, payables and current_account from memorials and imports', () => {
    const chart = [
      ...ACCOUNTS,
      account('0700', 'liability', 'current_account'),
      account('0701', 'asset', 'current_account'),
      account('0702', 'expense', 'current_account'),
    ];
    const byCode = new Map(chart.map((a) => [a.code, a]));
    const entries: ProposalLine[][] = [
      // Coded line on an expense current_account (e.g. imported memorial): counts as a 4b purchase base.
      [
        proposalLine('0702', 10000, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        proposalLine('1520', 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        proposalLine('1530', -2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        proposalLine('1600', -10000),
      ],
      // Coded lines on asset receivables, liability payables and liability/asset current_account:
      // vatLineMisfits flags them to review and counts them nowhere, just as before.
      [
        proposalLine('1300', 5000, { vatCode: 'eu_services', vatBase: 5000 }),
        proposalLine('0700', 5000, { vatCode: 'eu_services', vatBase: 5000 }),
        proposalLine('0701', 5000, { vatCode: 'eu_services', vatBase: 5000 }),
        proposalLine('1600', -15000, { vatCode: 'eu_services', vatBase: 15000 }),
      ],
    ];
    const items = entries.flatMap((entry, ei) => {
      const misfits = new Set(vatLineMisfits(entry, (l) => byCode.get(l.accountCode)));
      return entry.flatMap((l, li) => {
        const ref = `${ei}:${li}`;
        if (misfits.has(li))
          return [
            {
              ref,
              vatCode: l.vatCode,
              side: 'sale' as const,
              part: 'base' as const,
              amount: 0,
              review: 'unexpected_vat' as const,
            },
          ];
        const item = vatItemFromLedgerLine(
          { ref, vatCode: l.vatCode, debit: l.debit, credit: l.credit },
          byCode.get(l.accountCode) as BookingAccount,
        );
        return item ? [item] : [];
      });
    });
    const report = vatReturn(items);
    expect(report.rubrics.find((r) => r.rubric === '4b')).toMatchObject({ base: 10000, vat: 2100 });
    expect(report.rubrics.find((r) => r.rubric === '5b')).toMatchObject({ vat: 2100 });
    expect(report.toReview).toEqual([
      { ref: '1:0', reason: 'unexpected_vat' },
      { ref: '1:1', reason: 'unexpected_vat' },
      { ref: '1:2', reason: 'unexpected_vat' },
      { ref: '1:3', reason: 'unexpected_vat' },
    ]);
  });
});
