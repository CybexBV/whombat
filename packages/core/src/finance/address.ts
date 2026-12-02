/**
 * A Dutch address from its postcode and house number (Whombat finance.md): what a business's form asks for, how it
 * writes them, and how a street line splits into the street and its number. Pure.
 */

/** A Dutch postcode as it is written (`1234ab` → `1234 AB`); null when it isn't one. */
export function dutchPostcode(value: string | null | undefined): string | null {
  const m = /^\s*([1-9]\d{3})\s*([a-zA-Z]{2})\s*$/.exec(value ?? '');
  return m ? `${m[1]} ${(m[2] as string).toUpperCase()}` : null;
}

/** The most characters a house number with its letter and addition has (`12A-101`, `112 bis`). */
export const HOUSE_NUMBER_MAX = 16;

/**
 * A house number as typed (`12`, `12a`, `12 A`, `12-2`, `12 bis`), with its spaces tidied and a single letter after the
 * number in capitals (`12a` → `12A`); null when it doesn't start with a number.
 */
export function houseNumberText(value: string | null | undefined): string | null {
  const text = (value ?? '').trim().replace(/\s+/g, ' ');
  if (text.length > HOUSE_NUMBER_MAX || !/^[1-9]\d{0,4}[a-zA-Z0-9]*(?:[ -][a-zA-Z0-9]+)*$/.test(text))
    return null;
  return text.replace(/^(\d+)([a-z])(?=$|[ -])/, (_, n: string, l: string) => `${n}${l.toUpperCase()}`);
}

/** A house number's number and what follows it as one key (`12 a-2` → `{number: 12, rest: 'A2'}`). */
export function houseNumberParts(value: string | null | undefined): { number: number; rest: string } | null {
  const text = houseNumberText(value);
  const m = text ? /^(\d+)(.*)$/.exec(text) : null;
  if (!m) return null;
  return { number: Number(m[1]), rest: (m[2] as string).toUpperCase().replace(/[^0-9A-Z]/g, '') };
}

/**
 * A street line split into the street and its house number at the first word that starts one (`Voorbeeldstraat 12 B`
 * → `Voorbeeldstraat`, `12 B`; `1e Voorbeeldstraat 3` → `1e Voorbeeldstraat`, `3`). Null without a number at the end.
 */
export function streetParts(street: string | null | undefined): { street: string; number: string } | null {
  const line = (street ?? '').trim().replace(/\s+/g, ' ');
  for (let i = line.indexOf(' '); i > 0; i = line.indexOf(' ', i + 1)) {
    const number = houseNumberText(line.slice(i + 1));
    if (number) return { street: line.slice(0, i), number };
  }
  return null;
}
