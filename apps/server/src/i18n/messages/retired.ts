/**
 * What older apps and old work hear about the parts Whombat no longer has: Projects, Software development, Whombat's
 * own council and checklists (`routes/retired.ts`, `runtime/failure.ts`).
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
  // An older app's “Show exactly” in Find My: a picture of the Mac's screen.
  'retired.findMyPicture': [
    '“Show exactly” is gone. Update your app, then tap someone to see them on the map.',
    '“Precies tonen” is er niet meer. Werk je app bij en tik op iemand om diegene op de kaart te zien.',
  ],
  // The name an older app shows for a project it asks about by its id.
  'retired.projectName': ['Project', 'Project'],
  // Try again on a turn of that work, or on a `/code` prompt the release before sent as a project.
  'retired.retry': [
    'This old job came from a part of Whombat that’s gone, so it can’t run again. Ask again if you still need it.',
    'Deze oude taak kwam uit een deel van Whombat dat er niet meer is, dus hij kan niet opnieuw. Vraag het opnieuw als je het nog nodig hebt.',
  ],
});
