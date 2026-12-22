import { treeCatalogs } from '../tree';

/**
 * Whombat Home's one Routines page: what a room's heading says while its routines are folded away, the line Home
 * Assistant shares over many routines said once, and `before`, the words of a Home box below Home API 2.13, which has
 * no Routines page and keeps its Automations tab. Every other word of the page is in `homeBoxRules.ts`.
 */
export const HOME_ROUTINES_PAGE_WORDS = treeCatalogs(
  'homeRoutinesPage',
  {
    group: {
      on: { one: '1 on', other: '{count} on' },
      off: { one: '1 off', other: '{count} off' },
    },
    shared: {
      stillRuns: {
        one: 'Home Assistant still runs its own version of 1 routine.',
        other: 'Home Assistant still runs its own version of {count} routines.',
      },
    },
    before: {
      newRule: 'New automation',
      tab: {
        find: 'Find an automation',
        count: { one: '1 automation', other: '{count} automations' },
        none: 'No automations yet.',
        noneFound: 'No automation matches “{find}”.',
        closing:
          'Automations run on the Home box, so they keep working when Whombat or the internet is away.',
        closingEditor:
          'Change one with Edit, or make one with New automation. Nothing changes until you save it.',
        loadError: 'Couldn’t read the automations. Try again.',
      },
      page: {
        back: 'Automations',
        sentenceNote:
          'The Home box writes this sentence from the automation itself, so it always says what runs.',
        delete: 'Delete this automation',
        loadError: 'Couldn’t read this automation. Try again.',
        gone: 'This automation isn’t there any more.',
      },
      room: {
        title: 'Automations here',
        count: { one: '1 automation · {on} on', other: '{count} automations · {on} on' },
        all: 'All automations',
      },
    },
  },
  {
    group: {
      on: { one: '1 aan', other: '{count} aan' },
      off: { one: '1 uit', other: '{count} uit' },
    },
    shared: {
      stillRuns: {
        one: 'Home Assistant draait nog zijn eigen versie van 1 routine.',
        other: 'Home Assistant draait nog zijn eigen versie van {count} routines.',
      },
    },
    before: {
      newRule: 'Nieuwe automatisering',
      tab: {
        find: 'Zoek een automatisering',
        count: { one: '1 automatisering', other: '{count} automatiseringen' },
        none: 'Nog geen automatiseringen.',
        noneFound: 'Geen automatisering past bij “{find}”.',
        closing:
          'Automatiseringen draaien op de Home-box, dus ze blijven werken als Whombat of internet weg is.',
        closingEditor:
          'Een wijzigen doe je met Wijzig, een nieuwe maken met Nieuwe automatisering. Er verandert niets tot je het bewaart.',
        loadError: 'Kon de automatiseringen niet lezen. Probeer het opnieuw.',
      },
      page: {
        back: 'Automatiseringen',
        sentenceNote:
          'De Home-box schrijft deze zin uit de automatisering zelf, dus hij zegt altijd wat er draait.',
        delete: 'Verwijder deze automatisering',
        loadError: 'Kon deze automatisering niet lezen. Probeer het opnieuw.',
        gone: 'Deze automatisering is er niet meer.',
      },
      room: {
        title: 'Automatiseringen hier',
        count: { one: '1 automatisering · {on} aan', other: '{count} automatiseringen · {on} aan' },
        all: 'Alle automatiseringen',
      },
    },
  },
);
