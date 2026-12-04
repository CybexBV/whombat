/**
 * The national format of an EU VAT id, per two-letter prefix, as the European Commission's VIES page lists them
 * (https://ec.europa.eu/taxation_customs/vies/#/faq, "What is the structure of a VAT number?", read 2026-12-04).
 * It checks the shape only: whether a number is really registered is what VIES itself answers. Pure.
 */

/** Each prefix's number after the prefix. `9` is a digit, `X` a letter or digit, `L` a letter (VIES, read 2026-12-04). */
const VAT_NUMBER_FORMATS: Readonly<Record<string, RegExp>> = {
  AT: /^U\d{8}$/,
  BE: /^[01]\d{9}$/,
  BG: /^\d{9,10}$/,
  CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/,
  DE: /^\d{9}$/,
  DK: /^\d{8}$/,
  EE: /^\d{9}$/,
  EL: /^\d{9}$/,
  ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^\d{8}$/,
  FR: /^[A-Z0-9]{2}\d{9}$/,
  HR: /^\d{11}$/,
  HU: /^\d{8}$/,
  IE: /^(\d[A-Z0-9+*]\d{5}[A-Z]|\d{7}[A-Z]{2})$/,
  IT: /^\d{11}$/,
  LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/,
  LV: /^\d{11}$/,
  MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/,
  PL: /^\d{10}$/,
  PT: /^\d{9}$/,
  RO: /^\d{2,10}$/,
  SE: /^\d{12}$/,
  SI: /^\d{8}$/,
  SK: /^\d{10}$/,
  // Northern Ireland: 9 or 12 digits, or a government department (GD) or health authority (HA) number.
  XI: /^(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
};

/**
 * Whether `vatNumber` (without its prefix, already upper case and without spaces) has the national format of
 * `prefix`. A prefix VIES doesn't list (`GB`, `GR`, …) never matches.
 */
export function hasVatNumberFormat(prefix: string, vatNumber: string): boolean {
  const format = VAT_NUMBER_FORMATS[prefix];
  if (!format?.test(vatNumber)) return false;
  // Spain: the first and the last character may each be a letter, but not both may be digits.
  if (prefix === 'ES' && /^\d.*\d$/.test(vatNumber)) return false;
  return true;
}
