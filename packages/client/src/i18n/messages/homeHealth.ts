import { treeCatalogs } from '../tree';

/**
 * Whombat Home's device health (Home API 2.8; docs/decisions/home.md): the small mark on a device's row, the line on
 * its page, the Needs a look card on Rooms and the mark on a room's card.
 */
export const HOME_HEALTH_WORDS = treeCatalogs(
  'homeHealth',
  {
    mark: {
      notResponding: 'Not responding',
      battery: 'Battery {percent}',
      batteryLow: 'Battery low',
    },
    page: {
      notResponding: 'Not responding since {since}.',
      notRespondingSeen: 'Not responding since {since}, last seen {seen}.',
      battery: 'Battery low: {percent}.',
      batteryLow: 'Battery low.',
    },
    card: {
      title: 'Needs a look',
      notResponding: { one: '1 not responding', other: '{count} not responding' },
      batteryLow: { one: '1 with a low battery', other: '{count} with a low battery' },
      since: 'since {since}',
      noRoom: 'Not in a room',
      more: 'Show more',
      loadError: 'Couldn’t read which devices need a look.',
      retry: 'Try again',
    },
    room: {
      look: { one: '1 device needs a look', other: '{count} devices need a look' },
    },
  },
  {
    mark: {
      notResponding: 'Reageert niet',
      battery: 'Batterij {percent}',
      batteryLow: 'Batterij bijna leeg',
    },
    page: {
      notResponding: 'Reageert niet sinds {since}.',
      notRespondingSeen: 'Reageert niet sinds {since}, laatst gezien {seen}.',
      battery: 'Batterij bijna leeg: {percent}.',
      batteryLow: 'Batterij bijna leeg.',
    },
    card: {
      title: 'Aandacht nodig',
      notResponding: { one: '1 reageert niet', other: '{count} reageren niet' },
      batteryLow: { one: '1 met een bijna lege batterij', other: '{count} met een bijna lege batterij' },
      since: 'sinds {since}',
      noRoom: 'Niet in een ruimte',
      more: 'Meer tonen',
      loadError: 'Kon niet lezen welke apparaten aandacht nodig hebben.',
      retry: 'Opnieuw proberen',
    },
    room: {
      look: { one: '1 apparaat heeft aandacht nodig', other: '{count} apparaten hebben aandacht nodig' },
    },
  },
);
