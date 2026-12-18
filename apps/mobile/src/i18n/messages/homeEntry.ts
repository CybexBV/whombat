import type { MessageValue } from '@whombat/core/i18n';

/**
 * The words of Whombat Home's own first screen on the phone (`homeBoxApp/HomeWelcome.tsx`): what Home is, the homes
 * this phone opens, adding one, and the person's Whombat account, which Home needs only for Link.
 */
export const HOME_ENTRY_EN = {
  'homeEntry.title': 'Whombat Home',
  'homeEntry.sub': 'Your home’s rooms, devices and dashboards. It works on your Wi-Fi, without an account.',
  'homeEntry.subHomes': 'Open your home, or add another one.',
  'homeEntry.invite': 'Got an invite? Open its link on this phone.',
  'homeEntry.account': 'Your Whombat account',
  'homeEntry.accountLine': 'Only for Link, to reach your home from anywhere.',
  'homeEntry.signedIn': 'Signed in as {email}',
  'homeEntry.signIn': 'Sign in with a Whombat account',
  'homeEntry.signOut': 'Sign out',
  'homeEntry.signOutBody':
    'This phone signs out of your Whombat account. Your homes stay on this phone and keep working.',
  'homeEntry.offline': 'Whombat can’t be reached now. Your homes still open on your Wi-Fi.',
} as const satisfies Record<string, MessageValue>;

export const HOME_ENTRY_NL: Record<keyof typeof HOME_ENTRY_EN, MessageValue> = {
  'homeEntry.title': 'Whombat Home',
  'homeEntry.sub': 'De kamers, apparaten en dashboards van je huis. Het werkt op je Wi-Fi, zonder account.',
  'homeEntry.subHomes': 'Open je huis, of voeg er nog een toe.',
  'homeEntry.invite': 'Heb je een uitnodiging? Open de link op deze telefoon.',
  'homeEntry.account': 'Je Whombat-account',
  'homeEntry.accountLine': 'Alleen voor Link, om je huis overal te bereiken.',
  'homeEntry.signedIn': 'Ingelogd als {email}',
  'homeEntry.signIn': 'Inloggen met een Whombat-account',
  'homeEntry.signOut': 'Uitloggen',
  'homeEntry.signOutBody':
    'Deze telefoon logt uit bij je Whombat-account. Je huizen blijven op deze telefoon en blijven werken.',
  'homeEntry.offline': 'Whombat is nu niet bereikbaar. Je huizen openen nog gewoon op je Wi-Fi.',
};
