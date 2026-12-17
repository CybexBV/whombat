// Decorative only. A room's name never determines what it can control or where a tap goes.
const glyphs = [
  ['laundry', /\b(bijkeuken|washok|wasruimte|laundry|utility)\b/],
  ['kitchen', /\b(keuken|kitchen|eetkamer|dining)\b/],
  ['living', /\b(woonkamer|huiskamer|zitkamer|salon|living|lounge|mancave|den)\b/],
  ['entry', /\b(entreehal|entree|hal|gang|overloop|hall|hallway|entry|entrance|landing|foyer)\b/],
  ['pool', /\b(zwembad|pool)\b/],
  ['cinema', /\b(bioscoop|cinema|theatre|theater|movie)\b/],
  ['gym', /\b(fitness|sportkamer|gym)\b/],
  ['bedroom', /\b(slaapkamer|logeerkamer|kinderkamer|babykamer|bedroom|nursery|guest)\b/],
  ['bathroom', /\b(badkamer|toilet|wc|bath|bathroom|shower)\b/],
  ['play', /\b(chillruimte|speelkamer|games?|gaming|playroom)\b/],
  ['office', /\b(kantoor|werkkamer|bureau|studeerkamer|office|study)\b/],
  [
    'outside',
    /\b(schuilstal|stal|tuin|terras|schuur|buiten|garage|shed|garden|outdoors?|outside|terrace|patio)\b/,
  ],
] as const;
export type DashRoomIcon = (typeof glyphs)[number][0] | 'other';

export function dashRoomIcon(name: string): DashRoomIcon {
  const words = name.toLowerCase().replace(/[_\d]+/g, ' ');
  return glyphs.find(([, match]) => match.test(words))?.[0] ?? 'other';
}
