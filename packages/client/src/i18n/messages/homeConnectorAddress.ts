import { treeCatalogs } from '../tree';

/** Adding a device of a ready-made connector by its address, and moving one to a new address. */
export const HOME_CONNECTOR_ADDRESS_WORDS = treeCatalogs(
  'homeConnectorAddress',
  {
    add: 'Add by address',
    change: 'Change address',
    or: 'or',
    note: {
      link: 'Home downloads this connector through Whombat Link. Turn on Link for this Home box first.',
      askOwner: 'Ask the owner.',
      notYet: 'This connector isn’t available for your Home box yet.',
    },
    before: {
      title: 'Before you start',
      next: 'Next',
      byFamily: {
        'c-nibe-s-series':
          'On the heat pump, open menu 7.5.9 and turn on Modbus TCP/IP. Its address is in the network menu, or in your router.',
        'c-nibe-modbus-40':
          'You need NIBE’s MODBUS 40 and a gateway from Modbus RTU to your network. Fill in the gateway’s address. The first readings take about a minute.',
        'c-solaredge':
          'Your installer, or you in SetApp, turns on Modbus TCP on the inverter. It talks to one system at a time, so disconnect any other.',
        'c-orcon':
          'You need the Airios gateway (BRDG-02EM23), paired with the ventilation unit by your installer. Fill in the gateway’s address.',
        'c-motion-blinds':
          'Have the key from the Motion app ready: open About and tap the page five times quickly. Fill in the address of the Motion gateway.',
        other:
          'Look up the device’s address on your home network, for example in your router. A fixed address is best.',
      },
    },
    where: {
      address: 'Address on your home network',
      port: 'Port',
      unit: 'Device number',
      tries: 'Leave empty and Home tries {values}.',
      more: 'More options',
      look: 'Look',
      badAddress: 'Fill in an address on your home network, such as 192.168.1.20.',
      badPort: 'Fill in a port from 1 to 65535, not 53.',
      badUnit: 'Fill in a number from 0 to 247.',
    },
    busy: {
      look: 'Home is looking at {address}…',
      patience: 'This can take up to a minute and a half. Nothing is saved yet.',
      add: 'Home is adding it…',
      move: 'Home is changing the address…',
    },
    found: {
      named: 'Home found this',
      fits: 'Is this your {family}?',
      fitsHint: 'It can’t say its own name. Compare the readings with what the device shows.',
      noReadings: 'Home can’t read anything from it yet.',
      readings: 'Readings',
      model: 'Model',
      serial: 'Serial number',
      same: 'Is this the same device?',
      stays: 'Its name, room, history and automations stay.',
      yesAdd: 'Yes, add it',
      yesMove: 'Yes, use this address',
      no: 'No, change the address',
    },
    done: {
      asks: 'Home asks you first before it changes anything.',
      moved: 'Home now reads {name} at its new address.',
    },
    problem: {
      no_answer:
        'Nothing answers at this address. Check that the device is on, and look up its address in your router.',
      port_closed:
        'There is a device at this address, but it doesn’t let Home in. Turn on Modbus TCP there. Is another app or system connected to it? Close that first.',
      unit_silent:
        'The gateway answers, but no device behind it with this number. Check the number and the cable or pairing.',
      wrong_device: 'Something answers here, but it isn’t a {family}.',
      other_device: 'This is another {family} than {name}. Add it as a new device instead.',
      address_used: '{used} already uses this address.',
      already_added:
        'This is {used}, which Home knows at another address. Did its address change? Change it there.',
      somethingElse: 'Something else',
      download_failed: 'Home couldn’t fetch the connector. Try again in a moment.',
      busy: 'Home is still looking at another address. Try again in a moment.',
      expired: 'This took too long. Look again.',
      no_room: 'Home can’t add more devices of this kind.',
      failed: 'Home couldn’t look at this address now. Nothing was saved. Try again.',
      notSaved: 'Home couldn’t save this. Nothing was changed. Try again.',
    },
    lookAgain: 'Look again',
  },
  {
    add: 'Toevoegen met adres',
    change: 'Adres wijzigen',
    or: 'of',
    note: {
      link: 'Home haalt deze connector op via Whombat Link. Zet Link eerst aan voor deze Home-box.',
      askOwner: 'Vraag het de eigenaar.',
      notYet: 'Deze connector is er nog niet voor je Home-box.',
    },
    before: {
      title: 'Voor je begint',
      next: 'Volgende',
      byFamily: {
        'c-nibe-s-series':
          'Open op de warmtepomp menu 7.5.9 en zet Modbus TCP/IP aan. Het adres staat in het netwerkmenu, of in je router.',
        'c-nibe-modbus-40':
          'Je hebt de MODBUS 40 van NIBE nodig, en een kastje van Modbus RTU naar je netwerk. Vul het adres van dat kastje in. De eerste metingen duren ongeveer een minuut.',
        'c-solaredge':
          'Je installateur, of jij in SetApp, zet Modbus TCP aan op de omvormer. Hij praat met één systeem tegelijk, dus koppel een ander systeem los.',
        'c-orcon':
          'Je hebt het Airios-kastje (BRDG-02EM23) nodig, door je installateur gekoppeld aan de ventilatie-unit. Vul het adres van het kastje in.',
        'c-motion-blinds':
          'Houd de sleutel uit de Motion-app bij de hand: open Over en tik vijf keer snel op die pagina. Vul het adres van de Motion-gateway in.',
        other:
          'Zoek het adres van het apparaat op je thuisnetwerk op, bijvoorbeeld in je router. Een vast adres werkt het best.',
      },
    },
    where: {
      address: 'Adres op je thuisnetwerk',
      port: 'Poort',
      unit: 'Apparaatnummer',
      tries: 'Laat leeg, dan probeert Home {values}.',
      more: 'Meer opties',
      look: 'Kijk',
      badAddress: 'Vul een adres op je thuisnetwerk in, zoals 192.168.1.20.',
      badPort: 'Vul een poort van 1 tot en met 65535 in, niet 53.',
      badUnit: 'Vul een getal van 0 tot en met 247 in.',
    },
    busy: {
      look: 'Home kijkt op {address}…',
      patience: 'Dit kan anderhalve minuut duren. Er is nog niets opgeslagen.',
      add: 'Home voegt het toe…',
      move: 'Home wijzigt het adres…',
    },
    found: {
      named: 'Dit vond Home',
      fits: 'Is dit je {family}?',
      fitsHint: 'Het apparaat kan niet zeggen wat het is. Vergelijk de metingen met wat het zelf laat zien.',
      noReadings: 'Home kan er nog niets van aflezen.',
      readings: 'Metingen',
      model: 'Model',
      serial: 'Serienummer',
      same: 'Is dit hetzelfde apparaat?',
      stays: 'De naam, kamer, geschiedenis en automatiseringen blijven.',
      yesAdd: 'Ja, voeg toe',
      yesMove: 'Ja, gebruik dit adres',
      no: 'Nee, pas het adres aan',
    },
    done: {
      asks: 'Home vraagt het je eerst, voordat het iets verandert.',
      moved: 'Home leest {name} nu op het nieuwe adres.',
    },
    problem: {
      no_answer:
        'Op dit adres antwoordt niets. Kijk of het apparaat aanstaat en zoek het adres op in je router.',
      port_closed:
        'Op dit adres zit een apparaat, maar het laat Home niet toe. Zet daar Modbus TCP aan. Is er een andere app of een ander systeem mee verbonden? Sluit die eerst.',
      unit_silent:
        'Het kastje antwoordt, maar er zit geen apparaat met dit nummer achter. Kijk naar het nummer en naar de kabel of koppeling.',
      wrong_device: 'Hier antwoordt iets, maar het is geen {family}.',
      other_device: 'Dit is een andere {family} dan {name}. Voeg hem toe als nieuw apparaat.',
      address_used: '{used} gebruikt dit adres al.',
      already_added:
        'Dit is {used}, die Home op een ander adres kent. Is het adres veranderd? Pas het daar aan.',
      somethingElse: 'Iets anders',
      download_failed: 'Home kon de connector niet ophalen. Probeer het zo nog eens.',
      busy: 'Home kijkt nog op een ander adres. Probeer het zo nog eens.',
      expired: 'Dit duurde te lang. Kijk nog een keer.',
      no_room: 'Home kan niet meer van deze apparaten toevoegen.',
      failed: 'Home kon nu niet op dit adres kijken. Er is niets opgeslagen. Probeer het nog eens.',
      notSaved: 'Home kon dit niet opslaan. Er is niets veranderd. Probeer het nog eens.',
    },
    lookAgain: 'Kijk nog een keer',
  },
);
