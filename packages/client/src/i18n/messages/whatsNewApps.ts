import { treeCatalogs } from '../tree';

/**
 * What’s new for each app (`managed/whatsNewApps.ts`): the row that opens Whombat Home's own What’s new, and what a
 * screen reader hears on each app's Read button. The row's name and Read are What’s new's own words (`whatsNew.*`).
 */
export const WHATS_NEW_APPS_WORDS = treeCatalogs(
  'whatsNewApps',
  {
    whombat: {
      readLabel: 'Read what’s new in Whombat',
    },
    home: {
      linkMeta: 'What changed in Whombat Home lately, in plain words.',
      readLabel: 'Read what’s new in Whombat Home',
    },
  },
  {
    whombat: {
      readLabel: 'Lees wat er nieuw is in Whombat',
    },
    home: {
      linkMeta: 'Wat er onlangs in Whombat Home is veranderd, in gewone taal.',
      readLabel: 'Lees wat er nieuw is in Whombat Home',
    },
  },
);
