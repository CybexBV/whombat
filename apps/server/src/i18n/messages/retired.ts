/**
 * What older apps and old work hear about the parts Whombat no longer has: Projects, Software development, Whombat's
 * own council and checklists (`routes/retired.ts`, `runtime/failure.ts`, `commands/approvals.ts`).
 */
import { splitPairs } from './pairs';

export const RETIRED = splitPairs({
  'retired.projects': [
    'Projects are gone from Whombat. Ask in Chat, or use /code for a saved prompt.',
    'Projecten zitten niet meer in Whombat. Vraag het in Chat, of gebruik /code voor een opgeslagen prompt.',
  ],
  'retired.software': [
    'Software development is gone from Whombat: T3 Code picks the AI, or your prompt names one.',
    'Softwareontwikkeling zit niet meer in Whombat: T3 Code kiest de AI, of je prompt noemt er een.',
  ],
  'retired.council': [
    'Whombat’s council is gone: ask T3 Code to review when you hand over a job.',
    'De raad van Whombat is er niet meer: vraag T3 Code om een review als je een taak overdraagt.',
  ],
  'retired.checklist': [
    'Checklists are gone: ask in Chat, and the assistant hands the work to T3 Code.',
    'Checklists zijn er niet meer: vraag het in Chat, dan geeft de assistent het werk aan T3 Code.',
  ],
  // The name an older app shows for a project it asks about by its id.
  'retired.projectName': ['Project', 'Project'],
  // Try again on a turn of that work, or on a `/code` prompt the release before sent as a project.
  'retired.retry': [
    'This old job came from a part of Whombat that’s gone, so it can’t run again. Ask again if you still need it.',
    'Deze oude taak kwam uit een deel van Whombat dat er niet meer is, dus hij kan niet opnieuw. Vraag het opnieuw als je het nog nodig hebt.',
  ],
  // A yes to something asked in an old project chat.
  'retired.approve': [
    'This was asked in an old project, and projects are gone, so it can’t run any more. Answer No to clear it.',
    'Dit werd gevraagd in een oud project, en projecten zijn er niet meer, dus het kan niet meer. Kies Nee om het weg te halen.',
  ],
});
