/**
 * What every connector's page and “Add a device” say around a connector's own story (`homeConnectorStories*.ts`): the
 * state it is in, what Home did and didn't see, an address that can't be right, the facts of a connector without a
 * story in plain words, and the answers that are the same for all of them.
 */
import { treeCatalogs } from '../tree';

export const HOME_CONNECTOR_PAGE_WORDS = treeCatalogs(
  'homeConnectorPage',
  {
    chip: {
      home: 'Runs at home',
      outside: 'Needs the internet',
      reads: 'Only reads',
      both: 'Reads and controls',
      download: 'Small download first',
      untried: 'New: not tried on a real one yet',
      built: 'Built for this home',
    },
    title: {
      half: 'Carry on where you were',
      connected: 'Connected',
      known: 'Your Whombat already uses it',
      found: 'Found in your home',
      maybe: 'Is it one of these?',
      missing: 'Where is it?',
      start: 'Connect it',
      blocked: 'Not from here',
      gets: 'What you get',
      know: 'Good to know',
      after: 'Start with one of these',
      details: 'Technical details',
    },
    button: {
      connect: 'Connect',
      another: 'Connect another one',
      tryThis: 'Try this one',
      addAll: 'Add all',
      look: 'Look',
      lookAgain: 'Look again',
      looking: 'Looking…',
      useKnown: 'Use that connection',
      fillIn: 'Fill in the address',
      pick: 'Choose one',
      notListed: 'Not in the list? Enter its address',
    },
    missing: {
      looking: 'Home is looking around now…',
      title: 'No {name} on this network',
      looked: 'Home looked {when}.',
      never: 'Home hasn’t looked yet.',
      saw: {
        one: 'It saw 1 other device, but nothing that says it’s this.',
        other: 'It saw {count} other devices, but nothing that says it’s this.',
      },
      sawNone: 'It heard nothing that says it’s this.',
      hears: 'Home only hears its own network, {networks}. For one on another network, fill in its address.',
      hearsOwn: 'Home only hears its own network. For one on another network, fill in its address.',
    },
    example: { when: 'When', does: 'Then' },
    silent: 'It doesn’t announce itself on your network, so Home needs its address once.',
    address: {
      label: 'Its address, or the link from your browser',
      labelPlain: 'Its address on your home network',
      problem: {
        empty: 'Fill in the address first.',
        name: 'This is a name. Home needs the address in numbers, such as 192.168.1.20. Your router shows it.',
        public:
          'This is an address on the internet. Home needs the one inside your home, which often starts with 192.168 or 10.',
        itself: 'This address means “this device itself”. Fill in the address the other device has.',
        ipv6: 'This is the longer kind of address. Fill in the short one with four numbers, such as 192.168.1.20.',
        several: 'There is more than one address here. Fill in one.',
        unclear: 'Home sees no address in this. It has four numbers with dots, such as 192.168.1.20.',
      },
    },
    facts: {
      reads: 'Reads {things}.',
      controls: 'Can change {things}.',
      line: 'Connects {name} to Home.',
      nothing: 'What it can do shows once it is added.',
      readsTitle: 'What Home reads',
      controlsTitle: 'What Home can change',
      asks: 'Home asks you before it changes anything, until you allow it.',
    },
    group: {
      lights: 'lights',
      switches: 'what is on or off',
      buttons: 'button presses',
      covers: 'blinds',
      temperature: 'temperatures',
      heating: 'heating and cooling',
      hotWater: 'hot water',
      air: 'ventilation',
      filter: 'the filter',
      humidity: 'humidity',
      weather: 'wind and rain',
      power: 'power',
      energy: 'energy used',
      solar: 'solar power',
      battery: 'the battery',
      charging: 'charging',
      gas: 'gas',
      movement: 'movement',
      openings: 'doors and windows',
      safety: 'smoke and leaks',
      lightLevel: 'light in the room',
      cameras: 'what cameras notice',
      sound: 'sound',
      playback: 'what is playing',
      faults: 'faults',
      signal: 'signal strength',
      state: 'its state',
    },
    technical: {
      talks: 'How it talks',
      tried: 'Tried on',
      triedReal: 'Real equipment in a home',
      triedSimulated: 'A simulation, no real one yet',
      source: 'Where it comes from',
      models: 'Models checked',
      simulated: '{model}, in a simulation',
      networks: 'Networks Home hears',
    },
    common: {
      where: {
        ask: 'Where do I find the address?',
        answer:
          'In the maker’s own app or in your router’s list of devices. Give it a fixed address there, so it doesn’t change later.',
      },
      unseen: {
        ask: 'Why didn’t Home find it?',
        answer:
          'Home only hears devices on its own network. If yours is on another one, fill in its address. That works when your router lets the two networks talk.',
      },
      off: {
        ask: 'Home still doesn’t find it',
        answer:
          'Check that it’s on and has a network connection, then look again. A device that sleeps to save its battery only shows when it wakes up.',
      },
      mine: {
        ask: 'How do I know it’s mine?',
        answer:
          'Home shows who answered before it sends a login. Compare that with what the device itself shows. If it isn’t yours, stop: nothing was sent.',
      },
      keeps: {
        ask: 'Where does this login go?',
        answer:
          'It stays on your Home box and in its encrypted backup. Nobody can read it back, you included. You can change it whenever you like.',
      },
      tries: {
        ask: 'What if I get it wrong?',
        answer:
          'Try again. After five wrong tries Home waits ten minutes, so the device doesn’t lock the account.',
      },
      undo: {
        ask: 'Can I undo this?',
        answer: 'Yes, for half an hour. After that you can still remove it on this page.',
      },
      asks: {
        ask: 'Will Home switch things by itself?',
        answer:
          'Not at first. Home asks you before every change. You can allow an action later, for you or for a routine.',
      },
      nameLater: {
        ask: 'Can I change the name and room later?',
        answer: 'Yes, on the device’s own page. Its history and routines stay.',
      },
      compare: {
        ask: 'How do I know Home reads the right one?',
        answer:
          'Compare the readings with what the device itself shows. If they don’t match, go back and check the address.',
      },
      shown: {
        ask: 'Where do I find it now?',
        answer: 'Under Devices, in the room you chose. You can use it in a routine right away.',
      },
      quiet: {
        ask: 'It stopped responding',
        answer:
          'Check that it’s on and on the network. If your router gave it a new address, fill in that one here. Its name, room and routines stay.',
      },
      loginGone: {
        ask: 'The login no longer works',
        answer:
          'Someone changed or removed it there. Make a new one and fill it in here. Names, rooms and routines stay.',
      },
      otherAnswers: {
        ask: 'Something else answers at this address',
        answer:
          'It has a new certificate, or another device took its address. Home sends nothing until you check it. Compare it with the device itself, then say it’s yours.',
      },
      oneApp: {
        ask: 'Another app reads it too',
        answer: 'It may only let one in at a time. Close the other app, or take turns, then try again.',
      },
    },
    found: {
      all: { one: 'Add it', other: 'Add all {count}' },
      one: 'Add',
      every: 'All of them',
      none: 'None',
      choose: 'Which ones do you want to add?',
      name: 'Give it a name and a room',
      options: 'Name and room of {name}',
      kind: 'What it is',
      more: 'More options',
      anyGeneration: 'Home finds out',
      looking: 'Looking for it at {address}…',
      waiting: 'Waiting for its turn',
      adding: 'Adding…',
      added: 'Added',
      addedAll: { one: '1 device is added', other: '{count} devices are added' },
      doneOf: { one: '1 added', other: '{count} added' },
      open: 'Open',
      again: 'Try again',
      go: 'Continue',
      back: 'Back',
    },
    done: {
      title: '{name} is connected',
      camerasTitle: { one: 'Your camera is connected', other: 'Your cameras are connected' },
      cameras: '{names}. Home hears them from now on.',
      players: '{names}. You can use them right away.',
      setUp: 'Set up',
      checks: 'You check each one before it does anything.',
      button: 'Done',
    },
    /** Choosing a Whombat for the home, with what comes along from it. */
    assistant: {
      title: 'Use {assistant} in {home}',
      lives: '{assistant} lives on your Whombat, {whombat}. What it’s already connected to comes along.',
      ready: '{assistant} is ready',
      alone: 'Nothing came along. You can still bring it later, on this page.',
    },
    add: {
      nothing: 'Home found nothing new on your network.',
      noneHere: 'Nothing like this on your network.',
      everything: 'Everything Home saw',
      title: 'Add a device',
      lead: 'Home found things it can use right away.',
      leadMaybe: 'Home may have found something. Have a look.',
      leadNone: 'Home found nothing new. Everything that works with it is below.',
      search: 'Search a brand or a device',
      found: 'Found in your home',
      all: 'Everything that works with Home',
      learn: {
        one: '1 more that Home can learn',
        other: '{count} more that Home can learn',
      },
      learnText: '{brands}. This takes an AI you sign in to.',
      notYet: {
        one: '1 that doesn’t work yet',
        other: '{count} that don’t work yet',
      },
      notYetText: '{brands}. Home can’t read these yet.',
      tools: 'Other ways',
      have: 'Connected',
      empty: 'No connector with that name. Try the brand, or what the device does.',
    },
  },
  {
    chip: {
      home: 'Werkt thuis',
      outside: 'Heeft internet nodig',
      reads: 'Leest alleen',
      both: 'Leest en bedient',
      download: 'Eerst een kleine download',
      untried: 'Nieuw: nog niet op een echt apparaat geprobeerd',
      built: 'Voor deze woning gemaakt',
    },
    title: {
      half: 'Ga verder waar je was',
      connected: 'Verbonden',
      known: 'Je Whombat gebruikt het al',
      found: 'Gevonden in je huis',
      maybe: 'Is het een van deze?',
      missing: 'Waar is het?',
      start: 'Verbind het',
      blocked: 'Niet vanaf hier',
      gets: 'Wat je krijgt',
      know: 'Goed om te weten',
      after: 'Begin met een van deze',
      details: 'Technische details',
    },
    button: {
      connect: 'Verbinden',
      another: 'Nog een verbinden',
      tryThis: 'Probeer deze',
      addAll: 'Alles toevoegen',
      look: 'Bekijken',
      lookAgain: 'Kijk nog een keer',
      looking: 'Bezig met kijken…',
      useKnown: 'Gebruik die koppeling',
      fillIn: 'Vul het adres in',
      pick: 'Kies er een',
      notListed: 'Staat het er niet bij? Vul het adres in',
    },
    missing: {
      looking: 'Home kijkt nu rond…',
      title: 'Geen {name} op dit netwerk',
      looked: 'Home keek {when}.',
      never: 'Home heeft nog niet gekeken.',
      saw: {
        one: 'Er was 1 ander apparaat, maar niets dat zegt dat het dit is.',
        other: 'Er waren {count} andere apparaten, maar niets dat zegt dat het dit is.',
      },
      sawNone: 'Er was niets dat zegt dat het dit is.',
      hears:
        'Home hoort alleen zijn eigen netwerk, {networks}. Zit het op een ander netwerk, vul dan het adres in.',
      hearsOwn: 'Home hoort alleen zijn eigen netwerk. Zit het op een ander netwerk, vul dan het adres in.',
    },
    example: { when: 'Als', does: 'Dan' },
    silent: 'Het meldt zich niet op je netwerk, dus Home heeft één keer het adres nodig.',
    address: {
      label: 'Het adres, of de link uit je browser',
      labelPlain: 'Het adres op je thuisnetwerk',
      problem: {
        empty: 'Vul eerst het adres in.',
        name: 'Dit is een naam. Home heeft het adres in cijfers nodig, zoals 192.168.1.20. Je router laat het zien.',
        public:
          'Dit is een adres op internet. Home heeft het adres in je huis nodig. Dat begint vaak met 192.168 of 10.',
        itself: 'Dit adres betekent “dit apparaat zelf”. Vul het adres van het andere apparaat in.',
        ipv6: 'Dit is de lange soort adres. Vul het korte in, met vier getallen, zoals 192.168.1.20.',
        several: 'Hier staat meer dan één adres. Vul er één in.',
        unclear: 'Home ziet hier geen adres in. Het heeft vier getallen met punten, zoals 192.168.1.20.',
      },
    },
    facts: {
      reads: 'Leest {things}.',
      controls: 'Kan dit veranderen: {things}.',
      line: 'Verbindt {name} met Home.',
      nothing: 'Wat het kan, zie je zodra het is toegevoegd.',
      readsTitle: 'Wat Home leest',
      controlsTitle: 'Wat Home kan veranderen',
      asks: 'Home vraagt het je eerst voordat het iets verandert, tot je het toestaat.',
    },
    group: {
      lights: 'lampen',
      switches: 'wat aan of uit staat',
      buttons: 'drukken op een knop',
      covers: 'zonwering',
      temperature: 'temperaturen',
      heating: 'verwarming en koeling',
      hotWater: 'warm water',
      air: 'ventilatie',
      filter: 'het filter',
      humidity: 'luchtvochtigheid',
      weather: 'wind en regen',
      power: 'vermogen',
      energy: 'verbruikte energie',
      solar: 'zonnestroom',
      battery: 'de batterij',
      charging: 'laden',
      gas: 'gas',
      movement: 'beweging',
      openings: 'deuren en ramen',
      safety: 'rook en lekkage',
      lightLevel: 'licht in de kamer',
      cameras: 'wat camera’s zien',
      sound: 'geluid',
      playback: 'wat er speelt',
      faults: 'storingen',
      signal: 'signaalsterkte',
      state: 'de status',
    },
    technical: {
      talks: 'Hoe het praat',
      tried: 'Geprobeerd op',
      triedReal: 'Echte apparaten in een huis',
      triedSimulated: 'Een simulatie, nog geen echt apparaat',
      source: 'Waar het vandaan komt',
      models: 'Gecontroleerde modellen',
      simulated: '{model}, in een simulatie',
      networks: 'Netwerken die Home hoort',
    },
    common: {
      where: {
        ask: 'Waar vind ik het adres?',
        answer:
          'In de app van de maker of in de lijst met apparaten van je router. Geef het daar een vast adres, zodat het later niet verandert.',
      },
      unseen: {
        ask: 'Waarom vond Home het niet?',
        answer:
          'Home hoort alleen apparaten op zijn eigen netwerk. Zit het op een ander netwerk, vul dan het adres in. Dat werkt als je router de twee netwerken met elkaar laat praten.',
      },
      off: {
        ask: 'Home vindt het nog steeds niet',
        answer:
          'Kijk of het aanstaat en verbinding heeft met je netwerk, en kijk dan nog een keer. Een apparaat dat slaapt om zijn batterij te sparen, zie je pas als het wakker wordt.',
      },
      mine: {
        ask: 'Hoe weet ik dat het van mij is?',
        answer:
          'Home laat zien wie er antwoordde voordat het een inlog stuurt. Vergelijk dat met wat het apparaat zelf laat zien. Is het niet van jou, stop dan: er is niets verstuurd.',
      },
      keeps: {
        ask: 'Waar gaat deze inlog heen?',
        answer:
          'Hij blijft op je Home-box en in de versleutelde back-up. Niemand kan hem teruglezen, jij ook niet. Je kunt hem altijd wijzigen.',
      },
      tries: {
        ask: 'En als ik het fout typ?',
        answer:
          'Probeer het nog eens. Na vijf foute pogingen wacht Home tien minuten, zodat het apparaat het account niet blokkeert.',
      },
      undo: {
        ask: 'Kan ik dit ongedaan maken?',
        answer: 'Ja, een half uur lang. Daarna kun je het op deze pagina nog steeds verwijderen.',
      },
      asks: {
        ask: 'Schakelt Home straks zelf dingen?',
        answer:
          'Eerst niet. Home vraagt het je bij elke verandering. Later kun je een actie toestaan, voor jezelf of voor een routine.',
      },
      nameLater: {
        ask: 'Kan ik de naam en kamer later wijzigen?',
        answer: 'Ja, op de pagina van het apparaat. De geschiedenis en routines blijven.',
      },
      compare: {
        ask: 'Hoe weet ik dat Home het juiste leest?',
        answer:
          'Vergelijk de metingen met wat het apparaat zelf laat zien. Kloppen ze niet, ga dan terug en controleer het adres.',
      },
      shown: {
        ask: 'Waar vind ik het nu?',
        answer: 'Bij Apparaten, in de kamer die je koos. Je kunt het meteen in een routine gebruiken.',
      },
      quiet: {
        ask: 'Het reageert niet meer',
        answer:
          'Kijk of het aanstaat en op het netwerk zit. Gaf je router het een nieuw adres, vul dat dan hier in. De naam, kamer en routines blijven.',
      },
      loginGone: {
        ask: 'De inlog werkt niet meer',
        answer:
          'Iemand heeft hem daar gewijzigd of verwijderd. Maak een nieuwe en vul die hier in. Namen, kamers en routines blijven.',
      },
      otherAnswers: {
        ask: 'Er antwoordt iets anders op dit adres',
        answer:
          'Het heeft een nieuw certificaat, of een ander apparaat kreeg dit adres. Home stuurt niets tot jij het controleert. Vergelijk het met het apparaat zelf en zeg dan dat het van jou is.',
      },
      oneApp: {
        ask: 'Een andere app leest het ook',
        answer:
          'Soms laat het er maar één tegelijk binnen. Sluit de andere app, of gebruik ze om de beurt, en probeer het opnieuw.',
      },
    },
    found: {
      all: { one: 'Toevoegen', other: 'Alle {count} toevoegen' },
      one: 'Toevoegen',
      every: 'Allemaal',
      none: 'Geen',
      choose: 'Welke wil je toevoegen?',
      name: 'Geef het een naam en een kamer',
      options: 'Naam en kamer van {name}',
      kind: 'Wat het is',
      more: 'Meer opties',
      anyGeneration: 'Home zoekt het uit',
      looking: 'Zoeken op {address}…',
      waiting: 'Wacht op zijn beurt',
      adding: 'Toevoegen…',
      added: 'Toegevoegd',
      addedAll: { one: '1 apparaat is toegevoegd', other: '{count} apparaten zijn toegevoegd' },
      doneOf: { one: '1 toegevoegd', other: '{count} toegevoegd' },
      open: 'Openen',
      again: 'Probeer het opnieuw',
      go: 'Verder',
      back: 'Terug',
    },
    done: {
      title: '{name} is verbonden',
      camerasTitle: { one: 'Je camera is verbonden', other: 'Je camera’s zijn verbonden' },
      cameras: '{names}. Home hoort ze vanaf nu.',
      players: '{names}. Je kunt ze meteen gebruiken.',
      setUp: 'Instellen',
      checks: 'Je controleert alles zelf voordat het iets doet.',
      button: 'Klaar',
    },
    /** Choosing a Whombat for the home, with what comes along from it. */
    assistant: {
      title: '{assistant} gebruiken in {home}',
      lives: '{assistant} woont op je Whombat, {whombat}. Waar die al mee verbonden is, gaat mee.',
      ready: '{assistant} staat klaar',
      alone: 'Er ging niets mee. Dat kan later nog, op deze pagina.',
    },
    add: {
      nothing: 'Home vond niets nieuws op je netwerk.',
      noneHere: 'Niets hiervan op je netwerk.',
      everything: 'Alles wat Home zag',
      title: 'Apparaat toevoegen',
      lead: 'Home vond dingen die het meteen kan gebruiken.',
      leadMaybe: 'Misschien vond Home iets. Kijk even mee.',
      leadNone: 'Home vond niets nieuws. Alles wat met Home werkt, staat hieronder.',
      search: 'Zoek een merk of een apparaat',
      found: 'Gevonden in je huis',
      all: 'Alles wat met Home werkt',
      learn: {
        one: 'Nog 1 die Home kan leren',
        other: 'Nog {count} die Home kan leren',
      },
      learnText: '{brands}. Hiervoor is een AI nodig waar je inlogt.',
      notYet: {
        one: '1 die nog niet werkt',
        other: '{count} die nog niet werken',
      },
      notYetText: '{brands}. Home kan deze nog niet lezen.',
      tools: 'Andere manieren',
      have: 'Verbonden',
      empty: 'Geen connector met die naam. Probeer het merk, of wat het apparaat doet.',
    },
  },
);
