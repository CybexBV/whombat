import type { MessageValue } from '@whombat/core/i18n';

/**
 * What Whombat's Inbox says about the person's homes (docs/contracts/home-inbox.md): the offer to check them here, one
 * line per home with its Check, and what a check found. Whombat Home keeps the household's own alerts.
 */
export const HOME_INBOX_EN = {
  'homeInbox.heading': 'At home',
  'homeInbox.offer.title': 'Check your home from here',
  'homeInbox.offer.body': 'See what needs you at home. Your passkey confirms each check.',
  'homeInbox.offer.turnOn': 'Turn on',
  'homeInbox.home': 'Your home',
  'homeInbox.homeKey': 'Your home · {key}',
  'homeInbox.idle': 'See what needs you there. Your passkey confirms it.',
  'homeInbox.check': 'Check',
  'homeInbox.checkLabel': 'Check {home}',
  'homeInbox.checking': 'Waiting for your passkey…',
  'homeInbox.checkAgain': 'Check again',
  'homeInbox.checked': 'Checked at {time}.',
  'homeInbox.nothing': 'Nothing needs you there. Checked at {time}.',
  'homeInbox.refused': 'Your home didn’t take this passkey. Only its owner can check it here.',
  'homeInbox.unreachable': 'Couldn’t reach your home. Try again in a moment.',
  'homeInbox.tryAgain': 'Try again',
  'homeInbox.olderHome': 'This home needs an update before Whombat can check it. You can see it on the web.',
  'homeInbox.olderApp': 'Update Whombat to check this home here. You can see it on the web.',
  'homeInbox.web': 'Open on the web',
  'homeInbox.webHint': 'Opens {home} in your browser',
  'homeInbox.turnOff': 'Stop checking here',
  'homeInbox.turnOffHint': 'Whombat stops asking your home. Whombat Home keeps sending its alerts.',
};

export const HOME_INBOX_NL: Record<keyof typeof HOME_INBOX_EN, MessageValue> = {
  'homeInbox.heading': 'Thuis',
  'homeInbox.offer.title': 'Bekijk je huis vanaf hier',
  'homeInbox.offer.body': 'Zie wat thuis op je wacht. Je passkey bevestigt elke keer.',
  'homeInbox.offer.turnOn': 'Zet aan',
  'homeInbox.home': 'Je huis',
  'homeInbox.homeKey': 'Je huis · {key}',
  'homeInbox.idle': 'Zie wat daar op je wacht. Je passkey bevestigt het.',
  'homeInbox.check': 'Bekijk',
  'homeInbox.checkLabel': 'Bekijk {home}',
  'homeInbox.checking': 'Wacht op je passkey…',
  'homeInbox.checkAgain': 'Opnieuw bekijken',
  'homeInbox.checked': 'Bekeken om {time}.',
  'homeInbox.nothing': 'Daar wacht niets op je. Bekeken om {time}.',
  'homeInbox.refused': 'Je huis nam deze passkey niet aan. Alleen de eigenaar kan het hier bekijken.',
  'homeInbox.unreachable': 'Je huis was niet bereikbaar. Probeer het zo nog eens.',
  'homeInbox.tryAgain': 'Opnieuw proberen',
  'homeInbox.olderHome':
    'Dit huis heeft eerst een update nodig voordat Whombat het kan bekijken. Je kunt het op het web zien.',
  'homeInbox.olderApp': 'Werk Whombat bij om dit huis hier te bekijken. Je kunt het op het web zien.',
  'homeInbox.web': 'Open op het web',
  'homeInbox.webHint': 'Opent {home} in je browser',
  'homeInbox.turnOff': 'Hier niet meer bekijken',
  'homeInbox.turnOffHint': 'Whombat vraagt je huis niets meer. Whombat Home blijft zijn meldingen sturen.',
};
