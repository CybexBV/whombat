/**
 * The Dutch of `en-product-entry.ts` (docs/decisions/i18n.md): informal “je”, the glossary's terms, Whombat's
 * typography. Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_PRODUCT_ENTRY } from './en-product-entry';

export const NL_PRODUCT_ENTRY = {
  'pe.switch.label': 'Producten',
  'pe.switch.whombat': 'Whombat',
  'pe.switch.home': 'Whombat Home',
  'pe.start.label': 'Startpagina',
  'pe.start.line': 'Wat deze browser als eerste opent.',
  'pe.start.last': 'Waar je het laatst was',
  'pe.start.whombat': 'Whombat',
  'pe.start.home': 'Whombat Home',
  'pe.home.name': 'Whombat Home',
  'pe.home.homeLink': 'Whombat Home, je huizen',
  'pe.home.welcomeTitle': 'Welkom bij Whombat Home',
  'pe.home.welcomeSub':
    'Het dashboard, de kamers en de routines van je huis. Log in, doe mee met een huis waarvoor je bent uitgenodigd of stel je eigen huis in.',
  'pe.home.signInLabel': 'INLOGGEN',
  'pe.home.signInLine': 'We mailen je een inloglink. Je huis bepaalt wie erin mag.',
  'pe.home.signInTitle': 'Inloggen bij Whombat Home',
  'pe.home.verifyTip': 'Je account opent de deur naar je huizen. Wat erin staat, blijft thuis.',
  'pe.home.joinLabel': 'MEEDOEN MET EEN HUIS',
  'pe.home.joinLine': 'Plak de uitnodigingslink die je hebt gekregen.',
  'pe.home.joinPlaceholder': 'Uitnodigingslink',
  'pe.home.join': 'Meedoen',
  'pe.home.joinBad': 'Dat is geen uitnodigingslink voor Whombat Home. Controleer hem en probeer het opnieuw.',
  'pe.home.setUpLabel': 'EEN NIEUW HUIS INSTELLEN',
  'pe.home.setUpLine':
    'Stel je huis in met de Whombat Home-app op een telefoon op de Wi-Fi van je huis. Zodra zijn eigen Link aan staat, opent het hier ook.',
  'pe.home.getApp': 'App downloaden',
  'pe.home.codeLabel': 'TOEVOEGEN MET ZIJN CODE',
  'pe.home.codeLine': 'Een huis met Whombat Link toont een code op zijn scherm.',
  'pe.home.listEmpty':
    'Hier is nog geen huis. Voeg er een toe of doe mee met een huis waarvoor je bent uitgenodigd.',
  'pe.home.add': 'Huis toevoegen',
  'pe.home.addHint': 'Stel er een in, doe mee of typ zijn code',
  'pe.home.addTitle': 'Huis toevoegen',
  'pe.home.addSub':
    'Stel een nieuw huis in met de telefoon-app, doe mee met een huis waarvoor je bent uitgenodigd of typ de code op zijn scherm.',
  'pe.home.back': 'Terug naar je huizen',
  'pe.home.addCodeSignedOut':
    'Vul de code in die je huis op zijn scherm laat zien, en je e-mailadres. We mailen je een link om in te loggen of je account te maken.',
  'pe.home.passkeyMissing': 'We konden geen huizen vinden voor deze passkey. Probeer een andere passkey.',
  'pe.home.passkeyNone': 'Geen van de huizen op je passkey reageerde nu.',
  'pe.home.whombatLine': 'Zoek je Whombat?',
  'pe.home.whombatOpen': 'Whombat openen',
  'pe.account.linkAbout': 'Bereik je huizen overal en krijg hun meldingen op je telefoon.',
  'pe.account.phoneMeta': 'Whombat Home voor Android, of in Safari op iPhone',
  'pe.account.keepsWorking': 'Je huizen blijven thuis werken zonder account.',
} as const satisfies Record<keyof typeof EN_PRODUCT_ENTRY, MessageEntry>;
