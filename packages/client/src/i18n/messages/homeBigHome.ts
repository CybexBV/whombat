import { treeCatalogs } from '../tree';

/**
 * What keeps Home's long pages short in a home with many rooms and devices: floors that fold, rooms without devices,
 * thermostats that don't say what they're set to, a late answer in Activity and a wall screen with many lights. The
 * same words on the web and the phone.
 */
export const HOME_BIG_HOME_WORDS = treeCatalogs(
  'homeBigHome',
  {
    floors: {
      lightsOn: { one: '1 light on', other: '{count} lights on' },
      emptyRooms: { one: '1 room without devices', other: '{count} rooms without devices' },
    },
    comfort: {
      setTo: '{room} · set to {value}',
      goalUnsaid: 'Goal {band} · set temperature unknown',
      unsaid: {
        one: '1 thermostat hasn’t said what it’s set to.',
        other: '{count} thermostats haven’t said what they’re set to.',
      },
      unsaidLately: {
        one: '1 thermostat hasn’t said lately what it’s set to.',
        other: '{count} thermostats haven’t said lately what they’re set to.',
      },
    },
    late: {
      since: 'No answer at first. Read as {value} since {when}.',
      at: 'No answer at first. Read as {value} on {when}.',
    },
    wall: {
      lightsOff: { one: '1 light off', other: '{count} lights off' },
      blindsOpen: { one: '1 blind open', other: '{count} blinds open' },
      unknown: { one: '1 without a recent reading', other: '{count} without a recent reading' },
    },
  },
  {
    floors: {
      lightsOn: { one: '1 lamp aan', other: '{count} lampen aan' },
      emptyRooms: { one: '1 ruimte zonder apparaten', other: '{count} ruimtes zonder apparaten' },
    },
    comfort: {
      setTo: '{room} · ingesteld op {value}',
      goalUnsaid: 'Doel {band} · ingestelde temperatuur onbekend',
      unsaid: {
        one: '1 thermostaat heeft niet laten weten waarop hij staat.',
        other: '{count} thermostaten hebben niet laten weten waarop ze staan.',
      },
      unsaidLately: {
        one: '1 thermostaat heeft al een tijd niet laten weten waarop hij staat.',
        other: '{count} thermostaten hebben al een tijd niet laten weten waarop ze staan.',
      },
    },
    late: {
      since: 'Eerst kwam er geen antwoord. Sinds {when} gemeten als {value}.',
      at: 'Eerst kwam er geen antwoord. Op {when} gemeten als {value}.',
    },
    wall: {
      lightsOff: { one: '1 lamp uit', other: '{count} lampen uit' },
      blindsOpen: { one: '1 rolgordijn open', other: '{count} rolgordijnen open' },
      unknown: { one: '1 zonder recente meting', other: '{count} zonder recente meting' },
    },
  },
);
