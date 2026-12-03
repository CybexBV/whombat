import { describe, expect, it } from 'vitest';
import type { InvoiceFields, ProposalLine } from '../domain/finance.js';
import {
  type BookingAccount,
  buildInvoiceProposal,
  fxMisfits,
  type InvoiceBookingInput,
  signedAmount,
} from './booking.js';
import { emptyInvoiceFields } from './fields.js';
import { type EcbQuote, invertEcbRate, linesAtFxRate, pickEcbRate } from './fx.js';
import { convertMinor } from './money.js';

// US dollars per euro as the ECB published them (data-api.ecb.europa.eu, EXR D.USD.EUR.SP00.A, read 3 December 2026):
// nothing on 25 and 26 December, 1 January, Good Friday (3 April 2026), Easter Monday (6 April) or a weekend.
const USD: EcbQuote[] = [
  { day: '2025-12-22', quote: '1.1745' },
  { day: '2025-12-23', quote: '1.1786' },
  { day: '2025-12-24', quote: '1.1787' },
  { day: '2025-12-29', quote: '1.1766' },
  { day: '2025-12-30', quote: '1.1757' },
  { day: '2025-12-31', quote: '1.175' },
  { day: '2026-01-02', quote: '1.1721' },
  { day: '2026-01-05', quote: '1.1664' },
  { day: '2026-04-01', quote: '1.1605' },
  { day: '2026-04-02', quote: '1.1525' },
  { day: '2026-04-07', quote: '1.1557' },
];

describe('invertEcbRate', () => {
  it('turns units per euro into euros per unit, rounded half up to 10 decimals', () => {
    expect(invertEcbRate('1.0827')).toBe('0.9236168837');
    expect(invertEcbRate('0.83400')).toBe('1.1990407674');
    expect(invertEcbRate('173.61')).toBe('0.0057600369');
    expect(invertEcbRate('19926.61')).toBe('0.0000501842');
    expect(invertEcbRate('1.175')).toBe('0.8510638298');
    // Trailing zeros are left off.
    expect(invertEcbRate('2')).toBe('0.5');
    expect(invertEcbRate('0.8')).toBe('1.25');
  });

  it('refuses what is no quote', () => {
    for (const bad of ['0', '0.0000', '', 'NaN', '-1.2', '1,08']) expect(invertEcbRate(bad)).toBeNull();
  });
});

describe('pickEcbRate', () => {
  const day = (invoice: string, covered: string | null = '2026-12-02') =>
    pickEcbRate(USD, invoice, covered)?.day ?? null;

  it('takes the invoice date’s own rate', () => {
    expect(day('2025-12-23')).toBe('2025-12-23');
    // Even when the stored days are not known to be complete yet: the day itself is there.
    expect(day('2026-01-05', '2026-01-04')).toBe('2026-01-05');
  });

  it('takes the last rate before a weekend or a TARGET holiday', () => {
    expect(day('2025-12-25')).toBe('2025-12-24');
    expect(day('2025-12-28')).toBe('2025-12-24');
    expect(day('2026-01-01')).toBe('2025-12-31');
    expect(day('2026-01-03')).toBe('2026-01-02');
    expect(day('2026-04-03')).toBe('2026-04-02');
    expect(day('2026-04-06')).toBe('2026-04-02');
  });

  it('waits while the day’s rate may still come', () => {
    expect(day('2026-01-03', null)).toBeNull();
    expect(day('2026-01-06', '2026-01-05')).toBeNull();
    expect(day('2026-01-06', '2026-01-06')).toBe('2026-01-05');
  });

  it('takes no rate older than a week, nor one from before the first quote', () => {
    // The ECB stopped quoting: the last rate is months old.
    expect(day('2026-03-31')).toBeNull();
    expect(day('2025-12-01')).toBeNull();
  });
});

const ACCOUNTS: BookingAccount[] = [
  { code: '1600', type: 'liability', role: 'payables', activeFrom: null, activeUntil: null },
  { code: '1520', type: 'asset', role: 'vat_receivable', activeFrom: null, activeUntil: null },
  { code: '1530', type: 'liability', role: 'vat_reverse_charge', activeFrom: null, activeUntil: null },
  { code: '2000', type: 'liability', role: 'suspense', activeFrom: null, activeUntil: null },
  { code: '8990', type: 'expense', role: 'rounding', activeFrom: null, activeUntil: null },
  { code: '4500', type: 'expense', role: null, activeFrom: null, activeUntil: null },
];

function usdInvoice(overrides: Partial<InvoiceFields> = {}): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    invoiceNumber: '2026-1001',
    issueDate: '2026-04-06',
    currency: 'USD',
    supplier: { ...emptyInvoiceFields().supplier, name: 'Example Tools Inc.' },
    totalNet: 10101,
    totalVat: 2121,
    totalGross: 12222,
    vat: [{ vatCode: 'nl_high', rate: '21', base: 10101, vat: 2121 }],
    ...overrides,
  };
}

const draft = (input: Partial<InvoiceBookingInput> = {}): ProposalLine[] => {
  const built = buildInvoiceProposal({
    kind: 'purchase_invoice',
    fields: usdInvoice(),
    accounts: ACCOUNTS,
    baseCurrency: 'EUR',
    counterparty: {
      id: 'fcp_exampletools1',
      name: 'Example Tools Inc.',
      defaultAccountCode: '4500',
      defaultVatCode: null,
    },
    documentId: 'fdc_document00001',
    fx: { rate: invertEcbRate('1.1525') as string, source: 'ecb' },
    ...input,
  });
  if (!built.ok) throw new Error(`not built: ${built.missing.join(',')}`);
  return built.lines;
};

const sum = (lines: readonly ProposalLine[]) => lines.reduce((a, l) => a + signedAmount(l), 0);

describe('linesAtFxRate', () => {
  it('converts every foreign line again at the owner’s rate and keeps the draft balanced', () => {
    const before = draft();
    const out = linesAtFxRate(before, '0.95', { baseCurrency: 'EUR', roundingCode: '8990' });
    if (!out.ok) throw new Error(out.refusal);
    for (const l of out.lines.filter((x) => x.sourceAmount !== null)) {
      expect(l).toMatchObject({ fxRate: '0.95', fxSource: 'manual', sourceCurrency: 'USD' });
      expect(Math.abs(signedAmount(l))).toBe(convertMinor(l.sourceAmount as number, '0.95'));
    }
    expect(sum(out.lines)).toBe(0);
    expect(fxMisfits(out.lines, 'EUR')).toEqual([]);
    // The expense line's VAT base is its own amount again; the VAT line's base follows it.
    const [expense, vat] = out.lines;
    expect(expense?.vatBase).toBe(signedAmount(expense as ProposalLine));
    expect(vat?.vatBase).toBe(expense?.vatBase);
  });

  it('puts what the conversions leave on the rounding line, or beside the largest line without one', () => {
    // $101.01 and $21.21 at 0.5 round up each, the $122.22 total doesn't: a cent is left.
    const withRounding = linesAtFxRate(draft(), '0.5', { baseCurrency: 'EUR', roundingCode: '8990' });
    if (!withRounding.ok) throw new Error(withRounding.refusal);
    expect(sum(withRounding.lines)).toBe(0);
    expect(withRounding.lines.filter((l) => l.accountCode === '8990')).toHaveLength(1);

    const noRounding = ACCOUNTS.filter((a) => a.role !== 'rounding');
    const before = draft({ accounts: noRounding });
    const out = linesAtFxRate(before, '0.5', { baseCurrency: 'EUR', roundingCode: null });
    if (!out.ok) throw new Error(out.refusal);
    expect(sum(out.lines)).toBe(0);
    expect(fxMisfits(out.lines, 'EUR')).toEqual([]);
    const plain = out.lines.filter((l) => l.sourceCurrency === null);
    expect(plain.every((l) => l.accountCode === '4500')).toBe(true);
    // Back at the ECB rate it books what it booked before.
    const back = linesAtFxRate(out.lines, invertEcbRate('1.1525') as string, {
      baseCurrency: 'EUR',
      roundingCode: null,
      source: 'ecb',
    });
    if (!back.ok) throw new Error(back.refusal);
    expect(back.lines.map(signedAmount).sort()).toEqual(before.map(signedAmount).sort());
  });

  it('refuses a draft without a foreign line, a rate that is none and a rate that makes a line nothing', () => {
    const euros = draft({ fields: usdInvoice({ currency: 'EUR' }), fx: null });
    expect(linesAtFxRate(euros, '0.9', { baseCurrency: 'EUR', roundingCode: '8990' })).toEqual({
      ok: false,
      refusal: 'no_foreign_lines',
    });
    expect(linesAtFxRate(draft(), '0', { baseCurrency: 'EUR', roundingCode: '8990' })).toEqual({
      ok: false,
      refusal: 'not_a_rate',
    });
    expect(linesAtFxRate(draft(), '0.00001', { baseCurrency: 'EUR', roundingCode: '8990' })).toEqual({
      ok: false,
      refusal: 'too_small',
    });
  });
});
