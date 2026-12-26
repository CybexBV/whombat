/** Compare only names in this turn’s personal targets. A spelling suggestion always needs a choice. */
import type { LogicalTarget } from '@whombat/home-api/v2';

export function normal(s: string) {
  return s.normalize('NFC').trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
}

// Speech often splits Dutch compounds or joins English words. Keep numbers and punctuation significant.
function key(text: string) {
  return normal(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/(\p{L})[ ‐‑-]+(?=\p{L})/gu, '$1');
}

function vocabulary(groups: string[][]) {
  const words = new Map<string, string[]>();
  for (const group of groups) {
    const names = group.map(key);
    for (const name of names) words.set(name, names);
  }
  return (name: string) => {
    const word = key(name);
    return words.get(word) ?? [word];
  };
}

export const placeNames = vocabulary([
  ['downstairs', 'ground floor', 'beneden', 'begane grond'],
  ['upstairs', 'boven'],
  ['living room', 'lounge', 'woonkamer', 'huiskamer'],
  ['kitchen', 'keuken'],
  ['bedroom', 'slaapkamer'],
  ['hall', 'hallway', 'hal', 'gang'],
  ['bathroom', 'badkamer'],
  ['office', 'home office', 'study', 'kantoor', 'werkkamer', 'studeerkamer'],
  ['garden', 'tuin'],
  ['dining room', 'eetkamer'],
  ['attic', 'zolder'],
  ['basement', 'kelder'],
  ['conservatory', 'serre'],
  ['guest room', 'logeerkamer'],
  ['nursery', 'baby room', 'babykamer'],
  ['utility room', 'bijkeuken'],
  ['landing', 'overloop'],
]);

const lightNames = vocabulary([
  ['reading lamp', 'reading light', 'leeslamp'],
  ['desk lamp', 'desk light', 'bureaulamp'],
  ['floor lamp', 'staande lamp', 'vloerlamp'],
  ['ceiling light', 'ceiling lamp', 'plafondlamp'],
  ['pendant lamp', 'pendant light', 'hanglamp'],
  ['table lamp', 'tafellamp'],
  ['wall lamp', 'wall light', 'wandlamp'],
  ['night light', 'nachtlamp', 'nachtlampje'],
  ['bedside lamp', 'bedlamp', 'bedlampje'],
]);

const kinds: Partial<Record<LogicalTarget['kind'], string[]>> = {
  light: [
    'light',
    'lights',
    'lamp',
    'lamps',
    'lampen',
    'lampje',
    'lampjes',
    'licht',
    'lichten',
    'lichtje',
    'lichtjes',
    'verlichting',
  ].map(key),
  blind: [
    'blind',
    'blinds',
    'shade',
    'shades',
    'curtain',
    'curtains',
    'roller blind',
    'roller blinds',
    'gordijn',
    'gordijnen',
    'rolgordijn',
    'rolgordijnen',
    'jaloezie',
    'jaloezieën',
    'rolluik',
    'rolluiken',
    'zonwering',
    'zonnescherm',
    'zonneschermen',
  ].map(key),
  climate: ['thermostat', 'heating', 'temperature', 'thermostaat', 'verwarming', 'temperatuur'],
  sensor: ['sensor', 'sensors', 'sensoren'],
  plug: ['plug', 'socket', 'stekker', 'stopcontact'],
};

const plural = new Set(
  'lights lamps lampen lampjes lichten lichtjes verlichting blinds rollerblinds shades curtains gordijnen rolgordijnen rolluiken jaloezieen zonneschermen sensors sensoren'.split(
    ' ',
  ),
);

export function deviceKind(text: string) {
  const word = key(text);
  return Object.entries(kinds).find(([, list]) => list.includes(word))?.[0];
}

export function voiceNames(t: LogicalTarget) {
  const words = kinds[t.kind];
  if (!words) return;
  return { names: t.kind === 'light' ? lightNames(t.name) : [key(t.name)], kinds: words };
}

/** One slip or transposition in a whole name. Never correct a number, a short label or a command. */
function closeName(a: string, b: string): boolean {
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1 || !/^\p{L}+$/u.test(a + b))
    return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length)
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}

interface Names {
  names: string[];
  kinds: string[];
  places: string[];
}

/** Match both halves when a room is supplied. Never discard an unknown room or another word in the request. */
export function voiceSubject(text: string) {
  const parts = /^(.+?) (?:in (?:the |de |het )?|on the |van (?:de |het )?|bij (?:de |het )?)(.+)$/.exec(
    text,
  );
  const what = key(parts?.[1] ?? text);
  const where = parts?.[2] && key(parts[2]);
  return ({ names, places, kinds }: Names, suggest = false) => {
    const same = (a: string, b: string) => a === b || (suggest && closeName(a, b));
    const device = (word: string) => {
      if (names.some((name) => same(word, name))) return 'name';
      if (kinds.includes(word)) return plural.has(word) ? 'plural' : 'kind';
      return;
    };
    if (where) {
      if (places.includes(where)) return device(what);
      if (
        suggest &&
        places.some((p) => closeName(where, p)) &&
        (names.includes(what) || kinds.includes(what))
      )
        return 'name';
      return;
    }
    const direct = device(what);
    if (direct) return direct;
    for (const place of places) {
      if (same(what, place)) return 'place';
      const before = what.endsWith(place) && device(what.slice(0, -place.length).trim());
      const after = what.startsWith(place) && device(what.slice(place.length).trim());
      if (before || after) return before || after;
    }
    if (suggest) {
      for (const word of [...names, ...kinds]) {
        const rest = what.endsWith(word)
          ? what.slice(0, -word.length)
          : what.startsWith(word)
            ? what.slice(word.length)
            : '';
        if (rest && places.some((p) => closeName(rest, p))) return 'name';
      }
    }
    return;
  };
}
