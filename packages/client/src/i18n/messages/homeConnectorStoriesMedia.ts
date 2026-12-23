/**
 * The stories of the connectors for cameras, sound and screens. Which icon, step, link and button goes with each word is
 * in `homeBoxApp/connectorStories.ts`; a connector's page and “Add a device” read both together.
 *
 * Everything here is checked against what the Home box does. What it can't do yet is under `know`.
 */
import { treeCatalogs } from '../tree';

export const HOME_CONNECTOR_STORIES_MEDIA = treeCatalogs(
  'homeConnectorStoriesMedia',
  {
    'c-unifi-protect': {
      name: 'UniFi Protect',
      line: 'Know who’s at the door and what your cameras notice.',
      short: 'Doorbells and what your cameras notice',
      missing: 'No recorder on this network',
      count: { one: '1 recorder', other: '{count} recorders' },
      ask: {
        title: 'Do you have UniFi cameras?',
        text: 'Home sees UniFi equipment here, but not whether it runs Protect. Try the one your cameras are on. Is your recorder on another network? Fill in its address.',
      },
      camera: {
        title: 'Home hears your camera, not its recorder',
        text: 'There is a UniFi camera on this network, so you have a recorder too. Look again, or fill in its address: the one you open Protect with.',
      },
      gets: {
        ring: { title: 'Know who’s at the door', text: 'A message when someone rings or a package is seen.' },
        start: {
          title: 'Let your cameras start things',
          when: 'A person is on the drive after dark',
          does: 'Drive lights on',
        },
        private: { title: 'Pictures stay private', text: 'Nobody sees one until you give them access.' },
      },
      steps: { find: 'Find it', key: 'Make a key', cameras: 'Choose cameras' },
      where:
        'Open Protect in your browser at home, the way you always do. The address bar shows it, like https://192.168.20.10.',
      login: {
        title: 'Make a key for Home',
        open: {
          text: 'Open the key page on your recorder',
          hint: 'Sign in there as an admin.',
          button: 'Open the key page',
        },
        make: { text: 'Name it and press Create API Key' },
        paste: { text: 'Paste the key here', hint: 'UniFi shows it once. It stays on your Home box.' },
      },
      know: {
        live: 'No live view in Home yet. For that, add the camera to Frigate.',
        admin: 'You need an admin login on the recorder, to make a key.',
      },
      questions: {
        where: {
          ask: 'Where do I find the address?',
          answer:
            'Open Protect in your browser at home, the way you always do. The address bar shows it. Paste that whole link if you like.',
        },
        unseen: {
          ask: 'Why didn’t Home find it?',
          answer:
            'Home only hears its own network, and recorders are often on another one. That works fine when your router lets Home reach it. Home needs the address once.',
        },
        port: {
          ask: 'My address ends in :11443',
          answer:
            'That is UniFi OS Server, which uses another port. Home can only reach a recorder on the usual one, 443, so this doesn’t work yet.',
        },
        noPage: {
          ask: 'I don’t see Integrations',
          answer:
            'That page only shows for an admin who signs in on the recorder itself, not through unifi.ui.com. This button opens the right page straight away.',
        },
        safe: {
          ask: 'Is this safe?',
          answer:
            'The key stays on your Home box and in its encrypted backup. UniFi can’t limit a key, but Home only uses it for events, pictures and the phone’s stream. You can delete it in Protect whenever you like.',
        },
        which: {
          ask: 'What does Home notice?',
          answer:
            'Movement, people, vehicles, animals, packages and the doorbell, as far as each camera can tell them apart.',
        },
        stream: {
          ask: 'What is the stream for the phone?',
          answer:
            'It lets a person you choose open the camera in the phone app at home. Pick a quality nothing else uses: Home removes other streams of that quality on the recorder.',
        },
        who: {
          ask: 'Who can see pictures now?',
          answer: 'Nobody yet, not even you. Choose who may see them, for each camera and for how long.',
        },
      },
      after: {
        ring: { title: 'Tell me when someone rings', text: 'A message on your phone' },
        light: { title: 'Light the drive when someone comes', text: 'Only after dark' },
        pictures: { title: 'Choose who may see pictures', text: 'Nobody can yet, not even you' },
      },
    },
    'c-frigate': {
      name: 'Frigate',
      line: 'Watch your cameras live and let what they see start things.',
      short: 'Live view and detections',
      missing: 'No Frigate on this network',
      count: { one: '1 Frigate', other: '{count} Frigates' },
      gets: {
        live: {
          title: 'Watch live at home',
          text: 'In the browser and on your phone, for the people you choose.',
        },
        start: {
          title: 'Let a camera start things',
          when: 'A person comes up the garden path at night',
          does: 'Garden lights on',
        },
        private: { title: 'Pictures stay private', text: 'Nobody sees one until you give them access.' },
      },
      steps: { find: 'Find it', login: 'Make a login', cameras: 'Choose cameras' },
      where:
        'It’s the address of the computer Frigate runs on, the one in your browser when you open Frigate.',
      login: {
        title: 'Make a login for Home',
        open: { text: 'Open Frigate and sign in as an admin', button: 'Open Frigate' },
        make: {
          text: 'In its settings, add a user with this name and the role viewer',
          hint: 'A viewer can only look. Older versions of Frigate have no roles: then any user of its own will do.',
        },
        paste: { text: 'Fill in that name and password here', hint: 'They stay on your Home box.' },
      },
      know: {
        broker:
          'For detections, Home also needs the MQTT broker Frigate uses. Without it you get live view only.',
        stills: 'No still pictures from Frigate, only live view.',
      },
      questions: {
        where: {
          ask: 'Which address do I need?',
          answer:
            'The one in your browser when you open Frigate at home. Home uses its secure page on port 8971, so that one has to be open.',
        },
        port: {
          ask: 'I open Frigate on port 5000',
          answer:
            'That page lets anyone in without a login, so Home doesn’t use it. Frigate has a second one with a login, on port 8971. If it runs in Docker, open that port there.',
        },
        safe: {
          ask: 'Can this login change anything?',
          answer:
            'Not with the role viewer. Give Home a user of its own, so you can remove it without touching yours.',
        },
        which: {
          ask: 'What does Home notice?',
          answer:
            'Movement, people, vehicles and animals, and the zones you drew in Frigate. A doorbell ring doesn’t come from Frigate.',
        },
        noEvents: {
          ask: 'I see live view but no detections',
          answer:
            'Detections come over your MQTT broker. Connect the same broker Frigate uses, then choose it here.',
        },
        who: {
          ask: 'Who can watch now?',
          answer: 'Nobody yet, not even you. Choose who may, for each camera and for how long.',
        },
      },
      after: {
        pictures: { title: 'Choose who may watch', text: 'Nobody can yet, not even you' },
        light: { title: 'Light the garden when someone comes', text: 'Only after dark' },
      },
    },
    'c-heos': {
      name: 'HEOS',
      line: 'Your speakers in every room, on their own or together.',
      short: 'Play and group your speakers',
      missing: 'No HEOS speaker on this network',
      count: { one: '1 speaker', other: '{count} speakers' },
      gets: {
        together: {
          title: 'One room or the whole house',
          text: 'Put speakers together and take them apart again.',
        },
        start: {
          title: 'Music that follows you',
          when: 'The last person leaves',
          does: 'Music stops everywhere',
        },
        loud: { title: 'Never too loud', text: 'You set the loudest each speaker may go.' },
      },
      steps: { find: 'Find it', players: 'Choose speakers', check: 'Check it' },
      where:
        'The HEOS app shows it with the speaker’s network details. Your router’s list of devices has it too.',
      know: {
        music:
          'You pick what to play in the HEOS app. Home plays, pauses, and sets the volume and the input.',
        login: 'It needs no login. Anyone on your home network can already use these speakers.',
      },
      questions: {
        all: {
          ask: 'Do I add each speaker?',
          answer: 'No. One of them knows all the others. Connect that one, then tick the speakers you want.',
        },
        works: {
          ask: 'Which speakers work?',
          answer: 'Denon and Marantz speakers and receivers that you use with the HEOS app.',
        },
        loud: {
          ask: 'What is “Never louder than”?',
          answer:
            'The highest volume Home ever sets, whoever asks. On the speaker itself you can still go louder.',
        },
        private: {
          ask: 'What does private do?',
          answer:
            'It keeps the speaker off shared screens. Only people signed in at home can use it, no guests.',
        },
        app: {
          ask: 'Will the HEOS app still work?',
          answer: 'Yes. Home and the HEOS app can be used side by side.',
        },
      },
      after: {
        leave: { title: 'Stop the music when everyone leaves', text: 'In all rooms at once' },
        scene: { title: 'Add music to a scene', text: 'Volume and speaker included' },
      },
    },
    'c-av-receiver': {
      name: 'AV receiver',
      line: 'Volume and inputs, without looking for the remote.',
      short: 'Volume and inputs, Denon and Marantz',
      missing: 'No receiver on this network',
      count: { one: '1 receiver', other: '{count} receivers' },
      gets: {
        loud: { title: 'Never too loud', text: 'You set the loudest it may go.' },
        start: {
          title: 'Movie night in one tap',
          when: 'You tap Movie night',
          does: 'Receiver on, right input, lights down',
        },
        private: { title: 'Private if you like', text: 'Keep it off the shared screens.' },
      },
      steps: { find: 'Find it', check: 'Check it', inputs: 'Choose inputs' },
      before:
        'Let the receiver listen to the network in standby too. That is in its own network settings. Otherwise Home can’t switch it on.',
      where:
        'The receiver shows it on your TV, with its network information. Your router’s list of devices has it too.',
      know: {
        open: 'It has no encryption: others on your home network could read along.',
        one: 'It may allow one app at a time.',
      },
      questions: {
        works: {
          ask: 'Which receivers work?',
          answer: 'Denon and Marantz models with a network connection.',
        },
        standby: {
          ask: 'Home can’t switch it on',
          answer:
            'In standby many receivers stop listening to the network. Look in its network settings for the choice to keep listening, and switch that on.',
        },
        inputs: {
          ask: 'Why these inputs?',
          answer:
            'Home offers the usual names for Denon and Marantz. Tick the ones you use and give them your own name.',
        },
        zone: {
          ask: 'I have a second zone',
          answer: 'Home shows it as a player of its own, with its own volume. Tick it if you use it.',
        },
        remote: {
          ask: 'Will the remote still work?',
          answer: 'Yes. When someone turns the knob or uses the remote, Home follows.',
        },
      },
      after: {
        scene: { title: 'Make a Movie night scene', text: 'Receiver, screen and lights together' },
        leave: { title: 'Switch it off when everyone leaves', text: 'So it never stays on' },
      },
    },
    'c-pjlink': {
      name: 'Projector',
      line: 'Switch your projector on and pick the input.',
      short: 'Switch it on, pick the input',
      missing: 'No projector on this network',
      count: { one: '1 projector', other: '{count} projectors' },
      gets: {
        on: { title: 'No remote needed', text: 'On, off and the right input, from any screen in Home.' },
        start: {
          title: 'The whole room at once',
          when: 'You tap Movie night',
          does: 'Projector on, screen down, lights off',
        },
        cool: {
          title: 'It gets time to cool down',
          text: 'While the lamp cools, Home doesn’t switch it on again.',
        },
      },
      steps: { find: 'Find it', login: 'Its password', inputs: 'Choose inputs' },
      before:
        'Switch on PJLink in the projector’s own network settings. That is the language it shares with Home. If you set a password there, keep it at hand.',
      where: 'The projector shows it in its own menu, with the network settings.',
      login: {
        title: 'Its PJLink password',
        paste: {
          text: 'Fill in the PJLink password',
          hint: 'It’s in the projector’s network settings. Leave it empty if there is none.',
        },
      },
      know: {
        open: 'It has no encryption: others on your home network could read along.',
        one: 'It may allow one app at a time.',
      },
      questions: {
        works: {
          ask: 'Which projectors work?',
          answer:
            'Projectors with a network connection and PJLink. Many makers have it. Look for the word PJLink in the menu or the manual.',
        },
        none: {
          ask: 'I never set a password',
          answer:
            'Then leave it empty. If Home says it’s wrong, the projector came with one: look in its manual.',
        },
        slow: {
          ask: 'Why does it take a while?',
          answer:
            'A projector warms up and cools down. Home shows it as on once the projector says so itself.',
        },
        standby: {
          ask: 'Home can’t switch it on',
          answer:
            'Some projectors turn their network off in standby to save power. Look in the network settings for the choice to keep it on.',
        },
      },
      after: {
        scene: { title: 'Make a Movie night scene', text: 'Projector, screen and lights together' },
        leave: { title: 'Switch it off when everyone leaves', text: 'Saves the lamp' },
      },
    },
    'c-home-screen': {
      name: 'Screen or TV on a switch',
      line: 'A screen that rolls down or a TV that a switch turns on.',
      short: 'A screen or TV that a switch moves',
      missing: 'Pick it from your devices',
      count: { one: '1 screen', other: '{count} screens' },
      gets: {
        part: { title: 'Part of your cinema', text: 'It joins your projector and receiver in one scene.' },
        start: {
          title: 'Down when the film starts',
          when: 'You tap Movie night',
          does: 'Screen down, lights off',
        },
        name: { title: 'By its own name', text: 'Ask for the screen, not for relay 3.' },
      },
      steps: { pick: 'Pick the switch', what: 'Say what it is', check: 'Check it' },
      before:
        'First add the blind motor or the switch behind it, with its own connector. Home uses that one, so nothing new goes on your network.',
      know: {
        sent: 'If the motor doesn’t report where it is, Home only knows what it sent.',
        voice: 'Voice assistants can’t move a projection screen.',
      },
      questions: {
        empty: {
          ask: 'My screen isn’t in the list',
          answer:
            'Home lists the blinds and switches it already has. Add the relay or motor behind the screen first, for example with KNX or Shelly.',
        },
        why: {
          ask: 'Why not just use the switch?',
          answer:
            'You can. As a screen it has the right name and fits in a scene with your projector and sound.',
        },
        tv: {
          ask: 'Will this turn on any TV?',
          answer: 'Only a TV that goes on by itself when it gets power. Many stay in standby.',
        },
      },
      after: { scene: { title: 'Make a Movie night scene', text: 'Screen, sound and lights together' } },
    },
  },
  {
    'c-unifi-protect': {
      name: 'UniFi Protect',
      line: 'Weet wie er voor de deur staat en wat je camera’s zien.',
      short: 'Deurbellen en wat je camera’s zien',
      missing: 'Geen recorder op dit netwerk',
      count: { one: '1 recorder', other: '{count} recorders' },
      ask: {
        title: 'Heb je camera’s van UniFi?',
        text: 'Home ziet hier apparatuur van UniFi, maar niet of Protect erop draait. Probeer die waar je camera’s op zitten. Zit je recorder op een ander netwerk? Vul dan het adres in.',
      },
      camera: {
        title: 'Home hoort je camera, maar niet de recorder',
        text: 'Er is een camera van UniFi op dit netwerk, dus je hebt ook een recorder. Kijk nog een keer, of vul het adres in waarmee je Protect opent.',
      },
      gets: {
        ring: {
          title: 'Weet wie er voor de deur staat',
          text: 'Een bericht als er iemand aanbelt of er een pakket ligt.',
        },
        start: {
          title: 'Laat je camera’s iets starten',
          when: 'Er is iemand op de oprit als het donker is',
          does: 'Lampen op de oprit aan',
        },
        private: { title: 'Beelden blijven privé', text: 'Niemand ziet ze tot jij toegang geeft.' },
      },
      steps: { find: 'Vind hem', key: 'Maak een sleutel', cameras: 'Kies camera’s' },
      where:
        'Open Protect thuis in je browser, zoals je altijd doet. In de adresbalk staat het, zoals https://192.168.20.10.',
      login: {
        title: 'Maak een sleutel voor Home',
        open: {
          text: 'Open de sleutelpagina op je recorder',
          hint: 'Log daar in als beheerder.',
          button: 'Open de sleutelpagina',
        },
        make: { text: 'Geef hem een naam en druk op Create API Key' },
        paste: {
          text: 'Plak de sleutel hier',
          hint: 'UniFi laat hem één keer zien. Hij blijft op je Home-box.',
        },
      },
      know: {
        live: 'Nog niet live meekijken in Home. Voeg de camera daarvoor toe aan Frigate.',
        admin: 'Je hebt een beheerderslogin op de recorder nodig, om een sleutel te maken.',
      },
      questions: {
        where: {
          ask: 'Waar vind ik het adres?',
          answer:
            'Open Protect thuis in je browser, zoals je altijd doet. In de adresbalk staat het. Je mag die hele link plakken.',
        },
        unseen: {
          ask: 'Waarom vond Home hem niet?',
          answer:
            'Home hoort alleen zijn eigen netwerk, en recorders zitten vaak op een ander. Dat werkt prima als je router Home erbij laat. Home heeft één keer het adres nodig.',
        },
        port: {
          ask: 'Mijn adres eindigt op :11443',
          answer:
            'Dat is UniFi OS Server, die een andere poort gebruikt. Home kan alleen bij een recorder op de gewone poort, 443, dus dit werkt nog niet.',
        },
        noPage: {
          ask: 'Ik zie geen Integrations',
          answer:
            'Die pagina zie je alleen als beheerder die op de recorder zelf inlogt, niet via unifi.ui.com. Deze knop opent meteen de juiste pagina.',
        },
        safe: {
          ask: 'Is dit veilig?',
          answer:
            'De sleutel blijft op je Home-box en in de versleutelde back-up. UniFi kan een sleutel niet beperken, maar Home gebruikt hem alleen voor meldingen, beelden en de stream op je telefoon. Je kunt hem altijd in Protect verwijderen.',
        },
        which: {
          ask: 'Wat merkt Home op?',
          answer:
            'Beweging, mensen, voertuigen, dieren, pakketten en de deurbel, voor zover elke camera die uit elkaar kan houden.',
        },
        stream: {
          ask: 'Waar is de stream voor de telefoon voor?',
          answer:
            'Daarmee opent iemand die jij kiest de camera thuis in de telefoonapp. Kies een kwaliteit die niets anders gebruikt: Home verwijdert andere streams van die kwaliteit op de recorder.',
        },
        who: {
          ask: 'Wie kan er nu beelden zien?',
          answer: 'Nog niemand, jij ook niet. Kies wie ze mag zien, per camera en voor hoelang.',
        },
      },
      after: {
        ring: { title: 'Laat weten als er iemand aanbelt', text: 'Een bericht op je telefoon' },
        light: { title: 'Verlicht de oprit als er iemand komt', text: 'Alleen als het donker is' },
        pictures: { title: 'Kies wie beelden mag zien', text: 'Nog niemand, jij ook niet' },
      },
    },
    'c-frigate': {
      name: 'Frigate',
      line: 'Kijk live mee met je camera’s en laat wat ze zien iets starten.',
      short: 'Live meekijken en detecties',
      missing: 'Geen Frigate op dit netwerk',
      count: { one: '1 Frigate', other: '{count} Frigates' },
      gets: {
        live: { title: 'Thuis live meekijken', text: 'In de browser en op je telefoon, voor wie jij kiest.' },
        start: {
          title: 'Laat een camera iets starten',
          when: '’s Nachts komt er iemand over het tuinpad',
          does: 'Tuinlampen aan',
        },
        private: { title: 'Beelden blijven privé', text: 'Niemand ziet ze tot jij toegang geeft.' },
      },
      steps: { find: 'Vind hem', login: 'Maak een inlog', cameras: 'Kies camera’s' },
      where:
        'Het is het adres van de computer waar Frigate op draait, dat in je browser staat als je Frigate opent.',
      login: {
        title: 'Maak een inlog voor Home',
        open: { text: 'Open Frigate en log in als beheerder', button: 'Open Frigate' },
        make: {
          text: 'Voeg in de instellingen een gebruiker toe met deze naam en de rol viewer',
          hint: 'Een viewer kan alleen kijken. Oudere versies van Frigate hebben geen rollen: dan is elke eigen gebruiker goed.',
        },
        paste: { text: 'Vul die naam en dat wachtwoord hier in', hint: 'Ze blijven op je Home-box.' },
      },
      know: {
        broker:
          'Voor detecties heeft Home ook de MQTT-broker van Frigate nodig. Zonder broker kun je alleen live meekijken.',
        stills: 'Geen foto’s uit Frigate, alleen live meekijken.',
      },
      questions: {
        where: {
          ask: 'Welk adres heb ik nodig?',
          answer:
            'Het adres in je browser als je Frigate thuis opent. Home gebruikt de beveiligde pagina op poort 8971, dus die moet openstaan.',
        },
        port: {
          ask: 'Ik open Frigate op poort 5000',
          answer:
            'Die pagina laat iedereen binnen zonder inlog, dus Home gebruikt hem niet. Frigate heeft er nog een met inlog, op poort 8971. Draait het in Docker, open die poort dan daar.',
        },
        safe: {
          ask: 'Kan deze inlog iets veranderen?',
          answer:
            'Niet met de rol viewer. Geef Home een eigen gebruiker, dan kun je die verwijderen zonder aan de jouwe te komen.',
        },
        which: {
          ask: 'Wat merkt Home op?',
          answer:
            'Beweging, mensen, voertuigen en dieren, en de zones die je in Frigate tekende. Aanbellen komt niet uit Frigate.',
        },
        noEvents: {
          ask: 'Ik kan live meekijken, maar zie geen detecties',
          answer:
            'Detecties komen via je MQTT-broker. Verbind dezelfde broker als Frigate en kies die daarna hier.',
        },
        who: {
          ask: 'Wie kan er nu meekijken?',
          answer: 'Nog niemand, jij ook niet. Kies wie dat mag, per camera en voor hoelang.',
        },
      },
      after: {
        pictures: { title: 'Kies wie mag meekijken', text: 'Nog niemand, jij ook niet' },
        light: { title: 'Verlicht de tuin als er iemand komt', text: 'Alleen als het donker is' },
      },
    },
    'c-heos': {
      name: 'HEOS',
      line: 'Je speakers in elke kamer, apart of samen.',
      short: 'Speel af en groepeer je speakers',
      missing: 'Geen HEOS-speaker op dit netwerk',
      count: { one: '1 speaker', other: '{count} speakers' },
      gets: {
        together: {
          title: 'Eén kamer of het hele huis',
          text: 'Zet speakers samen en haal ze weer uit elkaar.',
        },
        start: {
          title: 'Muziek die met je meegaat',
          when: 'De laatste gaat weg',
          does: 'Overal stopt de muziek',
        },
        loud: { title: 'Nooit te hard', text: 'Jij bepaalt hoe hard elke speaker mag.' },
      },
      steps: { find: 'Vind hem', players: 'Kies speakers', check: 'Controleer' },
      where:
        'De HEOS-app laat het zien bij de netwerkgegevens van de speaker. Het staat ook in de lijst met apparaten van je router.',
      know: {
        music:
          'Wat er speelt, kies je in de HEOS-app. Home start, pauzeert en regelt het volume en de ingang.',
        login: 'Er is geen inlog nodig. Iedereen op je thuisnetwerk kan deze speakers al gebruiken.',
      },
      questions: {
        all: {
          ask: 'Moet ik elke speaker toevoegen?',
          answer: 'Nee. Eén speaker kent alle andere. Verbind die en vink dan aan welke je wilt.',
        },
        works: {
          ask: 'Welke speakers werken?',
          answer: 'Speakers en receivers van Denon en Marantz die je met de HEOS-app gebruikt.',
        },
        loud: {
          ask: 'Wat is “Nooit harder dan”?',
          answer:
            'Het hoogste volume dat Home ooit instelt, wie het ook vraagt. Op de speaker zelf kan het nog harder.',
        },
        private: {
          ask: 'Wat doet privé?',
          answer:
            'De speaker staat dan niet op gedeelde schermen. Alleen wie thuis is ingelogd kan hem gebruiken, gasten niet.',
        },
        app: {
          ask: 'Werkt de HEOS-app nog?',
          answer: 'Ja. Je kunt Home en de HEOS-app naast elkaar gebruiken.',
        },
      },
      after: {
        leave: { title: 'Stop de muziek als iedereen weg is', text: 'In alle kamers tegelijk' },
        scene: { title: 'Zet muziek in een scène', text: 'Met volume en speaker erbij' },
      },
    },
    'c-av-receiver': {
      name: 'AV-receiver',
      line: 'Volume en ingangen, zonder de afstandsbediening te zoeken.',
      short: 'Volume en ingangen, Denon en Marantz',
      missing: 'Geen receiver op dit netwerk',
      count: { one: '1 receiver', other: '{count} receivers' },
      gets: {
        loud: { title: 'Nooit te hard', text: 'Jij bepaalt hoe hard hij mag.' },
        start: {
          title: 'Filmavond met één tik',
          when: 'Je tikt op Filmavond',
          does: 'Receiver aan, juiste ingang, lampen gedimd',
        },
        private: { title: 'Privé als je wilt', text: 'Houd hem van de gedeelde schermen.' },
      },
      steps: { find: 'Vind hem', check: 'Controleer', inputs: 'Kies ingangen' },
      before:
        'Laat de receiver ook in stand-by naar het netwerk luisteren. Dat staat in zijn eigen netwerkinstellingen. Anders kan Home hem niet aanzetten.',
      where:
        'De receiver laat het op je tv zien, bij de netwerkinformatie. Het staat ook in de lijst met apparaten van je router.',
      know: {
        open: 'Zonder versleuteling: anderen op je thuisnetwerk kunnen meelezen.',
        one: 'Soms kan er maar één app tegelijk bij.',
      },
      questions: {
        works: {
          ask: 'Welke receivers werken?',
          answer: 'Modellen van Denon en Marantz met een netwerkaansluiting.',
        },
        standby: {
          ask: 'Home kan hem niet aanzetten',
          answer:
            'In stand-by luisteren veel receivers niet meer naar het netwerk. Zoek in de netwerkinstellingen de keuze om te blijven luisteren en zet die aan.',
        },
        inputs: {
          ask: 'Waarom deze ingangen?',
          answer:
            'Home biedt de gebruikelijke namen van Denon en Marantz. Vink aan wat je gebruikt en geef het je eigen naam.',
        },
        zone: {
          ask: 'Ik heb een tweede zone',
          answer:
            'Home laat die zien als een eigen speler, met eigen volume. Vink hem aan als je hem gebruikt.',
        },
        remote: {
          ask: 'Werkt de afstandsbediening nog?',
          answer: 'Ja. Als iemand aan de knop draait of de afstandsbediening gebruikt, volgt Home.',
        },
      },
      after: {
        scene: { title: 'Maak een scène Filmavond', text: 'Receiver, scherm en lampen samen' },
        leave: { title: 'Zet hem uit als iedereen weg is', text: 'Dan blijft hij nooit aanstaan' },
      },
    },
    'c-pjlink': {
      name: 'Projector',
      line: 'Zet je projector aan en kies de ingang.',
      short: 'Zet hem aan, kies de ingang',
      missing: 'Geen projector op dit netwerk',
      count: { one: '1 projector', other: '{count} projectors' },
      gets: {
        on: {
          title: 'Geen afstandsbediening nodig',
          text: 'Aan, uit en de juiste ingang, vanaf elk scherm in Home.',
        },
        start: {
          title: 'De hele kamer tegelijk',
          when: 'Je tikt op Filmavond',
          does: 'Projector aan, scherm omlaag, lampen uit',
        },
        cool: {
          title: 'Hij krijgt tijd om af te koelen',
          text: 'Zolang de lamp afkoelt, zet Home hem niet weer aan.',
        },
      },
      steps: { find: 'Vind hem', login: 'Het wachtwoord', inputs: 'Kies ingangen' },
      before:
        'Zet PJLink aan in de netwerkinstellingen van de projector. Dat is de taal waarin hij met Home praat. Stel je daar een wachtwoord in, houd het dan bij de hand.',
      where: 'De projector laat het zien in zijn eigen menu, bij de netwerkinstellingen.',
      login: {
        title: 'Het PJLink-wachtwoord',
        paste: {
          text: 'Vul het PJLink-wachtwoord in',
          hint: 'Het staat in de netwerkinstellingen van de projector. Laat het leeg als er geen is.',
        },
      },
      know: {
        open: 'Zonder versleuteling: anderen op je thuisnetwerk kunnen meelezen.',
        one: 'Soms kan er maar één app tegelijk bij.',
      },
      questions: {
        works: {
          ask: 'Welke projectors werken?',
          answer:
            'Projectors met een netwerkaansluiting en PJLink. Veel makers hebben het. Zoek het woord PJLink in het menu of de handleiding.',
        },
        none: {
          ask: 'Ik heb nooit een wachtwoord ingesteld',
          answer:
            'Laat het dan leeg. Zegt Home dat het fout is, dan zat er al een in: kijk in de handleiding.',
        },
        slow: {
          ask: 'Waarom duurt het even?',
          answer:
            'Een projector warmt op en koelt af. Home laat zien dat hij aan is zodra hij dat zelf zegt.',
        },
        standby: {
          ask: 'Home kan hem niet aanzetten',
          answer:
            'Sommige projectors zetten hun netwerk in stand-by uit om stroom te sparen. Zoek in de netwerkinstellingen de keuze om het aan te houden.',
        },
      },
      after: {
        scene: { title: 'Maak een scène Filmavond', text: 'Projector, scherm en lampen samen' },
        leave: { title: 'Zet hem uit als iedereen weg is', text: 'Dat spaart de lamp' },
      },
    },
    'c-home-screen': {
      name: 'Scherm of tv op een schakelaar',
      line: 'Een scherm dat omlaag rolt, of een tv die een schakelaar aanzet.',
      short: 'Een scherm of tv op een schakelaar',
      missing: 'Kies het uit je apparaten',
      count: { one: '1 scherm', other: '{count} schermen' },
      gets: {
        part: {
          title: 'Deel van je bioscoop',
          text: 'Het doet mee met je projector en receiver in één scène.',
        },
        start: {
          title: 'Omlaag als de film begint',
          when: 'Je tikt op Filmavond',
          does: 'Scherm omlaag, lampen uit',
        },
        name: { title: 'Met zijn eigen naam', text: 'Vraag om het scherm, niet om relais 3.' },
      },
      steps: { pick: 'Kies de schakelaar', what: 'Zeg wat het is', check: 'Controleer' },
      before:
        'Voeg eerst de motor of schakelaar erachter toe, met zijn eigen connector. Home gebruikt die, dus er komt niets nieuws op je netwerk.',
      know: {
        sent: 'Als de motor niet meldt waar hij staat, weet Home alleen wat het heeft gestuurd.',
        voice: 'Spraakassistenten kunnen een projectiescherm niet bewegen.',
      },
      questions: {
        empty: {
          ask: 'Mijn scherm staat er niet bij',
          answer:
            'Home laat de zonwering en schakelaars zien die het al heeft. Voeg eerst het relais of de motor achter het scherm toe, bijvoorbeeld met KNX of Shelly.',
        },
        why: {
          ask: 'Waarom niet gewoon de schakelaar?',
          answer:
            'Dat kan ook. Als scherm heeft het de juiste naam en past het in een scène met je projector en geluid.',
        },
        tv: {
          ask: 'Gaat elke tv hiermee aan?',
          answer: 'Alleen een tv die vanzelf aangaat als hij stroom krijgt. Veel blijven in stand-by.',
        },
      },
      after: { scene: { title: 'Maak een scène Filmavond', text: 'Scherm, geluid en lampen samen' } },
    },
  },
);
