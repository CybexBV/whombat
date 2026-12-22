import { treeCatalogs } from '../tree';

/**
 * The words of a home's assistant page around the choice itself (`homeAgentLink.ts` holds those): the optional step
 * after claiming a home, the Settings row that opens the page, signing in or getting a Whombat, where a question starts,
 * the other ways Ask can work, and the phone's hand-off to the website. `{home}` is the home's name, `{site}` the
 * website's host, `{ask}` the Ask button's own name, `{manual}` the way to pick a Whombat each time, `{right}` the
 * name of a right's switch, `{ready}` and `{closed}` the states a Whombat shows, `{look}` the Look again button and
 * `{readings}` the name of the device form's switch that shares its readings and the last day's history.
 */
export const HOME_AGENT_SETUP_WORDS = treeCatalogs(
  'homeAgentSetup',
  {
    lead: 'Pick one of your Whombats to answer questions about this home. You can change it any time.',
    setup: {
      kicker: 'Optional',
      title: 'Add your assistant to {home}?',
      lead: 'Your Whombat can answer questions about this home and draft automations for you to review. You can do this later in Settings.',
      next: 'Go to {home}',
    },
    section: {
      now: 'For this home',
      whombats: 'Your Whombats',
      ways: 'Other ways',
    },
    now: {
      manual: 'No assistant picked',
      off: 'Off for this home',
    },
    inUse: 'In use',
    connectNote:
      'Connect asks for your passkey and opens only that Whombat. It doesn’t pick it: once it shows {ready}, tap Use.',
    directoryFailed: 'Couldn’t read the Whombats on your account. Tap “{look}” to try again.',
    closed: {
      signIn:
        'To connect a Whombat that shows “{closed}”, sign in with your passkey in this browser, then tap “{look}”.',
      passkey:
        'This browser can’t use a passkey, so it can’t connect a Whombat that shows “{closed}”. Open this page in a browser that can.',
    },
    signIn: {
      line: 'Sign in to find the Whombats on your account.',
      button: 'Sign in',
    },
    get: {
      line: 'No Whombat yet? Add one to your Whombat Link account.',
      button: 'Get a Whombat',
    },
    ask: {
      title: 'Ask about this home',
      lead: 'Start on the page your question is about. You see exactly what you share before it goes.',
      energy:
        'For example, why your home used more energy one day. Pick that day in Energy, then tap “{ask}”.',
      device:
        'For example, why the car stopped charging last night. Open the charger, tap “{ask}” and turn on “{readings}”.',
      routine:
        'For example, when everyone leaves, turn off the lights and lower the heating. You review it first, and it saves switched off.',
      alarm: 'Home’s alarm is a rehearsal only: a routine can’t arm it, and it doesn’t protect your home.',
      openEnergy: 'Open Energy',
      openDevices: 'Open Devices',
      off: 'Ask is off for this home. To ask again, use one of your Whombats or choose “{manual}” below.',
      away: 'You can ask once {name} is ready again, or pick a Whombat below.',
      none: 'To ask, connect one of your Whombats below.',
      role: 'Only admins and the owner can ask about this home.',
      read: 'Turn on “{right}” above to ask {assistant} about this home.',
      suggest: 'Turn on “{right}” above to plan routines with {assistant}.',
    },
    ways: {
      manual: 'Choose a Whombat every time you ask.',
      off: 'Hide Ask in this home until you choose again.',
      skip: 'Ask works as before. We won’t offer this again.',
      choose: 'Choose',
    },
    told: {
      chosen: '{assistant} on {name} now helps with this home.',
      manual: 'You pick a Whombat each time you ask.',
      off: 'The assistant is off for this home.',
      skipped: 'Skipped. You can set this up in Settings.',
      connected:
        'Connected. Once your Whombat shows {ready} below, tap Use to pick it for this home. If it’s missing, tap “{look}”.',
    },
    member: {
      lead: 'In {home}, only admins and the owner can choose an assistant and ask it about this home.',
      help: 'Would you like a Whombat to help here? Ask an admin or the owner. Everything else in this home works as usual.',
    },
    settings: {
      label: 'Assistant',
      change: 'Change',
      changeLabel: 'Change the assistant for this home',
    },
    phone: {
      identify: 'Connect with your passkey to see a Whombat’s name. Then decide whether to use it.',
      checkName: 'Check {name}',
      numbered: 'Whombat {number}',
      confirmName: 'Use {choice} for {home}?',
      namesHint: 'Sign in by email or QR code to see all the names on your account.',
      namesSignIn: 'Sign in to see names',
      refreshHint: 'Use your passkey once to see the available names. This won’t open any Whombat.',
      refreshNames: 'Show names with my passkey',
      refreshFailed: 'Couldn’t load the names. Try again or check a Whombat below.',
      native: 'Choose a Whombat and confirm with your passkey.',
      connect: 'Connect in the browser',
      note: 'Your Whombat connects in the browser, where your passkey opens it.',
      kept: {
        home: 'What you pick there shows here too.',
        device: 'What you pick there stays in that browser.',
      },
      chosen: 'Questions from this phone go to it in the browser.',
      title: 'Connect your Whombat in the browser',
      lead: 'Your Whombat connects on {site}. It opens at the assistant page of {home}.',
      pick: 'Sign in there if it asks, tap Connect and pick your Whombat. Asking from {home} then goes to it.',
    },
  },
  {
    lead: 'Kies een van je Whombats om vragen over dit huis te beantwoorden. Je kunt dit altijd wijzigen.',
    setup: {
      kicker: 'Optioneel',
      title: 'Je assistent toevoegen aan {home}?',
      lead: 'Je Whombat kan vragen over dit huis beantwoorden en automatiseringen voor je opstellen om te bekijken. Je kunt dit later doen bij Instellingen.',
      next: 'Naar {home}',
    },
    section: {
      now: 'Voor dit huis',
      whombats: 'Je Whombats',
      ways: 'Andere manieren',
    },
    now: {
      manual: 'Geen assistent gekozen',
      off: 'Uit voor dit huis',
    },
    inUse: 'In gebruik',
    connectNote:
      'Verbinden vraagt om je passkey en opent alleen die Whombat. Hij is dan nog niet gekozen: tik op Gebruiken zodra hij {ready} toont.',
    directoryFailed:
      'De Whombats op je account konden niet worden gelezen. Tik op “{look}” om het opnieuw te proberen.',
    closed: {
      signIn:
        'Wil je een Whombat verbinden die “{closed}” toont? Log in met je passkey in deze browser en tik dan op “{look}”.',
      passkey:
        'Deze browser kan geen passkey gebruiken en kan dus geen Whombat verbinden die “{closed}” toont. Open deze pagina in een browser die dat wel kan.',
    },
    signIn: {
      line: 'Log in om de Whombats op je account te vinden.',
      button: 'Inloggen',
    },
    get: {
      line: 'Nog geen Whombat? Voeg er een toe aan je Whombat Link-account.',
      button: 'Whombat toevoegen',
    },
    ask: {
      title: 'Vragen over dit huis',
      lead: 'Begin op de pagina waar je vraag over gaat. Voordat er iets gaat, zie je precies wat je deelt.',
      energy:
        'Bijvoorbeeld waarom je huis op een dag meer energie verbruikte. Kies die dag bij Energie en tik dan op “{ask}”.',
      device:
        'Bijvoorbeeld waarom de auto vannacht stopte met laden. Open de laadpaal, tik op “{ask}” en zet “{readings}” aan.',
      routine:
        'Bijvoorbeeld: als iedereen weg is, doe de lampen uit en zet de verwarming lager. Je bekijkt het eerst en het wordt uitgeschakeld opgeslagen.',
      alarm:
        'Het alarm van Home is alleen een oefening: een routine kan het niet inschakelen en het beveiligt je huis niet.',
      openEnergy: 'Naar Energie',
      openDevices: 'Naar Apparaten',
      off: 'Vragen staat uit voor dit huis. Wil je weer iets vragen, gebruik dan een van je Whombats of kies hieronder “{manual}”.',
      away: 'Je kunt iets vragen zodra {name} weer klaar is, of kies hieronder een Whombat.',
      none: 'Verbind hieronder een van je Whombats om iets te vragen.',
      role: 'Alleen beheerders en de eigenaar kunnen vragen stellen over dit huis.',
      read: 'Zet “{right}” hierboven aan om {assistant} iets over dit huis te vragen.',
      suggest: 'Zet “{right}” hierboven aan om routines te plannen met {assistant}.',
    },
    ways: {
      manual: 'Kies een Whombat elke keer als je iets vraagt.',
      off: 'Verberg Vragen in dit huis tot je opnieuw kiest.',
      skip: 'Vragen werkt zoals eerst. We bieden dit niet opnieuw aan.',
      choose: 'Kiezen',
    },
    told: {
      chosen: '{assistant} op {name} helpt nu met dit huis.',
      manual: 'Je kiest elke keer een Whombat als je iets vraagt.',
      off: 'De assistent staat uit voor dit huis.',
      skipped: 'Overgeslagen. Je kunt dit instellen bij Instellingen.',
      connected:
        'Verbonden. Zodra je Whombat hieronder {ready} toont, tik je op Gebruiken om hem voor dit huis te kiezen. Zie je hem niet? Tik op ‘{look}’.',
    },
    member: {
      lead: 'In {home} kunnen alleen beheerders en de eigenaar een assistent kiezen en er vragen over dit huis aan stellen.',
      help: 'Wil je hier hulp van een Whombat? Vraag het een beheerder of de eigenaar. Al het andere in dit huis werkt gewoon.',
    },
    settings: {
      label: 'Assistent',
      change: 'Wijzigen',
      changeLabel: 'De assistent voor dit huis wijzigen',
    },
    phone: {
      identify:
        'Verbind met je passkey om de naam van een Whombat te zien. Daarna kies je of je hem wilt gebruiken.',
      checkName: '{name} controleren',
      numbered: 'Whombat {number}',
      confirmName: '{choice} gebruiken voor {home}?',
      namesHint: 'Log in via e-mail of QR-code om alle namen op je account te zien.',
      namesSignIn: 'Inloggen om namen te zien',
      refreshHint:
        'Gebruik je passkey één keer om de beschikbare namen te zien. Je opent hiermee geen Whombat.',
      refreshNames: 'Namen tonen met mijn passkey',
      refreshFailed:
        'De namen laden is niet gelukt. Probeer het opnieuw of controleer hieronder een Whombat.',
      native: 'Kies een Whombat en bevestig met je passkey.',
      connect: 'Verbinden in de browser',
      note: 'Je Whombat verbindt in de browser, waar je passkey hem opent.',
      kept: {
        home: 'Wat je daar kiest, zie je hier ook.',
        device: 'Wat je daar kiest, blijft in die browser.',
      },
      chosen: 'Vragen vanaf deze telefoon gaan in de browser naar hem.',
      title: 'Verbind je Whombat in de browser',
      lead: 'Je Whombat verbindt op {site}. Die opent bij de assistentpagina van {home}.',
      pick: 'Log daar in als dat gevraagd wordt, tik op Verbinden en kies je Whombat. Vragen vanuit {home} gaat dan naar hem.',
    },
  },
);
