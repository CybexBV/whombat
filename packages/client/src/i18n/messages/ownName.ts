import { treeCatalogs } from '../tree';

/**
 * The box's page at the address it had before an earlier rename, while that address still works
 * (`managed/own-name.ts`).
 */
export const OWN_NAME_WORDS = treeCatalogs(
  'ownName',
  {
    moved: 'Your Whombat moved to {host}. This address stops working on {date}.',
    go: 'Go to the new address',
    going: 'Opening…',
  },
  {
    moved: 'Je Whombat is verhuisd naar {host}. Dit adres werkt niet meer vanaf {date}.',
    go: 'Naar het nieuwe adres',
    going: 'Openen…',
  },
);
