import { splitPairs } from './pairs';

/** Extra facts shown only to the owner on a pending maintenance request. */
export const IMPACT = splitPairs({
  'impact.mayInterrupt': ['This could interrupt {names}.', 'Dit kan {names} onderbreken.'],
  'impact.checked': ['Active on {date} at {time} · {uses}.', 'Actief op {date} om {time} · {uses}.'],
  'impact.use': ['{name} ({counts})', '{name} ({counts})'],
  'impact.streaming': [
    { one: '{n} stream', other: '{n} streams' },
    { one: '{n} stream', other: '{n} streams' },
  ],
  'impact.recording': [
    { one: '{n} camera recording', other: '{n} cameras recording' },
    { one: '{n} camera neemt op', other: '{n} camera’s nemen op' },
  ],
  'impact.backup': [
    { one: '{n} backup', other: '{n} backups' },
    { one: '{n} back-up', other: '{n} back-ups' },
  ],
  'impact.transfer': [
    { one: '{n} transfer', other: '{n} transfers' },
    { one: '{n} overdracht', other: '{n} overdrachten' },
  ],
  'impact.task': [
    { one: '{n} task', other: '{n} tasks' },
    { one: '{n} taak', other: '{n} taken' },
  ],
  'impact.more': ['{shown} and {n} more', '{shown} en nog {n}'],
  'impact.open': [
    'Open the approval to see what this could interrupt.',
    'Open de aanvraag om te zien wat dit kan onderbreken.',
  ],
  'impact.partial': [
    'I couldn’t check everything that might be using it.',
    'Ik kon niet alles nagaan wat hier gebruik van maakt.',
  ],
  'impact.unknown': [
    'I couldn’t check what this might interrupt.',
    'Ik kon niet nagaan wat dit kan onderbreken.',
  ],
  'impact.quiet': [
    'If this can wait, I’d use your quiet hours, {window} ({zone}).',
    'Als dit kan wachten, zou ik je rustige uren kiezen, {window} ({zone}).',
  ],
});
