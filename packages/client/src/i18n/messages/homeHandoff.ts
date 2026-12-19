import { treeCatalogs } from '../tree';

/**
 * What Whombat Home says before it opens the website for something only the person's own Whombat can do (asking
 * private Chat, finding Home Assistant through a Whombat), and what a Whombat says about a suggestion it can't review.
 */
export const HOME_HANDOFF_WORDS = treeCatalogs(
  'homeHandoff',
  {
    open: 'Open the browser',
    cancel: 'Cancel',
    failed: 'Couldn’t open the browser. Try again.',
    back: 'Close the browser to come back. Home reads everything again.',
    private: 'The link only opens this page. Your question, readings and tokens never go in it.',
    ask: {
      title: 'Ask your Whombat in the browser',
      lead: 'Your Whombat answers on {site}. It opens here, on this page of {home}.',
      signIn: 'Sign in there if it asks, then tap {ask}. You see exactly what you share before it goes.',
      review: 'Review a suggestion there within 10 minutes. Nothing changes until you confirm it.',
    },
    move: {
      title: 'Use your Whombat in the browser',
      lead: 'Your Whombat finds Home Assistant on {site}. It opens here, at this move of {home}.',
      signIn:
        'Sign in there if it asks, then pick the Home Assistant your Whombat reaches. Your Whombat makes Home a token of its own.',
    },
    elsewhere:
      'Check where you asked to see if there’s anything to review. Reviews expire after 10 minutes. Nothing changes without your confirmation.',
  },
  {
    open: 'Browser openen',
    cancel: 'Annuleren',
    failed: 'De browser ging niet open. Probeer het opnieuw.',
    back: 'Sluit de browser om terug te gaan. Alles wordt dan opnieuw gelezen.',
    private: 'De link opent alleen deze pagina. Je vraag, waarden en tokens gaan er nooit in mee.',
    ask: {
      title: 'Vraag je Whombat in de browser',
      lead: 'Je Whombat antwoordt op {site}. Die opent hier, op deze pagina van {home}.',
      signIn:
        'Log daar in als dat gevraagd wordt en tik op {ask}. Je ziet precies wat je deelt voordat het gaat.',
      review: 'Bekijk een voorstel daar binnen 10 minuten. Er verandert pas iets als je het bevestigt.',
    },
    move: {
      title: 'Je Whombat gebruiken in de browser',
      lead: 'Je Whombat zoekt Home Assistant op {site}. Die opent hier, bij het overzetten van {home}.',
      signIn:
        'Log daar in als dat gevraagd wordt en kies de Home Assistant die je Whombat bereikt. Je Whombat maakt een eigen token voor Thuis.',
    },
    elsewhere:
      'Kijk waar je de vraag stelde of er iets te beoordelen is. Daar heb je 10 minuten voor. Er verandert niets zonder je bevestiging.',
  },
);
