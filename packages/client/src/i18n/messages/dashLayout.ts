import { clientTree, treeCatalogs } from '../tree';

export const DASH_LAYOUT_WORDS = treeCatalogs(
  'dashLayout',
  {
    create: 'Create from widget layout',
    name: 'My home',
    changeAudience:
      'Calendar events, lists and timers start empty when you change who sees a dashboard. Adding new entries replaces the old ones. Everyone who can see the dashboard can use these widgets.',
    everydayCreate: 'Create everyday dashboard',
    everyday: 'Everyday',
    household: 'Household',
    controls: 'Quick controls',
    around: 'Around the house',
    planner: 'Family planner',
    progress: 'In progress',
    glance: 'At a glance',
    today: 'Today',
    customise: 'Customise',
    clock: 'Switch between 12 and 24 hours',
    phone: 'Show phone layout',
    desktop: 'Show desktop layout',

    overview: 'Overview',
    living: 'Living room',
    outside: 'Outside',
    insights: 'Insights',
  },
  {
    create: 'Maak met widgetindeling',
    name: 'Mijn huis',
    changeAudience:
      'De agenda, lijsten en timers beginnen leeg als je wijzigt wie dit dashboard ziet. Nieuwe gegevens vervangen de oude. Iedereen die dit dashboard ziet, kan deze widgets gebruiken.',
    everydayCreate: 'Maak dagelijks dashboard',
    everyday: 'Dagelijks',
    household: 'Huishouden',
    controls: 'Snelle bediening',
    around: 'In en om het huis',
    planner: 'Gezinsplanner',
    progress: 'Bezig',
    glance: 'In één oogopslag',
    today: 'Vandaag',
    customise: 'Aanpassen',
    clock: 'Wissel tussen 12 en 24 uur',
    phone: 'Toon telefoonindeling',
    desktop: 'Toon desktopindeling',

    overview: 'Overzicht',
    living: 'Woonkamer',
    outside: 'Buiten',
    insights: 'Inzichten',
  },
);

export function dashLayoutWords(locale?: string | null) {
  return clientTree(locale, DASH_LAYOUT_WORDS);
}
