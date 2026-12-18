import type { MessageValue } from '@whombat/core/i18n';

/**
 * Deleting the person's Whombat account on the phone (`managed/accountDeletion.ts`), where the Whombat app's own words
 * don't fit Whombat Home: the account is one for both apps, so deleting it signs the person out of both, and their
 * homes stay on the phone. The rest (the kicker, the title, the email field, the button) are the shared
 * `copy.account.*` words.
 */
export const ACCOUNT_DELETE_EN = {
  'accountDelete.done': 'Your Whombat account is deleted.',
  'accountDelete.home.sub':
    'This deletes the account you use in Whombat Home and Whombat, and signs you out of both apps on every device. It can’t be undone.',
  'accountDelete.home.deleted.sessions': 'Your sign-in, passkeys and sessions, in both apps on every device',
  'accountDelete.home.deleted.plan': 'Your Whombat Link plan and its billing record',
  'accountDelete.home.deleted.notifications': 'The account’s own notification registrations',
  'accountDelete.home.kept.homes':
    'Your homes and everything in them. This phone keeps opening them with its own key, and their alerts stay.',
  'accountDelete.home.done': 'Your Whombat account is deleted. Your homes stay on this phone.',
  'accountDelete.home.errors.orgHasDevices':
    'A home or a Whombat is still on your Whombat Link. Remove it from Whombat Link first, or contact support.',
  'accountDelete.home.errors.subscriptionLive':
    'Your Whombat Link subscription is still running. Cancel it on the account page at app.whombat.com first.',
} as const satisfies Record<string, MessageValue>;

export const ACCOUNT_DELETE_NL: Record<keyof typeof ACCOUNT_DELETE_EN, MessageValue> = {
  'accountDelete.done': 'Je Whombat-account is verwijderd.',
  'accountDelete.home.sub':
    'Dit verwijdert het account dat je in Whombat Home en Whombat gebruikt, en logt je in beide apps uit op elk apparaat. Dit kun je niet ongedaan maken.',
  'accountDelete.home.deleted.sessions': 'Je inlog, passkeys en sessies, in beide apps op elk apparaat',
  'accountDelete.home.deleted.plan': 'Je Whombat Link-abonnement en de betaalgegevens ervan',
  'accountDelete.home.deleted.notifications': 'De eigen aanmeldingen voor meldingen van het account',
  'accountDelete.home.kept.homes':
    'Je huizen en alles erin. Deze telefoon blijft ze openen met zijn eigen sleutel, en hun meldingen blijven.',
  'accountDelete.home.done': 'Je Whombat-account is verwijderd. Je huizen blijven op deze telefoon.',
  'accountDelete.home.errors.orgHasDevices':
    'Er staat nog een huis of een Whombat op je Whombat Link. Verwijder die eerst uit Whombat Link, of neem contact op met support.',
  'accountDelete.home.errors.subscriptionLive':
    'Je Whombat Link-abonnement loopt nog. Zeg het eerst op via de accountpagina op app.whombat.com.',
};
