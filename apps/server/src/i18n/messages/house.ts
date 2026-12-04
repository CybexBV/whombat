/** House's own words: what the owner reads when Apple Home refuses their picks (`house/apple-home.ts`). */
import { splitPairs } from './pairs';

export const HOUSE = splitPairs({
  'house.appleHome.tooMany': [
    'Apple Home can show at most {max} devices from Whombat. You picked {count}.',
    'Apple Home kan hooguit {max} apparaten van Whombat tonen. Je hebt er {count} gekozen.',
  ],
});
