/**
 * How Finance writes its values (Whombat finance.md): amounts from integer cents in the page's language (€1,391.50 in
 * English, €1.391,50 in Dutch, a minus as “−” before the sign), the VAT return's whole euros, calendar dates without a
 * time zone (`9 Apr 2027`), months and VAT periods, an IBAN in groups of four and “10 min ago”. Pure, so it is tested
 * on its own; `useFinanceFormat` binds it to the page's language.
 */
import type { DeadlineKind } from '@whombat/core';
import { currencyExponent, MoneyRangeError, minorToDecimal, sumMinor } from '@whombat/core/finance';
import { formatLocaleNumber } from '@whombat/core/i18n';
import { useMemo } from 'react';
import { useWebI18n } from '../../i18n/provider';

/**
 * A whole number of minor units as a number in the page's language, from its exact decimal text: Intl reads a decimal
 * string as written, while dividing a large amount as a float would lose its last minor unit.
 */
function exactNumber(minor: number, exponent: number, locale: string, digits: number): string {
  const abs = Math.abs(minor);
  const value = Number.isSafeInteger(abs) ? minorToDecimal(abs, exponent) : abs / 10 ** exponent;
  // `format` takes a decimal string too; its type only says number.
  return formatLocaleNumber(value as number, locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * An amount in minor units of `currency`, in the page's language, with the currency's own decimals (none in yen, three
 * in dinars, as core's table says). A currency other than EUR or USD carries its code.
 */
export function money(cents: number, currency: string | null | undefined, locale: string): string {
  const code = currency ?? 'EUR';
  const exponent = currencyExponent(code);
  const n = exactNumber(cents, exponent, locale, exponent);
  const sign = cents < 0 ? '−' : '';
  if (code === 'EUR' || code === 'USD') return `${sign}${code === 'EUR' ? '€' : '$'}${n}`;
  return `${sign}${code}\u00a0${n}`;
}

/** Whole euros, as on the VAT return (`€12,600`). */
export function wholeEuros(units: number, locale: string): string {
  return `${units < 0 ? '−' : ''}€${exactNumber(units, 0, locale, 0)}`;
}

/** Amounts added up exactly, or null when the sum is past what a number holds to the minor unit. */
export function exactTotal(values: Iterable<number>): number | null {
  try {
    return sumMinor(values);
  } catch (error) {
    if (error instanceof MoneyRangeError) return null;
    throw error;
  }
}

/**
 * A VAT return box's amount in cents as the comparison shows it: whole euros when it is whole, to the cent when it
 * isn't, so a difference of a few cents never reads as €0.
 */
export function boxAmount(cents: number, locale: string): string {
  return cents % 100 === 0 ? wholeEuros(cents / 100, locale) : money(cents, 'EUR', locale);
}

function utc(date: string): number | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(date);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, m[3] ? Number(m[3]) : 1);
}

function dateParts(date: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const t = utc(date);
  if (t === null) return date;
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(t);
  } catch {
    return date;
  }
}

/** A calendar date with its year: `9 Apr 2027` (`9 apr 2027`). */
export function day(date: string, locale: string): string {
  return dateParts(date.slice(0, 10), locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A calendar date without its year: `9 Apr`. */
export function dayShort(date: string, locale: string): string {
  return dateParts(date.slice(0, 10), locale, { day: 'numeric', month: 'short' });
}

/** A calendar date with full month name and no year: `12 March` (`12 maart`). */
export function dayMonth(date: string, locale: string): string {
  return dateParts(date.slice(0, 10), locale, { day: 'numeric', month: 'long' });
}

/** A month in full: `April 2027` (`april 2027`). */
export function monthName(month: string, locale: string): string {
  return dateParts(month.slice(0, 7), locale, { month: 'long', year: 'numeric' });
}

/** A month's own name, without the year: `April`. */
export function monthOnly(month: string, locale: string): string {
  return dateParts(month.slice(0, 7), locale, { month: 'long' });
}

/** A month in short: `Jan`. */
export function monthShort(month: string, locale: string): string {
  return dateParts(month.slice(0, 7), locale, { month: 'short' });
}

/** A period key's words: a month (`April 2027`), a quarter (`Q1 2027`, its words from `quarter`) or a year. */
export function periodName(
  key: string,
  locale: string,
  quarter: (n: number, year: string) => string,
): string {
  const q = /^(\d{4})-Q([1-4])$/.exec(key);
  if (q) return quarter(Number(q[2]), q[1] as string);
  if (/^\d{4}-\d{2}$/.test(key)) return monthName(key, locale);
  return key;
}

/**
 * Period label for a tax, KVK or handover deadline: shows both years (`2025/2026`) for VPB and KVK when
 * the business uses a broken fiscal year (`fiscalYearStartMonth > 1`), else the ordinary period label.
 */
export function deadlinePeriodLabel(
  kind: DeadlineKind,
  period: string,
  fiscalYearStartMonth: number,
  formatPeriod: (key: string) => string,
): string {
  if ((kind === 'vpb' || kind === 'kvk') && fiscalYearStartMonth > 1 && /^\d{4}$/.test(period)) {
    const year = Number(period);
    return `${year}/${year + 1}`;
  }
  return formatPeriod(period);
}

/** An IBAN in groups of four, as a bank prints it. */
export function ibanGroups(iban: string): string {
  return iban.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** How long ago, in whole minutes or hours; null past a day (then the date is said). */
export function agoParts(at: string, now: number): { unit: 'now' | 'min' | 'hour'; n: number } | null {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  const minutes = Math.max(0, Math.floor((now - t) / 60_000));
  if (minutes < 1) return { unit: 'now', n: 0 };
  if (minutes < 60) return { unit: 'min', n: minutes };
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? { unit: 'hour', n: hours } : null;
}

/** A file's size in the page's language (`14 KB`). */
export function fileSize(bytes: number, locale: string): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${formatLocaleNumber(Math.round(kb), locale)} KB`;
  return `${formatLocaleNumber(kb / 1024, locale, { maximumFractionDigits: 1 })} MB`;
}

/**
 * An exchange rate (`0.9236168837`, units of the books' currency for one of another) in the page's language, to six
 * significant digits (`0.923617`, `0,923617` in Dutch): enough to see which rate it is without its last decimals.
 */
export function fxRateText(rate: string, locale: string): string {
  const value = Number(rate);
  if (!Number.isFinite(value)) return rate;
  return formatLocaleNumber(value, locale, { maximumSignificantDigits: 6, useGrouping: false });
}

/**
 * An exchange rate written with the books' currency sign (`€0.87`, `€0,87`, `$0.92`, `GBP 0.85`), for one-tap rate
 * suggestion labels.
 */
export function rateInCurrency(rate: string, base: string, formatRate: (r: string) => string): string {
  const n = formatRate(rate);
  if (base === 'EUR') return `€${n}`;
  if (base === 'USD') return `$${n}`;
  return `${base}\u00a0${n}`;
}

/** Finance's formatters in the page's language, and its words. */
export function useFinanceFormat() {
  const i18n = useWebI18n();
  const { locale, t } = i18n;
  return useMemo(
    () => ({
      ...i18n,
      money: (cents: number, currency?: string | null) => money(cents, currency, locale),
      whole: (units: number) => wholeEuros(units, locale),
      /** A count (lines, sales) in the page's language, without a currency. */
      count: (n: number) => formatLocaleNumber(n, locale),
      box: (cents: number) => boxAmount(cents, locale),
      day: (date: string) => day(date, locale),
      dayShort: (date: string) => dayShort(date, locale),
      dayMonth: (date: string) => dayMonth(date, locale),
      month: (key: string) => monthName(key, locale),
      monthOnly: (key: string) => monthOnly(key, locale),
      monthShort: (key: string) => monthShort(key, locale),
      period: (key: string) => periodName(key, locale, (n, year) => t('fin.quarter', { n, year })),
      ago: (at: string, now: number) => {
        const parts = agoParts(at, now);
        if (!parts) return day(at, locale);
        if (parts.unit === 'now') return t('fin.ago.now');
        return t(parts.unit === 'min' ? 'fin.ago.min' : 'fin.ago.hour', { n: parts.n });
      },
      size: (bytes: number) => fileSize(bytes, locale),
      rate: (rate: string) => fxRateText(rate, locale),
      rateIn: (rate: string, base: string) => rateInCurrency(rate, base, (r) => fxRateText(r, locale)),
    }),
    [i18n, locale, t],
  );
}

export type FinanceFormat = ReturnType<typeof useFinanceFormat>;
