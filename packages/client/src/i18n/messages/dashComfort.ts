import { clientTree, treeCatalogs } from '../tree';

/**
 * The comfort widgets of a Home dashboard (Home API 2.38), on the web and the phone: Air and ventilation (temperature
 * and humidity gauges, the fan's speed) and a colour light (brightness, warmth and colours). Plain English and
 * informal-“je” Dutch.
 */
export const DASH_COMFORT_WORDS = treeCatalogs(
  'dashComfort',
  {
    air: {
      title: 'Air and ventilation',
      temperature: 'Temperature',
      humidity: 'Humidity',
      fan: 'Fan speed',
      fanOff: 'Off',
      fanOn: 'On',
      speeds: {
        auto: 'Auto',
        off: 'Off',
        low: 'Low',
        medium: 'Medium',
        high: 'High',
        max: 'Max',
        boost: 'Boost',
      },
      speedsLong: {
        auto: 'Automatic',
        off: 'Off',
        low: 'Low',
        medium: 'Medium',
        high: 'High',
        max: 'Max',
        boost: 'Boost',
      },
      fanReadOnly: 'Only read here',
      fanMissing: 'The fan isn’t on this Home any more.',
      noFan: 'No fan chosen',
    },
    light: {
      brightness: 'Brightness',
      warmth: 'Warmth',
      colours: 'Colours',
      swatches: {
        amber: 'Amber',
        warm: 'Warm',
        ivory: 'Ivory',
        cool: 'Cool',
        blue: 'Blue',
        lilac: 'Lilac',
        rose: 'Rose',
      },
      switch: '{name} on or off',
      loading: 'Reading the light…',
      unreadable: 'Couldn’t read this light’s colours. Only switching works here.',
      onlySwitch: 'This light only switches on and off.',
      readOnly: 'You can only see this light here.',
    },
    state: {
      missing: 'Not on this Home any more',
      unknown: 'No reading yet',
      unsupported: 'Not a reading this can show',
      stale: 'Last reading {when}',
    },
    sending: 'Sending…',
  },
  {
    air: {
      title: 'Lucht en ventilatie',
      temperature: 'Temperatuur',
      humidity: 'Luchtvochtigheid',
      fan: 'Ventilatorstand',
      fanOff: 'Uit',
      fanOn: 'Aan',
      speeds: {
        auto: 'Auto',
        off: 'Uit',
        low: 'Laag',
        medium: 'Midden',
        high: 'Hoog',
        max: 'Max',
        boost: 'Boost',
      },
      speedsLong: {
        auto: 'Automatisch',
        off: 'Uit',
        low: 'Laag',
        medium: 'Midden',
        high: 'Hoog',
        max: 'Max',
        boost: 'Boost',
      },
      fanReadOnly: 'Hier alleen te zien',
      fanMissing: 'De ventilator staat niet meer in deze Home.',
      noFan: 'Geen ventilator gekozen',
    },
    light: {
      brightness: 'Helderheid',
      warmth: 'Warmte',
      colours: 'Kleuren',
      swatches: {
        amber: 'Amber',
        warm: 'Warm',
        ivory: 'Ivoor',
        cool: 'Koel',
        blue: 'Blauw',
        lilac: 'Lila',
        rose: 'Roze',
      },
      switch: '{name} aan of uit',
      loading: 'De lamp wordt gelezen…',
      unreadable: 'De kleuren van deze lamp konden niet worden gelezen. Hier werkt alleen aan en uit.',
      onlySwitch: 'Deze lamp kan alleen aan en uit.',
      readOnly: 'Je kunt deze lamp hier alleen zien.',
    },
    state: {
      missing: 'Staat niet meer in deze Home',
      unknown: 'Nog geen meting',
      unsupported: 'Geen meting die dit kan tonen',
      stale: 'Laatste meting {when}',
    },
    sending: 'Bezig met versturen…',
  },
);

export function dashComfortWords(locale?: string | null) {
  return clientTree(locale, DASH_COMFORT_WORDS);
}
export type DashComfortWords = ReturnType<typeof dashComfortWords>;
