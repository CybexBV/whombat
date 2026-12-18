/** The Dutch of `en-home-issues.ts`, spread into `nl.ts` (docs/decisions/i18n.md: informal “je”, the glossary's terms). */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_HOME_ISSUES } from './en-home-issues';

export const NL_HOME_ISSUES = {
  'homeIssues.title': 'Thuis',
  'homeIssues.offer': 'Zie hier ook wat thuis op je wacht.',
  'homeIssues.turnOn': 'Zet aan',
  'homeIssues.turnOff': 'Zet uit',
  'homeIssues.line': 'Elke controle vraagt om je passkey. Je huis vertelt Whombat alleen wat op je wacht.',
  'homeIssues.check': 'Controleer',
  'homeIssues.checkAgain': 'Opnieuw controleren',
  'homeIssues.checking': 'Bezig met controleren…',
  'homeIssues.touch': 'Gebruik je passkey om het te controleren.',
  'homeIssues.notChecked': 'Nog niet gecontroleerd',
  'homeIssues.nothing': 'Niets wacht op je',
  'homeIssues.some': { one: '{n} ding wacht op je', other: '{n} dingen wachten op je' },
  'homeIssues.older': 'Dit huis kan hier nog niet antwoorden. Open het om te zien wat op je wacht.',
  'homeIssues.newer': 'Dit huis is nieuwer dan Whombat hier. Open het om te zien wat op je wacht.',
  'homeIssues.open': 'Open',
  'homeIssues.refused': 'Alleen de eigenaar van het huis kan het hier controleren.',
  'homeIssues.unreachable': 'Kon het niet bereiken. Probeer het later opnieuw.',
} as const satisfies Record<keyof typeof EN_HOME_ISSUES, MessageEntry>;
