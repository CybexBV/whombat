import { clientTree, treeCatalogs } from '../tree';

/**
 * The dashboard's Automation activity and Temporary changes widgets, on the web and the phone: the automations' last
 * runs and why, and what holds a light, climate, water or a charger away from its automations now, with Resume and
 * Extend where Home allows them. Plain English and informal-“je” Dutch.
 */
export const DASH_ROUTINES_WORDS = treeCatalogs(
  'dashRoutines',
  {
    activity: {
      title: 'Automation activity',
      today: 'Today',
      loading: 'Reading the automations…',
      empty: 'No automation has run yet.',
      unsupported: 'This Home box doesn’t run automations yet.',
      failed: 'Couldn’t read the automations. Try again later.',
      open: 'Why {name} ran',
      detail: {
        says: 'What it does',
        sent: 'What it did',
        loading: 'Reading what this run did…',
        nothing: 'This run changed nothing.',
        gone: 'This run is no longer kept.',
        failed: 'Couldn’t read this run. Try again later.',
        done: 'Done',
      },
    },
    holds: {
      title: 'Temporary changes',
      loading: 'Reading temporary changes…',
      none: 'No temporary changes reported',
      noneLine: 'Home only shows changes it can track.',
      unsupported: 'This Home box doesn’t report temporary changes yet.',
      failed: 'Couldn’t read temporary changes. Try again later.',
      origin: {
        yours: 'Kept by you',
        another: 'Kept by someone else',
        wall: 'Changed at the switch',
        unknown: 'Changed outside Home',
        protection: 'Held by a safety check',
      },
      state: { on: 'On', off: 'Off' },
      until: 'Until {time}',
      untilLeft: 'For {time} more',
      untilSession: 'While this visit lasts',
      untilUnknown: 'End not known',
      resumesIn: 'Automatic control resumes in {time}',
      resume: 'Resume now',
      extend: 'Add 1 hour',
      resumeOf: 'Resume {name} now',
      extendOf: 'Keep {name} 1 hour longer',
      review: {
        resume: 'Home hands {name} back to its automations now.',
        extend: 'Home keeps {name} as it is until {time}.',
        confirm: 'Confirm',
        cancel: 'Cancel',
      },
      notice: {
        resumed: 'Automatic control resumed',
        extended: 'Kept 1 hour longer',
        stale: 'This changed meanwhile. Check it and try again.',
        lost: 'No answer from the Home box. Check before trying again.',
        failed: 'Couldn’t change that. Try again.',
      },
      family: { climate: 'Climate', water: 'Watering', charging: 'Charging' },
      rehearsal: 'Rehearsal only · No equipment is switched',
    },
  },
  {
    activity: {
      title: 'Activiteit van automatiseringen',
      today: 'Vandaag',
      loading: 'Automatiseringen lezen…',
      empty: 'Er is nog geen automatisering uitgevoerd.',
      unsupported: 'Deze Home-box voert nog geen automatiseringen uit.',
      failed: 'Kon de automatiseringen niet lezen. Probeer het later nog eens.',
      open: 'Waarom {name} werd uitgevoerd',
      detail: {
        says: 'Wat hij doet',
        sent: 'Wat hij deed',
        loading: 'Lezen wat deze keer gebeurde…',
        nothing: 'Deze keer is er niets veranderd.',
        gone: 'Deze keer wordt niet meer bewaard.',
        failed: 'Kon deze keer niet lezen. Probeer het later nog eens.',
        done: 'Klaar',
      },
    },
    holds: {
      title: 'Tijdelijke wijzigingen',
      loading: 'Tijdelijke wijzigingen lezen…',
      none: 'Geen tijdelijke wijzigingen gemeld',
      noneLine: 'Home toont alleen wijzigingen die het kan volgen.',
      unsupported: 'Deze Home-box meldt nog geen tijdelijke wijzigingen.',
      failed: 'Kon de tijdelijke wijzigingen niet lezen. Probeer het later nog eens.',
      origin: {
        yours: 'Door jou vastgehouden',
        another: 'Door iemand anders vastgehouden',
        wall: 'Bij de schakelaar veranderd',
        unknown: 'Buiten Home veranderd',
        protection: 'Vastgehouden door een veiligheidscontrole',
      },
      state: { on: 'Aan', off: 'Uit' },
      until: 'Tot {time}',
      untilLeft: 'Nog {time}',
      untilSession: 'Zolang dit bezoek duurt',
      untilUnknown: 'Einde onbekend',
      resumesIn: 'Automatische bediening gaat verder over {time}',
      resume: 'Nu hervatten',
      extend: '1 uur langer',
      resumeOf: '{name} nu hervatten',
      extendOf: '{name} 1 uur langer zo houden',
      review: {
        resume: 'Home geeft {name} nu terug aan de automatiseringen.',
        extend: 'Home houdt {name} zo tot {time}.',
        confirm: 'Bevestigen',
        cancel: 'Annuleren',
      },
      notice: {
        resumed: 'Automatische bediening hervat',
        extended: '1 uur langer vastgehouden',
        stale: 'Dit is intussen veranderd. Controleer het en probeer het opnieuw.',
        lost: 'Geen antwoord van de Home-box. Controleer het voor je het opnieuw probeert.',
        failed: 'Kon dat niet wijzigen. Probeer het opnieuw.',
      },
      family: { climate: 'Klimaat', water: 'Water geven', charging: 'Laden' },
      rehearsal: 'Alleen een oefening · Er wordt niets geschakeld',
    },
  },
);

export function dashRoutinesWords(locale?: string | null) {
  return clientTree(locale, DASH_ROUTINES_WORDS);
}
export type DashRoutinesWords = ReturnType<typeof dashRoutinesWords>;
