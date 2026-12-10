import { splitPairs } from './pairs.js';

/** The two sentences `@whombat/protocol` shows people: a version refusal and the Link offer. */
export const PROTOCOL = splitPairs({
  'version.refusal.client': [
    'Update the app to use this Whombat.',
    'Werk de app bij om deze Whombat te gebruiken.',
  ],
  'version.refusal.appliance': [
    'This Whombat needs an update to work with this app.',
    'Deze Whombat heeft een update nodig om met deze app te werken.',
  ],
  'link.price': ['€4 a month', '€4 per maand'],
  'link.priceYear': ['€40 a year', '€40 per jaar'],
  'link.trial': ['First month free', 'Eerste maand gratis'],
  'link.offer': [
    '{trial}, then {price} for up to {boxes} Whombats',
    '{trial}, daarna {price} voor maximaal {boxes} Whombats',
  ],
});
