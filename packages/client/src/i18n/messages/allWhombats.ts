import { treeCatalogs } from '../tree';

/**
 * All Whombats' own words (docs/decisions/multi-box.md): a home's rows in its Inbox, and Search across the person's
 * Whombats on the phone (its answer card and its rows), shared by the web and the phone.
 */
export const ALL_WHOMBATS_WORDS = treeCatalogs(
  'allWhombats',
  {
    homes: {
      joinNamed: '{name} is waiting to join',
      joinSomeone: 'Someone is waiting to join',
      joinsMany: { one: '{count} person is waiting to join', other: '{count} people are waiting to join' },
      joinsLine: 'Say yes or no in People.',
      pausedSince: 'Control is paused since {since}',
      paused: 'Control is paused',
      pausedBy: '{who} paused it. Nothing is sent to your devices.',
      pausedLine: 'Nothing is sent to your devices.',
      backupLate: 'The nightly backup is late',
      backupLateSince: 'The last one is from {since}.',
      opensRooms: 'Opens Rooms on {home}',
      opensPeople: 'Opens People on {home}',
      opensSettings: 'Opens Settings on {home}',
      rowOn: '{label}, on {home}',
    },
    search: {
      thinking: 'Thinking…',
      noAnswer: 'Couldn’t find an answer',
      receipt: 'Receipt {n}',
      chatOn: '{text}, on {whombat}',
      answerOn: '{agent} on {whombat}',
      pick: 'Choose who answers',
    },
  },
  {
    homes: {
      joinNamed: '{name} wil meedoen',
      joinSomeone: 'Iemand wil meedoen',
      joinsMany: { one: '{count} persoon wil meedoen', other: '{count} mensen willen meedoen' },
      joinsLine: 'Zeg ja of nee in Mensen.',
      pausedSince: 'Bediening is gepauzeerd sinds {since}',
      paused: 'Bediening is gepauzeerd',
      pausedBy: '{who} heeft het gepauzeerd. Er gaat niets naar je apparaten.',
      pausedLine: 'Er gaat niets naar je apparaten.',
      backupLate: 'De nachtelijke back-up is laat',
      backupLateSince: 'De laatste is van {since}.',
      opensRooms: 'Opent Ruimtes op {home}',
      opensPeople: 'Opent Mensen op {home}',
      opensSettings: 'Opent Instellingen op {home}',
      rowOn: '{label}, op {home}',
    },
    search: {
      thinking: 'Even denken…',
      noAnswer: 'Geen antwoord gevonden',
      receipt: 'Bron {n}',
      chatOn: '{text}, op {whombat}',
      answerOn: '{agent} op {whombat}',
      pick: 'Kies wie antwoordt',
    },
  },
);
