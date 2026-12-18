/**
 * The Dutch of `en-mobile-home.ts` (docs/decisions/i18n.md): informal “je”, the glossary's terms, Whombat's typography.
 * Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_MOBILE_HOME } from './en-mobile-home';

export const NL_MOBILE_HOME = {
  'mobileHome.title': 'Zet Whombat Home op je telefoon',
  'mobileHome.sub':
    'Bekijk je huis, bedien het en hoor wanneer iets jou nodig heeft. Scan de code met de app en je telefoon is binnen.',
  'mobileHome.subPhone':
    'Bekijk je huis, bedien het en hoor wanneer iets jou nodig heeft. Haal de app en open hem dan vanaf hier.',
  'mobileHome.tip':
    'Inloggen met een QR-code vraagt nooit om je e-mail: deze computer staat in voor je telefoon. Elk huis beslist zelf wie er binnenkomt.',
  'mobileHome.back': '← Terug naar Whombat Home',
  'mobileHome.backToWhombats': '← Terug naar je huizen',
  'mobileHome.signIn.steps.0.title': 'Installeer Whombat Home op je telefoon',
  'mobileHome.signIn.steps.0.body':
    'Nog geen app? Richt de camera van je telefoon op deze code: die opent de download.',
  'mobileHome.signIn.steps.1.title': 'Open de app en tik op “Scan de QR-code”',
  'mobileHome.signIn.steps.2.title': 'Richt je telefoon op deze code',
  'mobileHome.signIn.steps.2.body': 'Open daarna je huis in de app.',
  'mobileHome.signIn.installNone':
    'De Android-app staat hier nog niet. Op een iPhone gebruik je Whombat Home in Safari: zie Haal de app.',
  'mobileHome.signIn.qrLabel': 'QR-code die je telefoon bij Whombat Home inlogt',
  'mobileHome.signIn.doneBodyApp': 'Ga verder in Whombat Home op je telefoon. Elk huis laat hem daar binnen.',
  'mobileHome.download.name': 'Whombat Home voor Android',
  'mobileHome.beta.tag': 'Bèta',
  'mobileHome.beta.meta': 'Bèta {version} · {size}',
  'mobileHome.beta.button': 'De bèta downloaden',
  'mobileHome.beta.note':
    'Van de Android-app is tot nu toe alleen een bèta uit: een testversie die nog kan veranderen. Download hem alleen als je hem nu al wilt proberen.',
  'mobileHome.iphone.name': 'Whombat Home op iPhone',
  'mobileHome.iphone.web':
    'Nog geen iPhone-app. Open {address} in Safari, tik op Deel en dan op Zet op beginscherm.',
  'mobileHome.iphone.open': 'Whombat Home openen',
  'mobileHome.landing.title': 'Open dit met de Whombat Home-app',
  'mobileHome.landing.sub':
    'Deze code logt een telefoon in bij Whombat Home. Hij werkt in de app, niet in een browser.',
  'mobileHome.landing.open': 'Openen in de Whombat Home-app',
  'mobileHome.landing.noApp':
    'Nog geen app? Installeer hem op Android en scan de code dan opnieuw. Op een iPhone: zie Haal de app.',
  'mobileHome.landing.computer':
    'Op een computer? Deze code is voor je telefoon: scan hem met de Whombat Home-app.',
  'mobileHome.landing.tip':
    'Is de app geïnstalleerd, scan dan de code op je computer opnieuw, of kom hier terug en tik op Openen in de Whombat Home-app.',
  'mobileHome.public.title': 'Haal Whombat Home voor je telefoon',
  'mobileHome.public.sub':
    'Installeer de app en open hem. Kom je huis binnen met de uitnodiging, of log in met je account.',
} as const satisfies Record<keyof typeof EN_MOBILE_HOME, MessageEntry>;
