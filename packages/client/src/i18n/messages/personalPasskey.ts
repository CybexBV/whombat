import { treeCatalogs } from '../tree';

/** Your passkey, one for every Whombat you’re in (`managed/personal-passkeys.ts`; Whombat one-passkey.md). */
export const PERSONAL_PASSKEY_WORDS = treeCatalogs(
  'personalPasskey',
  {
    signIn: {
      use: 'Sign in with your passkey',
      signingIn: 'Signing in…',
      addressOwn: 'Use this address’s own passkey',
      failed: 'Your passkey didn’t open this Whombat. Try another way in.',
      none: 'There’s no passkey for this Whombat on this device. Try another way in.',
    },
    setup: {
      step: { t: 'Set up your passkey', d: 'One for all your Whombats' },
      title: 'Set up your passkey',
      sub: 'One passkey opens every Whombat you’re in and unlocks your backups.',
      makeTitle: 'Make your passkey',
      makeSub: 'No passkey of yours on this device yet? Make one now. Your device keeps it for you.',
      words: 'It works only on your Whombats’ own addresses and in the Whombat app.',
      use: 'Set up my passkey',
      finding: 'Looking for your passkey…',
      make: 'Make my passkey',
      making: 'Making your passkey…',
      again: 'I have one: try again',
      later: 'Later',
    },
    prompts: {
      find: 'Pick your passkey if you have one.',
      create: 'Save your passkey on this device or in your password manager.',
      unlock: 'Touch your passkey once more to finish.',
    },
    here: {
      text: 'Use your passkey here too, so it opens this Whombat next time.',
      noneText: 'No passkey yet? Make one: it opens every Whombat you’re in.',
      use: 'Use my passkey',
      make: 'Make my passkey',
      later: 'Not now',
    },
    settings: {
      title: 'Your passkey',
      meta: 'Opens every Whombat you’re in',
      none: 'Set up your passkey',
      noneMeta: 'One passkey opens every Whombat you’re in and unlocks your backups.',
      setUp: 'Set up',
      addressOnly: 'Passkeys for this address only',
      elsewhere: 'Set it up at this Whombat’s own address:',
      removeConfirm: 'Remove your passkey from this Whombat? It keeps opening your other Whombats.',
      removed: 'Your passkey no longer opens this Whombat.',
    },
    done: {
      linked: 'Your passkey opens this Whombat now.',
      made: 'Your passkey is ready. It opens this Whombat, and every Whombat you use it on.',
      opened: {
        one: 'Your passkey opens 1 Whombat now.',
        other: 'Your passkey opens {count} Whombats now.',
      },
      openedHomes: {
        one: 'Your passkey opens 1 Home box now.',
        other: 'Your passkey opens {count} Home boxes now.',
      },
      openedBoth: 'Your passkey opens {whombats} and {homes} now.',
      whombats: { one: '1 Whombat', other: '{count} Whombats' },
      homes: { one: '1 Home box', other: '{count} Home boxes' },
      pending: 'Not reached yet: {names}. Bring them online and try again.',
    },
    errors: {
      noList: 'That passkey doesn’t open any Whombat we can find. Try again and pick another one.',
      noListHere:
        'That passkey doesn’t open any Whombat we can find. Make a new one here, or try again with another.',
      unsupported:
        'This browser or password manager can’t finish this with your passkey. Try another browser or your phone.',
      offline: 'Couldn’t reach your Whombat. Check your connection and try again.',
      failed: 'That didn’t work. Try again.',
    },
  },
  {
    signIn: {
      use: 'Inloggen met je passkey',
      signingIn: 'Inloggen…',
      addressOwn: 'De eigen passkey van dit adres gebruiken',
      failed: 'Je passkey opende deze Whombat niet. Probeer een andere manier.',
      none: 'Er staat op dit apparaat geen passkey voor deze Whombat. Probeer een andere manier.',
    },
    setup: {
      step: { t: 'Stel je passkey in', d: 'Eén voor al je Whombats' },
      title: 'Stel je passkey in',
      sub: 'Eén passkey opent elke Whombat waar je in zit en ontgrendelt je back-ups.',
      makeTitle: 'Maak je passkey',
      makeSub: 'Nog geen passkey van jou op dit apparaat? Maak er nu een. Je apparaat bewaart hem voor je.',
      words: 'Hij werkt alleen op de eigen adressen van je Whombats en in de Whombat-app.',
      use: 'Mijn passkey instellen',
      finding: 'Je passkey zoeken…',
      make: 'Mijn passkey maken',
      making: 'Je passkey maken…',
      again: 'Ik heb er een: opnieuw proberen',
      later: 'Later',
    },
    prompts: {
      find: 'Kies je passkey als je er een hebt.',
      create: 'Bewaar je passkey op dit apparaat of in je wachtwoordbeheerder.',
      unlock: 'Raak je passkey nog één keer aan om af te ronden.',
    },
    here: {
      text: 'Gebruik je passkey ook hier, dan opent hij deze Whombat de volgende keer.',
      noneText: 'Nog geen passkey? Maak er een: hij opent elke Whombat waar je in zit.',
      use: 'Mijn passkey gebruiken',
      make: 'Mijn passkey maken',
      later: 'Niet nu',
    },
    settings: {
      title: 'Je passkey',
      meta: 'Opent elke Whombat waar je in zit',
      none: 'Stel je passkey in',
      noneMeta: 'Eén passkey opent elke Whombat waar je in zit en ontgrendelt je back-ups.',
      setUp: 'Instellen',
      addressOnly: 'Passkeys alleen voor dit adres',
      elsewhere: 'Stel hem in op het eigen adres van deze Whombat:',
      removeConfirm: 'Je passkey van deze Whombat verwijderen? Hij blijft je andere Whombats openen.',
      removed: 'Je passkey opent deze Whombat niet meer.',
    },
    done: {
      linked: 'Je passkey opent deze Whombat nu.',
      made: 'Je passkey is klaar. Hij opent deze Whombat, en elke Whombat waar je hem gebruikt.',
      opened: {
        one: 'Je passkey opent nu 1 Whombat.',
        other: 'Je passkey opent nu {count} Whombats.',
      },
      openedHomes: {
        one: 'Je passkey opent nu 1 Home-box.',
        other: 'Je passkey opent nu {count} Home-boxen.',
      },
      openedBoth: 'Je passkey opent nu {whombats} en {homes}.',
      whombats: { one: '1 Whombat', other: '{count} Whombats' },
      homes: { one: '1 Home-box', other: '{count} Home-boxen' },
      pending: 'Nog niet bereikt: {names}. Zet ze online en probeer het opnieuw.',
    },
    errors: {
      noList: 'Die passkey opent geen Whombat die we kunnen vinden. Probeer het opnieuw en kies een andere.',
      noListHere:
        'Die passkey opent geen Whombat die we kunnen vinden. Maak hier een nieuwe, of probeer het opnieuw met een andere.',
      unsupported:
        'Deze browser of wachtwoordbeheerder kan dit niet afmaken met je passkey. Probeer een andere browser of je telefoon.',
      offline: 'Kon je Whombat niet bereiken. Controleer je verbinding en probeer het opnieuw.',
      failed: 'Dat lukte niet. Probeer het opnieuw.',
    },
  },
);
