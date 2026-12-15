/**
 * What Whombat tells the person about a project it runs (docs/decisions/projects.md): a short line in the project's
 * thread when it pauses or stops one, when a step waits for their yes, or with a step's pictures, and the plan card's
 * word for where each step stands. `{title}` is the project's, `{step}` the step's number on its plan.
 */
import { splitPairs } from './pairs';

export const PROJECTS = splitPairs({
  // Settle quiet threads: why a thread the person picked was left open.
  'codeProjects.settle.atWork': [
    'It’s still working in T3 Code. Settle it once it’s done.',
    'Het is nog bezig in T3 Code. Handel het af als het klaar is.',
  ],
  'codeProjects.settle.asks': [
    'It waits for an answer or a permission in T3 Code. Answer it there first.',
    'Het wacht op een antwoord of toestemming in T3 Code. Beantwoord het daar eerst.',
  ],
  'codeProjects.settle.plan': [
    'Its plan waits for your go-ahead. Answer it first.',
    'Het plan wacht op je akkoord. Beantwoord het eerst.',
  ],
  'codeProjects.settle.queued': [
    'A message waits for its next turn. Settle it once that has run.',
    'Er wacht een bericht op de volgende beurt. Handel het af als dat gedaan is.',
  ],
  'codeProjects.settle.helpers': [
    'Its helpers or a command it started are still running. Try again once they’re done.',
    'Zijn helpers of een opdracht die het startte zijn nog bezig. Probeer het opnieuw als ze klaar zijn.',
  ],
  'codeProjects.settle.pullRequest': [
    'T3 Code still watches a pull request for it. Settle it once that is merged or closed.',
    'T3 Code houdt er nog een pull request voor in de gaten. Handel het af als die is samengevoegd of gesloten.',
  ],
  'codeProjects.settle.unreachable': [
    'T3 Code couldn’t be reached just now. Try again later.',
    'T3 Code was nu niet bereikbaar. Probeer het later opnieuw.',
  ],
  'codeProjects.settle.declined': [
    'T3 Code didn’t settle it. Try again later.',
    'T3 Code heeft het niet afgehandeld. Probeer het later opnieuw.',
  ],
  'codeProjects.settle.unknown': ['Whombat doesn’t know that thread.', 'Whombat kent dat gesprek niet.'],
  'project.checks.billing': [
    'GitHub stopped the checks for step {step} of “{title}” because of billing. Please check the account’s spending limit or payment method and rerun the checks. I’ll continue when they pass.',
    'GitHub heeft de controles voor stap {step} van “{title}” gestopt vanwege de facturering. Controleer de bestedingslimiet of betaalmethode en start de controles opnieuw. Ik ga verder zodra ze slagen.',
  ],
  'project.phase.billing': ['Waiting for GitHub billing', 'Wacht op de facturering van GitHub'],
  'project.phase.billingHelp': [
    'Check billing in GitHub and rerun the checks. I’ll pick up the result automatically.',
    'Controleer de facturering in GitHub en start de controles opnieuw. Ik pak de uitkomst vanzelf op.',
  ],
  'project.phase.rechecking': ['Reviewing the fixes', 'Verbeteringen worden beoordeeld'],
  'project.phase.fixReview': [
    'The builder is addressing review comments. Another review follows automatically.',
    'De bouwer verwerkt de opmerkingen. Daarna volgt vanzelf een nieuwe beoordeling.',
  ],
  'project.phase.fixCheck': [
    'The builder is fixing a failed check. The checks will run again automatically.',
    'De bouwer lost een mislukte controle op. De controles starten vanzelf opnieuw.',
  ],
  'project.phase.fixOther': [
    'The builder is working on a fix. I’ll check it again automatically.',
    'De bouwer werkt aan een oplossing. Ik controleer die vanzelf opnieuw.',
  ],
  'project.paused.signin': [
    'I paused “{title}”: my sign-in to T3 Code ran out. Sign in to T3 Code again under Connections, then tell me to carry on.',
    'Ik heb “{title}” gepauzeerd: mijn aanmelding bij T3 Code is verlopen. Meld je opnieuw aan bij T3 Code onder Koppelingen en zeg dan dat ik verder kan.',
  ],
  'project.paused.launchLost': [
    'I paused “{title}”: T3 Code was signed in again while I started its work, so I can’t tell whether it began. Have a look in T3 Code, then tell me to carry on.',
    'Ik heb “{title}” gepauzeerd: T3 Code werd opnieuw aangemeld terwijl ik het werk startte, dus ik weet niet of het begonnen is. Kijk even in T3 Code en zeg dan dat ik verder kan.',
  ],
  'project.paused.tries': [
    'I stopped “{title}” at step {step}: it failed three times. Tell me how you want to go on.',
    'Ik ben met “{title}” gestopt bij stap {step}: het is drie keer misgegaan. Zeg maar hoe je verder wilt.',
  ],
  'project.paused.refused': [
    'I stopped “{title}” at step {step}: T3 Code wouldn’t start its builder, twice for the same reason. Tell me how you want to go on.',
    'Ik ben met “{title}” gestopt bij stap {step}: T3 Code wilde de bouwer twee keer om dezelfde reden niet starten. Zeg maar hoe je verder wilt.',
  ],
  'project.paused.stageTries': [
    'I stopped “{title}” at step {step}: it didn’t pass review and checks after multiple tries and a fresh builder. Tell me how you want to go on.',
    'Ik ben met “{title}” gestopt bij stap {step}: het kwam na meerdere pogingen en een nieuwe bouwer nog niet door de controle. Zeg maar hoe je verder wilt.',
  ],
  'project.paused.landedDiffers': [
    'I paused “{title}”: what landed for step {step} isn’t what I checked. Have a look before I go on.',
    'Ik heb “{title}” gepauzeerd: wat er voor stap {step} is binnengekomen, is niet wat ik heb gecontroleerd. Kijk even voordat ik verder ga.',
  ],
  'project.paused.landedEarly': [
    'I paused “{title}”: work for step {step} reached the main branch before I checked it. Have a look, then tell me to go on.',
    'Ik heb “{title}” gepauzeerd: werk voor stap {step} stond al op de hoofdbranch voordat ik het had gecontroleerd. Kijk even en zeg dan dat ik verder kan.',
  ],
  'project.paused.stalled': [
    'I stopped “{title}” at step {step}: it stopped making progress twice. Tell me how you want to go on.',
    'Ik ben met “{title}” gestopt bij stap {step}: het werk liep twee keer vast. Zeg maar hoe je verder wilt.',
  ],
  // Only a project paused on a check that never reported, from before such a check stopped holding a step, says this.
  'project.resumed.missingCheck': [
    'I’m carrying on with “{title}” at step {step}. I no longer wait for that check: the landing checks it.',
    'Ik ga verder met “{title}” bij stap {step}. Ik wacht niet meer op die controle: bij het binnenhalen wordt die gecontroleerd.',
  ],
  'project.paused.model': [
    'I paused “{title}” at step {step}: the AI set to build it can’t run in T3 Code now and has no fallback. Tell me to wait, or pick another in Settings → Software development, then tell me to carry on.',
    'Ik heb “{title}” gepauzeerd bij stap {step}: de AI die het moet bouwen kan nu niet draaien in T3 Code en er is geen vervanger. Zeg dat ik moet wachten, of kies een andere bij Instellingen → Softwareontwikkeling en zeg dan dat ik verder kan.',
  ],
  'project.capped.launches': [
    'Step {step} of “{title}” reached today’s launch limit and will carry on automatically tomorrow.',
    'Stap {step} van “{title}” heeft de startlimiet voor vandaag bereikt en gaat morgen vanzelf verder.',
  ],
  'project.model.fellBack': [
    'Step {step} of “{title}”: {builder} can’t run in T3 Code now, so {fallback} builds it instead.',
    'Stap {step} van “{title}”: {builder} kan nu niet draaien in T3 Code, dus {fallback} bouwt het.',
  ],
  'project.model.gone': [
    'Step {step} of “{title}”: {builder} isn’t in T3 Code any more, so T3 Code picks who builds it.',
    'Stap {step} van “{title}”: {builder} zit niet meer in T3 Code, dus T3 Code kiest wie het bouwt.',
  ],
  'project.bundle.intro': [
    'A few choices for “{title}”. I’ll go with my suggestion unless you say otherwise:',
    'Een paar keuzes voor “{title}”. Ik ga voor mijn voorstel, tenzij je iets anders zegt:',
  ],
  'project.bundle.item': [
    '{n}. {question} I suggest: {recommendation}',
    '{n}. {question} Mijn voorstel: {recommendation}',
  ],
  'project.pictures': [
    'How step {step} of “{title}” looks now.',
    'Zo ziet stap {step} van “{title}” er nu uit.',
  ],
  'project.finished': [
    '“{title}” is finished: every step landed, and what changes Whombat itself is on Beta. Production stays yours to choose.',
    '“{title}” is klaar: elke stap is binnen, en wat Whombat zelf verandert staat op Beta. Productie blijft jouw keuze.',
  ],
  'project.milestone.started': [
    'Started step {step} of “{title}”: {stepTitle} ({stage}). I’ll post updates here as it moves along.',
    'Gestart met stap {step} van “{title}”: {stepTitle} ({stage}). Ik houd je hier op de hoogte terwijl het loopt.',
  ],
  'project.milestone.startedOne': [
    'Started “{title}”. I’ll tell you here when there’s news.',
    'Gestart met “{title}”. Ik laat het je hier weten als er nieuws is.',
  ],
  'project.milestone.startedOneWith': [
    'Started “{title}”: {builder} is building it. I’ll tell you here when there’s news.',
    'Gestart met “{title}”: {builder} bouwt het. Ik laat het je hier weten als er nieuws is.',
  ],
  'project.milestone.startedWith': [
    'Started step {step} of “{title}”: {stepTitle} ({stage}, with {builder}). I’ll post updates here as it moves along.',
    'Gestart met stap {step} van “{title}”: {stepTitle} ({stage}, met {builder}). Ik houd je hier op de hoogte terwijl het loopt.',
  ],
  'project.step.queued': ['Queued', 'In de wachtrij'],
  'project.step.waitingRepo': ['Waiting for repo', 'Wacht op repository'],
  'project.step.waitingRepoNote': [
    'Waiting for “{project}” to finish its step in this repository.',
    'Wacht tot “{project}” zijn stap in deze repository heeft afgerond.',
  ],
  'project.step.waitingRepoPausedNote': [
    'Waiting for “{project}”, which is paused, to finish its step in this repository.',
    'Wacht tot “{project}”, dat nu gepauzeerd is, zijn stap in deze repository heeft afgerond.',
  ],
  'project.step.running': ['In progress', 'Bezig'],
  'project.phase.councilTomorrow': [
    'The council will check this step tomorrow. You don’t need to do anything.',
    'De raad controleert deze stap morgen. Je hoeft niets te doen.',
  ],
  'project.phase.fixCouncil': ['Fixing review findings', 'Opmerkingen verwerken'],
  'project.phase.verifyCouncil': ['Checking review findings', 'Opmerkingen controleren'],
  'project.phase.fixCouncilNote': [
    'The builder is fixing “{condition}”. You don’t need to do anything.',
    'De bouwer werkt aan “{condition}”. Je hoeft niets te doen.',
  ],
  'project.phase.verifyCouncilNote': [
    'The reviewers are checking “{condition}”. You don’t need to do anything.',
    'De beoordelaars controleren “{condition}”. Je hoeft niets te doen.',
  ],
  'project.step.gate': ['Checking', 'Wordt gecontroleerd'],
  'project.step.landing': ['Landing', 'Wordt binnengehaald'],
  'project.step.inBeta': ['In Beta', 'In Beta'],
  'project.step.done': ['Done', 'Klaar'],
  'project.step.paused': ['Paused', 'Gepauzeerd'],
  'project.step.stopped': ['Stopped', 'Gestopt'],
  'project.step.cancelled': ['Cancelled', 'Geannuleerd'],
  'project.phase.building': ['Building', 'Wordt gebouwd'],
  'project.phase.fixing': ['Fix round {round}', 'Verbeterronde {round}'],
  'project.phase.reviewStart': ['Starting the review', 'Beoordeling start'],
  'project.phase.review': ['Being reviewed', 'Wordt beoordeeld'],
  'project.phase.checks': ['Checks running', 'Controles lopen'],
  'project.phase.capped': ['Carries on tomorrow', 'Gaat morgen verder'],
  'project.phase.beta': ['Landed · waiting for Beta', 'Binnen · wacht op Beta'],
  'project.stage.design': ['Design', 'Ontwerp'],
  'project.stage.contract': ['Contract', 'Contract'],
  'project.stage.bugfix': ['Bug fix', 'Fout oplossen'],
  'project.stage.backend': ['Backend', 'Backend'],
  'project.stage.frontend': ['Frontend', 'Frontend'],
  'project.stage.optimisation': ['Optimisation', 'Optimalisatie'],
  'project.ask.roadmap.label': ['Needs your go-ahead', 'Wacht op jouw akkoord'],
  'project.ask.roadmap.note': [
    'Go ahead approves the whole roadmap.',
    'Ga je gang keurt het hele stappenplan goed.',
  ],
  // Only a project waiting from before designs and contracts went on by themselves shows these.
  'project.ask.design.label': ['Approve the design', 'Keur het ontwerp goed'],
  'project.ask.design.note': [
    'Go ahead approves the design as committed.',
    'Ga je gang keurt het ontwerp goed zoals het is vastgelegd.',
  ],
  'project.ask.contract.label': ['Approve the contract', 'Keur het contract goed'],
  'project.ask.contract.note': [
    'Go ahead approves the contract as committed.',
    'Ga je gang keurt het contract goed zoals het is vastgelegd.',
  ],
  'project.ask.sensitive.label': ['Needs your yes', 'Wacht op jouw ja'],
  'project.ask.sensitive.note': [
    'It changes sensitive files. Go ahead lets it land.',
    'Het verandert gevoelige bestanden. Ga je gang laat het binnenkomen.',
  ],
  // The live card at the end of a project's thread: why it is paused, in a few words.
  'project.card.waiting.person': [
    'You paused it. Tell me when to carry on.',
    'Je hebt het gepauzeerd. Zeg maar wanneer ik verder kan.',
  ],
  'project.card.waiting.signin': [
    'My sign-in to T3 Code ran out. Sign in again under Connections.',
    'Mijn aanmelding bij T3 Code is verlopen. Meld je opnieuw aan onder Koppelingen.',
  ],
  'project.card.waiting.launchLost': [
    'T3 Code was signed in again while work started. Have a look there.',
    'T3 Code werd opnieuw aangemeld terwijl het werk startte. Kijk daar even.',
  ],
  'project.card.waiting.tries': ['This step failed three times.', 'Deze stap is drie keer misgegaan.'],
  'project.card.waiting.refused': [
    'T3 Code wouldn’t start the builder, twice for the same reason.',
    'T3 Code wilde de bouwer twee keer om dezelfde reden niet starten.',
  ],
  'project.card.waiting.stageTries': [
    'This step didn’t pass review and checks after several tries.',
    'Deze stap kwam na meerdere pogingen niet door de controle.',
  ],
  'project.card.waiting.landedDiffers': [
    'What landed isn’t what I checked.',
    'Wat er binnenkwam is niet wat ik heb gecontroleerd.',
  ],
  'project.card.waiting.landedEarly': [
    'Work reached the main branch before I checked it.',
    'Werk stond al op de hoofdbranch voordat ik het had gecontroleerd.',
  ],
  'project.card.waiting.model': [
    'The AI set to build it can’t run in T3 Code now.',
    'De AI die het moet bouwen kan nu niet draaien in T3 Code.',
  ],
  'project.card.waiting.stalled': ['The work stalled twice.', 'Het werk liep twee keer vast.'],
  // Whombat's own note of the checks a step waits for, on a card in another language than English; `{names}` are the
  // checks' own names.
  'project.card.checks.running': [
    'Waiting for checks still running: {names}',
    'Wacht op controles die nog lopen: {names}',
  ],
  'project.card.checks.again': [
    'Waiting for the checks GitHub stopped to run again: {names}',
    'Wacht tot GitHub de gestopte controles opnieuw draait: {names}',
  ],
  'project.card.checks.other': [
    'Waiting for the repository’s checks',
    'Wacht op de controles van de repository',
  ],
  // The answer to a press on a project's card that the project moved past meanwhile: nothing happened.
  'project.control.gone': ['That project isn’t here any more.', 'Dat project is er niet meer.'],
  'project.control.notYours': [
    'Only the person this project is for can pause it or let it go on.',
    'Alleen degene voor wie dit project is, kan het pauzeren of laten doorgaan.',
  ],
  'project.control.off': [
    'Software development is switched off, so projects don’t run now.',
    'Softwareontwikkeling staat uit, dus projecten lopen nu niet.',
  ],
  'project.control.notRunning': [
    'It wasn’t running any more, so nothing changed.',
    'Het liep al niet meer, dus er is niets veranderd.',
  ],
  'project.control.notPaused': [
    'It already goes on, so nothing changed.',
    'Het gaat al verder, dus er is niets veranderd.',
  ],
  'project.control.pausedAgain': [
    'It paused again in the meantime. Have a look at the card first.',
    'Het is intussen opnieuw gepauzeerd. Kijk eerst even naar de kaart.',
  ],
  // Only a project paused on a check that never reported, from before such a check stopped holding a step, shows this:
  // the next project pass sets it going again.
  'project.card.waiting.missingCheck': [
    'It waited for a check that never reported. I’ll carry on by myself in a moment.',
    'Het wachtte op een controle die niets meldde. Ik ga zo vanzelf verder.',
  ],

  // A prompt sent from a project's chat in the Projects place (docs/decisions/projects-place.md).
  'codeProjects.chat.otherProject': [
    'This chat is about {project}: run the prompt on {project}, or start it from that project’s page.',
    'Deze chat gaat over {project}: start de prompt op {project}, of vanaf de pagina van dat project.',
  ],
  'codeProjects.chat.otherConnection': [
    '{project} belongs to an earlier T3 Code connection. Open it again in Projects.',
    '{project} hoort bij een eerdere verbinding met T3 Code. Open het opnieuw vanuit Projecten.',
  ],

  // Handing one of the person's own threads to Dusty, and their answers to a handed one (projects-place.md).
  'codeProjects.hand.onlyYou': [
    'Only you hand your threads to {assistant} or take them back.',
    'Alleen jij geeft je gesprekken aan {assistant} of neemt ze terug.',
  ],
  'codeProjects.hand.whombats': [
    '{assistant} already looks after this thread.',
    '{assistant} zorgt al voor dit gesprek.',
  ],
  'codeProjects.hand.noChat': [
    'The project’s chat with {assistant} couldn’t be made. Try again in a moment.',
    'De chat met {assistant} voor dit project kon niet worden gemaakt. Probeer het zo opnieuw.',
  ],
  'codeProjects.answer.notHanded': [
    'Hand this thread to {assistant} first, or answer it in T3 Code.',
    'Geef dit gesprek eerst aan {assistant}, of antwoord in T3 Code.',
  ],
  'codeProjects.answer.answered': ['That question was answered already.', 'Die vraag is al beantwoord.'],
  'codeProjects.answer.changed': [
    'That question changed in T3 Code. Look again.',
    'Die vraag is veranderd in T3 Code. Kijk nog eens.',
  ],
  'codeProjects.answer.pick': [
    'Pick one of its choices, or answer it in T3 Code.',
    'Kies een van de opties, of antwoord in T3 Code.',
  ],
  'codeProjects.answer.permission': [
    'It waits for your permission. Give it in T3 Code.',
    'Het wacht op je toestemming. Geef die in T3 Code.',
  ],
  'codeProjects.t3.signIn': ['T3 Code needs signing in again first.', 'Log eerst opnieuw in bij T3 Code.'],
  'codeProjects.t3.unreachable': [
    'T3 Code can’t be reached right now. Try again in a moment.',
    'T3 Code is nu niet bereikbaar. Probeer het zo opnieuw.',
  ],
  'codeProjects.t3.refused': [
    'T3 Code didn’t take it. Look at the thread in T3 Code.',
    'T3 Code nam het niet aan. Kijk naar het gesprek in T3 Code.',
  ],
});
