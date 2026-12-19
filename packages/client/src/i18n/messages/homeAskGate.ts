import { treeCatalogs } from '../tree';

/**
 * What Ask from Home says about the person's assistant choice for the home (`homeQuestionReact.ts`): where a question
 * goes when they chose one, what it may not help with, why nothing was shared or changed, and how a routine's review is
 * laid out. `{assistant}` is the assistant's name, `{name}` its Whombat's. The states of the choice itself
 * (off, checking, can't be reached, changed) are the assistant page's words (`homeAgentLink`).
 */
export const HOME_ASK_GATE_WORDS = treeCatalogs(
  'homeAskGate',
  {
    pinned: 'Goes to {assistant} on {name}, your assistant for this home.',
    notAllowed: '{assistant} may not help with this here. Change what it may do on the Assistant page.',
    refused: {
      off: 'The assistant is now off for this home. Nothing was shared.',
      other: 'Your assistant for this home changed. Nothing was shared.',
      right: 'Your assistant may no longer help with this here. Nothing was shared.',
      stale: 'Your assistant settings changed. Check what you’ll share, then ask again.',
      offline: 'Couldn’t check your assistant settings with Home. Nothing was shared.',
      unknown: 'Couldn’t check your assistant settings with Home. Nothing was shared.',
    },
    review: {
      refused: 'Your assistant settings for this home changed, so Home changed nothing. Ask again from Home.',
      steps: 'What it does',
      warnings: 'Before you save',
    },
  },
  {
    pinned: 'Gaat naar {assistant} op {name}, je assistent voor dit huis.',
    notAllowed: '{assistant} mag hier niet mee helpen. Pas op de pagina Assistent aan wat je assistent mag.',
    refused: {
      off: 'De assistent staat nu uit voor dit huis. Er is niets gedeeld.',
      other: 'Je assistent voor dit huis is veranderd. Er is niets gedeeld.',
      right: 'Je assistent mag hier niet meer mee helpen. Er is niets gedeeld.',
      stale: 'Je assistentinstellingen zijn veranderd. Kijk wat je deelt en vraag het opnieuw.',
      offline: 'Je assistentinstellingen konden niet bij Home worden gecontroleerd. Er is niets gedeeld.',
      unknown: 'Je assistentinstellingen konden niet bij Home worden gecontroleerd. Er is niets gedeeld.',
    },
    review: {
      refused:
        'Je assistentinstellingen voor dit huis zijn veranderd, dus Home heeft niets veranderd. Vraag het opnieuw vanuit Home.',
      steps: 'Wat het doet',
      warnings: 'Voor je bewaart',
    },
  },
);
