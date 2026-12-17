/**
 * The Dutch of `en-home-move.ts` (docs/decisions/i18n.md): informal “je”, the glossary's terms, Whombat's typography.
 * Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_HOME_MOVE } from './en-home-move';

export const NL_HOME_MOVE = {
  'hmi.sources.title': 'Waar Thuis het leest',
  'hmi.sources.both': 'De koppeling en de map, samen',
  'hmi.sources.bothLine':
    '{folder}. Voegt toe wat alleen de map heeft: dingen die in YAML zijn ingesteld en de dashboards die mensen als eerste openen.',
  'hmi.sources.read': 'Lezen',
  'hmi.sources.fallback': 'Er is niets op een andere manier gelezen. Kies wat je nu wilt lezen.',
  'hmi.starts.recommended': 'Aanbevolen',
  'hmi.starts.pick': 'Beginnen op',
  'hmi.starts.pickNone': 'Kies het dashboard waarop Thuis moet openen.',
  'hmi.starts.choose': 'Kies een dashboard',
  'hmi.starts.shareYours': 'Iedereen hier mag mijn kopie zien',
  'hmi.starts.shareYoursLine': 'Het blijft alleen jouw start. Uit: alleen jij ziet het.',
  'hmi.starts.copies': 'Wat er gekopieerd wordt',
  'hmi.starts.readFailed': 'De dashboards van Home Assistant konden niet worden gelezen.',
  'hmi.starts.openNow': 'Nu openen',
  'hmi.starts.openNowLine':
    'Gebruik Thuis meteen op je vertrouwde dashboard. De rest van het overzetten wacht hier tot je terugkomt.',
  'hmi.starts.next': 'De rest nakijken',
  'hmi.starts.yourStart': 'Jouw start',
  'hmi.starts.pages': 'Pagina’s',
  'hmi.status.details': 'Details',
  'hmi.status.hide': 'Details verbergen',
  'hmi.status.loadFailed': 'Dit kon niet worden gelezen. Probeer het opnieuw.',
  'hmi.status.why': 'Waarom',
  'hmi.status.reading': 'Laatst bekende meting',
  'hmi.status.controls': 'Bediening',
  'hmi.status.filters': 'Toon',
  'hmi.compat.off': 'Zet het uit',
  'hmi.light.on': 'Zet {name} aan',
  'hmi.light.off': 'Zet {name} uit',
  'hmi.choose.shadowText':
    'Home Assistant blijft je huis regelen. Bediening blijft gepauzeerd, dus Thuis stuurt niets. Er is geen score en geen wachttijd.',
  'hmi.choose.s3': 'Neem over wanneer je er klaar voor bent',
  'hmi.choose.s4': 'Zie altijd wat Home Assistant nog nodig heeft',
  'hmi.choose.takeWarn':
    'Vanaf de eerste stap schakelt Thuis je apparaten zelf. Kijk eerst wat Home Assistant nog nodig heeft.',
  'hmi.shadow.lead':
    'Thuis luistert rechtstreeks naar je apparaten en vraagt geen gegevens op bij Home Assistant. Home Assistant blijft je huis regelen. De bediening is gepauzeerd tot je overneemt. Dat kan op elk moment.',
  'hmi.shadow.nothing':
    'Tijdens de pauze stuurt Thuis geen opdrachten, ook niet om lampen via Home Assistant te schakelen.',
  'hmi.move.startLine':
    'Haal je huis binnen uit Home Assistant en neem het daarna stap voor stap over, wanneer je er klaar voor bent.',
  'hmi.move.shadowLine':
    'Home Assistant regelt je huis voorlopig. Bediening is gepauzeerd, dus Thuis stuurt niets. Neem over wanneer je er klaar voor bent.',
  'hmi.move.rowShadow': 'Meekijken · neem over wanneer je er klaar voor bent',
} as const satisfies Record<keyof typeof EN_HOME_MOVE, MessageEntry>;
