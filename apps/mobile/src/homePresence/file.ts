import { documentTextFile } from '../managed/expoStores';
/** The small file where this phone keeps the homes it watches (their circles, what was seen and sent). */
export const HOME_GEOFENCE_FILE = 'whombat-home-geofence.json';

export const placeChoice = (box: string) =>
  documentTextFile(`whombat-home-places-${encodeURIComponent(box)}.txt`);

export function forgetPlaceChoice(box: string) {
  try {
    placeChoice(box).remove();
  } catch {}
}
