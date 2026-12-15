/**
 * The web app's English words for a project's own settings in the Projects place (Whombat
 * docs/decisions/projects-place.md): the assistant and the person's own threads, models per kind of work, the council
 * and the usual finish line, over Settings → Software development. Part of `EN` (`en.ts`); `nl-code-settings.ts` has
 * their Dutch. Words that read the same as on Settings → Software development are its own (`sw.*`).
 */
export const EN_CODE_SETTINGS = {
  'cpset.title': '{name} settings',
  'cpset.sub': 'Your threads, who builds, who checks and the council, for {name} only',
  'cpset.owned': 'Own for {name}: {list}. Everything else follows Settings.',
  'cpset.ownedNone': 'Everything follows Settings → Software development.',
  'cpset.owned.council': 'the council',
  'cpset.owned.finishLine': 'the finish line',
  'cpset.loadFailed': 'These settings couldn’t load. Try again.',
  'cpset.saveFailed': 'That change didn’t save. Try again.',
  'cpset.saved': 'Saved as you go. {assistant} can change these too, after your yes.',
  'cpset.threads.title': 'Your own threads',
  'cpset.threads.switch': '{assistant} looks after my own threads on this Whombat',
  'cpset.threads.off':
    'Off: {assistant} shows your T3 Code threads and their questions, and acts on one only after you hand it over.',
  'cpset.threads.on':
    '{assistant} takes each thread you start in T3 Code once you haven’t written in it for two hours. Take one back on its card.',
  'cpset.threads.never':
    '{assistant} never stops your thread, changes its model, or approves a plan or a permission for you. It only sends set messages (go on, fix the failing checks, finish what you asked, is anything not pushed?), picks one of the thread’s own options, or passes on your words.',
  'cpset.source.own': 'Own',
  'cpset.source.settings': 'Settings',
  'cpset.source.label': 'Where it comes from',
  'cpset.same': 'Same as Settings',
  'cpset.own': 'Own for {name}',
  'cpset.follows': 'Follows Settings → Software development, also when you change it there.',
  'cpset.reviewersHint': 'Only read the work.',
  'cpset.fallbackHint':
    'Builds when the builder can’t run. If neither can, the work pauses and {assistant} asks you.',
  'cpset.council.hint': 'Sits when you or {assistant} ask for a council on {name}.',
  'cpset.council.follows': 'Follows Settings → Software development.',
  'cpset.council.t3': 'T3 Code’s own council',
  'cpset.council.t3Sits': 'T3 Code’s own council: {who}',
  'cpset.council.pick': 'Pick the members',
  'cpset.council.size': 'Two to four.',
  'cpset.council.roundsHint': 'Then it stops.',
  'cpset.council.targetHint': 'Stops once the work scores this.',
  'cpset.council.itsOwn': 'The council’s own',
  'cpset.council.rounds': { one: 'at most {n} round', other: 'at most {n} rounds' },
  'cpset.council.stopsAt': 'stops at {score}',
  'cpset.finish.hint':
    'How far a job in {name} goes, unless you say otherwise. The same list as in Settings → Software development. Beta only for Whombat itself.',
} as const;
