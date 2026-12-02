/**
 * An invoice's amounts when its currency is corrected (docs/architecture/finance.md, Documents): amounts are kept in
 * the currency's decimals, so another currency with other decimals would read every amount anew (`150000` read as
 * cents is €1,500.00, read as yen ¥150,000). A correction is one change to the currency and its amounts: those not
 * given again with it keep their value in the new currency's decimals (`150000` cents become `1500` yen), one the new
 * currency can't hold refuses it, and so does a save that keeps any amount as the old number. Pure.
 */
import type { InvoiceFields } from '@whombat/core';
import { currencyExponent, decimalToMinor, minorToDecimal } from '@whombat/core/finance';

/** Every amount in a set of fields by its path (`totalGross`, `vat.0.base`, `lines.3.net`), the empty ones left out. */
export function amountPaths(fields: InvoiceFields): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of ['totalNet', 'totalVat', 'totalGross', 'amountDue'] as const) {
    const value = fields[key];
    if (value !== null) out.set(key, value);
  }
  for (const [i, v] of fields.vat.entries()) {
    out.set(`vat.${i}.base`, v.base);
    out.set(`vat.${i}.vat`, v.vat);
  }
  for (const [i, l] of fields.lines.entries()) out.set(`lines.${i}.net`, l.net);
  return out;
}

/** An amount in one currency's decimals as the same amount in another's; null when it has decimals the other can't hold. */
export function rescaledMinor(amount: number, from: number, to: number): number | null {
  if (from === to) return amount;
  const decimal = minorToDecimal(amount, from)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  return decimalToMinor(decimal, to);
}

/**
 * The fields with their amounts moved from `from`'s decimals to `to`'s, except those `restated` says are given again in
 * the new currency; or the first path that can't be held.
 */
export function amountsInCurrency(
  fields: InvoiceFields,
  from: string | null,
  to: string | null,
  restated: (path: string) => boolean,
): { fields: InvoiceFields; moved: string[] } | { cannot: string } {
  const a = currencyExponent(from);
  const b = currencyExponent(to);
  if (a === b) return { fields, moved: [] };
  const moved: string[] = [];
  let cannot: string | null = null;
  const scale = (path: string, value: number): number => {
    if (restated(path) || value === 0 || cannot) return value;
    const next = rescaledMinor(value, a, b);
    if (next === null) {
      cannot = path;
      return value;
    }
    moved.push(path);
    return next;
  };
  const total = (key: 'totalNet' | 'totalVat' | 'totalGross' | 'amountDue') => {
    const value = fields[key];
    return value === null ? null : scale(key, value);
  };
  const next: InvoiceFields = {
    ...fields,
    totalNet: total('totalNet'),
    totalVat: total('totalVat'),
    totalGross: total('totalGross'),
    amountDue: total('amountDue'),
    vat: fields.vat.map((v, i) => ({
      ...v,
      base: scale(`vat.${i}.base`, v.base),
      vat: scale(`vat.${i}.vat`, v.vat),
    })),
    lines: fields.lines.map((l, i) => ({ ...l, net: scale(`lines.${i}.net`, l.net) })),
  };
  return cannot ? { cannot } : { fields: next, moved };
}

/**
 * The first amount a save that changes the currency to one with other decimals keeps as the same number, or null: that
 * number would be read anew in the new decimals without anyone saying so (`150000` cents, €1,500.00, read as ¥150,000),
 * beside amounts that did move. In such a save each amount is either its old value in the new decimals or given anew;
 * one given anew that happens to be the old number is saved in two steps, the currency first.
 */
export function keptInOldDecimals(before: InvoiceFields, after: InvoiceFields): string | null {
  const from = currencyExponent(before.currency);
  const to = currencyExponent(after.currency);
  if (from === to) return null;
  const old = amountPaths(before);
  for (const [path, value] of amountPaths(after)) {
    if (value === 0 || old.get(path) !== value) continue;
    if (rescaledMinor(value, from, to) !== value) return path;
  }
  return null;
}
