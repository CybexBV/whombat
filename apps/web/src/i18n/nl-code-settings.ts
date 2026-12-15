/**
 * The Dutch of `en-code-settings.ts` (docs/decisions/i18n.md): informal “je”, the glossary's terms, Whombat's
 * typography. Part of `NL` (`nl.ts`), so it loads with the Dutch chunk only.
 */
import type { MessageValue as MessageEntry } from '@whombat/core/i18n';
import type { EN_CODE_SETTINGS } from './en-code-settings';

export const NL_CODE_SETTINGS = {
  'cpset.title': 'Instellingen van {name}',
  'cpset.sub': 'Je gesprekken, wie bouwt, wie nakijkt en de raad, alleen voor {name}',
  'cpset.owned': 'Eigen voor {name}: {list}. Al het andere volgt Instellingen.',
  'cpset.ownedNone': 'Alles volgt Instellingen → Softwareontwikkeling.',
  'cpset.owned.council': 'de raad',
  'cpset.owned.finishLine': 'de eindstreep',
  'cpset.loadFailed': 'Deze instellingen konden niet laden. Probeer het opnieuw.',
  'cpset.saveFailed': 'Die wijziging is niet bewaard. Probeer het opnieuw.',
  'cpset.saved': 'Bewaard terwijl je kiest. {assistant} kan deze ook veranderen, na jouw ja.',
  'cpset.threads.title': 'Je eigen gesprekken',
  'cpset.threads.switch': '{assistant} zorgt voor mijn eigen gesprekken op deze Whombat',
  'cpset.threads.off':
    'Uit: {assistant} laat je T3 Code-gesprekken en hun vragen zien, en doet pas iets met een gesprek als jij het overdraagt.',
  'cpset.threads.on':
    '{assistant} neemt elk gesprek over dat je in T3 Code begint, zodra je er twee uur niets in hebt geschreven. Terugnemen doe je op de kaart ervan.',
  'cpset.threads.never':
    '{assistant} stopt je gesprek nooit, verandert het model niet en keurt geen plan of toestemming voor je goed. Het stuurt alleen vaste berichten (ga door, los de falende checks op, maak af wat je vroeg, staat er nog iets niet gepusht?), kiest een van de eigen opties van het gesprek of geeft jouw woorden door.',
  'cpset.source.own': 'Eigen',
  'cpset.source.settings': 'Instellingen',
  'cpset.source.label': 'Waar het vandaan komt',
  'cpset.same': 'Hetzelfde als Instellingen',
  'cpset.own': 'Eigen voor {name}',
  'cpset.follows': 'Volgt Instellingen → Softwareontwikkeling, ook als je het daar verandert.',
  'cpset.reviewersHint': 'Lezen het werk alleen.',
  'cpset.fallbackHint':
    'Bouwt als de bouwer niet kan draaien. Kan geen van beide, dan pauzeert het werk en vraagt {assistant} het jou.',
  'cpset.council.hint': 'Komt bijeen als jij of {assistant} om een raad vraagt voor {name}.',
  'cpset.council.follows': 'Volgt Instellingen → Softwareontwikkeling.',
  'cpset.council.t3': 'De eigen raad van T3 Code',
  'cpset.council.t3Sits': 'De eigen raad van T3 Code: {who}',
  'cpset.council.pick': 'Kies de leden',
  'cpset.council.size': 'Twee tot vier.',
  'cpset.council.roundsHint': 'Dan stopt hij.',
  'cpset.council.targetHint': 'Stopt zodra het werk dit scoort.',
  'cpset.council.itsOwn': 'Wat de raad zelf kiest',
  'cpset.council.rounds': { one: 'hoogstens {n} ronde', other: 'hoogstens {n} rondes' },
  'cpset.council.stopsAt': 'stopt bij {score}',
  'cpset.finish.hint':
    'Hoe ver een klus in {name} gaat, tenzij je iets anders zegt. Dezelfde lijst als in Instellingen → Softwareontwikkeling. Beta alleen voor Whombat zelf.',
} as const satisfies Record<keyof typeof EN_CODE_SETTINGS, MessageEntry>;
