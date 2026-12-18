import type { MessageValue } from '@whombat/core/i18n';

/**
 * Whombat Home's account part on the phone (`homeBoxApp/HomeLinkCode.tsx`, `HomeLinkClaim.tsx`, `HomeWelcome.tsx`): a
 * Home box that shows a code of eight letters goes into the person's Whombat Link here, then is claimed with the six
 * letters on its screen. Where the phone can't take the code (the iPhone, an older control), the words name Home's own
 * Add a home page on the web (`{page}`). The account site's own words say the rest (`addText`, `whombatLinkText`).
 */
export const HOME_LINK_EN = {
  'homeLink.entry': 'My Home box shows eight letters',
  'homeLink.title': 'Add your Home box to Link',
  'homeLink.sub': 'Its screen shows a code of eight letters. Type it here to reach your home from anywhere.',
  'homeLink.subElsewhere':
    'Its screen shows a code of eight letters. Type it at {page} to reach your home from anywhere.',
  'homeLink.signInFirst': 'Sign in with your Whombat account first. Link is part of your account.',
  'homeLink.signIn': 'Sign in',
  'homeLink.where':
    'Sign in there with the same Whombat account. Your home then shows here under your homes, ready to claim.',
  'homeLink.whereSignIn':
    'Sign in there with your Whombat account. Then sign in here with the same account to see your home under your homes.',
  'homeLink.notHome': 'This code is for a Whombat, not a Whombat Home. Add it in the Whombat app.',
  'homeLink.waiting':
    'Getting your Home box ready to open from anywhere. This usually takes a minute or two.',
  'homeLink.slow':
    'This is taking longer than usual. Your home shows under your homes as soon as it’s ready.',
  'homeLink.toHomes': 'Back to your homes',
  'homeLink.listFailed': 'Your homes in Whombat Link couldn’t be loaded. The homes on this phone still open.',
} as const satisfies Record<string, MessageValue>;

export const HOME_LINK_NL: Record<keyof typeof HOME_LINK_EN, MessageValue> = {
  'homeLink.entry': 'Mijn Home-box toont acht letters',
  'homeLink.title': 'Je Home-box aan Link toevoegen',
  'homeLink.sub': 'Het scherm toont een code van acht letters. Typ die hier om je huis overal te bereiken.',
  'homeLink.subElsewhere':
    'Het scherm toont een code van acht letters. Typ die op {page} om je huis overal te bereiken.',
  'homeLink.signInFirst': 'Log eerst in met je Whombat-account. Link hoort bij je account.',
  'homeLink.signIn': 'Inloggen',
  'homeLink.where':
    'Log daar in met hetzelfde Whombat-account. Je huis staat daarna hier bij je huizen, klaar om te claimen.',
  'homeLink.whereSignIn':
    'Log daar in met je Whombat-account. Log daarna hier in met hetzelfde account om je huis bij je huizen te zien.',
  'homeLink.notHome':
    'Deze code is voor een Whombat, niet voor een Whombat Home. Voeg hem toe in de Whombat-app.',
  'homeLink.waiting':
    'Je Home-box wordt klaargemaakt om overal te openen. Dit duurt meestal een paar minuten.',
  'homeLink.slow': 'Dit duurt langer dan normaal. Je huis staat bij je huizen zodra het klaar is.',
  'homeLink.toHomes': 'Terug naar je huizen',
  'homeLink.listFailed':
    'Je huizen in Whombat Link konden niet worden geladen. De huizen op deze telefoon openen nog.',
};
