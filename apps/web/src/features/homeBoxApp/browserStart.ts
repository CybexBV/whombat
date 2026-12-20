/** Only an initial visit to a home, never a deep link or a click on the Home tab. */
export const startPages = ['home', 'rooms', 'energy', 'devices'] as const;
export type StartPage = (typeof startPages)[number];

export function startKey(box: string, person: string) {
  return `whombat:home-start:${box}:${person}`;
}

export function browserStart(key: string): StartPage {
  try {
    const saved = localStorage.getItem(key);
    return startPages.find((p) => p === saved) ?? 'home';
  } catch {
    return 'home';
  }
}
