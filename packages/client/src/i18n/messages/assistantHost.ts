import { treeCatalogs } from '../tree';

/**
 * What Home says about a Whombat assistant on the Home machine itself (`homeBoxApp/assistantHost.ts`): how it stands,
 * why the machine can't run it, what setting it up means, the one-time code typed at the machine, what to do once it
 * runs, and moving it to a Whombat of its own later. Key names (Ctrl+Alt+F3) stay as the keyboard prints them.
 * `{step}` is one of `steps`, `{time}` a clock time or day, `{site}` the website's host.
 */
export const ASSISTANT_HOST_WORDS = treeCatalogs(
  'assistantHost',
  {
    title: 'An assistant on this machine',
    lead: 'This Home machine can also run a standard Whombat beside Home, so you don’t need a second box.',
    badge: {
      unknown: 'Not known yet',
      unsupported: 'Can’t run here',
      available: 'Ready to set up',
      installing: 'Setting up',
      running: 'Running',
      stopped: 'Stopped',
      failed: 'Didn’t finish',
      disabled: 'Kept off',
      attention: 'Contact support',
    },
    state: {
      unknown: {
        title: 'Home hasn’t said yet',
        line: 'Home hasn’t reported whether this machine can run an assistant. Check again in a moment.',
      },
      unsupported: {
        title: 'This machine can’t run an assistant',
        line: 'You can still use a Whombat of your own on its own machine.',
      },
      available: {
        title: 'This machine can run an assistant',
        line: 'It has the memory, storage and processor a Whombat needs. Nothing is installed until you approve it.',
      },
      installing: {
        title: 'Setting up the assistant',
        line: 'Home installs it in its own space on this machine. Your devices and routines keep working meanwhile.',
      },
      running: {
        title: 'The assistant is running',
        line: 'A standard Whombat runs on this machine, with its own storage, updates and backups.',
      },
      stopped: {
        title: 'The assistant is stopped',
        line: 'It’s installed and stopped. Everything of it stays where it is.',
      },
      failed: {
        title: 'The assistant’s setup didn’t finish',
        line: 'Home and your devices are fine. You can try again, or clear the unfinished setup.',
      },
      attention: {
        title: 'Home can’t tell whether setup finished',
        line: 'Home has kept the Whombat disk safe. Contact Whombat support before trying again. Home keeps working.',
      },
      disabled: {
        title: 'The assistant is kept off',
        line: 'It’s installed and stays off until you switch it on again. Nothing of it was deleted.',
      },
    },
    reasons: {
      memory: 'Not enough memory',
      storage: 'Not enough free storage',
      cpu: 'The processor is too slow or lacks what a Whombat needs',
      architecture: 'Whombat doesn’t run on this kind of processor',
      not_appliance: 'Home wasn’t installed on this machine in a way that can hold an assistant',
    },
    failure: {
      download: 'The download didn’t finish.',
      verification: 'What came didn’t match the genuine Whombat installer, so Home didn’t use it.',
      storage: 'There wasn’t enough room to keep it.',
      start: 'It was copied to this machine but didn’t start, so the setup didn’t finish.',
      other: 'Something else went wrong.',
    },
    internet: {
      yes: 'It uses this machine’s internet connection.',
      no: 'It doesn’t use this machine’s internet connection.',
    },
    downloads: {
      both: 'Home downloads it directly from Whombat’s download site. Link and Updates without Link are both on.',
      link: 'With Link on, Home can download it directly from Whombat’s download site.',
      direct: 'Home downloads it straight from Whombat’s download site (Updates without Link).',
      none: 'Home can’t download it now: its own Link and Updates without Link are both off. Turn one on in Settings, or use a USB stick.',
    },
    reported: 'Checked {time}',
    pending: 'An approval to {step} waits at the machine until {time}.',
    pendingReplaced: 'A new approval replaces it.',
    away: 'To approve a step, connect your phone to your home Wi-Fi and open Your assistant in the Whombat Home app.',
    notOpen: 'Not connected to Home right now.',
    steps: {
      install: 'set up the assistant',
      start: 'start the assistant',
      stop: 'stop the assistant',
      disable: 'keep the assistant off',
      discard: 'clear the unfinished setup',
    },
    act: {
      install: 'Set up the assistant',
      installAgain: 'Try again',
      switchOn: 'Switch on again',
      start: 'Start',
      stop: 'Stop',
      disable: 'Keep it off',
      discard: 'Clear unfinished setup',
      check: 'Check again',
      checking: 'Checking…',
      code: 'Get a code',
      asking: 'Asking Home…',
      close: 'Close',
      cancel: 'Cancel',
      done: 'Done',
      pick: 'Pick your assistant',
    },
    approve: {
      title: {
        install: 'Set up the assistant',
        start: 'Start the assistant',
        stop: 'Stop the assistant',
        disable: 'Keep the assistant off',
        discard: 'Clear the unfinished setup',
      },
      lead: 'You approve here, then type a short code at the Home machine. Nothing happens until you do.',
      install: {
        own: 'Home sets up the standard Whombat in its own space on this machine, with its own storage, updates and backups.',
        again:
          'Trying again first clears what the unfinished setup left on this machine, if anything. Home and a Whombat that finished setting up are never touched.',
        home: 'Home keeps running. Your devices, rooms and routines stay as they are.',
        provider: 'No AI provider is included. Once it runs, you sign in with your own provider account.',
      },
      start: 'The assistant starts with everything it had.',
      stop: 'The assistant stops. Home and everything of the assistant stay as they are.',
      disable:
        'The assistant stops and stays off, also after a restart. Its storage and backups stay as they are.',
      discard: {
        what: 'Home clears what the unfinished first setup left on this machine: the assistant’s disk, if one was made, and the error.',
        never:
          'It never touches Home or a Whombat that finished setting up. Your devices, rooms and routines stay as they are.',
        console: 'At the machine, the console asks once more: press Y before you type the code.',
        after: 'Afterwards you can set up the assistant on this machine again from the start.',
        usb: 'If a USB stick is in the machine for the setup, you can take it out once the console says it’s done.',
        final: 'This can’t be undone.',
      },
      usb: {
        title: 'No internet here?',
        line: 'Download the Whombat installer on another computer, copy the file to the top level of a USB stick and insert it when the screen asks. Never boot from the stick. Home checks it’s the genuine installer before it uses it.',
        link: 'Download the installer',
      },
    },
    code: {
      title: 'Type this code at the Home machine',
      console: 'At the Home machine, press Ctrl+Alt+F3 to open the assistant’s console.',
      consoleKeys:
        'Ctrl+Alt+F1 goes back to Home’s own screen. Ctrl+Alt+F2 shows the Whombat’s screen once it runs.',
      type: 'Type the code and press Enter.',
      typeDiscard:
        'Choose “Clear the unfinished installation” and press Enter, then press Y to confirm. Type the code and press Enter.',
      after: 'When the console says it’s done, press Ctrl+Alt+F1 and come back here.',
      afterDiscard:
        'When the console says it’s done, the unfinished setup is gone and a USB stick can come out. Press Ctrl+Alt+F1 and come back here.',
      spelled: 'Code: {digits}',
      ends: 'Ends in {left}',
      tries: 'Tries at the machine: {attempts}',
      private: 'The code works once, for this step only. It isn’t kept anywhere: close this and it’s gone.',
      hidden: 'The code is put away. Check what the machine says now.',
    },
    said: {
      route: 'Approvals work only on your home network. Connect to your home Wi-Fi and open Home again.',
      unknown:
        'Home can’t tell how the assistant stands right now, so it made no code. Check again in a moment.',
      stale: 'Something changed on the machine since you looked. Read what it says now, then approve again.',
      not_offered: 'That step isn’t possible right now. Read what the machine says now.',
      disclosure: 'What the assistant uses changed since you read it. Read it again, then approve.',
      too_often: 'Too many approvals this hour. Try again later.',
      lost: 'No answer from Home, so it isn’t clear whether a code was made. Check again before you approve again.',
      bad: 'Home answered something unexpected, so no code is shown. Try again.',
      expired: 'The code ran out. Approve again if you still need it.',
      session:
        'The connection to Home changed, so the code was put away. Approve again if you still need it.',
      readFailed: 'Couldn’t read how the assistant stands. Check again.',
    },
    setup: {
      title: 'Set up your new Whombat',
      lead: 'It’s a standard Whombat: set it up the way you would any new one.',
      screen: 'At the Home machine, press Ctrl+Alt+F2 to see the Whombat’s own screen with its code.',
      claim: 'Add it at {site} with that code, signed in with your Whombat account.',
      claimLink: 'Add a Whombat',
      provider:
        'Choose your AI provider and sign in with your own account. A provider subscription isn’t included.',
      yours: 'Make it yours: give it a name and pick how it talks.',
      pick: 'Then pick this Whombat as your home’s assistant.',
    },
    move: {
      title: 'Moving it to a Whombat of its own',
      lead: 'Bought a dedicated Whombat? Bring this assistant over with everything it knows, without starting again.',
      show: 'How to move it',
      backup:
        'In Backups, check that you have selected the Whombat running on this Home machine. Save a whole backup on another device.',
      backupLink: 'Open Backups',
      check:
        'Check that the backup finished and keep a way back in: your passkey or the printed recovery kit.',
      haveBackup: 'I have a whole backup away from this machine',
      haveKey: 'I have my passkey or the printed recovery kit',
      off: 'Keep this assistant off before you bring it back on the new Whombat. Only one of them may run at a time.',
      offNow: 'Keep it off for the move',
      offAlready: 'It’s off already.',
      offFirst: 'Check both before you switch it off for the move.',
      restore: 'Set up the new Whombat and choose “Bring back a Whombat” when it asks.',
      restoreLink: 'Add the new Whombat',
      verify: 'Check Chat and your AI sign-in on the new Whombat, then pick it as your home’s assistant.',
      safe: 'Nothing here deletes a backup, a routine or a sign-in. Home, its devices and its routines stay as they are.',
    },
    pickLater: 'Pick your assistant on this page.',
  },
  {
    title: 'Een assistent op deze machine',
    lead: 'Deze Home-machine kan naast Home ook een gewone Whombat draaien, dan heb je geen tweede kastje nodig.',
    badge: {
      unknown: 'Nog niet bekend',
      unsupported: 'Kan hier niet',
      available: 'Klaar om in te stellen',
      installing: 'Bezig met instellen',
      running: 'Draait',
      stopped: 'Gestopt',
      failed: 'Niet afgerond',
      disabled: 'Blijft uit',
      attention: 'Hulp nodig',
    },
    state: {
      unknown: {
        title: 'Home heeft nog niets gezegd',
        line: 'Home heeft nog niet laten weten of deze machine een assistent kan draaien. Controleer het zo opnieuw.',
      },
      unsupported: {
        title: 'Deze machine kan geen assistent draaien',
        line: 'Je kunt nog steeds een eigen Whombat op een eigen machine gebruiken.',
      },
      available: {
        title: 'Deze machine kan een assistent draaien',
        line: 'Er is genoeg geheugen, opslag en rekenkracht voor een Whombat. Er wordt niets geïnstalleerd tot je het goedkeurt.',
      },
      installing: {
        title: 'De assistent wordt ingesteld',
        line: 'Home installeert hem in een eigen ruimte op deze machine. Je apparaten en routines blijven intussen werken.',
      },
      running: {
        title: 'De assistent draait',
        line: 'Op deze machine draait een gewone Whombat, met eigen opslag, updates en back-ups.',
      },
      stopped: {
        title: 'De assistent is gestopt',
        line: 'Hij is geïnstalleerd en gestopt. Alles van hem blijft waar het is.',
      },
      failed: {
        title: 'Het instellen van de assistent is niet afgerond',
        line: 'Home en je apparaten zijn in orde. Je kunt het opnieuw proberen of de onafgemaakte installatie wissen.',
      },
      attention: {
        title: 'Home kan niet vaststellen of de installatie is voltooid',
        line: 'Home heeft de schijf van Whombat bewaard. Neem contact op met Whombat-support voordat je het opnieuw probeert. Home werkt gewoon door.',
      },
      disabled: {
        title: 'De assistent blijft uit',
        line: 'Hij is geïnstalleerd en blijft uit tot je hem weer aanzet. Er is niets van hem verwijderd.',
      },
    },
    reasons: {
      memory: 'Niet genoeg geheugen',
      storage: 'Niet genoeg vrije opslag',
      cpu: 'De processor is te traag of mist wat een Whombat nodig heeft',
      architecture: 'Whombat draait niet op dit soort processor',
      not_appliance: 'Home is op deze machine niet zo geïnstalleerd dat er een assistent bij kan',
    },
    failure: {
      download: 'Het downloaden is niet afgemaakt.',
      verification:
        'Wat binnenkwam was niet het echte Whombat-installatieprogramma, dus Home heeft het niet gebruikt.',
      storage: 'Er was niet genoeg ruimte om het te bewaren.',
      start: 'Hij is op deze machine gezet maar startte niet, dus het instellen is niet afgerond.',
      other: 'Er ging iets anders mis.',
    },
    internet: {
      yes: 'Hij gebruikt de internetverbinding van deze machine.',
      no: 'Hij gebruikt de internetverbinding van deze machine niet.',
    },
    downloads: {
      both: 'Home downloadt hem rechtstreeks van de downloadsite van Whombat. Link en Updates zonder Link staan allebei aan.',
      link: 'Met Link aan kan Home hem rechtstreeks van de downloadsite van Whombat downloaden.',
      direct: 'Home downloadt hem rechtstreeks van de downloadsite van Whombat (Updates zonder Link).',
      none: 'Home kan hem nu niet downloaden: zijn eigen Link en Updates zonder Link staan allebei uit. Zet er een aan in Instellingen, of gebruik een USB-stick.',
    },
    reported: 'Gecontroleerd {time}',
    pending: 'Een goedkeuring om {step} wacht bij de machine tot {time}.',
    pendingReplaced: 'Een nieuwe goedkeuring vervangt hem.',
    away: 'Verbind je telefoon met je wifi thuis en open Je assistent in de Whombat Home-app om een stap goed te keuren.',
    notOpen: 'Nu niet verbonden met Home.',
    steps: {
      install: 'de assistent in te stellen',
      start: 'de assistent te starten',
      stop: 'de assistent te stoppen',
      disable: 'de assistent uit te laten',
      discard: 'de onafgemaakte installatie te wissen',
    },
    act: {
      install: 'Assistent instellen',
      installAgain: 'Opnieuw proberen',
      switchOn: 'Weer aanzetten',
      start: 'Starten',
      stop: 'Stoppen',
      disable: 'Uit laten',
      discard: 'Onafgemaakte installatie wissen',
      check: 'Opnieuw controleren',
      checking: 'Controleren…',
      code: 'Code vragen',
      asking: 'Home vragen…',
      close: 'Sluiten',
      cancel: 'Annuleren',
      done: 'Klaar',
      pick: 'Je assistent kiezen',
    },
    approve: {
      title: {
        install: 'Assistent instellen',
        start: 'Assistent starten',
        stop: 'Assistent stoppen',
        disable: 'Assistent uit laten',
        discard: 'Onafgemaakte installatie wissen',
      },
      lead: 'Je keurt het hier goed en typt daarna een korte code bij de Home-machine. Er gebeurt niets tot je dat doet.',
      install: {
        own: 'Home zet de gewone Whombat in een eigen ruimte op deze machine, met eigen opslag, updates en back-ups.',
        again:
          'Opnieuw proberen wist eerst wat de onafgemaakte installatie op deze machine achterliet, als er iets is. Home en een Whombat die klaar is met instellen worden nooit aangeraakt.',
        home: 'Home blijft draaien. Je apparaten, kamers en routines blijven zoals ze zijn.',
        provider:
          'Er zit geen AI-aanbieder bij. Als hij draait, log je in met je eigen account bij een aanbieder.',
      },
      start: 'De assistent start met alles wat hij had.',
      stop: 'De assistent stopt. Home en alles van de assistent blijven zoals ze zijn.',
      disable:
        'De assistent stopt en blijft uit, ook na een herstart. Zijn opslag en back-ups blijven zoals ze zijn.',
      discard: {
        what: 'Home wist wat de onafgemaakte eerste installatie op deze machine achterliet: de schijf van de assistent, als die er al was, en de foutmelding.',
        never:
          'Home zelf en een Whombat die klaar is met instellen worden nooit aangeraakt. Je apparaten, kamers en routines blijven zoals ze zijn.',
        console: 'Bij de machine vraagt de console het nog een keer: druk op J voordat je de code typt.',
        after: 'Daarna kun je de assistent op deze machine opnieuw vanaf het begin instellen.',
        usb: 'Zit er een USB-stick in de machine voor de installatie? Die kun je eruit halen zodra de console zegt dat het klaar is.',
        final: 'Dit kan niet ongedaan worden gemaakt.',
      },
      usb: {
        title: 'Hier geen internet?',
        line: 'Download het Whombat-installatieprogramma op een andere computer, zet het bestand op een USB-stick buiten de mappen en steek die in de machine als het scherm daarom vraagt. Start nooit op vanaf de stick. Home controleert of het het echte installatieprogramma is voordat het hem gebruikt.',
        link: 'Installatieprogramma downloaden',
      },
    },
    code: {
      title: 'Typ deze code bij de Home-machine',
      console: 'Druk bij de Home-machine op Ctrl+Alt+F3 om de console van de assistent te openen.',
      consoleKeys:
        'Ctrl+Alt+F1 gaat terug naar het scherm van Home. Ctrl+Alt+F2 toont het scherm van de Whombat zodra hij draait.',
      type: 'Typ de code en druk op Enter.',
      typeDiscard:
        'Kies “Onafgemaakte installatie wissen” en druk op Enter, daarna op J om te bevestigen. Typ de code en druk op Enter.',
      after: 'Als de console zegt dat het klaar is, druk je op Ctrl+Alt+F1 en kom je hier terug.',
      afterDiscard:
        'Als de console zegt dat het klaar is, is de onafgemaakte installatie weg en mag een USB-stick eruit. Druk op Ctrl+Alt+F1 en kom hier terug.',
      spelled: 'Code: {digits}',
      ends: 'Verloopt over {left}',
      tries: 'Pogingen bij de machine: {attempts}',
      private:
        'De code werkt één keer, alleen voor deze stap. Hij wordt nergens bewaard: sluit dit en hij is weg.',
      hidden: 'De code is weggezet. Kijk wat de machine nu zegt.',
    },
    said: {
      route:
        'Goedkeuren kan alleen op je thuisnetwerk. Maak verbinding met je wifi thuis en open Home opnieuw.',
      unknown:
        'Home weet nu niet hoe de assistent ervoor staat, dus er is geen code gemaakt. Controleer het zo opnieuw.',
      stale:
        'Er is iets veranderd op de machine sinds je keek. Lees wat er nu staat en keur het opnieuw goed.',
      not_offered: 'Die stap kan nu niet. Lees wat de machine nu zegt.',
      disclosure:
        'Wat de assistent gebruikt is veranderd sinds je het las. Lees het opnieuw en keur het dan goed.',
      too_often: 'Te veel goedkeuringen dit uur. Probeer het later opnieuw.',
      lost: 'Geen antwoord van Home, dus het is niet duidelijk of er een code is gemaakt. Controleer het opnieuw voordat je weer goedkeurt.',
      bad: 'Home gaf een onverwacht antwoord, dus er wordt geen code getoond. Probeer het opnieuw.',
      expired: 'De code is verlopen. Keur het opnieuw goed als je hem nog nodig hebt.',
      session:
        'De verbinding met Home is veranderd, dus de code is weggezet. Keur het opnieuw goed als je hem nog nodig hebt.',
      readFailed: 'Kon niet lezen hoe de assistent ervoor staat. Controleer het opnieuw.',
    },
    setup: {
      title: 'Stel je nieuwe Whombat in',
      lead: 'Het is een gewone Whombat: stel hem in zoals elke nieuwe.',
      screen:
        'Druk bij de Home-machine op Ctrl+Alt+F2 om het eigen scherm van de Whombat met zijn code te zien.',
      claim: 'Voeg hem toe op {site} met die code, ingelogd met je Whombat-account.',
      claimLink: 'Een Whombat toevoegen',
      provider:
        'Kies je AI-aanbieder en log in met je eigen account. Een abonnement bij een aanbieder zit er niet bij.',
      yours: 'Maak hem van jou: geef hem een naam en kies hoe hij praat.',
      pick: 'Kies deze Whombat daarna als assistent van je huis.',
    },
    move: {
      title: 'Naar een eigen Whombat verhuizen',
      lead: 'Een eigen Whombat gekocht? Neem deze assistent mee met alles wat hij weet, zonder opnieuw te beginnen.',
      show: 'Zo verhuis je hem',
      backup:
        'Controleer bij Back-ups of je de Whombat op deze Home-machine hebt gekozen. Bewaar een volledige back-up op een ander apparaat.',
      backupLink: 'Back-ups openen',
      check:
        'Controleer of de back-up klaar is en houd een weg terug: je passkey of het geprinte herstelpakket.',
      haveBackup: 'Ik heb een volledige back-up buiten deze machine',
      haveKey: 'Ik heb mijn passkey of het geprinte herstelpakket',
      off: 'Laat deze assistent uit voordat je hem op de nieuwe Whombat terughaalt. Er mag er maar één tegelijk draaien.',
      offNow: 'Uit laten voor de verhuizing',
      offAlready: 'Hij staat al uit.',
      offFirst: 'Vink allebei aan voor je hem uitzet om te verhuizen.',
      restore: 'Stel de nieuwe Whombat in en kies “Een Whombat terughalen” als hij erom vraagt.',
      restoreLink: 'De nieuwe Whombat toevoegen',
      verify:
        'Controleer Chat en je inlog bij de AI-aanbieder op de nieuwe Whombat en kies hem daarna als assistent van je huis.',
      safe: 'Hier wordt geen back-up, routine of inlog verwijderd. Home, zijn apparaten en zijn routines blijven zoals ze zijn.',
    },
    pickLater: 'Kies je assistent op deze pagina.',
  },
);
