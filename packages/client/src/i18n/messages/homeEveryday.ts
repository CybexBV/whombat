import { treeCatalogs } from '../tree';

/**
 * Everyday Home on a shared Home box: the first ten minutes (a phone, a lamp, its room, switching it, a routine), a
 * device's state now and what happened to it lately, the manual path while the app can't reach the home, fixing a
 * device from the phone, and adding a Bluetooth Matter device with the phone first. Plain English and informal-“je”
 * Dutch, shared by the web and the phone.
 */
export const HOME_EVERYDAY_WORDS = treeCatalogs(
  'homeEveryday',
  {
    setup: {
      title: 'Get your home going',
      lead: 'About ten minutes, all from here: no command line, files, account or Home Assistant.',
      leadMember: 'An owner or admin adds devices and routines. This shows how far your home is.',
      progress: '{done} of {count} done',
      hide: 'Hide these steps',
      spoken: 'Step {n} of {count}, {title}: {state}',
      askAdmin: 'Ask an owner or admin to do this.',
      state: {
        done: 'Done',
        now: 'Next',
        later: 'Later',
        admin: 'Owner or admin',
      },
      phone: {
        title: 'Add your phone',
        todo: 'Get Whombat Home on your phone and sign in with your passkey. No passkey? Send yourself an invite from People and open it on your phone.',
        todoAsk:
          'Get Whombat Home on your phone and sign in with your passkey. No passkey? Ask the owner for an invite in your name.',
        done: 'Your phone is in.',
        action: 'Open People',
      },
      lamp: {
        title: 'Find a lamp',
        todo: 'Look for lamps on your home network, or pair a Zigbee, Philips Hue or Matter lamp.',
        done: 'Found {name}.',
        action: 'Find devices',
      },
      room: {
        title: 'Choose its room',
        todoNoLamp: 'Which room is the lamp in?',
        todo: 'Which room is {name} in?',
        done: '{name} is in {room}.',
        pick: 'Room for {name}',
        choose: 'Choose a room',
        save: 'Save',
        saved: 'Saved.',
        noRooms: 'There are no rooms yet. Add one first.',
        addRoom: 'Add a room',
      },
      operate: {
        title: 'Switch it from here',
        todoNoLamp: 'Switch the lamp on or off and check that it responds.',
        todo: 'Switch {name} on or off and check the lamp follows.',
        done: '{name} confirmed it switched.',
        waiting: 'Waiting for {name} to answer…',
        notConfirmed: '{name} didn’t confirm. Check it has power and try again.',
        paused: 'Control is paused, so nothing switches now.',
        cannot: 'This lamp can’t be switched from here.',
      },
      routine: {
        title: 'Make a routine',
        todo: 'For example, switch {name} on at sunset. It runs on the Home box, also without the internet.',
        todoNoLamp:
          'For example, switch a lamp on at sunset. It runs on the Home box, also without the internet.',
        todoOther:
          'None of your routines switches {name} yet. For example, switch it on at sunset. It runs on the Home box, also without the internet.',
        off: '“{routine}” is saved for {name}, but it’s switched off. Open it and switch it on when you’re ready.',
        done: { one: '1 routine runs on your Home box.', other: '{count} routines run on your Home box.' },
        doneLamp: '“{routine}” switches {name}, right on your Home box.',
        action: 'Make a routine',
        open: 'Open routine',
      },
    },
    now: {
      title: 'Now and lately',
      now: 'Now',
      updated: 'Updated {when}',
      notRead: 'Not read yet',
      lastHeard: 'Last heard from {when}',
      stale: 'Home hasn’t heard from it since {when}, so this may be out of date.',
      saved: 'From {when} · not live',
      today: 'Today',
      todayRange: '{min} to {max}',
      todayNone: 'Nothing recorded today yet.',
      lastSet: 'Last set',
      setBy: {
        person: 'By {name} · {when}',
        screen: 'From a shared screen · {when}',
        system: 'By {name} · {when}',
      },
      outcome: {
        waiting: 'Waiting for the device',
        on_its_way: 'On its way',
        confirmed: 'Confirmed',
        not_confirmed: 'Not confirmed',
        overridden: 'Later changed at the device',
      },
      neverSet: 'Not set from Whombat yet.',
    },
    offline: {
      title: 'Can’t reach {home} now',
      lead: 'Your home keeps working without this app.',
      switches: 'Wall switches and buttons work as always.',
      routines: 'Routines keep running on the Home box, also without the internet.',
      saved:
        'What you see here is from {when}. You can’t switch anything until the app reaches your home again.',
      savedUndated:
        'What you see here isn’t live. You can’t switch anything until the app reaches your home again.',
      savedNone: 'Nothing of your home is saved on this {device} yet.',
      device: { phone: 'phone', web: 'browser' },
      backTitle: 'To get back in',
      wifi: 'Join your home Wi-Fi. The app finds the Home box on your home network, also without the internet.',
      power: 'Check the Home box has power and is connected to your router.',
      link: 'Away from home? Turn on its own Link in Settings while you’re home, so the app reaches it from anywhere.',
      linkMember: 'Away from home? Ask the owner to turn on its own Link.',
      restart:
        'Still nothing after a few minutes? Unplug the Home box, wait ten seconds and plug it back in. Routines start again by themselves.',
      retry: 'Try again',
      nextTry: 'Tries again at {time}',
    },
    repair: {
      title: 'Fix it from here',
      notResponding: '{name} isn’t answering. Try these in order.',
      batteryLow: '{name}’s battery is low.',
      unknown: 'Home isn’t sure how {name} is doing. Try these in order.',
      power: 'Check it has power: the plug, the fuse, or a wall switch in front of it.',
      battery: 'Put in a fresh battery. Home sees it again within a few minutes.',
      zigbeeNear:
        'Move it closer to the Home box, or put a plugged-in Zigbee lamp or plug in between to pass messages on.',
      wifi: 'Check it’s still on your home Wi-Fi. After a new router or Wi-Fi password, add it again.',
      hueBridge: 'Check the Hue Bridge has power and its network cable is in.',
      knxBus: 'Check the KNX bus has power. If a whole group stopped, ask your installer.',
      thread: 'If it’s a Thread device, check your Thread border router has power.',
      wired: 'Check the meter or inverter is on and its network cable is in.',
      connector: 'Check the device is on and on your home network. Home tries its connector again by itself.',
      again: {
        zigbee:
          'Add it again: reset it (hold its button, or switch a bulb off and on five times), then add Zigbee devices.',
        hue: 'Pair the Hue Bridge again.',
        matter:
          'Add it again: share it from Apple Home, Google Home or the maker’s app and type the new code.',
        network: 'Add it again: look for it on your home network.',
      },
      againAction: {
        zigbee: 'Add Zigbee devices',
        hue: 'Pair the bridge',
        matter: 'Add a Matter device',
        network: 'Find devices',
      },
      replace: 'Replacing it? Add the new one, put it in the same room, then remove this one on its page.',
      help: 'Still stuck? Let Whombat support look, for as long as you choose.',
      helpAction: 'Remote help',
      member: 'Still stuck? Tell the owner or an admin. They can add it again or ask Whombat support.',
      helpAdmin: 'Still stuck? Ask the owner to let Whombat support look.',
      helpLater: 'Still stuck? Once Whombat reaches your home again, you can let Whombat support look.',
      checkAgain: 'Check again',
      checking: 'Checking…',
      stillNot: 'Still not answering.',
      answering: '{name} is answering again.',
    },
    matter: {
      open: 'Only pairs over Bluetooth? Use your phone first',
      title: 'Add a Bluetooth Matter device with your phone',
      lead: 'The Home box has no Bluetooth for setting up Matter devices. Your phone does that part, then shares the device with the Home box over your network.',
      phone: 'Your phone',
      iphone: 'iPhone',
      android: 'Android',
      iphoneSteps: {
        add: 'Open the Home app, tap + and add the device with its Matter code.',
        share:
          'When it works there, open the device’s settings, turn on pairing mode for another app and copy the setup code.',
        type: 'Type that code here. The Home box adds the device over your network, and Apple Home keeps it too.',
      },
      androidSteps: {
        add: 'Open Google Home, tap + and add the device as a Matter device with its code.',
        share:
          'When it works there, open the device’s settings, link it to another Matter app and copy the code it shows.',
        type: 'Type that code here. The Home box adds the device over your network, and Google Home keeps it too.',
      },
      codeLasts: 'A shared code works for a few minutes. Get a new one if it runs out.',
      threadTitle: 'Thread devices need a border router',
      thread:
        'Some Matter devices use Thread instead of Wi-Fi. The Home box has no Thread radio: it reaches them through a Thread border router, such as an Apple TV 4K, a HomePod mini, a Google Nest Hub (2nd gen) or a Nest Wifi Pro.',
      threadKeep: 'Keep the border router on and on the same network as the Home box.',
      threadNotFound:
        'Couldn’t find it? If it’s a Thread device, check the border router is on, and that IPv6 is on in your router.',
      hide: 'Hide',
    },
  },
  {
    setup: {
      title: 'Je huis klaarzetten',
      lead: 'Ongeveer tien minuten, alles van hieruit: geen opdrachtregel, bestanden, account of Home Assistant.',
      leadMember:
        'Een eigenaar of beheerder voegt apparaten en routines toe. Hier zie je hoe ver je huis is.',
      progress: '{done} van {count} klaar',
      hide: 'Deze stappen verbergen',
      spoken: 'Stap {n} van {count}, {title}: {state}',
      askAdmin: 'Vraag een eigenaar of beheerder om dit te doen.',
      state: {
        done: 'Klaar',
        now: 'Volgende',
        later: 'Straks',
        admin: 'Eigenaar of beheerder',
      },
      phone: {
        title: 'Voeg je telefoon toe',
        todo: 'Zet Whombat Home op je telefoon en log in met je passkey. Geen passkey? Stuur jezelf een uitnodiging via Mensen en open die op je telefoon.',
        todoAsk:
          'Zet Whombat Home op je telefoon en log in met je passkey. Geen passkey? Vraag de eigenaar om een uitnodiging op jouw naam.',
        done: 'Je telefoon is gekoppeld.',
        action: 'Naar Mensen',
      },
      lamp: {
        title: 'Zoek een lamp',
        todo: 'Zoek lampen op je thuisnetwerk, of koppel een Zigbee-, Philips Hue- of Matter-lamp.',
        done: '{name} gevonden.',
        action: 'Apparaten zoeken',
      },
      room: {
        title: 'Kies de ruimte',
        todoNoLamp: 'In welke ruimte staat de lamp?',
        todo: 'In welke ruimte staat {name}?',
        done: '{name} staat in {room}.',
        pick: 'Ruimte voor {name}',
        choose: 'Kies een ruimte',
        save: 'Opslaan',
        saved: 'Opgeslagen.',
        noRooms: 'Er zijn nog geen ruimtes. Voeg er eerst een toe.',
        addRoom: 'Ruimte toevoegen',
      },
      operate: {
        title: 'Schakel hem van hieruit',
        todoNoLamp: 'Zet de lamp aan of uit en kijk of hij reageert.',
        todo: 'Zet {name} aan of uit en kijk of de lamp meegaat.',
        done: '{name} heeft bevestigd dat hij schakelde.',
        waiting: 'Wachten tot {name} antwoordt…',
        notConfirmed: '{name} heeft het niet bevestigd. Kijk of hij stroom heeft en probeer het opnieuw.',
        paused: 'De bediening is gepauzeerd, dus er schakelt nu niets.',
        cannot: 'Deze lamp kun je hier niet schakelen.',
      },
      routine: {
        title: 'Maak een routine',
        todo: 'Bijvoorbeeld: zet {name} aan bij zonsondergang. Hij draait op de Home box, ook zonder internet.',
        todoNoLamp:
          'Bijvoorbeeld: zet een lamp aan bij zonsondergang. Hij draait op de Home box, ook zonder internet.',
        todoOther:
          'Geen van je routines schakelt {name} nog. Zet hem bijvoorbeeld aan bij zonsondergang. Hij draait op de Home box, ook zonder internet.',
        off: '“{routine}” is opgeslagen voor {name}, maar staat uit. Open hem en zet hem aan als je zover bent.',
        done: {
          one: 'Er draait 1 routine op je Home box.',
          other: 'Er draaien {count} routines op je Home box.',
        },
        doneLamp: '“{routine}” schakelt {name}, op je Home box zelf.',
        action: 'Routine maken',
        open: 'Routine openen',
      },
    },
    now: {
      title: 'Nu en eerder',
      now: 'Nu',
      updated: 'Bijgewerkt {when}',
      notRead: 'Nog niet gelezen',
      lastHeard: 'Laatst gehoord {when}',
      stale: 'Home heeft er sinds {when} niets van gehoord, dus dit kan verouderd zijn.',
      saved: 'Van {when} · niet live',
      today: 'Vandaag',
      todayRange: '{min} tot {max}',
      todayNone: 'Vandaag nog niets vastgelegd.',
      lastSet: 'Laatst gezet',
      setBy: {
        person: 'Door {name} · {when}',
        screen: 'Vanaf een gedeeld scherm · {when}',
        system: 'Door {name} · {when}',
      },
      outcome: {
        waiting: 'Wacht op het apparaat',
        on_its_way: 'Onderweg',
        confirmed: 'Bevestigd',
        not_confirmed: 'Niet bevestigd',
        overridden: 'Daarna op het apparaat gewijzigd',
      },
      neverSet: 'Nog niet vanuit Whombat gezet.',
    },
    offline: {
      title: 'Kan {home} nu niet bereiken',
      lead: 'Je huis blijft werken zonder deze app.',
      switches: 'Schakelaars en knoppen aan de muur werken zoals altijd.',
      routines: 'Routines blijven draaien op de Home box, ook zonder internet.',
      saved: 'Wat je hier ziet is van {when}. Je kunt niets schakelen tot de app je huis weer bereikt.',
      savedUndated: 'Wat je hier ziet is niet live. Je kunt niets schakelen tot de app je huis weer bereikt.',
      savedNone: 'Op deze {device} is nog niets van je huis bewaard.',
      device: { phone: 'telefoon', web: 'browser' },
      backTitle: 'Zo kom je weer binnen',
      wifi: 'Maak verbinding met je Wi-Fi thuis. De app vindt de Home box op je thuisnetwerk, ook zonder internet.',
      power: 'Kijk of de Home box stroom heeft en met je router verbonden is.',
      link: 'Niet thuis? Zet thuis de eigen Link van de Home box aan in Instellingen. Dan kan de app je huis overal bereiken.',
      linkMember: 'Niet thuis? Vraag de eigenaar om de eigen Link van de Home box aan te zetten.',
      restart:
        'Na een paar minuten nog niets? Haal de stekker uit de Home box, wacht tien seconden en steek hem er weer in. Routines starten vanzelf weer.',
      retry: 'Opnieuw proberen',
      nextTry: 'Probeert het opnieuw om {time}',
    },
    repair: {
      title: 'Los het van hieruit op',
      notResponding: '{name} antwoordt niet. Probeer deze stappen op volgorde.',
      batteryLow: 'De batterij van {name} is bijna leeg.',
      unknown: 'Home weet niet zeker hoe het met {name} gaat. Probeer deze stappen op volgorde.',
      power: 'Kijk of hij stroom heeft: de stekker, de zekering, of een schakelaar aan de muur ervoor.',
      battery: 'Plaats een nieuwe batterij. Home ziet hem binnen een paar minuten weer.',
      zigbeeNear:
        'Zet hem dichter bij de Home box, of zet er een Zigbee-lamp of -stekker met netstroom tussen die berichten doorgeeft.',
      wifi: 'Kijk of hij nog op je Wi-Fi thuis zit. Na een nieuwe router of een nieuw Wi-Fi-wachtwoord voeg je hem opnieuw toe.',
      hueBridge: 'Kijk of de Hue Bridge stroom heeft en de netwerkkabel erin zit.',
      knxBus: 'Kijk of de KNX-bus stroom heeft. Stopte een hele groep, vraag het dan je installateur.',
      thread: 'Is het een Thread-apparaat, kijk dan of je Thread-borderrouter stroom heeft.',
      wired: 'Kijk of de meter of omvormer aan staat en de netwerkkabel erin zit.',
      connector:
        'Kijk of het apparaat aan staat en op je thuisnetwerk zit. Home probeert de koppeling vanzelf opnieuw.',
      again: {
        zigbee:
          'Voeg hem opnieuw toe: reset hem (houd het knopje ingedrukt, of zet een lamp vijf keer uit en aan) en voeg dan Zigbee-apparaten toe.',
        hue: 'Koppel de Hue Bridge opnieuw.',
        matter:
          'Voeg hem opnieuw toe: deel hem vanuit Apple Home, Google Home of de app van de maker en typ de nieuwe code.',
        network: 'Voeg hem opnieuw toe: zoek hem op je thuisnetwerk.',
      },
      againAction: {
        zigbee: 'Zigbee-apparaten toevoegen',
        hue: 'Bridge koppelen',
        matter: 'Matter-apparaat toevoegen',
        network: 'Apparaten zoeken',
      },
      replace:
        'Vervang je hem? Voeg de nieuwe toe, zet hem in dezelfde ruimte en verwijder deze dan op zijn pagina.',
      help: 'Kom je er niet uit? Laat Whombat-support meekijken, zo lang als jij kiest.',
      helpAction: 'Hulp op afstand',
      member:
        'Kom je er niet uit? Zeg het tegen de eigenaar of een beheerder. Die kan hem opnieuw toevoegen of Whombat-support vragen.',
      helpAdmin: 'Kom je er niet uit? Vraag de eigenaar om Whombat-support te laten meekijken.',
      helpLater:
        'Kom je er niet uit? Zodra Whombat je huis weer bereikt, kun je Whombat-support laten meekijken.',
      checkAgain: 'Opnieuw kijken',
      checking: 'Aan het kijken…',
      stillNot: 'Antwoordt nog steeds niet.',
      answering: '{name} antwoordt weer.',
    },
    matter: {
      open: 'Koppelt alleen via Bluetooth? Gebruik eerst je telefoon',
      title: 'Een Bluetooth-Matter-apparaat toevoegen met je telefoon',
      lead: 'De Home box heeft geen Bluetooth om Matter-apparaten in te stellen. Je telefoon doet dat deel en deelt het apparaat daarna via je netwerk met de Home box.',
      phone: 'Je telefoon',
      iphone: 'iPhone',
      android: 'Android',
      iphoneSteps: {
        add: 'Open de Woning-app, tik op + en voeg het apparaat toe met zijn Matter-code.',
        share:
          'Werkt het daar, open dan de instellingen van het apparaat, zet de koppelmodus voor een andere app aan en kopieer de instelcode.',
        type: 'Typ die code hier. De Home box voegt het apparaat toe via je netwerk, en Apple Woning houdt het ook.',
      },
      androidSteps: {
        add: 'Open Google Home, tik op + en voeg het apparaat toe als Matter-apparaat met zijn code.',
        share:
          'Werkt het daar, open dan de instellingen van het apparaat, koppel het aan een andere Matter-app en kopieer de code die je ziet.',
        type: 'Typ die code hier. De Home box voegt het apparaat toe via je netwerk, en Google Home houdt het ook.',
      },
      codeLasts: 'Een gedeelde code werkt een paar minuten. Is hij verlopen, vraag dan een nieuwe.',
      threadTitle: 'Thread-apparaten hebben een borderrouter nodig',
      thread:
        'Sommige Matter-apparaten gebruiken Thread in plaats van Wi-Fi. De Home box heeft geen Thread-radio: hij bereikt ze via een Thread-borderrouter, zoals een Apple TV 4K, een HomePod mini, een Google Nest Hub (2e generatie) of een Nest Wifi Pro.',
      threadKeep: 'Laat de borderrouter aan staan, op hetzelfde netwerk als de Home box.',
      threadNotFound:
        'Niet gevonden? Is het een Thread-apparaat, kijk dan of de borderrouter aan staat en of IPv6 aan staat in je router.',
      hide: 'Verbergen',
    },
  },
);
