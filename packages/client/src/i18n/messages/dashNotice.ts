import { clientTree, treeCatalogs } from '../tree';

/**
 * The quiet rows at the top of a Home dashboard that say what needs someone. The title of a paused home is the pause
 * card's own (`homeBox.ts`), and why the home can't be reached is said in the connection's own words (`homeBoxApp.ts`).
 */
export const DASH_NOTICE_WORDS = treeCatalogs(
  'dashNotice',
  {
    label: 'What needs a look',
    paused: {
      you: 'You paused it at {time}.',
      other: '{name} paused it at {time}.',
      owner: 'An owner paused it at {time}.',
    },
    joins: { one: 'Someone is waiting to join', other: '{count} people are waiting to join' },
    devices: { one: '1 device doesn’t respond', other: '{count} devices don’t respond' },
    batteries: { one: '1 battery is low', other: '{count} batteries are low' },
    asOf: 'As of {when}',
    older: 'What you see here is older',
    hide: 'Hide “{what}” until there are more',
  },
  {
    label: 'Wat aandacht nodig heeft',
    paused: {
      you: 'Je hebt dit om {time} gepauzeerd.',
      other: '{name} heeft dit om {time} gepauzeerd.',
      owner: 'Een eigenaar heeft dit om {time} gepauzeerd.',
    },
    joins: { one: 'Iemand wil meedoen', other: '{count} mensen willen meedoen' },
    devices: { one: '1 apparaat reageert niet', other: '{count} apparaten reageren niet' },
    batteries: { one: '1 batterij is bijna leeg', other: '{count} batterijen zijn bijna leeg' },
    asOf: 'Stand van {when}',
    older: 'Wat je hier ziet is van eerder',
    hide: 'Verberg “{what}” tot het er meer zijn',
  },
);

export function dashNoticeWords(locale?: string | null) {
  return clientTree(locale, DASH_NOTICE_WORDS);
}
