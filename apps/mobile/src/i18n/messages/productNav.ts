import type { MessageValue } from '@whombat/core/i18n';

/**
 * The words that keep the two apps apart: Whombat's one way to Whombat Home (the menu, Manage and the first screen),
 * and the sign-in words and name the Whombat Home app shows in place of Whombat's.
 */
export const PRODUCT_NAV_EN = {
  'productNav.homeApp.title': 'Whombat Home',
  'productNav.homeApp.line': 'Your homes, in their own app',
  'productNav.homeApp.open': 'Open Whombat Home',
  'productNav.homeApp.hint': 'Opens the Whombat Home app, or Whombat Home in your browser',
  'productNav.homeSignIn.title': 'Sign in to Whombat Home',
  'productNav.homeSignIn.tip':
    'Your Whombat account opens the door to your homes. What happens at home stays there.',
  'productNav.homeSignIn.scanSub':
    'On your computer, open Whombat Home in your browser and sign in. Then scan the code it shows for your phone.',
  'productNav.homeSignIn.scanTip': 'One scan signs this phone in. Each home still decides who gets in.',
  'productNav.homeSignIn.emailPlaceholder': 'you@example.com',
  'productNav.homeBrand.name': 'Whombat Home',
};

export const PRODUCT_NAV_NL: Record<keyof typeof PRODUCT_NAV_EN, MessageValue> = {
  'productNav.homeApp.title': 'Whombat Home',
  'productNav.homeApp.line': 'Je huizen, in een eigen app',
  'productNav.homeApp.open': 'Whombat Home openen',
  'productNav.homeApp.hint': 'Opent de app Whombat Home, of Whombat Home in je browser',
  'productNav.homeSignIn.title': 'Log in bij Whombat Home',
  'productNav.homeSignIn.tip':
    'Je Whombat-account opent de deur naar je huizen. Wat thuis gebeurt, blijft thuis.',
  'productNav.homeSignIn.scanSub':
    'Open Whombat Home in de browser op je computer en log in. Scan daarna de code die hij voor je telefoon laat zien.',
  'productNav.homeSignIn.scanTip':
    'Met één scan log je in op deze telefoon. Elk huis beslist zelf wie er binnenkomt.',
  'productNav.homeSignIn.emailPlaceholder': 'jij@example.com',
  'productNav.homeBrand.name': 'Whombat Home',
};
