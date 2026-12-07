/**
 * How Finance writes its values on the phone, as the web's Finance does: amounts from whole minor units in the app's
 * language (€1,391.50 in English, €1.391,50 in Dutch, a minus as “−” before the sign), calendar days without a time
 * zone (`9 Apr`), and VAT periods (`Q4 2026`, `K4 2026` in Dutch). Pure, so it is tested on its own.
 */
import { formatLocaleNumber, formatLocaleOf } from '@whombat/core/i18n';
import { mobileTranslator } from '../i18n/translate';

/** The decimals of a currency's minor unit, as the currency's own standard has them; two when the phone can't tell. */
function minorDigits(code: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

function number(minor: number, digits: number, locale: string | null | undefined, whole: boolean): string {
  const value = Math.abs(minor) / 10 ** digits;
  const shown = whole ? Math.round(value) : value;
  return formatLocaleNumber(shown, locale, {
    minimumFractionDigits: whole ? 0 : digits,
    maximumFractionDigits: whole ? 0 : digits,
  });
}

function signed(text: string, minor: number, code: string): string {
  const sign = minor < 0 ? '−' : '';
  if (code === 'EUR') return `${sign}€${text}`;
  if (code === 'USD') return `${sign}$${text}`;
  return `${sign}${code} ${text}`;
}

/** An amount in minor units of `currency`, to the cent: `€1,391.50`, `−€12.00`, `GBP 40.00`. */
export function financeMoney(
  minor: number,
  currency: string | null | undefined,
  locale?: string | null,
): string {
  const code = (currency ?? 'EUR').toUpperCase();
  return signed(number(minor, minorDigits(code), locale, false), minor, code);
}

/** An amount in whole units, for a figure read at a glance: `€12,400`. */
export function financeWhole(
  minor: number,
  currency: string | null | undefined,
  locale?: string | null,
): string {
  const code = (currency ?? 'EUR').toUpperCase();
  return signed(number(minor, minorDigits(code), locale, true), minor, code);
}

/** An amount in whole units rounded down, never up, as the web writes what is yours to spend: €7,954.80 is `€7,954`. */
export function financeWholeDown(
  minor: number,
  currency: string | null | undefined,
  locale?: string | null,
): string {
  const code = (currency ?? 'EUR').toUpperCase();
  const unit = 10 ** minorDigits(code);
  return financeWhole(Math.floor(minor / unit) * unit, code, locale);
}

function utc(date: string): number | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(date.slice(0, 10));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, m[3] ? Number(m[3]) : 1);
}

function dateWords(date: string, locale: string | null | undefined, options: Intl.DateTimeFormatOptions) {
  const t = utc(date);
  if (t === null) return date;
  try {
    return new Intl.DateTimeFormat(formatLocaleOf(locale), { ...options, timeZone: 'UTC' }).format(t);
  } catch {
    return date;
  }
}

/** A calendar day without its year: `9 Apr` (`9 apr`). */
export function financeDay(date: string, locale?: string | null): string {
  return dateWords(date, locale, { day: 'numeric', month: 'short' });
}

/** A calendar day with its month in full, as the sentence of where a document stands says it: `26 July` (`26 juli`). */
export function financeDayMonth(date: string, locale?: string | null): string {
  return dateWords(date, locale, { day: 'numeric', month: 'long' });
}

/** A calendar day with its year: `9 Apr 2027`. */
export function financeDate(date: string, locale?: string | null): string {
  return dateWords(date, locale, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A month key, short: `Oct 2026` (`okt 2026`). */
export function financeMonth(key: string, locale?: string | null): string {
  return dateWords(key, locale, { month: 'short', year: 'numeric' });
}

/** A month key's own name, short and without its year: `Oct` (`okt`). */
export function financeMonthShort(key: string, locale?: string | null): string {
  return dateWords(key.slice(0, 7), locale, { month: 'short' });
}

/** A period key's words: a quarter (`Q4 2026`), a month (`October 2026`) or a year as it is. */
export function financePeriod(key: string, locale?: string | null): string {
  const q = /^(\d{4})-Q([1-4])$/.exec(key);
  if (q) return mobileTranslator(locale).t('finance.quarter', { n: Number(q[2]), year: q[1] as string });
  if (/^\d{4}-\d{2}$/.test(key)) return dateWords(key, locale, { month: 'long', year: 'numeric' });
  return key;
}
