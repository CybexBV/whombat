/**
 * “Which business?” in bulk (docs/architecture/finance.md, To do): the questions To do can answer many at a time, put
 * in groups. A document is in one group at most, and a group holds two documents or more.
 *
 * - **By addressee**: documents addressed to the same person, who is none of the businesses. The buyer as read has a
 *   name and an address and nothing a business has: no VAT id or KVK number at all, no legal form, and no business's
 *   name (its legal, former or trade name) in it. The same name (salutations and initials' dots aside) at the same
 *   address (postcode and house number, else street, number and city) is the same addressee. These are household bills
 *   sent to the owner at home; one supplier may send the businesses bills too, so answering this group says nothing
 *   about the supplier.
 * - **By supplier**: what is left, by the supplier Finance could tell.
 *
 * What has neither stays a question of its own. Which documents may be grouped at all is the caller's to say (it reads
 * the questions); here is only how they group. Pure.
 */
import type { InvoiceParty } from '../domain/finance.js';
import { hasLegalForm, normalizeName, normalizePostcode } from './fields.js';
import type { RoutingAdministration } from './routing.js';

/** The fewest documents a group holds: one alone is answered on its own row. */
export const WHICH_BUSINESS_GROUP_MIN = 2;

/** What a business is known by, for telling that a buyer is none of them. */
export type GroupingBusiness = Pick<
  RoutingAdministration,
  'legalName' | 'formerNames' | 'tradeNames' | 'vatId' | 'vatTaxNumber' | 'registrationId'
>;

/** One document that waits for “Which business?”, as grouping reads it. */
export interface WhichBusinessWaiting {
  dossierId: string;
  /** The supplier Finance could tell, if any. */
  counterpartyId: string | null;
  buyer: Pick<InvoiceParty, 'name' | 'vatId' | 'registrationId' | 'address'>;
}

export type WhichBusinessGroupBy = 'addressee' | 'supplier';

export interface WhichBusinessGroup<T extends WhichBusinessWaiting> {
  by: WhichBusinessGroupBy;
  /** Stable while the documents say the same: `addressee:<name>|<address>` or `supplier:<counterparty id>`. */
  key: string;
  /** In the order they were given (the caller gives them oldest first). */
  members: T[];
}

/** Words a person's name may start with on an invoice: a salutation or “for the attention of”. */
const SALUTATIONS: ReadonlySet<string> = new Set([
  'dhr',
  'heer',
  'de',
  'mevr',
  'mevrouw',
  'mw',
  'mr',
  'mrs',
  'ms',
  'miss',
  'fam',
  'familie',
  'tav',
  'attn',
  'aan',
]);

/** A person's name made comparable: as `normalizeName` makes it, without a salutation in front. */
function personName(name: string | null | undefined): string | null {
  const words = normalizeName(name)?.split(' ') ?? [];
  // “de” only goes as part of “de heer”: it also starts surnames (“de Vries”).
  while (words.length > 0 && SALUTATIONS.has(words[0] as string)) {
    if (words[0] === 'de' && words[1] !== 'heer') break;
    words.shift();
  }
  const joined = words.join(' ');
  return /[a-z]/.test(joined) ? joined : null;
}

/** The first number in a street line, with the letter right after it (`Voorbeeldstraat 12 a` → `12a`). */
function houseKey(street: string | null | undefined): string | null {
  const m = street ? /(\d+)\s*-?\s*([A-Za-z]{1,2}\b)?/.exec(street) : null;
  return m ? `${m[1]}${(m[2] ?? '').toLowerCase()}` : null;
}

/** An address as one key: postcode and house number, else street, number and city; null when too little is read. */
function addressKey(address: InvoiceParty['address']): string | null {
  if (!address) return null;
  const postcode = normalizePostcode(address.postcode);
  const number = houseKey(address.street);
  if (postcode) return number ? `${postcode} ${number}` : postcode;
  const street = normalizeName(address.street?.replace(/\d.*$/, '') ?? null);
  const city = normalizeName(address.city);
  return street && number && city ? `${street} ${number} ${city}` : null;
}

/** Whether `name` names one of the businesses: one of its names, or one of its names inside it as whole words. */
function namesBusiness(name: string, businesses: readonly GroupingBusiness[]): boolean {
  const padded = ` ${name} `;
  return businesses.some((b) =>
    [b.legalName, ...b.formerNames.map((f) => f.name), ...b.tradeNames].some((known) => {
      const key = normalizeName(known);
      return !!key && (key === name || padded.includes(` ${key} `));
    }),
  );
}

/**
 * The person a document is addressed to, as a key, when it is addressed to someone who is none of the businesses:
 * a name and an address, no VAT id or KVK number, no legal form and no business's name. Null otherwise.
 */
export function personAddressee(
  buyer: WhichBusinessWaiting['buyer'],
  businesses: readonly GroupingBusiness[],
): string | null {
  // A person has no VAT id or KVK number; a buyer with one is a company, ours or someone else's.
  if (buyer.vatId?.trim() || buyer.registrationId?.trim()) return null;
  if (hasLegalForm(buyer.name)) return null;
  const name = personName(buyer.name);
  if (!name || namesBusiness(name, businesses)) return null;
  const address = addressKey(buyer.address);
  return address ? `${name}|${address}` : null;
}

/** The key a document's addressee group has, or null when it has none. */
export const addresseeGroupKey = (
  buyer: WhichBusinessWaiting['buyer'],
  businesses: readonly GroupingBusiness[],
): string | null => {
  const person = personAddressee(buyer, businesses);
  return person ? `addressee:${person}` : null;
};

/**
 * The name a group shows: the one its documents write most often (`Sam de Vries` over one `Dhr. Sam de Vries`), the
 * newest of those on a tie; null when none has one. `names` oldest first.
 */
export function groupName(names: readonly (string | null | undefined)[]): string | null {
  const count = new Map<string, { n: number; last: number }>();
  names.forEach((raw, i) => {
    const name = raw?.trim();
    if (!name) return;
    const was = count.get(name);
    count.set(name, { n: (was?.n ?? 0) + 1, last: i });
  });
  let best: [string, { n: number; last: number }] | null = null;
  for (const entry of count)
    if (!best || entry[1].n > best[1].n || (entry[1].n === best[1].n && entry[1].last > best[1].last))
      best = entry;
  return best ? best[0] : null;
}

/** The key of a supplier's group. */
export const supplierGroupKey = (counterpartyId: string) => `supplier:${counterpartyId}`;

/**
 * The groups among `waiting` (oldest first): by addressee first, then by supplier for what no addressee group took,
 * each with at least `WHICH_BUSINESS_GROUP_MIN` documents. Addressee groups come first, then supplier groups, each
 * largest first (then by key, so the order is stable).
 */
export function whichBusinessGroups<T extends WhichBusinessWaiting>(
  waiting: readonly T[],
  businesses: readonly GroupingBusiness[],
): WhichBusinessGroup<T>[] {
  const collect = (by: WhichBusinessGroupBy, keyOf: (w: T) => string | null, from: readonly T[]) => {
    const groups = new Map<string, T[]>();
    for (const w of from) {
      const key = keyOf(w);
      if (!key) continue;
      const list = groups.get(key);
      if (list) list.push(w);
      else groups.set(key, [w]);
    }
    return [...groups]
      .filter(([, members]) => members.length >= WHICH_BUSINESS_GROUP_MIN)
      .map(([key, members]): WhichBusinessGroup<T> => ({ by, key, members }))
      .sort((a, b) => b.members.length - a.members.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  };
  const byAddressee = collect('addressee', (w) => addresseeGroupKey(w.buyer, businesses), waiting);
  const taken = new Set(byAddressee.flatMap((g) => g.members.map((m) => m.dossierId)));
  const bySupplier = collect(
    'supplier',
    (w) => (w.counterpartyId ? supplierGroupKey(w.counterpartyId) : null),
    waiting.filter((w) => !taken.has(w.dossierId)),
  );
  return [...byAddressee, ...bySupplier];
}
