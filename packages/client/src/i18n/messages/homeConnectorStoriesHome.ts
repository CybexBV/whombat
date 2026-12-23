/**
 * The stories of the connectors for lights, blinds, switches and sensors. Which icon, step, link and button goes with
 * each word is in `homeBoxApp/connectorStories.ts`.
 *
 * Everything here is checked against what the Home box does. What it can't do yet is under `know`.
 */
import { treeCatalogs } from '../tree';

export const HOME_CONNECTOR_STORIES_HOME = treeCatalogs(
  'homeConnectorStoriesHome',
  {
    'c-knx': {
      name: 'KNX',
      line: 'Your lights, blinds, heating and wall buttons in one app.',
      short: 'Lights, blinds, heating and wall buttons',
      missing: 'No KNX interface on this network',
      count: { one: '1 interface', other: '{count} interfaces' },
      gets: {
        names: {
          title: 'Names come along',
          text: 'Pick your devices from your ETS project, by the names in it.',
        },
        start: {
          title: 'Give wall buttons a second job',
          when: 'Someone presses the button by the door',
          does: 'Everything off',
        },
        together: {
          title: 'Heating, blinds and lights together',
          text: 'One room page, one scene, one routine.',
        },
      },
      steps: { find: 'Find the interface', devices: 'Add your devices', check: 'Check them' },
      where:
        'Your ETS project has the address of the KNX/IP interface. Your router’s list of devices shows it too.',
      know: {
        tunnel: 'The interface needs one free connection, called a tunnel.',
        listen: 'Home only listens at first. You decide for each device whether it may also switch.',
      },
      questions: {
        noProject: {
          ask: 'I don’t have an ETS project',
          answer:
            'Your installer has it and should give it to you. You can also start without: add a device, press the wall button, and Home shows which address it heard.',
        },
        tunnel: {
          ask: 'What is a tunnel?',
          answer:
            'One seat on your KNX interface. Each app that talks to it takes one. Home needs one for itself.',
        },
        full: {
          ask: 'It says all tunnels are in use',
          answer:
            'Close another app or program that is connected to the interface, such as ETS, then look again.',
        },
        locked: {
          ask: 'My project has a password',
          answer:
            'Home can’t read a protected project. Save it in ETS without a password, or fill in the addresses by hand.',
        },
        private: {
          ask: 'Does my project leave this device?',
          answer:
            'No. It’s read here, on your own phone or computer. Only the devices you choose go to Home.',
        },
        feedback: {
          ask: 'Why two addresses for one lamp?',
          answer:
            'One is what the button sends. The other is what the lamp answers. With both, Home knows if it really went on.',
        },
        gate: {
          ask: 'Can I add my gate or front door lock?',
          answer:
            'Yes, but not as a lamp. Add its relay and contact here, then set it up under Doors and gates.',
        },
        quiet: {
          ask: 'KNX stopped responding',
          answer:
            'Check the interface’s power and network cable. If its tunnels are all in use, close another app. Your devices stay set up.',
        },
      },
      after: {
        button: { title: 'Give a wall button a second job', text: 'One press by the door: everything off' },
        scene: { title: 'Make a scene', text: 'Lights, blinds and heating together' },
      },
    },
    'c-philips-hue': {
      name: 'Philips Hue',
      line: 'All your Hue lights, sensors and buttons, room by room.',
      short: 'Lights, sensors and buttons on your bridge',
      missing: 'No Hue Bridge on this network',
      count: { one: '1 bridge', other: '{count} bridges' },
      gets: {
        lamps: { title: 'Every lamp in its own room', text: 'Dim, warm white and colour, from any screen.' },
        start: {
          title: 'Sensors and buttons start things',
          when: 'The hall sensor sees someone at night',
          does: 'Hall light on, very low',
        },
        offline: { title: 'Works without internet', text: 'Home talks to the bridge itself.' },
      },
      steps: { pick: 'Pick a bridge', press: 'Press its button', name: 'Name your lights' },
      before: 'Stay near the bridge. Home tells you when to press the round button on top.',
      where: 'The Hue app shows it in the details of your bridge.',
      know: { bluetooth: 'Lamps you use over Bluetooth only don’t show up. Add them to the bridge first.' },
      questions: {
        which: {
          ask: 'Which bridge is which?',
          answer: 'The end of the name here is also printed on the label under the bridge.',
        },
        app: {
          ask: 'Will my Hue app still work?',
          answer: 'Yes. Home and the Hue app can both use the bridge.',
        },
        old: {
          ask: 'I have a round, white bridge',
          answer:
            'That is the first one. Hue no longer updates it, and Home can’t use it. You need the square one.',
        },
        many: {
          ask: 'I have more than one bridge',
          answer: 'Connect them one after the other. Home takes up to eight.',
        },
        press: {
          ask: 'I pressed the button and nothing happens',
          answer:
            'Press it once more, briefly, while Home is waiting. If the time is up, start this step again.',
        },
        rooms: {
          ask: 'Do my Hue rooms come along?',
          answer: 'You choose the room for each lamp here. In the Hue app nothing changes.',
        },
        new: {
          ask: 'How do I add a new lamp later?',
          answer: 'Add it in the Hue app, as always. It shows up in Home by itself.',
        },
        again: {
          ask: 'The bridge asks me to pair again',
          answer:
            'Then it was reset or replaced. Press its button once more. Names, rooms and routines stay.',
        },
      },
      after: {
        night: { title: 'Light the hall at night', text: 'Very low, when someone walks by' },
        scene: { title: 'Make a scene', text: 'Your lamps the way you like them' },
      },
    },
    'c-shelly': {
      name: 'Shelly',
      line: 'Switches, plugs, dimmers and blinds, and what they use.',
      short: 'Switches, plugs, dimmers and sensors',
      missing: 'No Shelly on this network',
      count: { one: '1 Shelly', other: '{count} Shellys' },
      gets: {
        control: { title: 'Switch, dim and move', text: 'Lights, plugs and blinds, from any screen.' },
        start: {
          title: 'Know when it’s done',
          when: 'The dryer stops using power',
          does: 'A message on your phone',
        },
        offline: {
          title: 'Works without internet',
          text: 'Home talks to each Shelly itself, not through its cloud.',
        },
      },
      steps: { find: 'Find them', add: 'Pick what to add', name: 'Name them' },
      where: 'The Shelly app shows it in the device’s information.',
      know: {
        sleep: 'Sensors on a battery only talk when they wake up. Press their button to add them.',
        flood: 'Shelly’s smoke and flood sensors don’t come in yet.',
      },
      questions: {
        app: {
          ask: 'Will the Shelly app still work?',
          answer: 'Yes. Home and the Shelly app can both use them.',
        },
        password: {
          ask: 'It asks for a password',
          answer:
            'Someone set one on the Shelly itself. Fill in that one, not the one of your Shelly account.',
        },
        battery: {
          ask: 'My battery sensor isn’t there',
          answer:
            'It sleeps most of the time. Press its button to wake it up, then look again straight away.',
        },
        many: {
          ask: 'Do I add them one by one?',
          answer: 'No. Tick the ones you want and add them together.',
        },
        name: {
          ask: 'What is this one again?',
          answer:
            'Switch the lamp or plug on and off by hand and see which one changes. You can rename it whenever you like.',
        },
      },
      after: {
        done: { title: 'Tell me when the dryer is done', text: 'With a Shelly that measures power' },
        energy: { title: 'See what things use', text: 'On your Energy page' },
      },
    },
    'c-zigbee': {
      name: 'Zigbee',
      line: 'Bulbs, plugs and sensors of many brands, without their own hubs.',
      short: 'Bulbs, plugs and sensors, many brands',
      missing: 'No Zigbee stick in your Home box',
      count: { one: '1 stick', other: '{count} sticks' },
      gets: {
        brands: {
          title: 'Many brands, one network',
          text: 'Bulbs, plugs, blinds, valves and sensors, together.',
        },
        start: { title: 'Sensors start things', when: 'A window opens', does: 'Heating down in that room' },
        safe: { title: 'Warns you', text: 'A smoke or water sensor sends a message to your phone.' },
      },
      steps: { stick: 'Plug in the stick', open: 'Let devices join', name: 'Name them' },
      before: 'Plug a Zigbee USB stick into your Home box.',
      know: {
        usb: 'The stick has to be in the Home box itself. One on the network doesn’t work yet.',
        own: 'A device joins one Zigbee network. If it’s on another hub now, reset it first.',
      },
      questions: {
        stick: {
          ask: 'Which stick do I need?',
          answer:
            'A Zigbee USB stick for smart homes, such as a Sonoff Zigbee dongle, a ConBee or an SLZB-07.',
        },
        z2m: {
          ask: 'I already use Zigbee2MQTT',
          answer: 'Leave it as it is and choose MQTT here. Home reads your devices from its broker.',
        },
        pair: {
          ask: 'How do I put a device in pairing mode?',
          answer:
            'Often you hold its button for a few seconds. For many bulbs, switch them off and on five times. The leaflet says which.',
        },
        nothing: {
          ask: 'Nothing joins',
          answer:
            'Hold the device close to the stick and reset it. A short USB extension cable helps too, away from the box itself.',
        },
        far: {
          ask: 'My device is far away',
          answer: 'Add a plug or bulb halfway first. Everything on mains power passes messages on.',
        },
        again: {
          ask: 'A device stopped responding',
          answer:
            'Check its battery first. If that is fine, let it join again. Its name, room and routines stay.',
        },
      },
      after: {
        window: {
          title: 'Heating down when a window opens',
          text: 'With a window sensor and a radiator valve',
        },
        warn: { title: 'Check who gets a warning', text: 'For smoke and water sensors' },
      },
    },
    'c-matter': {
      name: 'Matter',
      line: 'Any device with the Matter logo, whatever the brand.',
      short: 'Anything with the Matter logo',
      missing: 'No Matter device ready on this network',
      count: { one: '1 device', other: '{count} devices' },
      gets: {
        brands: { title: 'One way for all brands', text: 'Lights, plugs, blinds, sensors and thermostats.' },
        start: { title: 'Sensors start things', when: 'It’s dark and someone comes in', does: 'Lights on' },
        share: { title: 'Share, don’t switch', text: 'It keeps working in Apple Home or Google Home too.' },
      },
      steps: { code: 'Scan its code', join: 'Let it join', name: 'Name it' },
      before: 'Keep the Matter code at hand. It’s on the device or its box: a QR code, or 11 or 21 digits.',
      know: {
        bluetooth:
          'A new device that starts over Bluetooth goes into its maker’s app first. That app then gives you a code for Home.',
        locks: 'Door locks can’t be added yet.',
      },
      questions: {
        code: {
          ask: 'Where is the code?',
          answer:
            'On the device itself, on its box or in the leaflet. Look for a QR code with the Matter logo, or 11 digits.',
        },
        share: {
          ask: 'It’s already in Apple Home or Google Home',
          answer:
            'Open it there and look for sharing or linking with another app. You get a new code. Use that one here.',
        },
        thread: {
          ask: 'It says Thread on the box',
          answer:
            'Then you need a Thread border router at home, such as a HomePod mini or a Nest Hub. Add it there first, then share it with Home.',
        },
        refused: {
          ask: 'The code doesn’t work',
          answer:
            'A code from another app only works for a few minutes. Ask for a new one. Or reset the device and use the code on it.',
        },
        notFound: {
          ask: 'Home can’t find the device',
          answer:
            'Check that it’s on and on your Wi‑Fi or cable already. Home can’t start a device over Bluetooth.',
        },
      },
      after: {
        dark: { title: 'Lights on when it’s dark', text: 'When someone comes in' },
        scene: { title: 'Make a scene', text: 'With your other lights and blinds' },
      },
    },
    mqtt: {
      name: 'MQTT',
      line: 'The devices already on your broker, from Zigbee2MQTT for example.',
      short: 'Devices already on your broker',
      missing: 'No MQTT broker on this network',
      count: { one: '1 broker', other: '{count} brokers' },
      gets: {
        keep: { title: 'Keep what you built', text: 'Your devices stay where they are. Home joins in.' },
        start: {
          title: 'Any reading can start something',
          when: 'The shed is colder than 3 °C',
          does: 'A message on your phone',
        },
        topics: { title: 'Only what it needs', text: 'Home shows which topics it reads and writes.' },
      },
      steps: { find: 'Find your broker', login: 'Give Home a login', devices: 'Choose devices' },
      where:
        'It’s the address of the computer your broker runs on. Your other MQTT programs have it in their settings.',
      login: {
        title: 'Give Home its own login',
        make: {
          text: 'Add a user on your broker with this name',
          hint: 'Use a password you use nowhere else.',
        },
        paste: { text: 'Fill in that name and password here', hint: 'They stay on your Home box.' },
      },
      know: {
        plain:
          'Without encryption others on your home network can read along, so Home never uses it for the alarm, locks or gates.',
        parts: 'Lights go on, off and dim. Colour doesn’t come through yet.',
      },
      questions: {
        broker: {
          ask: 'What is a broker?',
          answer:
            'The program that passes MQTT messages on, such as Mosquitto. Devices send to it, and Home listens there.',
        },
        z2m: {
          ask: 'Does Zigbee2MQTT work?',
          answer:
            'Yes. Fill in the address of its broker, often with port 1883. In Zigbee2MQTT, discovery has to be on.',
        },
        port: {
          ask: 'Which port?',
          answer: '8883 with encryption, 1883 without. Use the one your other programs use.',
        },
        none: {
          ask: 'My broker has no login',
          answer:
            'Leave both empty. Home then always asks you before it switches something. A login is safer.',
        },
        missing: {
          ask: 'A device isn’t in the list',
          answer:
            'Home lists devices that announce themselves on the broker. Switch it on or restart it, then look again.',
        },
        acl: {
          ask: 'My broker says what each user may do',
          answer: 'Open the connection here. Home lists the exact topics it reads and writes, ready to copy.',
        },
      },
      after: {
        devices: { title: 'Choose your devices', text: 'Tick what Home may read' },
        cold: { title: 'Warn me when it gets too cold', text: 'With any temperature sensor' },
      },
    },
    esphome: {
      name: 'ESPHome',
      line: 'The devices you built yourself, straight into Home.',
      short: 'The devices you built yourself',
      missing: 'No ESPHome device on this network',
      count: { one: '1 device', other: '{count} devices' },
      gets: {
        own: {
          title: 'Your own work, in every room',
          text: 'Sensors, switches and lights, with a name and a room.',
        },
        start: {
          title: 'Any reading can start something',
          when: 'The soil in the greenhouse is dry',
          does: 'A message on your phone',
        },
        safe: { title: 'Straight and encrypted', text: 'Home talks to the device itself, with its own key.' },
      },
      steps: { find: 'Find it', key: 'Fill in its key', devices: 'Choose what to use' },
      where: 'ESPHome shows it with the device, and in its log when it starts.',
      login: {
        title: 'Its encryption key',
        open: {
          text: 'Open the device in ESPHome and go to its settings',
          hint: 'You see a page of text. That is where the key is.',
        },
        look: { text: 'Look for the line with key, under api and encryption' },
        paste: { text: 'Paste the key here', hint: 'It has 44 characters and ends with =.' },
      },
      know: {
        key: 'Each device needs an encryption key. One with an old API password has to lose that first.',
        parts: 'Sensors, switches and lights. Blinds, thermostats, buttons and colour don’t come in yet.',
      },
      questions: {
        noKey: {
          ask: 'There is no key in my settings',
          answer: 'Add these lines, let ESPHome make a key of 44 characters, and install the device again.',
        },
        eachKey: {
          ask: 'Do I need a key for each one?',
          answer: 'Yes, each device has its own. Connect them one after the other.',
        },
        wrong: {
          ask: 'The key is refused',
          answer:
            'Copy the whole line after key, without the quotes. Did you change it? Install the device again first.',
        },
        many: {
          ask: 'How many fit?',
          answer: 'Up to 32 devices, and 48 sensors, switches and lights among them all.',
        },
        missing: {
          ask: 'Something isn’t in the list',
          answer:
            'Home takes sensors with a unit it knows, contacts, switches and lights. The rest stays in ESPHome.',
        },
      },
      after: {
        devices: { title: 'Choose what to use', text: 'Tick the parts Home may read' },
        dry: { title: 'Warn me when a value is off', text: 'With any sensor you built' },
      },
    },
    'c-motion-blinds': {
      name: 'Motion Blinds',
      line: 'Open and close your blinds from your sofa, or let the sun do it.',
      short: 'Move blinds, see their battery',
      missing: 'No Motion gateway on this network',
      count: { one: '1 gateway', other: '{count} gateways' },
      gets: {
        move: {
          title: 'Exactly as far as you want',
          text: 'Open, close, halfway, and the angle of the slats.',
        },
        start: { title: 'Down when the sun goes down', when: 'The sun sets', does: 'Blinds down' },
        battery: { title: 'Charge them in time', text: 'You see each motor’s battery and signal.' },
      },
      steps: { find: 'Find the gateway', key: 'Fill in its key', name: 'Name your blinds' },
      before: 'Have the Motion app at hand. Home needs a key from it to move your blinds.',
      where: 'Fill in the address of the Motion gateway. Your router’s list of devices shows it.',
      login: {
        title: 'The key from the Motion app',
        open: { text: 'Open About in the Motion app' },
        tap: { text: 'Tap that page five times, quickly', hint: 'A key of 16 characters appears.' },
        paste: { text: 'Fill in the key here', hint: 'It stays on your Home box.' },
      },
      know: {
        ask: 'Home asks you before it moves a blind. A routine can do it once you allow it.',
        oneWay: 'Some motors never say where they are. Those only have up, down and stop.',
      },
      questions: {
        which: {
          ask: 'Which blinds work?',
          answer:
            'Blinds with motors that you use in the Motion Blinds app, also when another brand sold them, such as Brel.',
        },
        noGateway: {
          ask: 'I don’t have a gateway',
          answer:
            'Some motors have Wi‑Fi of their own. Fill in the address of that motor. Others need the gateway.',
        },
        key: {
          ask: 'The key doesn’t appear',
          answer:
            'Tap five times quickly in a row, on the About page itself. Try once more if you were too slow.',
        },
        garage: {
          ask: 'Can it open my garage door?',
          answer: 'No. Home shows a garage door or gate from this app, but never moves it.',
        },
        battery: {
          ask: 'Does this drain the batteries?',
          answer: 'Each move costs a little, as with the remote. Home hardly ever asks a motor where it is.',
        },
      },
      after: {
        sunset: { title: 'Blinds down at sunset', text: 'Up again in the morning' },
        scene: { title: 'Make a scene', text: 'Blinds and lights together' },
      },
    },
    'c-wled': {
      name: 'WLED light',
      line: 'Your LED strips, switched along with your other lights.',
      short: 'LED strips you built yourself',
      missing: 'No WLED strip on this network',
      count: { one: '1 strip', other: '{count} strips' },
      gets: {
        lamp: { title: 'A lamp like the others', text: 'In its own room, with a name you choose.' },
        start: { title: 'Along with the rest', when: 'The sun sets', does: 'LED strip on' },
        offline: { title: 'Works without internet', text: 'Home talks to the strip itself.' },
      },
      steps: { find: 'Find it', confirm: 'Show it’s yours', name: 'Name it' },
      where: 'The WLED app shows it with the strip.',
      know: {
        ask: 'Home asks you before it switches the strip. A routine can do it once you allow it.',
        effects: 'You choose colours and effects in WLED itself.',
      },
      questions: {
        app: {
          ask: 'Will the WLED app still work?',
          answer: 'Yes. Home and the app can both use the strip.',
        },
        effects: {
          ask: 'Can Home start an effect?',
          answer: 'Not now. Set the effect in WLED. Home switches the strip on and off.',
        },
        confirm: {
          ask: 'Why do I have to press a button?',
          answer: 'So nobody else can add your strip. Home says what to press, step by step.',
        },
      },
      after: {
        sunset: { title: 'On at sunset', text: 'And off again at bedtime' },
        scene: { title: 'Make a scene', text: 'With your other lights' },
      },
    },
  },
  {
    'c-knx': {
      name: 'KNX',
      line: 'Je lampen, zonwering, verwarming en wandknoppen in één app.',
      short: 'Lampen, zonwering, verwarming en wandknoppen',
      missing: 'Geen KNX-interface op dit netwerk',
      count: { one: '1 interface', other: '{count} interfaces' },
      gets: {
        names: {
          title: 'Namen komen mee',
          text: 'Kies je apparaten uit je ETS-project, met de namen die daarin staan.',
        },
        start: {
          title: 'Geef wandknoppen een tweede taak',
          when: 'Iemand drukt op de knop bij de deur',
          does: 'Alles uit',
        },
        together: {
          title: 'Verwarming, zonwering en licht samen',
          text: 'Eén kamerpagina, één scène, één routine.',
        },
      },
      steps: { find: 'Vind de interface', devices: 'Voeg je apparaten toe', check: 'Controleer ze' },
      where:
        'Het adres van de KNX/IP-interface staat in je ETS-project. Het staat ook in de lijst met apparaten van je router.',
      know: {
        tunnel: 'De interface heeft één vrije verbinding nodig, een tunnel.',
        listen: 'Home luistert eerst alleen. Jij bepaalt per apparaat of het ook mag schakelen.',
      },
      questions: {
        noProject: {
          ask: 'Ik heb geen ETS-project',
          answer:
            'Je installateur heeft het en hoort het je te geven. Je kunt ook zonder beginnen: voeg een apparaat toe, druk op de wandknop, en Home laat zien welk adres het hoorde.',
        },
        tunnel: {
          ask: 'Wat is een tunnel?',
          answer:
            'Eén plek op je KNX-interface. Elke app die ermee praat, neemt er een. Home heeft er zelf een nodig.',
        },
        full: {
          ask: 'Er staat dat alle tunnels in gebruik zijn',
          answer:
            'Sluit een andere app of een programma dat met de interface is verbonden, zoals ETS, en kijk nog een keer.',
        },
        locked: {
          ask: 'Mijn project heeft een wachtwoord',
          answer:
            'Home kan een beveiligd project niet lezen. Sla het in ETS op zonder wachtwoord, of vul de adressen zelf in.',
        },
        private: {
          ask: 'Verlaat mijn project dit apparaat?',
          answer:
            'Nee. Het wordt hier gelezen, op je eigen telefoon of computer. Alleen de apparaten die je kiest, gaan naar Home.',
        },
        feedback: {
          ask: 'Waarom twee adressen voor één lamp?',
          answer:
            'Eén is wat de knop stuurt. Het andere is wat de lamp antwoordt. Met allebei weet Home of hij echt aanging.',
        },
        gate: {
          ask: 'Kan ik mijn poort of voordeurslot toevoegen?',
          answer:
            'Ja, maar niet als lamp. Voeg hier het relais en het contact toe, en stel het daarna in bij Deuren en poorten.',
        },
        quiet: {
          ask: 'KNX reageert niet meer',
          answer:
            'Controleer de voeding en netwerkkabel van de interface. Zijn alle tunnels in gebruik, sluit dan een andere app. Je apparaten blijven ingesteld.',
        },
      },
      after: {
        button: { title: 'Geef een wandknop een tweede taak', text: 'Eén druk bij de deur: alles uit' },
        scene: { title: 'Maak een scène', text: 'Licht, zonwering en verwarming samen' },
      },
    },
    'c-philips-hue': {
      name: 'Philips Hue',
      line: 'Al je Hue-lampen, sensoren en knoppen, per kamer.',
      short: 'Lampen, sensoren en knoppen op je bridge',
      missing: 'Geen Hue Bridge op dit netwerk',
      count: { one: '1 bridge', other: '{count} bridges' },
      gets: {
        lamps: {
          title: 'Elke lamp in zijn eigen kamer',
          text: 'Dimmen, warm wit en kleur, vanaf elk scherm.',
        },
        start: {
          title: 'Sensoren en knoppen starten iets',
          when: 'De sensor in de hal ziet ’s nachts iemand',
          does: 'Hallamp aan, heel zacht',
        },
        offline: { title: 'Werkt zonder internet', text: 'Home praat met de bridge zelf.' },
      },
      steps: { pick: 'Kies een bridge', press: 'Druk op de knop', name: 'Geef je lampen een naam' },
      before: 'Blijf in de buurt van de bridge. Home zegt wanneer je op de ronde knop bovenop drukt.',
      where: 'De Hue-app laat het zien bij de gegevens van je bridge.',
      know: {
        bluetooth:
          'Lampen die je alleen via Bluetooth gebruikt, zie je niet. Voeg ze eerst toe aan de bridge.',
      },
      questions: {
        which: {
          ask: 'Welke bridge is welke?',
          answer: 'Het einde van de naam hier staat ook op het etiket onder de bridge.',
        },
        app: {
          ask: 'Werkt mijn Hue-app nog?',
          answer: 'Ja. Home en de Hue-app kunnen de bridge allebei gebruiken.',
        },
        old: {
          ask: 'Ik heb een ronde, witte bridge',
          answer:
            'Dat is de eerste. Hue werkt hem niet meer bij, en Home kan hem niet gebruiken. Je hebt de vierkante nodig.',
        },
        many: { ask: 'Ik heb meer dan één bridge', answer: 'Verbind ze na elkaar. Home kan er acht aan.' },
        press: {
          ask: 'Ik drukte op de knop en er gebeurt niets',
          answer: 'Druk nog een keer kort terwijl Home wacht. Is de tijd om, begin deze stap dan opnieuw.',
        },
        rooms: {
          ask: 'Komen mijn Hue-kamers mee?',
          answer: 'Je kiest hier per lamp de kamer. In de Hue-app verandert er niets.',
        },
        new: {
          ask: 'Hoe voeg ik later een nieuwe lamp toe?',
          answer: 'In de Hue-app, zoals altijd. In Home verschijnt hij vanzelf.',
        },
        again: {
          ask: 'De bridge vraagt om opnieuw te koppelen',
          answer:
            'Dan is hij gereset of vervangen. Druk nog een keer op de knop. Namen, kamers en routines blijven.',
        },
      },
      after: {
        night: { title: 'Verlicht ’s nachts de hal', text: 'Heel zacht, als er iemand langsloopt' },
        scene: { title: 'Maak een scène', text: 'Je lampen zoals jij ze wilt' },
      },
    },
    'c-shelly': {
      name: 'Shelly',
      line: 'Schakelaars, stekkers, dimmers en zonwering, en wat ze verbruiken.',
      short: 'Schakelaars, stekkers, dimmers en sensoren',
      missing: 'Geen Shelly op dit netwerk',
      count: { one: '1 Shelly', other: '{count} Shelly’s' },
      gets: {
        control: {
          title: 'Schakelen, dimmen en bewegen',
          text: 'Lampen, stekkers en zonwering, vanaf elk scherm.',
        },
        start: {
          title: 'Weet wanneer het klaar is',
          when: 'De droger vraagt geen stroom meer',
          does: 'Een bericht op je telefoon',
        },
        offline: {
          title: 'Werkt zonder internet',
          text: 'Home praat met elke Shelly zelf, niet via de cloud.',
        },
      },
      steps: { find: 'Vind ze', add: 'Kies wat je toevoegt', name: 'Geef ze een naam' },
      where: 'De Shelly-app laat het zien bij de informatie van het apparaat.',
      know: {
        sleep:
          'Sensoren op een batterij praten alleen als ze wakker worden. Druk op hun knop om ze toe te voegen.',
        flood: 'De rook- en watersensoren van Shelly komen nog niet binnen.',
      },
      questions: {
        app: {
          ask: 'Werkt de Shelly-app nog?',
          answer: 'Ja. Home en de Shelly-app kunnen ze allebei gebruiken.',
        },
        password: {
          ask: 'Er wordt om een wachtwoord gevraagd',
          answer: 'Iemand stelde er een in op de Shelly zelf. Vul dat in, niet dat van je Shelly-account.',
        },
        battery: {
          ask: 'Mijn sensor op batterij staat er niet bij',
          answer: 'Die slaapt meestal. Druk op de knop om hem wakker te maken en kijk meteen nog een keer.',
        },
        many: {
          ask: 'Voeg ik ze een voor een toe?',
          answer: 'Nee. Vink aan welke je wilt en voeg ze samen toe.',
        },
        name: {
          ask: 'Welke is dit ook alweer?',
          answer:
            'Zet de lamp of stekker met de hand aan en uit en kijk welke verandert. Je kunt hem altijd een andere naam geven.',
        },
      },
      after: {
        done: { title: 'Laat weten als de droger klaar is', text: 'Met een Shelly die vermogen meet' },
        energy: { title: 'Zie wat dingen verbruiken', text: 'Op je Energiepagina' },
      },
    },
    'c-zigbee': {
      name: 'Zigbee',
      line: 'Lampen, stekkers en sensoren van veel merken, zonder hun eigen kastjes.',
      short: 'Lampen, stekkers en sensoren, veel merken',
      missing: 'Geen Zigbee-stick in je Home-box',
      count: { one: '1 stick', other: '{count} sticks' },
      gets: {
        brands: {
          title: 'Veel merken, één netwerk',
          text: 'Lampen, stekkers, zonwering, kranen en sensoren bij elkaar.',
        },
        start: {
          title: 'Sensoren starten iets',
          when: 'Er gaat een raam open',
          does: 'Verwarming in die kamer omlaag',
        },
        safe: {
          title: 'Waarschuwt je',
          text: 'Een rook- of watersensor stuurt een bericht naar je telefoon.',
        },
      },
      steps: { stick: 'Plaats de stick', open: 'Laat apparaten erbij', name: 'Geef ze een naam' },
      before: 'Steek een Zigbee-stick met USB in je Home-box.',
      know: {
        usb: 'De stick moet in de Home-box zelf zitten. Een op het netwerk werkt nog niet.',
        own: 'Een apparaat zit op één Zigbee-netwerk. Zit het nu op een ander kastje, reset het dan eerst.',
      },
      questions: {
        stick: {
          ask: 'Welke stick heb ik nodig?',
          answer:
            'Een Zigbee-stick met USB voor slimme huizen, zoals een Zigbee-dongle van Sonoff, een ConBee of een SLZB-07.',
        },
        z2m: {
          ask: 'Ik gebruik Zigbee2MQTT al',
          answer: 'Laat dat zoals het is en kies hier MQTT. Home leest je apparaten van de broker.',
        },
        pair: {
          ask: 'Hoe zet ik een apparaat in de koppelstand?',
          answer:
            'Vaak houd je de knop een paar seconden ingedrukt. Veel lampen zet je vijf keer uit en aan. In de folder staat welke van de twee.',
        },
        nothing: {
          ask: 'Er komt niets bij',
          answer:
            'Houd het apparaat dicht bij de stick en reset het. Een korte USB-verlengkabel helpt ook, een stukje van de box af.',
        },
        far: {
          ask: 'Mijn apparaat is ver weg',
          answer: 'Voeg eerst halverwege een stekker of lamp toe. Alles op netstroom geeft berichten door.',
        },
        again: {
          ask: 'Een apparaat reageert niet meer',
          answer:
            'Controleer eerst de batterij. Is die goed, laat het dan opnieuw erbij. De naam, kamer en routines blijven.',
        },
      },
      after: {
        window: {
          title: 'Verwarming omlaag als er een raam opengaat',
          text: 'Met een raamsensor en een radiatorkraan',
        },
        warn: { title: 'Kijk wie een waarschuwing krijgt', text: 'Voor rook- en watersensoren' },
      },
    },
    'c-matter': {
      name: 'Matter',
      line: 'Elk apparaat met het Matter-logo, van welk merk ook.',
      short: 'Alles met het Matter-logo',
      missing: 'Geen Matter-apparaat klaar op dit netwerk',
      count: { one: '1 apparaat', other: '{count} apparaten' },
      gets: {
        brands: {
          title: 'Eén manier voor alle merken',
          text: 'Lampen, stekkers, zonwering, sensoren en thermostaten.',
        },
        start: {
          title: 'Sensoren starten iets',
          when: 'Het is donker en er komt iemand binnen',
          does: 'Lampen aan',
        },
        share: {
          title: 'Delen, niet overstappen',
          text: 'Het blijft ook werken in Apple Woning of Google Home.',
        },
      },
      steps: { code: 'Scan de code', join: 'Laat het erbij', name: 'Geef een naam' },
      before:
        'Houd de Matter-code bij de hand. Die staat op het apparaat of de doos: een QR-code, of 11 of 21 cijfers.',
      know: {
        bluetooth:
          'Een nieuw apparaat dat via Bluetooth start, gaat eerst in de app van de maker. Die app geeft je daarna een code voor Home.',
        locks: 'Deursloten kun je nog niet toevoegen.',
      },
      questions: {
        code: {
          ask: 'Waar staat de code?',
          answer:
            'Op het apparaat zelf, op de doos of in de folder. Zoek een QR-code met het Matter-logo, of 11 cijfers.',
        },
        share: {
          ask: 'Het zit al in Apple Woning of Google Home',
          answer:
            'Open het daar en zoek naar delen of koppelen met een andere app. Je krijgt een nieuwe code. Gebruik die hier.',
        },
        thread: {
          ask: 'Er staat Thread op de doos',
          answer:
            'Dan heb je thuis een Thread-borderrouter nodig, zoals een HomePod mini of een Nest Hub. Voeg het daar eerst toe en deel het dan met Home.',
        },
        refused: {
          ask: 'De code werkt niet',
          answer:
            'Een code uit een andere app werkt maar een paar minuten. Vraag een nieuwe. Of reset het apparaat en gebruik de code die erop staat.',
        },
        notFound: {
          ask: 'Home kan het apparaat niet vinden',
          answer:
            'Kijk of het aanstaat en al op je wifi of kabel zit. Home kan een apparaat niet via Bluetooth starten.',
        },
      },
      after: {
        dark: { title: 'Lampen aan als het donker is', text: 'Als er iemand binnenkomt' },
        scene: { title: 'Maak een scène', text: 'Met je andere lampen en zonwering' },
      },
    },
    mqtt: {
      name: 'MQTT',
      line: 'De apparaten die al op je broker zitten, bijvoorbeeld van Zigbee2MQTT.',
      short: 'Apparaten die al op je broker zitten',
      missing: 'Geen MQTT-broker op dit netwerk',
      count: { one: '1 broker', other: '{count} brokers' },
      gets: {
        keep: {
          title: 'Houd wat je hebt gebouwd',
          text: 'Je apparaten blijven waar ze zijn. Home doet mee.',
        },
        start: {
          title: 'Elke meting kan iets starten',
          when: 'De schuur is kouder dan 3 °C',
          does: 'Een bericht op je telefoon',
        },
        topics: { title: 'Alleen wat nodig is', text: 'Home laat zien welke topics het leest en schrijft.' },
      },
      steps: { find: 'Vind je broker', login: 'Geef Home een inlog', devices: 'Kies apparaten' },
      where:
        'Het is het adres van de computer waar je broker op draait. Je andere MQTT-programma’s hebben het in hun instellingen.',
      login: {
        title: 'Geef Home een eigen inlog',
        make: {
          text: 'Voeg op je broker een gebruiker toe met deze naam',
          hint: 'Kies een wachtwoord dat je nergens anders gebruikt.',
        },
        paste: { text: 'Vul die naam en dat wachtwoord hier in', hint: 'Ze blijven op je Home-box.' },
      },
      know: {
        plain:
          'Zonder versleuteling kunnen anderen op je thuisnetwerk meelezen. Daarom gebruikt Home het nooit voor het alarm, sloten of poorten.',
        parts: 'Lampen gaan aan, uit en dimmen. Kleur komt nog niet mee.',
      },
      questions: {
        broker: {
          ask: 'Wat is een broker?',
          answer:
            'Het programma dat MQTT-berichten doorgeeft, zoals Mosquitto. Apparaten sturen ernaartoe, en Home luistert daar.',
        },
        z2m: {
          ask: 'Werkt Zigbee2MQTT?',
          answer:
            'Ja. Vul het adres van de broker in, vaak met poort 1883. In Zigbee2MQTT moet discovery aanstaan.',
        },
        port: {
          ask: 'Welke poort?',
          answer: '8883 met versleuteling, 1883 zonder. Neem de poort die je andere programma’s gebruiken.',
        },
        none: {
          ask: 'Mijn broker heeft geen inlog',
          answer:
            'Laat beide leeg. Home vraagt het je dan altijd voordat het iets schakelt. Een inlog is veiliger.',
        },
        missing: {
          ask: 'Een apparaat staat er niet bij',
          answer:
            'Home laat apparaten zien die zich op de broker melden. Zet het aan of start het opnieuw, en kijk nog een keer.',
        },
        acl: {
          ask: 'Mijn broker bepaalt wat elke gebruiker mag',
          answer:
            'Open hier de verbinding. Home toont precies welke topics het leest en schrijft, klaar om te kopiëren.',
        },
      },
      after: {
        devices: { title: 'Kies je apparaten', text: 'Vink aan wat Home mag lezen' },
        cold: { title: 'Waarschuw me als het te koud wordt', text: 'Met elke temperatuursensor' },
      },
    },
    esphome: {
      name: 'ESPHome',
      line: 'De apparaten die je zelf bouwde, meteen in Home.',
      short: 'De apparaten die je zelf bouwde',
      missing: 'Geen ESPHome-apparaat op dit netwerk',
      count: { one: '1 apparaat', other: '{count} apparaten' },
      gets: {
        own: {
          title: 'Je eigen werk, in elke kamer',
          text: 'Sensoren, schakelaars en lampen, met een naam en een kamer.',
        },
        start: {
          title: 'Elke meting kan iets starten',
          when: 'De grond in de kas is droog',
          does: 'Een bericht op je telefoon',
        },
        safe: {
          title: 'Rechtstreeks en versleuteld',
          text: 'Home praat met het apparaat zelf, met zijn eigen sleutel.',
        },
      },
      steps: { find: 'Vind het', key: 'Vul de sleutel in', devices: 'Kies wat je gebruikt' },
      where: 'ESPHome laat het zien bij het apparaat, en in het logboek als het start.',
      login: {
        title: 'De versleutelingssleutel',
        open: {
          text: 'Open het apparaat in ESPHome en ga naar de instellingen',
          hint: 'Je ziet een pagina met tekst. Daar staat de sleutel in.',
        },
        look: { text: 'Zoek de regel met key, onder api en encryption' },
        paste: { text: 'Plak de sleutel hier', hint: 'Hij heeft 44 tekens en eindigt op =.' },
      },
      know: {
        key: 'Elk apparaat heeft een versleutelingssleutel nodig. Een oud API-wachtwoord moet er eerst uit.',
        parts:
          'Sensoren, schakelaars en lampen. Zonwering, thermostaten, knoppen en kleur komen nog niet binnen.',
      },
      questions: {
        noKey: {
          ask: 'Er staat geen sleutel in mijn instellingen',
          answer:
            'Voeg deze regels toe, laat ESPHome een sleutel van 44 tekens maken en installeer het apparaat opnieuw.',
        },
        eachKey: {
          ask: 'Heb ik voor elk apparaat een sleutel nodig?',
          answer: 'Ja, elk apparaat heeft zijn eigen sleutel. Verbind ze na elkaar.',
        },
        wrong: {
          ask: 'De sleutel wordt geweigerd',
          answer:
            'Kopieer alles wat na key staat, zonder de aanhalingstekens. Heb je hem gewijzigd? Installeer het apparaat dan eerst opnieuw.',
        },
        many: {
          ask: 'Hoeveel passen er?',
          answer: 'Tot 32 apparaten, met samen 48 sensoren, schakelaars en lampen.',
        },
        missing: {
          ask: 'Iets staat er niet bij',
          answer:
            'Home neemt sensoren met een eenheid die het kent, contacten, schakelaars en lampen. De rest blijft in ESPHome.',
        },
      },
      after: {
        devices: { title: 'Kies wat je gebruikt', text: 'Vink aan wat Home mag lezen' },
        dry: { title: 'Waarschuw me als een waarde niet klopt', text: 'Met elke sensor die je bouwde' },
      },
    },
    'c-motion-blinds': {
      name: 'Motion Blinds',
      line: 'Open en sluit je zonwering vanaf de bank, of laat de zon het doen.',
      short: 'Beweeg zonwering, zie de batterij',
      missing: 'Geen Motion-gateway op dit netwerk',
      count: { one: '1 gateway', other: '{count} gateways' },
      gets: {
        move: {
          title: 'Precies zo ver als je wilt',
          text: 'Open, dicht, halverwege, en de stand van de lamellen.',
        },
        start: { title: 'Omlaag als de zon ondergaat', when: 'De zon gaat onder', does: 'Zonwering omlaag' },
        battery: { title: 'Laad ze op tijd op', text: 'Je ziet van elke motor de batterij en het signaal.' },
      },
      steps: { find: 'Vind de gateway', key: 'Vul de sleutel in', name: 'Geef ze een naam' },
      before:
        'Houd de Motion-app bij de hand. Home heeft daar een sleutel uit nodig om je zonwering te bewegen.',
      where: 'Vul het adres van de Motion-gateway in. Het staat in de lijst met apparaten van je router.',
      login: {
        title: 'De sleutel uit de Motion-app',
        open: { text: 'Open Over in de Motion-app' },
        tap: { text: 'Tik vijf keer snel op die pagina', hint: 'Er verschijnt een sleutel van 16 tekens.' },
        paste: { text: 'Vul de sleutel hier in', hint: 'Hij blijft op je Home-box.' },
      },
      know: {
        ask: 'Home vraagt het je voordat het iets beweegt. Een routine kan het zodra je dat toestaat.',
        oneWay: 'Sommige motoren zeggen nooit waar ze staan. Die hebben alleen omhoog, omlaag en stop.',
      },
      questions: {
        which: {
          ask: 'Welke zonwering werkt?',
          answer:
            'Zonwering met motoren die je in de app Motion Blinds gebruikt, ook als een ander merk ze verkocht, zoals Brel.',
        },
        noGateway: {
          ask: 'Ik heb geen gateway',
          answer:
            'Sommige motoren hebben zelf wifi. Vul dan het adres van die motor in. Andere hebben de gateway nodig.',
        },
        key: {
          ask: 'De sleutel verschijnt niet',
          answer:
            'Tik vijf keer snel achter elkaar, op de pagina Over zelf. Probeer het nog eens als je te langzaam was.',
        },
        garage: {
          ask: 'Kan het mijn garagedeur openen?',
          answer: 'Nee. Home laat een garagedeur of poort uit deze app zien, maar beweegt hem nooit.',
        },
        battery: {
          ask: 'Gaan de batterijen hiervan leeg?',
          answer:
            'Elke beweging kost een beetje, net als met de afstandsbediening. Home vraagt een motor bijna nooit waar hij staat.',
        },
      },
      after: {
        sunset: { title: 'Zonwering omlaag bij zonsondergang', text: 'En ’s ochtends weer omhoog' },
        scene: { title: 'Maak een scène', text: 'Zonwering en licht samen' },
      },
    },
    'c-wled': {
      name: 'WLED-lamp',
      line: 'Je ledstrips, samen geschakeld met je andere lampen.',
      short: 'Ledstrips die je zelf bouwde',
      missing: 'Geen WLED-strip op dit netwerk',
      count: { one: '1 strip', other: '{count} strips' },
      gets: {
        lamp: { title: 'Een lamp zoals de andere', text: 'In zijn eigen kamer, met een naam die jij kiest.' },
        start: { title: 'Samen met de rest', when: 'De zon gaat onder', does: 'Ledstrip aan' },
        offline: { title: 'Werkt zonder internet', text: 'Home praat met de strip zelf.' },
      },
      steps: { find: 'Vind hem', confirm: 'Laat zien dat hij van jou is', name: 'Geef een naam' },
      where: 'De WLED-app laat het zien bij de strip.',
      know: {
        ask: 'Home vraagt het je voordat het de strip schakelt. Een routine kan het zodra je dat toestaat.',
        effects: 'Kleuren en effecten kies je in WLED zelf.',
      },
      questions: {
        app: {
          ask: 'Werkt de WLED-app nog?',
          answer: 'Ja. Home en de app kunnen de strip allebei gebruiken.',
        },
        effects: {
          ask: 'Kan Home een effect starten?',
          answer: 'Nu niet. Stel het effect in WLED in. Home zet de strip aan en uit.',
        },
        confirm: {
          ask: 'Waarom moet ik op een knop drukken?',
          answer: 'Zo kan niemand anders je strip toevoegen. Home zegt stap voor stap wat je indrukt.',
        },
      },
      after: {
        sunset: { title: 'Aan bij zonsondergang', text: 'En weer uit als je gaat slapen' },
        scene: { title: 'Maak een scène', text: 'Met je andere lampen' },
      },
    },
  },
);
