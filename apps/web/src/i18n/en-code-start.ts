/**
 * The web app's English words for the Projects place's Start something drawer (Whombat docs/decisions/projects-place.md):
 * the three starts with the assistant, then `/code`'s prompts run on the project. Part of `EN` (`en.ts`);
 * `nl-code-start.ts` has their Dutch.
 */
export const EN_CODE_START = {
  'cps.title': 'Start something',
  'cps.sub': 'in {name} · {assistant} runs it from here',
  'cps.search': 'Find a prompt',

  'cps.with': 'With {assistant}',
  'cps.idea.title': 'Talk through an idea',
  'cps.idea.line': 'Nothing starts until you say go.',
  'cps.job.title': 'Give {assistant} a job',
  'cps.job.lineBeta': '{assistant} plans it and takes it to Beta.',
  'cps.job.line': '{assistant} plans it and sees it through.',
  'cps.big.title': 'Plan something big',
  'cps.big.line': '{assistant} asks a few questions first, then shows the steps.',

  'cps.recent': 'Recent on {name}',
  'cps.none': 'No prompt has those words. Tell {assistant} in your own words instead.',
  'cps.failed': 'Couldn’t read the prompts just now.',

  'cps.back': '‹ All prompts',
  'cps.ranOn': '{ran} on {name}',
  'cps.notRun': 'Not run on {name} yet',
  'cps.answer': 'Your answer',
  'cps.parts': 'Which parts of {name}',
  'cps.whole': 'Whole project',
  'cps.who': 'Who builds it',
  'cps.who.own':
    'Each step goes to the builder for its kind of work, from {name}’s settings (own for {kinds}, the rest from Settings).',
  'cps.who.settings': 'Each step goes to the builder for its kind of work, from Settings.',
  'cps.settings': '{name} settings',
  'cps.nearby': 'Let it improve nearby code',
  'cps.nearbyHint':
    'It fixes what it finds around the task, and now and then changes something nobody asked for.',
  'cps.goOn': 'Go on with its recommendations',
  'cps.goOnHint':
    'When it would stop for your go-ahead or a choice, it takes what it recommends and goes on. You’re told what it chose.',
  'cps.merge': 'Merge into main when it’s done',
  'cps.mergeHint': 'After review and checks it lands. Off: it waits on a branch for you.',
  'cps.mergeHintBeta':
    'After review and checks it lands, and {assistant} takes it to Beta. Off: it waits on a branch for you.',
  'cps.mergeSaved': 'On, as you saved it for this prompt.',
  'cps.branch': 'Stays on a branch',
  'cps.branchHint': 'Big swings never merge by themselves. The work waits on a branch for you.',
  'cps.showWords': 'Show the words',
  'cps.hideWords': 'Hide the words',

  'cps.note': 'It shows up under At work.',
  'cps.cancel': 'Cancel',
  'cps.start': 'Start',
  'cps.starting': 'Starting…',
  'cps.startFailed': 'Couldn’t start it. Try again.',
} as const;
