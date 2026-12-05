/**
 * What Whombat tells the person about a project it runs (docs/decisions/projects.md): a short line in the project's
 * thread when it pauses or stops one, or when a step waits for their yes. `{title}` is the project's, `{step}` the
 * step's number on its plan.
 */
import { splitPairs } from './pairs';

export const PROJECTS = splitPairs({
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
  'project.paused.landedDiffers': [
    'I paused “{title}”: what landed for step {step} isn’t what I checked. Have a look before I go on.',
    'Ik heb “{title}” gepauzeerd: wat er voor stap {step} is binnengekomen, is niet wat ik heb gecontroleerd. Kijk even voordat ik verder ga.',
  ],
  'project.bundle.intro': [
    'A few choices for “{title}”. I’ll go with my suggestion unless you say otherwise:',
    'Een paar keuzes voor “{title}”. Ik ga voor mijn voorstel, tenzij je iets anders zegt:',
  ],
  'project.bundle.item': [
    '{n}. {question} I suggest: {recommendation}',
    '{n}. {question} Mijn voorstel: {recommendation}',
  ],
  'project.ask.sensitive': [
    'Step {step} of “{title}” changes sensitive files. It lands only after your Go ahead on the plan.',
    'Stap {step} van “{title}” verandert gevoelige bestanden. Het komt pas binnen na jouw Ga je gang op het plan.',
  ],
  'project.ask.design': [
    'The design for step {step} of “{title}” is ready: {link}. Go ahead on the plan approves it as it is; the frontend is built against it.',
    'Het ontwerp voor stap {step} van “{title}” is klaar: {link}. Ga je gang op het plan keurt het goed zoals het is; de frontend wordt erop gebouwd.',
  ],
  'project.ask.contract': [
    'The contract for step {step} of “{title}” is ready: {link}. Go ahead on the plan approves it as it is; the backend is built against it.',
    'Het contract voor stap {step} van “{title}” is klaar: {link}. Ga je gang op het plan keurt het goed zoals het is; de backend wordt erop gebouwd.',
  ],
});
