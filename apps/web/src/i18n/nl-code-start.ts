/**
 * The Dutch of `en-code-start.ts` (docs/decisions/i18n.md): informal “je”, the glossary's terms, Whombat's typography.
 * Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_CODE_START } from './en-code-start';

export const NL_CODE_START = {
  'cps.title': 'Iets beginnen',
  'cps.sub': 'in {name} · {assistant} regelt het vanaf hier',
  'cps.search': 'Zoek een prompt',

  'cps.with': 'Met {assistant}',
  'cps.idea.title': 'Een idee doorpraten',
  'cps.idea.line': 'Er begint niets voordat jij go zegt.',
  'cps.job.title': 'Geef {assistant} een klus',
  'cps.job.lineBeta': '{assistant} plant het en brengt het naar Beta.',
  'cps.job.line': '{assistant} plant het en maakt het af.',
  'cps.big.title': 'Iets groots plannen',
  'cps.big.line': '{assistant} stelt eerst een paar vragen en laat dan de stappen zien.',

  'cps.recent': 'Laatst gebruikt in {name}',
  'cps.none': 'Geen prompt met die woorden. Vertel het {assistant} dan in je eigen woorden.',
  'cps.failed': 'De prompts konden nu niet worden gelezen.',

  'cps.back': '‹ Alle prompts',
  'cps.ranOn': '{ran} in {name}',
  'cps.notRun': 'Nog niet gedraaid in {name}',
  'cps.answer': 'Je antwoord',
  'cps.parts': 'Welke onderdelen van {name}',
  'cps.whole': 'Hele project',
  'cps.who': 'Wie het bouwt',
  'cps.who.own':
    'Elke stap gaat naar de bouwer voor dat soort werk, uit de instellingen van {name} (eigen voor {kinds}, de rest uit Instellingen).',
  'cps.who.settings': 'Elke stap gaat naar de bouwer voor dat soort werk, uit Instellingen.',
  'cps.settings': 'Instellingen van {name}',
  'cps.nearby': 'Laat het code eromheen verbeteren',
  'cps.nearbyHint':
    'Het repareert wat het rond de taak vindt, en verandert af en toe iets waar niemand om vroeg.',
  'cps.goOn': 'Doorgaan met de aanbevelingen',
  'cps.goOnHint':
    'Waar het zou stoppen voor je akkoord of een keuze, kiest het wat het aanraadt en gaat het door. Je hoort wat het koos.',
  'cps.merge': 'Samenvoegen in main als het klaar is',
  'cps.mergeHint': 'Na review en checks landt het. Uit: het wacht op een branch op jou.',
  'cps.mergeHintBeta':
    'Na review en checks landt het, en {assistant} brengt het naar Beta. Uit: het wacht op een branch op jou.',
  'cps.mergeSaved': 'Aan, zoals je het voor deze prompt bewaarde.',
  'cps.branch': 'Blijft op een branch',
  'cps.branchHint': 'Grote sprongen voegen nooit zelf samen. Het werk wacht op een branch op jou.',
  'cps.showWords': 'Toon de woorden',
  'cps.hideWords': 'Verberg de woorden',

  'cps.note': 'Het verschijnt onder Bezig.',
  'cps.cancel': 'Annuleren',
  'cps.start': 'Starten',
  'cps.starting': 'Starten…',
  'cps.startFailed': 'Het kon niet worden gestart. Probeer het opnieuw.',
} as const satisfies Record<keyof typeof EN_CODE_START, MessageEntry>;
