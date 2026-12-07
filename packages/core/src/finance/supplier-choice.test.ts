import { describe, expect, it } from 'vitest';
import type { InvoiceFields, ProposalLine } from '../domain/finance.js';
import { SUPPLIER_CHOICE_KEYS_BEFORE_MORE } from '../domain/finance-supplier-choice.js';
import {
  type BookingAccount,
  type BookingCounterparty,
  buildInvoiceProposal,
  proposalProblems,
} from './booking.js';
import { chartTemplate } from './chart-template.js';
import { emptyInvoiceFields } from './fields.js';
import {
  choiceAccountIn,
  choiceOfAccount,
  commonDutchCode,
  fitsSupplierAccount,
  isPlainSupplierChoice,
  reverseChargeRateOf,
  SUPPLIER_CHOICE_ACCOUNTS,
  SUPPLIER_CHOICE_ORDER,
  supplierAccountOpen,
  supplierChoiceRule,
  supplierChoiceTemplateAccount,
  supplierChoiceVat,
} from './supplier-choice.js';

const TEMPLATE: BookingAccount[] = chartTemplate('nl_small_business').map((a) => ({
  code: a.code,
  type: a.type,
  role: a.role,
  activeFrom: null,
  activeUntil: null,
}));

const party = (overrides: Partial<BookingCounterparty> = {}): BookingCounterparty => ({
  id: 'fcp_supplier00001',
  name: 'Example Cloud Ltd',
  defaultAccountCode: null,
  defaultVatCode: null,
  ...overrides,
});

const invoice = (supplier: Partial<InvoiceFields['supplier']>, overrides: Partial<InvoiceFields> = {}) => ({
  ...emptyInvoiceFields(),
  documentType: 'invoice' as const,
  invoiceNumber: 'INV-1',
  issueDate: '2026-02-01',
  currency: 'EUR',
  supplier: { ...emptyInvoiceFields().supplier, name: 'Example Cloud Ltd', ...supplier },
  totalNet: 10000,
  totalVat: 0,
  totalGross: 10000,
  vat: [{ vatCode: null, rate: '0', base: 10000, vat: 0 }],
  ...overrides,
});

const brief = (lines: readonly ProposalLine[]) => lines.map((l) => [l.accountCode, l.vatCode]);

/** The lines a supplier's invoice drafts after a choice: the choice's account and the VAT it teaches. */
function afterChoice(
  choice: Parameters<typeof supplierChoiceRule>[0],
  country: string,
  fields: InvoiceFields,
  statedCode: Parameters<typeof supplierChoiceVat>[0]['statedCode'] = null,
) {
  const account = SUPPLIER_CHOICE_ACCOUNTS[choice as keyof typeof SUPPLIER_CHOICE_ACCOUNTS];
  const vat = supplierChoiceVat({ rule: supplierChoiceRule(choice), country, statedCode });
  return buildInvoiceProposal({
    kind: 'purchase_invoice',
    fields,
    accounts: TEMPLATE,
    baseCurrency: 'EUR',
    counterparty: party({
      defaultAccountCode: account.code,
      defaultVatCode: vat.vatCode,
      reverseChargeRate: vat.reverseChargeRate,
    }),
  });
}

describe('the plain choices', () => {
  it('each books on an account of the chart template that a supplier’s invoice may take', () => {
    for (const form of ['bv', 'eenmanszaak', null] as const) {
      const template = chartTemplate(form === 'eenmanszaak' ? 'nl_eenmanszaak' : 'nl_small_business');
      for (const choice of SUPPLIER_CHOICE_ORDER) {
        if (!isPlainSupplierChoice(choice)) continue;
        const wanted = SUPPLIER_CHOICE_ACCOUNTS[choice];
        const there = template.find((a) => a.code === wanted.code);
        expect(there, `${form} ${choice}`).toMatchObject({ name: wanted.name, type: wanted.type });
        expect(fitsSupplierAccount(there as NonNullable<typeof there>), `${form} ${choice}`).toBe(true);
        expect(supplierChoiceTemplateAccount(choice, form)).toMatchObject({
          code: wanted.code,
          name: wanted.name,
        });
      }
    }
    expect(SUPPLIER_CHOICE_ORDER.slice(-3)).toEqual(['private', 'other', 'for_accountant']);
    expect(SUPPLIER_CHOICE_ORDER).toHaveLength(19);
  });

  it('offers the newer choices only from minor 108, and none of them books for *Private*', () => {
    const newer = SUPPLIER_CHOICE_ORDER.filter((c) => !SUPPLIER_CHOICE_KEYS_BEFORE_MORE.has(c));
    expect(newer.sort()).toEqual(
      ['bank_costs', 'car', 'food', 'freelancers', 'marketing', 'private', 'rent', 'training'].sort(),
    );
    expect(isPlainSupplierChoice('private')).toBe(false);
  });

  it('names an account by the template’s code and name, else by its name, else not at all', () => {
    expect(choiceOfAccount({ code: '4220', name: 'Software en abonnementen' })).toBe('software');
    expect(choiceOfAccount({ code: '6100', name: 'Telefoon en internet' })).toBe('phone_internet');
    expect(choiceOfAccount({ code: '4220', name: 'Something of my own' })).toBeNull();
  });

  it('finds a choice’s account in a chart by code and name, else its name, the bank’s costs by role', () => {
    const chart = [
      { code: '4220', name: 'Software en abonnementen', role: null },
      { code: '7100', name: 'Telefoon en internet', role: null },
      { code: '7900', name: 'Kosten bank', role: 'bank_costs' },
    ];
    expect(choiceAccountIn(chart, 'hosting')?.code).toBe('4220');
    expect(choiceAccountIn(chart, 'phone_internet')?.code).toBe('7100');
    expect(choiceAccountIn(chart, 'bank_costs')?.code).toBe('7900');
    expect(choiceAccountIn(chart, 'travel')).toBeNull();
  });

  it('takes no account with a role as a supplier’s account but bank costs, as a booking teaches them', () => {
    expect(fitsSupplierAccount({ type: 'asset', role: 'suspense' })).toBe(false);
    expect(fitsSupplierAccount({ type: 'asset', role: 'bank' })).toBe(false);
    // The bank's own costs are an ordinary cost: a payment provider's invoices book there.
    expect(fitsSupplierAccount({ type: 'expense', role: 'bank_costs' })).toBe(true);
    expect(fitsSupplierAccount({ type: 'asset', role: 'bank_costs' })).toBe(false);
    expect(fitsSupplierAccount({ type: 'revenue', role: null })).toBe(false);
    expect(fitsSupplierAccount({ type: 'asset', role: null })).toBe(true);
  });
});

describe('an account open on a card’s days', () => {
  it('is open on every one of them, bounds included; no days asks nothing', () => {
    const days = ['2026-03-01', '2026-06-30'];
    const open = (activeFrom: string | null, activeUntil: string | null) =>
      supplierAccountOpen({ activeFrom, activeUntil }, days);
    expect(open(null, null)).toBe(true);
    expect(open('2026-03-01', '2026-06-30')).toBe(true);
    expect(open(null, '2026-06-29')).toBe(false);
    expect(open('2026-03-02', null)).toBe(false);
    expect(supplierAccountOpen({ activeFrom: '2027-01-01', activeUntil: null }, [])).toBe(true);
  });
});

describe('the VAT a choice teaches', () => {
  const services = supplierChoiceRule('software');
  const goods = supplierChoiceRule('office');
  const exempt = supplierChoiceRule('insurance');

  it('keeps a Dutch supplier’s own rate, and VAT-free by law as exempt', () => {
    expect(supplierChoiceVat({ rule: services, country: 'NL', statedCode: 'nl_high' })).toEqual({
      vatCode: 'nl_high',
      reverseChargeRate: null,
    });
    expect(supplierChoiceVat({ rule: services, country: 'NL', statedCode: null }).vatCode).toBeNull();
    expect(supplierChoiceVat({ rule: exempt, country: 'NL', statedCode: 'nl_high' }).vatCode).toBe(
      'nl_exempt',
    );
  });

  it('reverse charges a supplier elsewhere at the Dutch 21%: services or goods in the EU, services outside it', () => {
    expect(supplierChoiceVat({ rule: services, country: 'IE', statedCode: null })).toEqual({
      vatCode: 'eu_services',
      reverseChargeRate: '21',
    });
    expect(supplierChoiceVat({ rule: goods, country: 'DE', statedCode: null }).vatCode).toBe('eu_goods');
    expect(supplierChoiceVat({ rule: services, country: 'US', statedCode: null })).toEqual({
      vatCode: 'non_eu_services',
      reverseChargeRate: '21',
    });
    // Goods from outside the EU pay their VAT at customs, which an invoice doesn't show.
    expect(supplierChoiceVat({ rule: goods, country: 'US', statedCode: null }).vatCode).toBeNull();
  });

  it('learns nothing where nothing says where the supplier is, or for VAT-free costs from abroad', () => {
    expect(supplierChoiceVat({ rule: services, country: null, statedCode: 'nl_high' }).vatCode).toBeNull();
    expect(supplierChoiceVat({ rule: exempt, country: 'IE', statedCode: null }).vatCode).toBeNull();
  });

  it('teaches travel from abroad no VAT, as a trip or a hotel there is never reverse charged', () => {
    const travel = supplierChoiceRule('travel');
    for (const country of ['IE', 'DE', 'US', 'CH'])
      expect(supplierChoiceVat({ rule: travel, country, statedCode: null }), country).toEqual({
        vatCode: null,
        reverseChargeRate: null,
      });
    // A Dutch supplier's travel keeps the rate its invoices show, as any Dutch supplier's.
    expect(supplierChoiceVat({ rule: travel, country: 'NL', statedCode: 'nl_low' }).vatCode).toBe('nl_low');
    expect(supplierChoiceVat({ rule: travel, country: 'NL', statedCode: null }).vatCode).toBeNull();
  });

  it('takes the rule of the plain choice an account picked with *Something else…* stands for', () => {
    const travel = supplierChoiceRule('other', {
      type: 'expense',
      code: '4400',
      name: 'Reis- en verblijfkosten',
    });
    expect(supplierChoiceVat({ rule: travel, country: 'IE', statedCode: null }).vatCode).toBeNull();
    const own = supplierChoiceRule('other', { type: 'expense', code: '4999', name: 'Something of my own' });
    expect(supplierChoiceVat({ rule: own, country: 'IE', statedCode: null }).vatCode).toBe('eu_services');
  });

  it('takes an account the owner picked as goods when it is an asset', () => {
    expect(supplierChoiceRule('other', { type: 'asset' }).goods).toBe(true);
    expect(supplierChoiceRule('other', { type: 'expense' }).goods).toBe(false);
    expect(supplierChoiceRule('for_accountant').vat).toBe('invoice');
  });

  it('counts the Dutch code most invoices name, 21% first on a tie', () => {
    expect(commonDutchCode(['nl_low', 'nl_high', 'nl_low', null])).toBe('nl_low');
    expect(commonDutchCode(['nl_low', 'nl_high'])).toBe('nl_high');
    expect(commonDutchCode(['eu_services', null])).toBeNull();
  });

  it('reads a reverse-charge rate only as 21 or 9', () => {
    expect(reverseChargeRateOf('21')).toBe('21');
    expect(reverseChargeRateOf('9.00')).toBe('9');
    expect(reverseChargeRateOf('19')).toBeNull();
    expect(reverseChargeRateOf(null)).toBeNull();
  });
});

describe('a supplier’s invoice after its choice', () => {
  it('drafts a foreign supplier’s 0% invoice complete under reverse charge at the rate learned', () => {
    const built = afterChoice('software', 'IE', invoice({ vatId: 'IE0000000AB' }));
    if (!built.ok) throw new Error('not built');
    expect(brief(built.lines)).toEqual([
      ['4220', 'eu_services'],
      ['1520', 'eu_services'],
      ['1530', 'eu_services'],
      ['1600', null],
    ]);
    expect(built.lines[1]?.debit).toBe(2100);
    expect(built.notes).not.toContain('vat_review');
    expect(proposalProblems({ lines: built.lines, entryDate: built.entryDate, accounts: TEMPLATE })).toEqual(
      [],
    );
  });

  it('drafts a Dutch supplier’s invoice at the rate it shows', () => {
    const dutch = invoice(
      { vatId: 'NL000099991B01' },
      { totalVat: 2100, totalGross: 12100, vat: [{ vatCode: null, rate: '21', base: 10000, vat: 2100 }] },
    );
    const built = afterChoice('phone_internet', 'NL', dutch, 'nl_high');
    if (!built.ok) throw new Error('not built');
    expect(brief(built.lines)).toEqual([
      ['4210', 'nl_high'],
      ['1520', 'nl_high'],
      ['1600', null],
    ]);
    expect(proposalProblems({ lines: built.lines, entryDate: built.entryDate, accounts: TEMPLATE })).toEqual(
      [],
    );
  });

  it('leaves an Irish airline’s 0% flight asking about its VAT, never reverse charged', () => {
    const built = afterChoice('travel', 'IE', invoice({ name: 'Example Air Ltd', vatId: 'IE0000000AB' }));
    if (!built.ok) throw new Error('not built');
    expect(brief(built.lines)).toEqual([
      ['4400', 'review'],
      ['1600', null],
    ]);
    expect(built.lines.some((l) => l.vatCode === 'eu_services')).toBe(false);
  });

  it('books a Dutch insurer’s invoice VAT-free', () => {
    const built = afterChoice('insurance', 'NL', invoice({ vatId: 'NL000099991B01' }));
    if (!built.ok) throw new Error('not built');
    expect(brief(built.lines)).toEqual([
      ['4700', 'nl_exempt'],
      ['1600', null],
    ]);
  });

  it('keeps the learned reverse-charge rate off a supplier the business sells to', () => {
    const sale = buildInvoiceProposal({
      kind: 'sales_invoice',
      fields: invoice({}, { buyer: { ...emptyInvoiceFields().buyer, name: 'Example Cloud Ltd' } }),
      accounts: TEMPLATE,
      baseCurrency: 'EUR',
      counterparty: party({
        defaultAccountCode: '4220',
        defaultVatCode: 'eu_services',
        reverseChargeRate: '21',
      }),
    });
    if (!sale.ok) throw new Error('not built');
    // The expense account is no default for a sale, and neither is what was learned with it.
    expect(sale.lines.some((l) => l.accountCode === '4220')).toBe(false);
  });
});
