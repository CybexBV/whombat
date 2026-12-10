import { treeCatalogs } from '../tree';

/** Remote help's own words around core's (`managed/remote-help.ts`). */
export const REMOTE_HELP_CLIENT_WORDS = treeCatalogs(
  'remoteHelpCard',
  {
    passkeyHere: 'This device can’t use your passkey. Turn remote help on from a device that can.',
    earlier: 'Earlier steps aren’t shown.',
    transcriptFailed: 'Couldn’t load the command line. Try again.',
    loadError: 'Couldn’t load remote help. Try again.',
    retry: 'Try again',
    failed: 'That didn’t work. Try again.',
    close: 'Close',
    onLabel: 'Remote help is on',
    connectedLabel: 'Connected',
    offTitle: 'Off',
    offLine: 'Nobody can get in. Turn it on when Whombat support asks.',
    open: 'Open remote help',
    visitCount: { one: '1 visit', other: '{count} visits' },
    stepCount: { one: '1 step', other: '{count} steps' },
    today: 'Today {clock}',
    yesterday: 'Yesterday {clock}',
    now: 'Now',
    allSteps: 'Show all {n} steps',
    fewerSteps: 'Show fewer',
    earlierVisits: { one: 'Show 1 earlier visit', other: 'Show {count} earlier visits' },
    /** The words before a command line in “What support did”; the line follows in code style. */
    ran: 'Ran',
    /** A Whombat Home's own words where the card says “this Whombat” (`remoteHelpCard`'s `box: 'home'`). */
    home: {
      intro:
        'Remote help lets Whombat support into this Whombat Home for a limited time, to look into a problem with you.',
      notAvailable: 'Remote help isn’t available on this Whombat Home yet.',
      /** Support reaches a Home box only through its own Link. */
      linkOff: 'Turn on its own Link first: support reaches your Whombat Home through it.',
      /** What each level lets support do: a Home box has no chats, files or Vault. */
      levels: {
        look: 'Read its logs, status, hardware and network. They can’t change anything.',
        fix: 'Also restart parts, change settings and run commands. This lets them see everything on this Whombat Home.',
      },
    },
  },
  {
    passkeyHere:
      'Dit apparaat kan je passkey niet gebruiken. Zet hulp op afstand aan vanaf een apparaat dat het wel kan.',
    earlier: 'Eerdere stappen worden niet getoond.',
    transcriptFailed: 'Kon de opdrachtregel niet laden. Probeer het opnieuw.',
    loadError: 'Kon hulp op afstand niet laden. Probeer het opnieuw.',
    retry: 'Opnieuw proberen',
    failed: 'Dat lukte niet. Probeer het opnieuw.',
    close: 'Sluiten',
    onLabel: 'Hulp op afstand staat aan',
    connectedLabel: 'Verbonden',
    offTitle: 'Uit',
    offLine: 'Niemand kan erin. Zet het aan als Whombat-support erom vraagt.',
    open: 'Hulp op afstand openen',
    visitCount: { one: '1 bezoek', other: '{count} bezoeken' },
    stepCount: { one: '1 stap', other: '{count} stappen' },
    today: 'Vandaag {clock}',
    yesterday: 'Gisteren {clock}',
    now: 'Nu',
    allSteps: 'Alle {n} stappen tonen',
    fewerSteps: 'Minder tonen',
    earlierVisits: { one: '1 eerder bezoek tonen', other: '{count} eerdere bezoeken tonen' },
    ran: 'Uitgevoerd:',
    home: {
      intro:
        'Met hulp op afstand laat je Whombat-ondersteuning een beperkte tijd in deze Whombat Home, om samen met je naar een probleem te kijken.',
      notAvailable: 'Hulp op afstand is nog niet beschikbaar op deze Whombat Home.',
      linkOff: 'Zet eerst zijn eigen Link aan: daarlangs bereikt de ondersteuning je Whombat Home.',
      levels: {
        look: 'Logboeken, status, hardware en netwerk lezen. Ze kunnen niets wijzigen.',
        fix: 'Ook onderdelen herstarten, instellingen wijzigen en opdrachten uitvoeren. Daarmee kunnen ze alles op deze Whombat Home zien.',
      },
    },
  },
);
