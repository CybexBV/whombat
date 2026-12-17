import { clientTree, treeCatalogs } from '../tree';

export const DASH_LAYOUT_WORDS = treeCatalogs(
  'dashLayout',
  {
    create: 'Create from widget layout',
    name: 'My home',
    overview: 'Overview',
    living: 'Living room',
    outside: 'Outside',
    insights: 'Insights',
  },
  {
    create: 'Maak met widgetindeling',
    name: 'Mijn huis',
    overview: 'Overzicht',
    living: 'Woonkamer',
    outside: 'Buiten',
    insights: 'Inzichten',
  },
);

export function dashLayoutWords(locale?: string | null) {
  return clientTree(locale, DASH_LAYOUT_WORDS);
}
