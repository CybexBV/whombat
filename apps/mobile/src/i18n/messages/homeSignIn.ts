import type { MessageValue } from '@whombat/core/i18n';

/**
 * The Whombat Home app's own words for signing in with your passkey (docs/decisions/product-apps.md): it opens homes,
 * never Whombats, so it says homes where the Whombat app says Whombats. Try again, Continue and each home's line are
 * the shared `yourPasskey.*` words.
 */
export const HOME_SIGN_IN_EN = {
  'homeSignIn.opening': 'Opening your homes…',
  'homeSignIn.doneTitle': 'You’re in',
  'homeSignIn.opened': {
    one: 'Your passkey opens 1 home now.',
    other: 'Your passkey opens {count} homes now.',
  },
  'homeSignIn.noneTitle': 'Your homes didn’t open',
  'homeSignIn.noneText':
    'Your passkey worked, but no home let this phone in yet. Try again in a moment, or use another way in.',
  'homeSignIn.noHomeTitle': 'No home to open yet',
  'homeSignIn.noHomeText':
    'Your passkey doesn’t open a home yet. Ask the owner for an invitation, or use another way in.',
  'homeSignIn.unnamed': 'A Whombat Home',
};

export const HOME_SIGN_IN_NL: Record<keyof typeof HOME_SIGN_IN_EN, MessageValue> = {
  'homeSignIn.opening': 'Je huizen openen…',
  'homeSignIn.doneTitle': 'Je bent binnen',
  'homeSignIn.opened': { one: 'Je passkey opent nu 1 huis.', other: 'Je passkey opent nu {count} huizen.' },
  'homeSignIn.noneTitle': 'Je huizen gingen niet open',
  'homeSignIn.noneText':
    'Je passkey werkte, maar nog geen huis liet deze telefoon binnen. Probeer het zo opnieuw, of kies een andere manier.',
  'homeSignIn.noHomeTitle': 'Nog geen huis om te openen',
  'homeSignIn.noHomeText':
    'Je passkey opent nog geen huis. Vraag de eigenaar om een uitnodiging, of kies een andere manier.',
  'homeSignIn.unnamed': 'Een Whombat Home',
};
