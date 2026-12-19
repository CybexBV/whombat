import { treeCatalogs } from '../tree';

/**
 * The words of a home's assistant page around the choice itself (`homeAgentLink.ts` holds those): the optional step
 * after claiming a home, the Settings row that opens the page, signing in or getting a Whombat, the other ways Ask can
 * work, and the phone's hand-off to the website. `{home}` is the home's name, `{site}` the website's host.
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
    connectNote: 'Connecting asks for your passkey and opens only that Whombat.',
    signIn: {
      line: 'Sign in to find the Whombats on your account.',
      button: 'Sign in',
    },
    get: {
      line: 'No Whombat yet? Add one to your Whombat Link account.',
      button: 'Get a Whombat',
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
    },
    settings: {
      label: 'Assistant',
      change: 'Change',
      changeLabel: 'Change the assistant for this home',
    },
    phone: {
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
    connectNote: 'Verbinden vraagt om je passkey en opent alleen die Whombat.',
    signIn: {
      line: 'Log in om de Whombats op je account te vinden.',
      button: 'Inloggen',
    },
    get: {
      line: 'Nog geen Whombat? Voeg er een toe aan je Whombat Link-account.',
      button: 'Whombat toevoegen',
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
    },
    settings: {
      label: 'Assistent',
      change: 'Wijzigen',
      changeLabel: 'De assistent voor dit huis wijzigen',
    },
    phone: {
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
