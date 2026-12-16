import { splitPairs } from './pairs';

/** The Projects place's own words: its lines, what a thread does now, what a thread or a job waits on (`code-projects/`). */
export const CODE_PROJECTS = splitPairs({
  'codeProjects.queue.off': [
    'Stop starting queued work in {name}.',
    'Start geen werk meer uit de wachtrij van {name}.',
  ],
  'codeProjects.queue.on': [
    'Start only plans you queued in {name}.',
    'Start alleen plannen die je in de wachtrij van {name} hebt gezet.',
  ],
  'codeProjects.queue.allDay': ['All day', 'De hele dag'],
  'codeProjects.queue.limit': ['At most {n} at a time.', 'Maximaal {n} tegelijk.'],
  'codeProjects.queue.wait': ['Wait if a decision needs you.', 'Wacht als je iets moet beslissen.'],
  'codeProjects.queue.continue': [
    'Other approved work can start while a decision waits.',
    'Ander goedgekeurd werk mag beginnen terwijl een beslissing wacht.',
  ],
  'codeProjects.queue.until': ['Stop starting work on {when}.', 'Start geen werk meer vanaf {when}.'],
  'codeProjects.queue.repeat': ['Repeat every day.', 'Elke dag herhalen.'],
  'codeProjects.dependencies.blocked': [
    'Finish the tasks this one needs before starting it.',
    'Rond eerst de taken af die hiervoor nodig zijn.',
  ],
  'codeProjects.dependencies.duplicate': ['Choose each task only once.', 'Kies elke taak maar één keer.'],
  'codeProjects.dependencies.self': [
    'A task can’t wait for itself.',
    'Een taak kan niet op zichzelf wachten.',
  ],
  'codeProjects.dependencies.cycle': [
    'These tasks would wait for each other. Choose a different order.',
    'Deze taken zouden op elkaar wachten. Kies een andere volgorde.',
  ],
  'codeProjects.boardChanged': [
    'This project changed. Check the latest version and try again.',
    'Dit project is gewijzigd. Bekijk de nieuwste versie en probeer het opnieuw.',
  ],
  'codeProjects.line.atWork': [
    { one: '{count} at work', other: '{count} at work' },
    { one: '{count} bezig', other: '{count} bezig' },
  ],
  'codeProjects.line.across': [
    { one: 'in {count} project', other: 'across {count} projects' },
    { one: 'in {count} project', other: 'in {count} projecten' },
  ],
  'codeProjects.line.needsYou': [
    { one: '{count} needs you', other: '{count} need you' },
    { one: '{count} wacht op jou', other: '{count} wachten op jou' },
  ],
  'codeProjects.line.landed': [
    { one: '{count} change landed today', other: '{count} changes landed today' },
    { one: 'vandaag {count} wijziging geland', other: 'vandaag {count} wijzigingen geland' },
  ],
  'codeProjects.line.settled': [
    { one: '{count} thread settled today', other: '{count} threads settled today' },
    { one: 'vandaag {count} gesprek afgehandeld', other: 'vandaag {count} gesprekken afgehandeld' },
  ],
  'codeProjects.line.quiet': ['All quiet right now.', 'Alles is nu rustig.'],
  'codeProjects.line.nothingAtWork': ['Nothing at work right now.', 'Er loopt nu niets.'],
  'codeProjects.line.notConnected': [
    'Connect T3 Code to see your projects here.',
    'Koppel T3 Code om je projecten hier te zien.',
  ],
  'codeProjects.line.unreachable': [
    'T3 Code can’t be reached right now, so this may be out of date.',
    'T3 Code is nu niet bereikbaar, dus dit kan verouderd zijn.',
  ],

  'codeProjects.card.working': ['Working on “{title}”.', 'Bezig met “{title}”.'],
  'codeProjects.card.workingMore': [
    { one: 'Working on “{title}” and one more.', other: 'Working on “{title}” and {count} more.' },
    { one: 'Bezig met “{title}” en nog één.', other: 'Bezig met “{title}” en nog {count}.' },
  ],
  'codeProjects.card.needsYou': [
    { one: 'Something waits for you.', other: '{count} things wait for you.' },
    { one: 'Er wacht iets op je.', other: 'Er wachten {count} dingen op je.' },
  ],
  'codeProjects.card.landed': [
    { one: '{count} change landed today.', other: '{count} changes landed today.' },
    { one: 'Vandaag {count} wijziging geland.', other: 'Vandaag {count} wijzigingen geland.' },
  ],
  'codeProjects.card.since': ['Nothing since {when}.', 'Niets sinds {when}.'],

  'codeProjects.doing.reading': ['Reading', 'Leest'],
  'codeProjects.doing.thinking': ['Thinking', 'Denkt na'],
  'codeProjects.doing.editing': ['Editing', 'Bewerkt'],
  'codeProjects.doing.testing': ['Testing', 'Test'],
  'codeProjects.doing.fixing': ['Fixing', 'Herstelt'],
  'codeProjects.doing.building': ['Building', 'Bouwt'],
  'codeProjects.doing.shipping': ['Shipping', 'Levert op'],
  'codeProjects.doing.helpers': ['With helpers', 'Met helpers'],
  'codeProjects.doing.command': ['Running a command', 'Voert een opdracht uit'],

  'codeProjects.ask.question': ['It asks you something.', 'Het vraagt je iets.'],
  'codeProjects.ask.plan': [
    'Its plan waits for your OK. Open it in T3 Code to approve it.',
    'Het plan wacht op je akkoord. Open het in T3 Code om het goed te keuren.',
  ],
  'codeProjects.ask.permission': ['It waits for your OK: {about}', 'Het wacht op je akkoord: {about}'],
  'codeProjects.ask.permissionPlain': [
    'It waits for your OK to go on.',
    'Het wacht op je akkoord om verder te gaan.',
  ],

  // Several threads settled today, as one row of Done today (its time says “settled”).
  'codeProjects.done.settled': [
    { one: '{count} thread', other: '{count} threads' },
    { one: '{count} gesprek', other: '{count} gesprekken' },
  ],

  'codeProjects.job.working': ['At work', 'Bezig'],
  'codeProjects.job.finishing': ['Finishing', 'Rondt af'],
  'codeProjects.job.asked': ['Asks something', 'Vraagt iets'],
  'codeProjects.job.needsOk': ['Waits for your OK', 'Wacht op je akkoord'],
  'codeProjects.job.checks': ['Waiting for its checks', 'Wacht op de controles'],
  'codeProjects.job.done': ['Done', 'Klaar'],
  'codeProjects.job.failed': ['Failed', 'Mislukt'],
  'codeProjects.job.stopped': ['Stopped', 'Gestopt'],
});
