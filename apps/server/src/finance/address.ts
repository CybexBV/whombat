/**
 * A business's Dutch address from its postcode and house number (docs/decisions/finance.md): the box asks PDOK's
 * Locatieserver, the Dutch government's open search over the address register (BAG), for the street and town at that
 * postcode and number. Only the postcode and number leave the box, with Whombat's User-Agent, and only when the owner
 * fills them in on a business's form; each answer is kept for a day.
 */
import type { FinanceAddressFindQuery, FinanceAddressFound } from '@whombat/core';
import { dutchPostcode, houseNumberParts, houseNumberText } from '@whombat/core/finance';
import { ApiError } from '../lib/errors';
import { openDataGet } from '../lib/open-data';
import type { Services } from '../services';

export const PDOK_SEARCH_URL = 'https://api.pdok.nl/bzk/locatieserver/search/v3_1/free';
/** An answer is kept this long. */
export const ADDRESS_KEEP_MS = 24 * 3_600_000;
const KEPT_MAX = 500;
/** Every address at one postcode and number (its letters and additions) fits in one answer. */
const ROWS = 100;

export const ADDRESS_FIND_WORDS = {
  failed: 'Couldn’t look the address up just now. Try again in a moment.',
} as const;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : undefined);

/** The search for every address at a postcode and house number (its number only; the letter is chosen here). */
export function pdokAddressUrl(postcode: string, number: number): string {
  const p = new URLSearchParams({
    q: `postcode:${postcode.replace(' ', '')} and huisnummer:${number}`,
    fq: 'type:adres',
    fl: 'straatnaam,huisnummer,huisletter,huisnummertoevoeging,postcode,woonplaatsnaam',
    rows: String(ROWS),
  });
  return `${PDOK_SEARCH_URL}?${p}`;
}

/**
 * The address a Locatieserver answer has for the house number as typed: the one with the same letter and addition, or
 * without one; else the street and town of that number with the number as typed (an addition the register doesn't
 * name, such as a floor). Null when the register has no address at that postcode and number. Pure.
 */
export function pdokAddress(json: unknown, query: FinanceAddressFindQuery): FinanceAddressFound | null {
  const postcode = dutchPostcode(query.postcode);
  const typed = houseNumberParts(query.number);
  const asTyped = houseNumberText(query.number);
  if (!postcode || !typed || !asTyped) return null;
  const response =
    json && typeof json === 'object' ? (json as { response?: { docs?: unknown } }).response : undefined;
  const docs = Array.isArray(response?.docs) ? response.docs : [];
  const found: { street: string; city: string; number: string; rest: string }[] = [];
  for (const doc of docs) {
    if (!doc || typeof doc !== 'object') continue;
    const d = doc as Record<string, unknown>;
    const street = str(d.straatnaam);
    const city = str(d.woonplaatsnaam);
    if (!street || !city || dutchPostcode(str(d.postcode)) !== postcode || d.huisnummer !== typed.number)
      continue;
    const letter = str(d.huisletter) ?? '';
    const addition = str(d.huisnummertoevoeging) ?? '';
    const number = `${typed.number}${letter}${addition ? `-${addition}` : ''}`;
    found.push({
      street,
      city,
      number,
      rest: `${letter}${addition}`.toUpperCase().replace(/[^0-9A-Z]/g, ''),
    });
  }
  const same = found.find((f) => f.rest === typed.rest);
  const pick = same ?? found.find((f) => f.rest === '') ?? found[0];
  if (!pick) return null;
  const street = `${pick.street} ${same ? same.number : asTyped}`.slice(0, 200);
  return { street, postcode, city: pick.city.slice(0, 100) };
}

/** What a look-up is kept by: the postcode and the number with its letter and addition. */
function keyOf(query: FinanceAddressFindQuery): string {
  const parts = houseNumberParts(query.number);
  return `${dutchPostcode(query.postcode)}|${parts?.number}|${parts?.rest}`;
}

/** The look-ups of one Whombat, each answer kept a day. */
export class AddressFinder {
  readonly #kept = new Map<string, { address: FinanceAddressFound | null; until: number }>();

  constructor(private readonly services: Services) {}

  /** The address at a postcode and number, or null; a kept answer without asking again. Throws `ApiError` when it can't ask. */
  async find(query: FinanceAddressFindQuery): Promise<FinanceAddressFound | null> {
    const postcode = dutchPostcode(query.postcode);
    const number = houseNumberParts(query.number);
    if (!postcode || !number) return null;
    const key = keyOf(query);
    const kept = this.#kept.get(key);
    if (kept && kept.until > this.services.clock().getTime()) return kept.address;
    let address: FinanceAddressFound | null;
    try {
      const res = await openDataGet(this.services, pdokAddressUrl(postcode, number.number), {
        accept: 'application/json',
      });
      if (res.status !== 200) throw new Error(`PDOK answered ${res.status}`);
      address = pdokAddress(JSON.parse(res.body.toString('utf8')), query);
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'finance: the address register couldn’t be asked');
      throw new ApiError('unavailable', ADDRESS_FIND_WORDS.failed);
    }
    if (this.#kept.size >= KEPT_MAX) this.#kept.delete(this.#kept.keys().next().value as string);
    this.#kept.set(key, { address, until: this.services.clock().getTime() + ADDRESS_KEEP_MS });
    return address;
  }
}

const finders = new WeakMap<Services, AddressFinder>();

/** The Whombat's one address finder (what it kept is the box's). */
export function addressFinderFor(services: Services): AddressFinder {
  let f = finders.get(services);
  if (!f) {
    f = new AddressFinder(services);
    finders.set(services, f);
  }
  return f;
}
