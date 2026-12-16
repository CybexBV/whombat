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
  'hmi.status.reading': 'Laatste meting',
  'hmi.status.controls': 'Bediening',
  'hmi.status.filters': 'Toon',
  'hmi.compat.pause': 'Pauzeren',
  'hmi.light.on': 'Zet {name} aan',
  'hmi.light.off': 'Zet {name} uit',
} as const satisfies Record<keyof typeof EN_HOME_MOVE, MessageEntry>;
