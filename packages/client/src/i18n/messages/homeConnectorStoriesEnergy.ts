/**
 * The stories of the connectors for energy, heating and air. Which icon, step, link and button goes with each word is in
 * `homeBoxApp/connectorStories.ts`.
 *
 * Everything here is checked against what the Home box does. What it can't do yet is under `know`.
 */
import { treeCatalogs } from '../tree';

export const HOME_CONNECTOR_STORIES_ENERGY = treeCatalogs(
  'homeConnectorStoriesEnergy',
  {
    'c-homewizard': {
      name: 'HomeWizard',
      line: 'See what your home uses right now, and switch your plugs.',
      short: 'Smart meter, kWh meters and plugs',
      missing: 'No HomeWizard on this network',
      count: { one: '1 device', other: '{count} devices' },
      gets: {
        live: { title: 'Power and gas, live', text: 'On your Energy page, next to what you use.' },
        start: {
          title: 'Know when it’s done',
          when: 'The washing machine’s plug stops drawing power',
          does: 'A message on your phone',
        },
        plugs: { title: 'Plugs you can switch', text: 'From any screen, or by a routine.' },
      },
      steps: { on: 'Switch it on', find: 'Find it', name: 'Name it' },
      before: 'First switch on “Local API” in the HomeWizard app, in the settings of each device.',
      where: 'The HomeWizard app shows it in the device’s settings.',
      know: {
        which: 'P1 meters, kWh meters and Energy Sockets. Other HomeWizard devices don’t come in yet.',
      },
      questions: {
        api: {
          ask: 'What is the local API?',
          answer:
            'It lets other things in your home read the meter directly, without the internet. It’s off until you switch it on in the HomeWizard app, for each device.',
        },
        app: {
          ask: 'Will my HomeWizard app still work?',
          answer: 'Yes. Home and the app can use the devices at the same time.',
        },
        many: {
          ask: 'Do I add them one by one?',
          answer: 'No. Home shows all it found, and you can add them together.',
        },
        off: {
          ask: 'It says the local API is off',
          answer: 'Someone switched it off in the HomeWizard app. Switch it on again there and look again.',
        },
      },
      after: {
        energy: { title: 'See your energy', text: 'What you draw, feed in and use' },
        done: { title: 'Tell me when the washing is done', text: 'With an Energy Socket' },
      },
    },
    'c-p1': {
      name: 'P1 smart meter',
      line: 'Live power and gas, straight from your own smart meter.',
      short: 'Live power and gas from your own meter',
      missing: 'No P1 cable in your Home box',
      count: { one: '1 meter', other: '{count} meters' },
      gets: {
        live: {
          title: 'Power and gas, live',
          text: 'What you draw and what you feed in, on your Energy page.',
        },
        start: {
          title: 'Use your own power',
          when: 'You feed more than 1 kW into the grid',
          does: 'Boiler on',
        },
        offline: { title: 'Nothing in between', text: 'One cable. No app, no account, no internet.' },
      },
      steps: { plug: 'Plug in the cable', find: 'Find it', name: 'Name it' },
      before: 'Plug a P1 cable with USB into the meter and into your Home box, then look again.',
      know: {
        read: 'Home only reads the meter. Nobody can change anything on it.',
        port: 'The meter usually has one P1 port. If something else uses it, you need a splitter.',
      },
      questions: {
        cable: {
          ask: 'Which cable do I need?',
          answer:
            'A P1 cable with a USB plug for a smart meter. It goes from the meter’s P1 port to your Home box.',
        },
        meters: {
          ask: 'Does it work with my meter?',
          answer:
            'With Dutch and Belgian smart meters that have a P1 port. In Belgium your grid operator may have to open that port first.',
        },
        far: {
          ask: 'My meter is far from Home',
          answer:
            'Then a HomeWizard P1 meter is easier. It plugs into the same port and sends the readings over Wi‑Fi.',
        },
        nothing: {
          ask: 'The cable is in, but nothing shows',
          answer:
            'Push both ends in firmly and look again. In Belgium, check that the port is open. Then try another USB port on the Home box.',
        },
      },
      after: {
        energy: { title: 'See your energy', text: 'What you draw, feed in and use' },
        own: { title: 'Use your own solar power', text: 'Start something when you feed in' },
      },
    },
    'c-solaredge': {
      name: 'SolarEdge inverter',
      line: 'See what your roof, battery and grid are doing right now.',
      short: 'Solar, battery and grid, live',
      missing: 'No SolarEdge inverter on this network',
      count: { one: '1 inverter', other: '{count} inverters' },
      ask: {
        title: 'Is this your SolarEdge inverter?',
        text: 'Something made by SolarEdge is on your network. Switch on Modbus TCP on the inverter, then try this one.',
      },
      gets: {
        live: { title: 'Solar, battery and grid, live', text: 'On your Energy page, next to what you use.' },
        start: {
          title: 'Use your own power first',
          when: 'The inverter gives more than 2 kW',
          does: 'Boiler on',
        },
        limit: {
          title: 'Turn it down when feeding in costs money',
          text: 'Home asks you first, every time.',
        },
      },
      steps: { on: 'Switch it on', check: 'Check the readings', name: 'Name it' },
      before:
        'First switch on Modbus TCP, with the SetApp app or on the inverter’s display. Often only your installer can.',
      where:
        'The inverter’s display or SetApp shows it, with the communication settings. Your router’s list has it too.',
      know: {
        one: 'It talks to one system at a time. If another one reads it now, stop that one first.',
        battery: 'With a battery on the inverter, Home shows what the inverter gives, not the panels alone.',
      },
      questions: {
        modbus: {
          ask: 'What is Modbus TCP?',
          answer:
            'It’s how the inverter shares its numbers with other equipment at home. It’s often off. You switch it on in the SetApp app or on the display.',
        },
        setapp: {
          ask: 'I can’t get into SetApp',
          answer: 'SetApp is for installers. Ask yours to switch on “Modbus TCP”.',
        },
        port: {
          ask: 'Which port and number?',
          answer:
            'Leave them empty. Home tries the usual ones itself. Fill them in only if your installer changed them.',
        },
        limit: {
          ask: 'Why can’t Home set the limit?',
          answer:
            'Your installer has to allow it on the inverter first. Home never changes that setting itself, because it belongs to your grid connection.',
        },
        busy: {
          ask: 'It worked before, and now it doesn’t respond',
          answer:
            'Another system may be reading the inverter. It lets in one at a time. Stop the other one and look again.',
        },
      },
      after: {
        energy: { title: 'See your energy', text: 'Solar, battery and grid together' },
        own: { title: 'Use your own solar power', text: 'Start something when the sun gives enough' },
      },
    },
    'c-victron': {
      name: 'Victron GX',
      line: 'Your battery, solar and grid, live from your Victron system.',
      short: 'Your battery, solar and grid',
      missing: 'No Victron GX on this network',
      count: { one: '1 system', other: '{count} systems' },
      gets: {
        live: { title: 'Battery, solar and grid, live', text: 'On your Energy page, next to what you use.' },
        start: { title: 'Use a full battery', when: 'The battery is above 95 %', does: 'Boiler on' },
        control: {
          title: 'Control when you want it',
          text: 'Home starts by reading. You decide what it may change.',
        },
      },
      steps: { on: 'Switch it on', find: 'Find it', check: 'Check the readings' },
      before:
        'On the GX, switch on the Modbus TCP server. It’s in its settings, under Integrations or Services.',
      where: 'The GX shows it on its screen, with its network settings.',
      know: {
        read: 'Home only reads at first. To let it change something, the owner checks the model and serial number on the Energy page.',
        gx: 'You need a GX device, such as a Cerbo GX. An inverter without one can’t connect.',
      },
      questions: {
        modbus: {
          ask: 'Where do I switch on Modbus TCP?',
          answer:
            'On the GX itself or in its remote console: open the settings and look under Integrations, or under Services in older versions. Switch on the Modbus TCP server.',
        },
        which: {
          ask: 'Which GX devices work?',
          answer: 'A Cerbo GX, Ekrano GX, Venus GX or another device with Venus OS.',
        },
        vrm: {
          ask: 'Will the VRM portal still work?',
          answer: 'Yes. Home reads the GX at home. It doesn’t use the portal.',
        },
        control: {
          ask: 'Why can’t I change anything?',
          answer:
            'Home first wants to be sure it’s your system. The owner checks the model and serial number on the Energy page and chooses what Home may change.',
        },
      },
      after: {
        energy: { title: 'See your energy', text: 'Battery, solar and grid together' },
        control: { title: 'Let Home control it', text: 'Check your model first, on the Energy page' },
        full: { title: 'Use a full battery', text: 'Start something when it’s nearly full' },
      },
    },
    'c-victron-charger': {
      name: 'Car charger',
      line: 'See your car charge, and start, stop or slow it down.',
      short: 'Start, stop and pace charging, Victron',
      missing: 'No Victron charging station on this network',
      count: { one: '1 charger', other: '{count} chargers' },
      gets: {
        live: { title: 'Follow the charging', text: 'How fast it goes, and how much went into the car.' },
        start: {
          title: 'Know when it’s done',
          when: 'The car stops charging',
          does: 'A message on your phone',
        },
        control: {
          title: 'Start, stop and pace it',
          text: 'Home starts by reading. You decide what it may change.',
        },
      },
      steps: { on: 'Switch it on', find: 'Find it', check: 'Check the readings' },
      before: 'Open the charging station’s own web page and switch on Modbus TCP in its settings.',
      where: 'Your router’s list of devices shows it.',
      know: {
        read: 'Home only reads at first. To let it change something, the owner checks the model on the Energy page.',
        which: 'This is for the Victron EV Charging Station. Other makers’ chargers don’t come in here.',
      },
      questions: {
        modbus: {
          ask: 'Where do I switch on Modbus TCP?',
          answer:
            'Type the charger’s address in your browser at home, sign in with its own password and look in the settings for Modbus TCP.',
        },
        gx: {
          ask: 'I also have a Victron GX',
          answer: 'Connect both. The GX shows your battery and grid, and the charger shows the car.',
        },
        manual: {
          ask: 'Why can’t I set the speed?',
          answer:
            'Only in the charger’s manual mode. In its automatic mode it chooses by itself, and Home leaves it alone.',
        },
        control: {
          ask: 'Why can’t I change anything?',
          answer:
            'The owner first checks the model on the Energy page and chooses what Home may change. Stopping is allowed from the start.',
        },
      },
      after: {
        energy: { title: 'See your energy', text: 'With the car next to the rest' },
        done: { title: 'Tell me when the car is done', text: 'A message on your phone' },
        control: { title: 'Let Home control it', text: 'Check your model first, on the Energy page' },
      },
    },
    'c-nibe-s-series': {
      name: 'NIBE S-series',
      line: 'What your heat pump is doing, and more hot water when you need it.',
      short: 'Heat pump: temperatures and hot water',
      missing: 'No NIBE heat pump on this network',
      count: { one: '1 heat pump', other: '{count} heat pumps' },
      ask: {
        title: 'Is this your NIBE heat pump?',
        text: 'Something on your network is called NIBE. Switch on Modbus TCP/IP in the heat pump, then try this one.',
      },
      gets: {
        water: {
          title: 'Hot water when you need it',
          text: 'Ask for more, for three hours. Home asks you first.',
        },
        start: {
          title: 'Know when something’s wrong',
          when: 'The heat pump reports a fault',
          does: 'A message on your phone',
        },
        temps: {
          title: 'Temperatures inside the pump',
          text: 'Outside, room, hot water, and what goes to your heating.',
        },
      },
      steps: { on: 'Switch it on', find: 'Fill in its address', check: 'Compare the readings' },
      before:
        'On the heat pump, open menu 7.5.9 and switch on Modbus TCP/IP. It needs software 2.2.1 or newer.',
      where: 'The heat pump shows it in its network menu. Your router’s list of devices has it too.',
      know: {
        compare: 'The pump can’t say its own name. Home shows its readings, and you compare them.',
        small: 'Home can move the heating curve a little, 3 steps at most, and asks you first.',
      },
      questions: {
        which: {
          ask: 'Which NIBE models work?',
          answer:
            'The S-series, such as S1155, S1255, S320, S735 and SMO S40. For an older F-series, choose “NIBE with MODBUS 40”.',
        },
        menu: {
          ask: 'I don’t see menu 7.5.9',
          answer:
            'It’s in the installer’s menu. If it isn’t there, update the pump’s software or ask your installer.',
        },
        uplink: {
          ask: 'Do I need myUplink?',
          answer: 'No. Home talks to the pump at home. myUplink keeps working beside it.',
        },
        same: {
          ask: 'What do I compare?',
          answer:
            'The outside temperature and the hot water. If those match the pump’s display, it’s the right one.',
        },
        change: {
          ask: 'Can Home upset my heating?',
          answer:
            'It only moves the curve a little and asks you first. It waits half an hour between changes, and it can put back what was there.',
        },
      },
      after: {
        fault: { title: 'Tell me when it reports a fault', text: 'A message on your phone' },
        chart: { title: 'Put it on a dashboard', text: 'Hot water and outside temperature' },
      },
    },
    'c-nibe-modbus-40': {
      name: 'NIBE with MODBUS 40',
      line: 'What your older NIBE is doing, through its MODBUS 40 module.',
      short: 'Older NIBE heat pumps, with a module',
      missing: 'No NIBE module on this network',
      count: { one: '1 heat pump', other: '{count} heat pumps' },
      gets: {
        water: {
          title: 'Hot water when you need it',
          text: 'Ask for more, for three hours. Home asks you first.',
        },
        start: {
          title: 'Know when something’s wrong',
          when: 'The heat pump reports a fault',
          does: 'A message on your phone',
        },
        temps: {
          title: 'Temperatures inside the pump',
          text: 'Outside, room, hot water, and what goes to your heating.',
        },
      },
      steps: { module: 'Check the module', find: 'Fill in its address', check: 'Compare the readings' },
      before:
        'You need NIBE’s MODBUS 40 module in the pump, and a small gateway that puts it on your network as Modbus TCP. An installer connects them.',
      where:
        'Fill in the address of the gateway, not of the pump. The gateway’s own page or your router shows it.',
      know: {
        slow: 'The first readings take about a minute. The module answers one question at a time.',
        compare: 'The pump can’t say its own name. Home shows its readings, and you compare them.',
      },
      questions: {
        which: {
          ask: 'Which NIBE models work?',
          answer:
            'The F-series and modules that take a MODBUS 40, such as F1145, F1245, F1155, F1255, F730, F750 and SMO 40.',
        },
        gateway: {
          ask: 'What kind of gateway?',
          answer:
            'One that turns Modbus RTU into Modbus TCP. Set it to 9600 baud, 8N1. The module has number 1.',
        },
        nibegw: {
          ask: 'I use NibeGW on an Arduino or ESP',
          answer: 'That works in another way, and Home can’t read it yet. You need a real MODBUS 40.',
        },
        silent: {
          ask: 'The gateway answers, but the pump doesn’t',
          answer:
            'Check the cable between module and gateway, the speed of 9600 baud, and that the module is switched on in the pump’s menu.',
        },
        same: {
          ask: 'What do I compare?',
          answer:
            'The outside temperature and the hot water. If those match the pump’s display, it’s the right one.',
        },
      },
      after: {
        fault: { title: 'Tell me when it reports a fault', text: 'A message on your phone' },
        chart: { title: 'Put it on a dashboard', text: 'Hot water and outside temperature' },
      },
    },
    'c-orcon': {
      name: 'Orcon ventilation',
      line: 'Fresh air when you need it, and a sign when the filter is due.',
      short: 'Ventilation, air and filter',
      missing: 'No Orcon gateway on this network',
      count: { one: '1 unit', other: '{count} units' },
      ask: {
        title: 'Is this your Orcon gateway?',
        text: 'Home sees the kind of gateway that Orcon ventilation uses. If yours is paired with the unit, try this one.',
      },
      gets: {
        level: {
          title: 'Set the level',
          text: 'Away, low, medium, high, boost or automatic. Home asks you first.',
        },
        start: {
          title: 'Never forget the filter',
          when: 'The filter needs changing',
          does: 'A message on your phone',
        },
        air: { title: 'The air in your home', text: 'Temperatures in and out, and how humid it is.' },
      },
      steps: { gateway: 'Check the gateway', find: 'Fill in its address', check: 'Check the readings' },
      before:
        'You need the Airios network gateway, BRDG-02EM23, paired with the ventilation unit. Your installer pairs it once.',
      where:
        'Fill in the address of the gateway, not of the ventilation unit. Your router’s list of devices shows it.',
      know: {
        which: 'For Orcon’s heat recovery units, HRC, through that gateway with firmware 53 or newer.',
        off: 'Home never switches the ventilation off.',
      },
      questions: {
        gateway: {
          ask: 'I don’t have that gateway',
          answer:
            'Then Home can’t reach the unit. It has no network connection of its own. Ask your installer for the BRDG-02EM23.',
        },
        inside: {
          ask: 'There’s a Modbus terminal inside the unit',
          answer: 'That one runs its fans. Nothing else may be connected there.',
        },
        number: {
          ask: 'Which device number?',
          answer: 'Leave it empty. Home tries 2 to 8 itself. Your installer chose it when pairing.',
        },
        silent: {
          ask: 'The gateway answers, but the unit doesn’t',
          answer:
            'The pairing may be gone, or the unit is out of reach of the gateway. Your installer can pair it again.',
        },
        remote: {
          ask: 'Will my wall switch still work?',
          answer: 'Yes. Home shows the level the unit really runs at.',
        },
      },
      after: {
        filter: { title: 'Tell me when the filter is due', text: 'A message on your phone' },
        chart: { title: 'Put it on a dashboard', text: 'Level, filter and humidity' },
      },
    },
    'c-menerga': {
      name: 'Menerga',
      line: 'Your air handling unit at a glance, and its faults on your phone.',
      short: 'Air handling and its faults',
      missing: 'No Menerga unit on this network',
      count: { one: '1 unit', other: '{count} units' },
      gets: {
        air: {
          title: 'The air in your home',
          text: 'Room, exhaust and outside temperature, and the humidity.',
        },
        start: {
          title: 'Know when something’s wrong',
          when: 'The unit reports a fault or smoke',
          does: 'A message on your phone',
        },
        filters: {
          title: 'Filters in sight',
          text: 'You see when the supply or exhaust filter needs attention.',
        },
      },
      steps: { on: 'Switch it on', find: 'Fill in its address', check: 'Check the readings' },
      before: 'Modbus TCP has to be on in the unit’s own control. Your installer can do that.',
      where: 'Your installer knows it. The unit’s own control panel shows it with the network settings.',
      know: {
        read: 'Home only reads at first. To let it set the temperature, the owner checks the model on the Energy page.',
        off: 'Home can’t switch the unit on or off.',
      },
      questions: {
        which: {
          ask: 'Which units work?',
          answer:
            'Units with Menerga’s own E-DDC4 control and Modbus TCP. Others may show other readings, or none.',
        },
        installer: {
          ask: 'What do I ask my installer?',
          answer: '“Switch on Modbus TCP on the Menerga, and tell me its network address.”',
        },
        control: {
          ask: 'Why can’t I change the temperature?',
          answer:
            'The owner first checks the model on the Energy page. After that Home can set it between 15 and 26 °C.',
        },
      },
      after: {
        fault: { title: 'Tell me when it reports a fault', text: 'A message on your phone' },
        chart: { title: 'Put it on a dashboard', text: 'Temperatures and filters' },
      },
    },
  },
  {
    'c-homewizard': {
      name: 'HomeWizard',
      line: 'Zie wat je huis nu verbruikt, en schakel je stekkers.',
      short: 'Slimme meter, kWh-meters en stekkers',
      missing: 'Geen HomeWizard op dit netwerk',
      count: { one: '1 apparaat', other: '{count} apparaten' },
      gets: {
        live: { title: 'Stroom en gas, live', text: 'Op je Energiepagina, naast wat je verbruikt.' },
        start: {
          title: 'Weet wanneer het klaar is',
          when: 'De stekker van de wasmachine vraagt geen stroom meer',
          does: 'Een bericht op je telefoon',
        },
        plugs: { title: 'Stekkers die je schakelt', text: 'Vanaf elk scherm, of met een routine.' },
      },
      steps: { on: 'Zet het aan', find: 'Vind het', name: 'Geef een naam' },
      before: 'Zet eerst “Lokale API” aan in de HomeWizard-app, in de instellingen van elk apparaat.',
      where: 'De HomeWizard-app laat het zien in de instellingen van het apparaat.',
      know: {
        which:
          'P1-meters, kWh-meters en Energy Sockets. Andere apparaten van HomeWizard komen nog niet binnen.',
      },
      questions: {
        api: {
          ask: 'Wat is de lokale API?',
          answer:
            'Daarmee kunnen andere dingen in huis de meter rechtstreeks uitlezen, zonder internet. Hij staat uit tot je hem aanzet in de HomeWizard-app, per apparaat.',
        },
        app: {
          ask: 'Werkt mijn HomeWizard-app nog?',
          answer: 'Ja. Home en de app kunnen de apparaten tegelijk gebruiken.',
        },
        many: {
          ask: 'Voeg ik ze een voor een toe?',
          answer: 'Nee. Home laat zien wat het vond, en je kunt ze samen toevoegen.',
        },
        off: {
          ask: 'Er staat dat de lokale API uit is',
          answer: 'Iemand zette hem uit in de HomeWizard-app. Zet hem daar weer aan en kijk nog een keer.',
        },
      },
      after: {
        energy: { title: 'Bekijk je energie', text: 'Wat je afneemt, teruglevert en verbruikt' },
        done: { title: 'Laat weten als de was klaar is', text: 'Met een Energy Socket' },
      },
    },
    'c-p1': {
      name: 'Slimme meter met P1',
      line: 'Stroom en gas live, rechtstreeks uit je eigen slimme meter.',
      short: 'Stroom en gas live uit je eigen meter',
      missing: 'Geen P1-kabel in je Home-box',
      count: { one: '1 meter', other: '{count} meters' },
      gets: {
        live: { title: 'Stroom en gas, live', text: 'Wat je afneemt en teruglevert, op je Energiepagina.' },
        start: {
          title: 'Gebruik je eigen stroom',
          when: 'Je levert meer dan 1 kW terug',
          does: 'Boiler aan',
        },
        offline: { title: 'Niets ertussen', text: 'Eén kabel. Geen app, geen account, geen internet.' },
      },
      steps: { plug: 'Sluit de kabel aan', find: 'Vind hem', name: 'Geef een naam' },
      before: 'Sluit een P1-kabel met USB aan op de meter en op je Home-box, en kijk dan nog een keer.',
      know: {
        read: 'Home leest de meter alleen. Niemand kan er iets op veranderen.',
        port: 'De meter heeft meestal één P1-poort. Gebruikt iets anders die al, dan heb je een splitter nodig.',
      },
      questions: {
        cable: {
          ask: 'Welke kabel heb ik nodig?',
          answer:
            'Een P1-kabel met USB-stekker voor een slimme meter. Hij gaat van de P1-poort van de meter naar je Home-box.',
        },
        meters: {
          ask: 'Werkt het met mijn meter?',
          answer:
            'Met Nederlandse en Belgische slimme meters met een P1-poort. In België moet je netbeheerder die poort soms eerst openzetten.',
        },
        far: {
          ask: 'Mijn meter zit ver van Home',
          answer:
            'Dan is een P1-meter van HomeWizard makkelijker. Die gaat in dezelfde poort en stuurt de metingen via wifi.',
        },
        nothing: {
          ask: 'De kabel zit erin, maar ik zie niets',
          answer:
            'Druk beide kanten goed aan en kijk nog een keer. Controleer in België of de poort openstaat. Probeer daarna een andere USB-poort op de Home-box.',
        },
      },
      after: {
        energy: { title: 'Bekijk je energie', text: 'Wat je afneemt, teruglevert en verbruikt' },
        own: { title: 'Gebruik je eigen zonnestroom', text: 'Start iets als je teruglevert' },
      },
    },
    'c-solaredge': {
      name: 'SolarEdge-omvormer',
      line: 'Zie wat je dak, batterij en het net nu doen.',
      short: 'Zon, batterij en net, live',
      missing: 'Geen SolarEdge-omvormer op dit netwerk',
      count: { one: '1 omvormer', other: '{count} omvormers' },
      ask: {
        title: 'Is dit je SolarEdge-omvormer?',
        text: 'Er zit iets van SolarEdge op je netwerk. Zet Modbus TCP aan op de omvormer en probeer dan deze.',
      },
      gets: {
        live: { title: 'Zon, batterij en net, live', text: 'Op je Energiepagina, naast wat je verbruikt.' },
        start: {
          title: 'Gebruik eerst je eigen stroom',
          when: 'De omvormer geeft meer dan 2 kW',
          does: 'Boiler aan',
        },
        limit: {
          title: 'Zet hem lager als terugleveren geld kost',
          text: 'Home vraagt het je eerst, elke keer.',
        },
      },
      steps: { on: 'Zet het aan', check: 'Controleer de metingen', name: 'Geef een naam' },
      before:
        'Zet eerst Modbus TCP aan, met de app SetApp of op het scherm van de omvormer. Vaak kan alleen je installateur dat.',
      where:
        'Het scherm van de omvormer of SetApp laat het zien, bij de communicatie-instellingen. Het staat ook in de lijst van je router.',
      know: {
        one: 'Hij praat met één systeem tegelijk. Leest een ander systeem hem nu uit, stop dat dan eerst.',
        battery: 'Met een batterij aan de omvormer zie je wat de omvormer geeft, niet de panelen apart.',
      },
      questions: {
        modbus: {
          ask: 'Wat is Modbus TCP?',
          answer:
            'Zo deelt de omvormer zijn cijfers met andere apparatuur in huis. Het staat vaak uit. Je zet het aan in SetApp of op het scherm.',
        },
        setapp: {
          ask: 'Ik kom niet in SetApp',
          answer: 'SetApp is voor installateurs. Vraag die van jou om “Modbus TCP” aan te zetten.',
        },
        port: {
          ask: 'Welke poort en welk nummer?',
          answer:
            'Laat ze leeg. Home probeert zelf de gebruikelijke. Vul ze alleen in als je installateur ze heeft gewijzigd.',
        },
        limit: {
          ask: 'Waarom kan Home de limiet niet instellen?',
          answer:
            'Je installateur moet het eerst toestaan op de omvormer. Home wijzigt die instelling nooit zelf, want hij hoort bij je netaansluiting.',
        },
        busy: {
          ask: 'Het werkte eerst, en nu reageert hij niet',
          answer:
            'Misschien leest een ander systeem de omvormer uit. Hij laat er één tegelijk binnen. Stop het andere en kijk nog een keer.',
        },
      },
      after: {
        energy: { title: 'Bekijk je energie', text: 'Zon, batterij en net bij elkaar' },
        own: { title: 'Gebruik je eigen zonnestroom', text: 'Start iets als de zon genoeg geeft' },
      },
    },
    'c-victron': {
      name: 'Victron GX',
      line: 'Je accu, zon en net, live uit je Victron-systeem.',
      short: 'Je accu, zon en net',
      missing: 'Geen Victron GX op dit netwerk',
      count: { one: '1 systeem', other: '{count} systemen' },
      gets: {
        live: { title: 'Accu, zon en net, live', text: 'Op je Energiepagina, naast wat je verbruikt.' },
        start: { title: 'Gebruik een volle accu', when: 'De accu zit boven 95 %', does: 'Boiler aan' },
        control: {
          title: 'Bediening als jij dat wilt',
          text: 'Home begint met lezen. Jij bepaalt wat het mag veranderen.',
        },
      },
      steps: { on: 'Zet het aan', find: 'Vind hem', check: 'Controleer de metingen' },
      before:
        'Zet op de GX de Modbus TCP-server aan. Die staat in de instellingen, bij Integraties of Diensten.',
      where: 'De GX laat het zien op zijn scherm, bij de netwerkinstellingen.',
      know: {
        read: 'Home leest eerst alleen. Om iets te laten veranderen, controleert de eigenaar het model en serienummer op de Energiepagina.',
        gx: 'Je hebt een GX nodig, zoals een Cerbo GX. Een omvormer zonder GX kan niet verbinden.',
      },
      questions: {
        modbus: {
          ask: 'Waar zet ik Modbus TCP aan?',
          answer:
            'Op de GX zelf of in de externe console: open de instellingen en kijk bij Integraties, of bij Diensten in oudere versies. Zet daar de Modbus TCP-server aan.',
        },
        which: {
          ask: 'Welke GX-apparaten werken?',
          answer: 'Een Cerbo GX, Ekrano GX, Venus GX of een ander apparaat met Venus OS.',
        },
        vrm: {
          ask: 'Werkt het VRM-portaal nog?',
          answer: 'Ja. Home leest de GX thuis uit en gebruikt het portaal niet.',
        },
        control: {
          ask: 'Waarom kan ik niets veranderen?',
          answer:
            'Home wil eerst zeker weten dat het jouw systeem is. De eigenaar controleert het model en serienummer op de Energiepagina en kiest wat Home mag veranderen.',
        },
      },
      after: {
        energy: { title: 'Bekijk je energie', text: 'Accu, zon en net bij elkaar' },
        control: { title: 'Laat Home het bedienen', text: 'Controleer eerst je model, op de Energiepagina' },
        full: { title: 'Gebruik een volle accu', text: 'Start iets als hij bijna vol is' },
      },
    },
    'c-victron-charger': {
      name: 'Autolader',
      line: 'Zie je auto laden, en start, stop of vertraag het.',
      short: 'Laden starten, stoppen en regelen, Victron',
      missing: 'Geen laadstation van Victron op dit netwerk',
      count: { one: '1 lader', other: '{count} laders' },
      gets: {
        live: { title: 'Volg het laden', text: 'Hoe snel het gaat, en hoeveel er in de auto ging.' },
        start: {
          title: 'Weet wanneer het klaar is',
          when: 'De auto stopt met laden',
          does: 'Een bericht op je telefoon',
        },
        control: {
          title: 'Starten, stoppen en regelen',
          text: 'Home begint met lezen. Jij bepaalt wat het mag veranderen.',
        },
      },
      steps: { on: 'Zet het aan', find: 'Vind hem', check: 'Controleer de metingen' },
      before: 'Open de eigen webpagina van het laadstation en zet in de instellingen Modbus TCP aan.',
      where: 'Het staat in de lijst met apparaten van je router.',
      know: {
        read: 'Home leest eerst alleen. Om iets te laten veranderen, controleert de eigenaar het model op de Energiepagina.',
        which:
          'Dit is voor het EV Charging Station van Victron. Laders van andere makers komen hier niet binnen.',
      },
      questions: {
        modbus: {
          ask: 'Waar zet ik Modbus TCP aan?',
          answer:
            'Typ het adres van de lader thuis in je browser, log in met het eigen wachtwoord en zoek in de instellingen naar Modbus TCP.',
        },
        gx: {
          ask: 'Ik heb ook een Victron GX',
          answer: 'Verbind ze allebei. De GX laat je accu en het net zien, de lader laat de auto zien.',
        },
        manual: {
          ask: 'Waarom kan ik de snelheid niet instellen?',
          answer:
            'Dat kan alleen in de handmatige stand van de lader. In de automatische stand kiest hij zelf, en dan blijft Home ervan af.',
        },
        control: {
          ask: 'Waarom kan ik niets veranderen?',
          answer:
            'De eigenaar controleert eerst het model op de Energiepagina en kiest wat Home mag veranderen. Stoppen mag vanaf het begin.',
        },
      },
      after: {
        energy: { title: 'Bekijk je energie', text: 'Met de auto naast de rest' },
        done: { title: 'Laat weten als de auto klaar is', text: 'Een bericht op je telefoon' },
        control: { title: 'Laat Home het bedienen', text: 'Controleer eerst je model, op de Energiepagina' },
      },
    },
    'c-nibe-s-series': {
      name: 'NIBE S-serie',
      line: 'Wat je warmtepomp doet, en meer warm water als je het nodig hebt.',
      short: 'Warmtepomp: temperaturen en warm water',
      missing: 'Geen NIBE-warmtepomp op dit netwerk',
      count: { one: '1 warmtepomp', other: '{count} warmtepompen' },
      ask: {
        title: 'Is dit je NIBE-warmtepomp?',
        text: 'Iets op je netwerk heet NIBE. Zet Modbus TCP/IP aan in de warmtepomp en probeer dan deze.',
      },
      gets: {
        water: {
          title: 'Warm water als je het nodig hebt',
          text: 'Vraag om meer, drie uur lang. Home vraagt het je eerst.',
        },
        start: {
          title: 'Weet wanneer er iets mis is',
          when: 'De warmtepomp meldt een storing',
          does: 'Een bericht op je telefoon',
        },
        temps: {
          title: 'Temperaturen in de pomp',
          text: 'Buiten, kamer, warm water en wat naar je verwarming gaat.',
        },
      },
      steps: { on: 'Zet het aan', find: 'Vul het adres in', check: 'Vergelijk de metingen' },
      before: 'Open op de warmtepomp menu 7.5.9 en zet Modbus TCP/IP aan. Dat kan vanaf software 2.2.1.',
      where:
        'De warmtepomp laat het zien in het netwerkmenu. Het staat ook in de lijst met apparaten van je router.',
      know: {
        compare: 'De pomp kan niet zeggen hoe hij heet. Home laat zijn metingen zien, en jij vergelijkt ze.',
        small: 'Home kan de stooklijn een beetje verschuiven, hooguit 3 stappen, en vraagt het je eerst.',
      },
      questions: {
        which: {
          ask: 'Welke modellen van NIBE werken?',
          answer:
            'De S-serie, zoals S1155, S1255, S320, S735 en SMO S40. Kies voor een oudere F-serie “NIBE met MODBUS 40”.',
        },
        menu: {
          ask: 'Ik zie menu 7.5.9 niet',
          answer:
            'Het zit in het menu voor de installateur. Staat het er niet, werk dan de software van de pomp bij of vraag je installateur.',
        },
        uplink: {
          ask: 'Heb ik myUplink nodig?',
          answer: 'Nee. Home praat thuis met de pomp. myUplink blijft ernaast werken.',
        },
        same: {
          ask: 'Wat vergelijk ik?',
          answer:
            'De buitentemperatuur en het warme water. Kloppen die met het scherm van de pomp, dan is het de goede.',
        },
        change: {
          ask: 'Kan Home mijn verwarming in de war brengen?',
          answer:
            'Het verschuift de stooklijn maar een beetje en vraagt het je eerst. Er zit een half uur tussen twee wijzigingen, en Home kan terugzetten wat er stond.',
        },
      },
      after: {
        fault: { title: 'Laat weten als hij een storing meldt', text: 'Een bericht op je telefoon' },
        chart: { title: 'Zet hem op een dashboard', text: 'Warm water en buitentemperatuur' },
      },
    },
    'c-nibe-modbus-40': {
      name: 'NIBE met MODBUS 40',
      line: 'Wat je oudere NIBE doet, via de MODBUS 40-module.',
      short: 'Oudere NIBE-warmtepompen, met een module',
      missing: 'Geen NIBE-module op dit netwerk',
      count: { one: '1 warmtepomp', other: '{count} warmtepompen' },
      gets: {
        water: {
          title: 'Warm water als je het nodig hebt',
          text: 'Vraag om meer, drie uur lang. Home vraagt het je eerst.',
        },
        start: {
          title: 'Weet wanneer er iets mis is',
          when: 'De warmtepomp meldt een storing',
          does: 'Een bericht op je telefoon',
        },
        temps: {
          title: 'Temperaturen in de pomp',
          text: 'Buiten, kamer, warm water en wat naar je verwarming gaat.',
        },
      },
      steps: { module: 'Controleer de module', find: 'Vul het adres in', check: 'Vergelijk de metingen' },
      before:
        'Je hebt de MODBUS 40-module van NIBE in de pomp nodig, en een klein kastje dat hem als Modbus TCP op je netwerk zet. Een installateur sluit ze aan.',
      where:
        'Vul het adres van het kastje in, niet dat van de pomp. De eigen pagina van het kastje of je router laat het zien.',
      know: {
        slow: 'De eerste metingen duren ongeveer een minuut. De module beantwoordt één vraag tegelijk.',
        compare: 'De pomp kan niet zeggen hoe hij heet. Home laat zijn metingen zien, en jij vergelijkt ze.',
      },
      questions: {
        which: {
          ask: 'Welke modellen van NIBE werken?',
          answer:
            'De F-serie en modules waar een MODBUS 40 in past, zoals F1145, F1245, F1155, F1255, F730, F750 en SMO 40.',
        },
        gateway: {
          ask: 'Wat voor kastje?',
          answer:
            'Een dat Modbus RTU omzet in Modbus TCP. Stel het in op 9600 baud, 8N1. De module heeft nummer 1.',
        },
        nibegw: {
          ask: 'Ik gebruik NibeGW op een Arduino of ESP',
          answer:
            'Dat werkt op een andere manier, en Home kan het nog niet lezen. Je hebt een echte MODBUS 40 nodig.',
        },
        silent: {
          ask: 'Het kastje antwoordt, maar de pomp niet',
          answer:
            'Controleer de kabel tussen module en kastje, de snelheid van 9600 baud, en of de module aanstaat in het menu van de pomp.',
        },
        same: {
          ask: 'Wat vergelijk ik?',
          answer:
            'De buitentemperatuur en het warme water. Kloppen die met het scherm van de pomp, dan is het de goede.',
        },
      },
      after: {
        fault: { title: 'Laat weten als hij een storing meldt', text: 'Een bericht op je telefoon' },
        chart: { title: 'Zet hem op een dashboard', text: 'Warm water en buitentemperatuur' },
      },
    },
    'c-orcon': {
      name: 'Orcon-ventilatie',
      line: 'Frisse lucht als je die nodig hebt, en een seintje als het filter aan de beurt is.',
      short: 'Ventilatie, lucht en filter',
      missing: 'Geen Orcon-kastje op dit netwerk',
      count: { one: '1 unit', other: '{count} units' },
      ask: {
        title: 'Is dit je Orcon-kastje?',
        text: 'Home ziet het soort kastje dat Orcon-ventilatie gebruikt. Is dat van jou gekoppeld aan de unit, probeer dan deze.',
      },
      gets: {
        level: {
          title: 'Kies de stand',
          text: 'Afwezig, laag, midden, hoog, boost of automatisch. Home vraagt het je eerst.',
        },
        start: {
          title: 'Vergeet het filter nooit',
          when: 'Het filter moet worden vervangen',
          does: 'Een bericht op je telefoon',
        },
        air: { title: 'De lucht in je huis', text: 'Temperaturen binnen en buiten, en hoe vochtig het is.' },
      },
      steps: { gateway: 'Controleer het kastje', find: 'Vul het adres in', check: 'Controleer de metingen' },
      before:
        'Je hebt het netwerkkastje van Airios nodig, BRDG-02EM23, gekoppeld aan de ventilatie-unit. Je installateur doet dat één keer.',
      where:
        'Vul het adres van het kastje in, niet dat van de ventilatie-unit. Het staat in de lijst met apparaten van je router.',
      know: {
        which: 'Voor de WTW-units van Orcon, HRC, via dat kastje met firmware 53 of nieuwer.',
        off: 'Home zet de ventilatie nooit uit.',
      },
      questions: {
        gateway: {
          ask: 'Ik heb dat kastje niet',
          answer:
            'Dan kan Home niet bij de unit. Die heeft zelf geen netwerkaansluiting. Vraag je installateur naar de BRDG-02EM23.',
        },
        inside: {
          ask: 'Er zit een Modbus-klem in de unit',
          answer: 'Die stuurt de ventilatoren aan. Daar mag niets anders op.',
        },
        number: {
          ask: 'Welk apparaatnummer?',
          answer:
            'Laat het leeg. Home probeert zelf 2 tot en met 8. Je installateur koos het bij het koppelen.',
        },
        silent: {
          ask: 'Het kastje antwoordt, maar de unit niet',
          answer:
            'Misschien is de koppeling weg, of staat de unit te ver van het kastje. Je installateur kan hem opnieuw koppelen.',
        },
        remote: {
          ask: 'Werkt mijn wandschakelaar nog?',
          answer: 'Ja. Home laat de stand zien waarop de unit echt draait.',
        },
      },
      after: {
        filter: { title: 'Laat weten als het filter aan de beurt is', text: 'Een bericht op je telefoon' },
        chart: { title: 'Zet hem op een dashboard', text: 'Stand, filter en vocht' },
      },
    },
    'c-menerga': {
      name: 'Menerga',
      line: 'Je luchtbehandeling in één oogopslag, en storingen op je telefoon.',
      short: 'Luchtbehandeling en storingen',
      missing: 'Geen Menerga op dit netwerk',
      count: { one: '1 unit', other: '{count} units' },
      gets: {
        air: { title: 'De lucht in je huis', text: 'Kamer-, afvoer- en buitentemperatuur, en het vocht.' },
        start: {
          title: 'Weet wanneer er iets mis is',
          when: 'De unit meldt een storing of rook',
          does: 'Een bericht op je telefoon',
        },
        filters: {
          title: 'Filters in beeld',
          text: 'Je ziet wanneer het toevoer- of afvoerfilter aandacht nodig heeft.',
        },
      },
      steps: { on: 'Zet het aan', find: 'Vul het adres in', check: 'Controleer de metingen' },
      before: 'Modbus TCP moet aanstaan in de eigen regeling van de unit. Je installateur kan dat doen.',
      where:
        'Je installateur weet het. Het bedieningspaneel van de unit laat het zien bij de netwerkinstellingen.',
      know: {
        read: 'Home leest eerst alleen. Om de temperatuur te laten instellen, controleert de eigenaar het model op de Energiepagina.',
        off: 'Home kan de unit niet aan- of uitzetten.',
      },
      questions: {
        which: {
          ask: 'Welke units werken?',
          answer:
            'Units met Menerga’s eigen E-DDC4-regeling en Modbus TCP. Andere laten misschien andere metingen zien, of geen.',
        },
        installer: {
          ask: 'Wat vraag ik mijn installateur?',
          answer: '“Zet Modbus TCP aan op de Menerga, en geef me het netwerkadres.”',
        },
        control: {
          ask: 'Waarom kan ik de temperatuur niet veranderen?',
          answer:
            'De eigenaar controleert eerst het model op de Energiepagina. Daarna kan Home hem instellen tussen 15 en 26 °C.',
        },
      },
      after: {
        fault: { title: 'Laat weten als hij een storing meldt', text: 'Een bericht op je telefoon' },
        chart: { title: 'Zet hem op een dashboard', text: 'Temperaturen en filters' },
      },
    },
  },
);
