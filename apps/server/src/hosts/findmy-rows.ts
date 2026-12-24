/**
 * Find My's rows, read as people (docs/decisions/findmy-follow.md): the one line of words Find My gives for each person,
 * and what Whombat may ask the geocoder from it. Find My words a row in the Mac's language, so what a word means is
 * read from where it stands, and only then from the words Whombat knows. Pure.
 */
import { createHash } from 'node:crypto';
import { HOST_FIND_MY_PEOPLE_MAX, type HostFindMyPerson, type HostUiElement } from '@whombat/core';

/** Find My's word for a person near the Mac, in the languages it is likely to speak. */
const NEARBY: ReadonlySet<string> = new Set([
  'nearby',
  'in de buurt',
  'dichtbij',
  'in der nähe',
  'à proximité',
  'cerca',
  'nelle vicinanze',
  'por perto',
  'perto',
]);

/**
 * Places Find My names after the person's own cards: alone they say nothing about where on a map, and the geocoder
 * would find some other place of that name.
 */
const OWN_PLACE_LABELS: ReadonlySet<string> = new Set(
  [
    ['home', 'work', 'school', 'gym'],
    ['thuis', 'huis', 'werk', 'sportschool'],
    ['zuhause', 'arbeit', 'schule', 'fitnessstudio'],
    ['domicile', 'maison', 'travail', 'école', 'salle de sport'],
    ['casa', 'trabajo', 'escuela', 'gimnasio'],
    ['lavoro', 'scuola', 'palestra'],
    ['trabalho', 'escola', 'ginásio'],
  ].flat(),
);

/**
 * How far away someone is (“5,5 km”, “800 m”, “3.4 mi”): never a street, though a decimal comma looks like one, and no
 * place either.
 */
const DISTANCE = /^[<~≈]?\s*\d+(?:[.,]\d+)?\s*(?:km|m|mi|ft|yd)$/i;

/** A town with its state or province (“San Jose, CA”). */
const TOWN_WITH_STATE = /^[^,]+,\s*\p{Lu}{2,3}$/u;

/** Whether words are a street with its town: “Damrak 1, Amsterdam” or, as Find My mostly has it, “Damrak, Amsterdam”. */
const isStreet = (words: string) => words.includes(',') && !TOWN_WITH_STATE.test(words);

/** A row of Find My's sidebar, in Find My's own words. */
export interface FindMyRow {
  name: string;
  place: string | null;
  address: string | null;
  when: string | null;
  nearby: boolean;
}

/** A row's parts: Find My joins them with a middle dot between no-break spaces. */
export function rowParts(description: string): string[] {
  return description
    .split('·')
    .map((p) => p.trim())
    .filter(Boolean);
}

const isNearby = (part: string) => NEARBY.has(part.toLowerCase());

/**
 * A row's description as name, place, street, when and nearby. As Find My lists people: “Mara Visser · Nearby · Home ·
 * Now”, someone further away “Ruben Visser · 5,5 km · Lelystad · Now”, and at times with the street instead of a place
 * (“Noor Visser · Kerkpad, Wilgendam · Now”). The name is first and the when last, a distance is left out, and a row of
 * two parts (“Mara’s Keys · No location found”) has no place.
 *
 * Once a person is chosen their row starts with the place and ends with the street: “Mara Visser · Home · Nearby ·
 * Damrak 1, Amsterdam · 5 minutes ago”, or has only the street when they have no card of their own. `listed` is their row
 * as it was in the list, for reading it after they were chosen: it says which word is the place in any language, and
 * keeps it when the chosen row leaves it out. A row that still looks as listed is read as listed.
 */
export function parseFindMyRow(
  description: string,
  listed: Pick<FindMyRow, 'place'> | null = null,
): FindMyRow | null {
  const parts = rowParts(description);
  const name = parts[0];
  if (!name) return null;
  const when = parts.length >= 2 ? (parts[parts.length - 1] ?? null) : null;
  const said = parts.length >= 3 ? parts.slice(1, -1).filter((p) => !DISTANCE.test(p)) : [];
  let nearby = said.some(isNearby);
  const words = said.filter((p) => !isNearby(p));
  const first = words[0] ?? null;
  const last = words[words.length - 1] ?? null;
  let place: string | null = null;
  let address: string | null = null;
  if (first !== null && last !== null && words.length >= 2) {
    const street = isStreet(last) || (listed !== null && (/\d/.test(last) || first === listed.place));
    if (street) {
      place = first;
      address = last;
      nearby ||= words.length > 2;
    } else {
      // Two words and no street: the word for nearby in a language Whombat doesn't know, and the place.
      place = last;
      nearby = true;
    }
  } else if (last !== null) {
    if (isStreet(last) && last !== listed?.place) {
      address = last;
      place = listed?.place ?? null;
    } else place = last;
  }
  return {
    name: name.slice(0, 200),
    place: place?.slice(0, 300) ?? null,
    address: address?.slice(0, 300) ?? null,
    when: when?.slice(0, 100) ?? null,
    nearby,
  };
}

/** Whether Find My has a location for them at all. */
export const hasLocation = (r: Pick<FindMyRow, 'place' | 'address'>) =>
  r.place !== null || r.address !== null;

/** A person's id: the same for the same name on every read (12 hex characters of its SHA-256). */
export function findMyPersonId(name: string): string {
  return createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 12);
}

/** The buttons that say something about a person: their description has the middle dot, and the name comes first. */
function rowButtons(elements: readonly HostUiElement[]): { name: string; element: HostUiElement }[] {
  return elements.flatMap((element) => {
    if (element.role !== 'AXButton' || !element.description?.includes('·')) return [];
    const name = rowParts(element.description)[0]?.slice(0, 200);
    return name ? [{ name, element }] : [];
  });
}

/** The rows of Find My's list by name, those of one name together. */
export function rowsByName(elements: readonly HostUiElement[]): Map<string, HostUiElement[]> {
  const out = new Map<string, HostUiElement[]>();
  for (const { name, element } of rowButtons(elements)) {
    const same = out.get(name);
    if (same) same.push(element);
    else if (out.size < HOST_FIND_MY_PEOPLE_MAX) out.set(name, [element]);
  }
  // Rows of the list stand under each other. A button of that name anywhere else is something about the person.
  for (const [name, same] of out)
    if (same.length > 1) {
      const row = same.reduce((a, b) => (b.x < a.x ? b : a));
      out.set(
        name,
        same.filter((e) => e.x === row.x && e.w === row.w),
      );
    }
  return out;
}

/** Everything Find My says of one name, the list first: a button elsewhere may have the street too. */
export function buttonsOf(elements: readonly HostUiElement[], name: string): HostUiElement[] {
  return rowButtons(elements)
    .filter((b) => b.name === name)
    .map((b) => b.element)
    .sort((a, b) => a.x - b.x);
}

/** Whether two rows of one name can be one person listed twice: nothing about where they are differs. */
function sameWhereabouts(a: FindMyRow, b: FindMyRow): boolean {
  const names = (address: string | null, place: string | null) =>
    address !== null && place !== null && address.toLowerCase().includes(place.toLowerCase());
  if (a.place === b.place) return !a.address || !b.address || a.address === b.address;
  return names(a.address, b.place) || names(b.address, a.place);
}

/** A row in the list. */
export interface ListedRow extends FindMyRow {
  /**
   * Which of several people with this same name it is, from 1; 0 for a name nobody shares. A shared name says nothing
   * about which person a row is, so nothing is ever kept or done by it.
   */
  twin: number;
}

/** Everyone in Find My's list, in its order. */
export function findMyRows(elements: readonly HostUiElement[]): ListedRow[] {
  const rows: ListedRow[] = [];
  for (const same of rowsByName(elements).values()) {
    const people: ListedRow[] = [];
    for (const e of same) {
      const row = parseFindMyRow(e.description ?? '');
      if (row && !people.some((p) => sameWhereabouts(p, row))) people.push({ ...row, twin: 0 });
    }
    rows.push(...(people.length > 1 ? people.map((p, i) => ({ ...p, twin: i + 1 })) : people));
  }
  return rows.slice(0, HOST_FIND_MY_PEOPLE_MAX);
}

/** A row's id: its name's, or one that no person kept anywhere can have when others share the name. */
export function rowId(row: Pick<ListedRow, 'name' | 'twin'>): string {
  return findMyPersonId(row.twin ? `${row.name}\u0000${row.twin}` : row.name);
}

/** What the geocoder is asked for a person: the street, else a place that is somewhere (not “Home”). */
export function geocodeQuery(p: Pick<HostFindMyPerson, 'address' | 'place'>): string | null {
  if (p.address) return p.address;
  if (p.place && !OWN_PLACE_LABELS.has(p.place.toLowerCase())) return p.place;
  return null;
}
