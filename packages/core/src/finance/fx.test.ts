import { describe, expect, it } from 'vitest';
import type { InvoiceFields, ProposalLine } from '../domain/finance.js';
import {
  type BookingAccount,
  buildInvoiceProposal,
  fxMisfits,
  type InvoiceBookingInput,
  proposalLine,
  reverseChargeMisfits,
  signedAmount,
  withReverseChargeVat,
} from './booking.js';
import { emptyInvoiceFields } from './fields.js';
import {
  type EcbQuote,
  ecbPublishes,
  invertEcbRate,
  linesAtFxRate,
  pickEcbRate,
  suggestReceiptRate,
} from './fx.js';
import { CURRENCY_EXPONENTS, convertMinor, percentOf } from './money.js';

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

describe('ecbPublishes', () => {
  it('is every weekday but the TARGET closing days', () => {
    // Thursday and Friday, then a weekend.
    expect(['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'].map(ecbPublishes)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // New Year, Good Friday and Easter Monday (5 April 2026 is Easter Sunday), Labour Day, both Christmas days.
    for (const day of ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-12-25', '2026-12-28'])
      expect(ecbPublishes(day), day).toBe(day === '2026-12-28');
    expect(ecbPublishes('2026-12-24')).toBe(true);
    // Easter moves: 28 March in 2027.
    expect([ecbPublishes('2027-03-26'), ecbPublishes('2027-03-29'), ecbPublishes('2027-04-02')]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('knows the decimals of every currency the ECB quotes', () => {
    // The ECB's list on 1 December 2026 (data-api.ecb.europa.eu, EXR D..EUR.SP00.A).
    const quoted =
      'AUD BRL CAD CHF CNY CZK DKK GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR';
    for (const c of quoted.split(' ')) expect(Object.hasOwn(CURRENCY_EXPONENTS, c), c).toBe(true);
  });
});

describe('pickEcbRate', () => {
  const day = (invoice: string, quotes: readonly EcbQuote[] = USD) =>
    pickEcbRate(quotes, invoice)?.day ?? null;

  it('takes the invoice date’s own rate', () => {
    expect(day('2025-12-23')).toBe('2025-12-23');
    expect(day('2026-01-05')).toBe('2026-01-05');
  });

  it('takes the last rate before a weekend or a TARGET holiday', () => {
    expect(day('2025-12-25')).toBe('2025-12-24');
    expect(day('2025-12-28')).toBe('2025-12-24');
    expect(day('2026-01-01')).toBe('2025-12-31');
    expect(day('2026-01-03')).toBe('2026-01-02');
    expect(day('2026-04-03')).toBe('2026-04-02');
    expect(day('2026-04-06')).toBe('2026-04-02');
  });

  it('never steps back over a working day without its quote', () => {
    // An answer with Tuesday and Thursday but not Wednesday: Wednesday's invoice waits, it never takes Tuesday's.
    const gap = USD.filter((q) => q.day !== '2025-12-30');
    expect(day('2025-12-30', gap)).toBeNull();
    expect(day('2025-12-31', gap)).toBe('2025-12-31');
    // Nor across a weekend whose Friday is missing.
    expect(
      day(
        '2026-01-04',
        USD.filter((q) => q.day !== '2026-01-02'),
      ),
    ).toBeNull();
    // Tuesday after the last quote: its rate may still come.
    expect(day('2026-01-06')).toBeNull();
  });

  it('takes Friday’s rate for a weekend at once, before Saturday’s 17:00', () => {
    // Nothing is published on 3 and 4 January 2026 at any hour: Friday's quote is final.
    expect(day('2026-01-03')).toBe('2026-01-02');
    expect(day('2026-01-04')).toBe('2026-01-02');
  });

  it('takes no rate of a currency the ECB stopped quoting, nor one from before the first quote', () => {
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
const at = (lines: readonly ProposalLine[], rate: string, more: { accounts?: BookingAccount[] } = {}) =>
  linesAtFxRate(lines, rate, { baseCurrency: 'EUR', roundingCode: '8990', ...more });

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

  it('refuses a draft whose amounts were changed in euros: a split line has no dollars left to convert', () => {
    const before = draft();
    const expense = before[0] as ProposalLine;
    const euros = { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null };
    const split = [
      { ...expense, ...euros, debit: 5000, vatBase: null },
      { ...expense, ...euros, accountCode: '4600', debit: expense.debit - 5000, vatBase: null },
      ...before.slice(1),
    ];
    expect(at(split, '0.95')).toEqual({ ok: false, refusal: 'not_faithful' });
    // A line added in euros beside the draft's is the same.
    const added = [...before, proposalLine('4500', 100), proposalLine('2000', -100)];
    expect(at(added, '0.95')).toEqual({ ok: false, refusal: 'not_faithful' });
  });

  it('refuses a draft a rate left a line out of, rather than put that line into rounding', () => {
    // NZD 0.05 and NZD 0.01 VAT at 0.40: the VAT is 0.4 of a cent, so drafting leaves it out.
    const nzd = draft({
      fields: usdInvoice({
        currency: 'NZD',
        totalNet: 5,
        totalVat: 1,
        totalGross: 6,
        vat: [{ vatCode: 'nl_high', rate: '21', base: 5, vat: 1 }],
      }),
      fx: { rate: '0.4', source: 'manual' },
    });
    expect(nzd.some((l) => l.vatBase !== null && l.accountCode !== '4500')).toBe(false);
    expect(at(nzd, '1')).toEqual({ ok: false, refusal: 'not_faithful' });
  });

  it('converts a reverse-charge pair chosen on a dollar purchase with it', () => {
    const before = draft({
      fields: usdInvoice({ totalVat: 0, totalGross: 10101, vat: [], totalNet: 10101 }),
    });
    const index = before.findIndex((l) => l.accountCode === '4500');
    const chosen = before.map((l, i) => (i === index ? { ...l, vatCode: 'non_eu_services' as const } : l));
    const paired = withReverseChargeVat(chosen, index, {
      accounts: ACCOUNTS,
      rate: '21',
      baseCurrency: 'EUR',
    });
    if (!paired.ok) throw new Error(paired.missing.join(','));
    // The pair is in dollars too: 21% of $101.01, at the purchase's rate.
    const pair = paired.lines.filter((l) => l.accountCode === '1520' || l.accountCode === '1530');
    expect(pair.map((l) => l.sourceAmount)).toEqual([percentOf(10101, '21'), percentOf(10101, '21')]);
    expect(reverseChargeMisfits(paired.lines, ACCOUNTS, 'EUR')).toEqual([]);

    const out = at(paired.lines, '0.95', { accounts: ACCOUNTS });
    if (!out.ok) throw new Error(out.refusal);
    expect(reverseChargeMisfits(out.lines, ACCOUNTS, 'EUR')).toEqual([]);
    expect(fxMisfits(out.lines, 'EUR')).toEqual([]);
    expect(sum(out.lines)).toBe(0);
    const input = out.lines.find((l) => l.accountCode === '1520');
    expect(input).toMatchObject({ debit: convertMinor(percentOf(10101, '21'), '0.95'), vatBase: 9596 });

    // A pair kept in euros alone can't follow the rate: refused, never left at the old amount.
    const euroPair = withReverseChargeVat(chosen, index, { accounts: ACCOUNTS, rate: '21' });
    if (!euroPair.ok) throw new Error(euroPair.missing.join(','));
    expect(at(euroPair.lines, '0.95', { accounts: ACCOUNTS })).toEqual({
      ok: false,
      refusal: 'not_faithful',
    });
  });

  it('keeps a dollar purchase under reverse charge on a KOR day without input VAT at a new rate', () => {
    const before = draft({
      fields: usdInvoice({ totalVat: 0, totalGross: 10101, vat: [], totalNet: 10101 }),
    });
    const index = before.findIndex((l) => l.accountCode === '4500');
    const chosen = before.map((l, i) => (i === index ? { ...l, vatCode: 'non_eu_services' as const } : l));
    const kor = withReverseChargeVat(chosen, index, {
      accounts: ACCOUNTS,
      rate: '21',
      baseCurrency: 'EUR',
      noInputVat: true,
    });
    if (!kor.ok) throw new Error(kor.missing.join(','));
    const allow = { allowNoInputVat: true };
    expect(reverseChargeMisfits(kor.lines, ACCOUNTS, 'EUR', allow)).toEqual([]);

    const out = at(kor.lines, '0.95', { accounts: ACCOUNTS });
    if (!out.ok) throw new Error(out.refusal);
    // The VAT stays cost and VAT due, in dollars at the new rate: no input VAT is added beside it.
    expect(out.lines.some((l) => l.accountCode === '1520')).toBe(false);
    const vat = convertMinor(percentOf(10101, '21'), '0.95');
    expect(out.lines.find((l) => l.accountCode === '4500' && l.vatCode === 'none')).toMatchObject({
      debit: vat,
    });
    expect(out.lines.find((l) => l.accountCode === '1530')).toMatchObject({ credit: vat });
    expect(reverseChargeMisfits(out.lines, ACCOUNTS, 'EUR', allow)).toEqual([]);
    expect(fxMisfits(out.lines, 'EUR')).toEqual([]);
    expect(sum(out.lines)).toBe(0);
  });

  it('makes a reverse-charge pair again that came to nothing at the old rate and is worth a cent at the new one', () => {
    // $0.03 under reverse charge at 0.40: its VAT of $0.01 is 0.4 of a cent, so choosing the VAT made no pair.
    const tiny = draft({
      fields: usdInvoice({ totalNet: 3, totalVat: 0, totalGross: 3, vat: [] }),
      fx: { rate: '0.4', source: 'manual' },
    });
    const index = tiny.findIndex((l) => l.accountCode === '4500');
    const chosen = tiny.map((l, i) => (i === index ? { ...l, vatCode: 'non_eu_services' as const } : l));
    const paired = withReverseChargeVat(chosen, index, {
      accounts: ACCOUNTS,
      rate: '21',
      baseCurrency: 'EUR',
    });
    if (!paired.ok) throw new Error(paired.missing.join(','));
    expect(paired.lines.some((l) => l.accountCode === '1520')).toBe(false);
    expect(reverseChargeMisfits(paired.lines, ACCOUNTS, 'EUR')).toEqual([]);
    // At 0.60 the $0.01 is a cent: without its pair the purchase would go in the return with no VAT.
    const missing = paired.lines.map((l) => (l.sourceAmount === null ? l : { ...l, fxRate: '0.6' }));
    expect(reverseChargeMisfits(missing, ACCOUNTS, 'EUR')).toEqual([index]);
    const out = at(paired.lines, '0.6', { accounts: ACCOUNTS });
    if (!out.ok) throw new Error(out.refusal);
    expect(out.lines.find((l) => l.accountCode === '1520')).toMatchObject({ debit: 1, sourceAmount: 1 });
    expect(out.lines.find((l) => l.accountCode === '1530')).toMatchObject({ credit: 1, sourceAmount: 1 });
    expect(reverseChargeMisfits(out.lines, ACCOUNTS, 'EUR')).toEqual([]);
    expect(sum(out.lines)).toBe(0);
    // Back at 0.40 it comes to nothing again, as drafting leaves it out.
    const back = at(out.lines, '0.4', { accounts: ACCOUNTS });
    if (!back.ok) throw new Error(back.refusal);
    expect(back.lines.some((l) => l.accountCode === '1520' || l.accountCode === '1530')).toBe(false);
  });

  it('reads a rate of nothing, or amounts past what a number holds, as lines that don’t fit, never a failure', () => {
    // A purchase under reverse charge without its pair, as an API caller could send it.
    const lines = draft({ fields: usdInvoice(), fx: { rate: '0.95', source: 'manual' } });
    const index = lines.findIndex((l) => l.accountCode === '4500');
    const chosen = lines.map((l, i) =>
      i === index ? { ...l, vatCode: 'non_eu_services' as const, vatRate: '21' } : l,
    );
    const zero = chosen.map((l) => (l.sourceAmount === null ? l : { ...l, fxRate: '0' }));
    expect(reverseChargeMisfits(zero, ACCOUNTS, 'EUR')).toContain(index);
    expect(fxMisfits(zero, 'EUR')).toContain(index);
    const huge = chosen.map((l) =>
      l.sourceAmount === null ? l : { ...l, sourceAmount: Number.MAX_SAFE_INTEGER, fxRate: '999999999' },
    );
    expect(reverseChargeMisfits(huge, ACCOUNTS, 'EUR')).toContain(index);
    expect(fxMisfits(huge, 'EUR')).toContain(index);
  });

  it('refuses a rate whose amounts pass what a number holds, without throwing', () => {
    const big = draft({
      fields: usdInvoice({
        totalNet: 10_000_000,
        totalVat: 2_100_000,
        totalGross: 12_100_000,
        vat: [{ vatCode: 'nl_high', rate: '21', base: 10_000_000, vat: 2_100_000 }],
      }),
    });
    expect(at(big, '999999999')).toEqual({ ok: false, refusal: 'too_large' });
  });

  it('leaves out a line worth less than half a cent at the new rate, as drafting does', () => {
    // A cent more on the total than its groups: drafting puts it on the rounding account, in dollars.
    const before = draft({ fields: usdInvoice({ totalGross: 12223 }) });
    expect(before.some((l) => l.accountCode === '8990' && l.sourceAmount === 1)).toBe(true);
    const out = at(before, '0.004');
    if (!out.ok) throw new Error(out.refusal);
    expect(sum(out.lines)).toBe(0);
    expect(fxMisfits(out.lines, 'EUR')).toEqual([]);
    expect(out.lines.some((l) => l.sourceAmount === 1)).toBe(false);
  });
});

describe('suggestReceiptRate', () => {
  it('picks the stored ECB rate of the receipt day, or the last published day before a weekend or holiday', () => {
    // Exact working day: 2026-01-02 (quote 1.1721 -> 1 / 1.1721 = 0.8531695248)
    expect(
      suggestReceiptRate({
        currency: 'USD',
        gross: 2000,
        date: '2026-01-02',
        booksCurrency: 'EUR',
        ecbQuotes: USD,
      }),
    ).toEqual({
      source: 'ecb',
      currency: 'USD',
      rate: invertEcbRate('1.1721'),
      date: '2026-01-02',
    });

    // Weekend (Saturday 2026-01-03 and Sunday 2026-01-04) steps back to Friday 2026-01-02.
    for (const weekendDay of ['2026-01-03', '2026-01-04']) {
      expect(
        suggestReceiptRate({
          currency: 'USD',
          gross: 2000,
          date: weekendDay,
          booksCurrency: 'EUR',
          ecbQuotes: USD,
        }),
      ).toEqual({
        source: 'ecb',
        currency: 'USD',
        rate: invertEcbRate('1.1721'),
        date: '2026-01-02',
      });
    }

    // Easter Monday (2026-04-06) steps back across Easter weekend + Good Friday to Thursday 2026-04-02.
    expect(
      suggestReceiptRate({
        currency: 'USD',
        gross: 2000,
        date: '2026-04-06',
        booksCurrency: 'EUR',
        ecbQuotes: USD,
      }),
    ).toEqual({
      source: 'ecb',
      currency: 'USD',
      rate: invertEcbRate('1.1525'),
      date: '2026-04-02',
    });
  });

  it('returns null when no ECB rate is stored for a working day, or currency matches books', () => {
    expect(
      suggestReceiptRate({
        currency: 'USD',
        gross: 2000,
        date: '2026-01-06', // Tuesday not in USD fixture
        booksCurrency: 'EUR',
        ecbQuotes: USD,
      }),
    ).toBeNull();
    expect(
      suggestReceiptRate({
        currency: 'USD',
        gross: 2000,
        date: '2026-01-02',
        booksCurrency: 'EUR',
        ecbQuotes: [],
      }),
    ).toBeNull();
    expect(
      suggestReceiptRate({
        currency: 'EUR',
        gross: 2000,
        date: '2026-01-02',
        booksCurrency: 'EUR',
        ecbQuotes: USD,
      }),
    ).toBeNull();
  });

  it('offers the linked euro bank line implied rate first over the ECB rate', () => {
    const out = suggestReceiptRate({
      currency: 'USD',
      gross: 2000,
      date: '2026-01-02',
      booksCurrency: 'EUR',
      bankLine: { id: 'fbn_01', amount: -1840, currency: 'EUR' },
      ecbQuotes: USD,
    });
    expect(out).toEqual({
      source: 'bank_line',
      currency: 'USD',
      rate: '0.92',
      bankAmount: 1840,
      bankLineId: 'fbn_01',
    });
    expect(out).not.toBeNull();
    expect(convertMinor(2000, out?.rate ?? '0', { from: 2, to: 2 })).toBe(1840);
  });

  it('handles zero-decimal and three-decimal currencies and falls back to ECB when bank line cannot be used', () => {
    // 1000 JPY paid as €6.12 -> 0.00612 EUR per JPY.
    const jpy = suggestReceiptRate({
      currency: 'JPY',
      gross: 1000,
      date: '2026-01-02',
      booksCurrency: 'EUR',
      bankLine: { id: 'fbn_jpy', amount: -612, currency: 'EUR' },
    });
    expect(jpy).toEqual({
      source: 'bank_line',
      currency: 'JPY',
      rate: '0.00612',
      bankAmount: 612,
      bankLineId: 'fbn_jpy',
    });
    expect(jpy).not.toBeNull();
    expect(convertMinor(1000, jpy?.rate ?? '0', { from: 0, to: 2 })).toBe(612);

    // 10.000 KWD (10000 fils) paid as €30.00 -> 3 EUR per KWD.
    const kwd = suggestReceiptRate({
      currency: 'KWD',
      gross: 10_000,
      date: '2026-01-02',
      booksCurrency: 'EUR',
      bankLine: { id: 'fbn_kwd', amount: -3000, currency: 'EUR' },
    });
    expect(kwd).toEqual({
      source: 'bank_line',
      currency: 'KWD',
      rate: '3',
      bankAmount: 3000,
      bankLineId: 'fbn_kwd',
    });

    // A bank line in another currency (USD) or incoming (+) is skipped; ECB rate is offered instead.
    expect(
      suggestReceiptRate({
        currency: 'USD',
        gross: 2000,
        date: '2026-01-02',
        booksCurrency: 'EUR',
        bankLine: { id: 'fbn_usd', amount: -2000, currency: 'USD' },
        ecbQuotes: USD,
      }),
    ).toEqual({
      source: 'ecb',
      currency: 'USD',
      rate: invertEcbRate('1.1721'),
      date: '2026-01-02',
    });
  });

  it('returns null when the ECB rate would convert the receipt total to zero', () => {
    expect(
      suggestReceiptRate({
        currency: 'KRW',
        gross: 1,
        date: '2026-01-02',
        booksCurrency: 'EUR',
        ecbQuotes: [{ day: '2026-01-02', quote: '1500' }],
      }),
    ).toBeNull();
  });
});
