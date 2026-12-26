import type { Lang } from '../common.js';
import { type HomeSuggestionChoice, HomeSuggestions } from './advice.js';

const since = '2026-12-10T12:00:00+01:00';
const backupAt = '2026-12-18T03:12:00+01:00';
const revision = 'first-choice';
const suggestion = {
  id: 'evening-light',
  kind: 'habit',
  title: 'The kitchen light in the evening',
  explanation: 'The light was switched on near 21:30 on five evenings.',
  change: 'Switch on the kitchen light at 21:30 every day.',
  days: 5,
  occurrences: 5,
  replay: { days: 7, starts: 7, conflicts: 0, unknown: 0, incomplete: false },
  draft: {
    name: 'Evening light',
    body: {
      kind: 'steps',
      when: [{ on: 'time', at: '21:30' }],
      onlyIf: [],
      do: [{ do: 'set', device: 'kitchen-ceiling', control: 'on', value: true }],
      until: null,
    },
    takesOver: [],
  },
} as const;

export const ADVICE_CALL_EXAMPLES = {
  'rules.suggestions': {
    input: { language: 'en' },
    output: { enabled: true, since, revision, items: [suggestion], truncated: false },
  },
  'rules.suggestions.set': {
    input: { language: 'en', revision, op: 'dismiss', id: suggestion.id },
    output: { enabled: true, since, revision: 'dismissed', items: [], truncated: false },
  },
  'updates.rehearsal': {
    input: {},
    output: {
      state: 'compared',
      version: '0.2.3',
      checkedAt: '2026-12-19T13:00:00Z',
      complete: false,
      rules: 12,
      checked: 10,
      changed: 2,
      removed: 3,
      heatingRemoved: 2,
      added: 1,
    },
  },
  'backup.verification': {
    input: {},
    output: {
      state: 'verified',
      backupAt,
      verifiedBackupAt: backupAt,
      attemptedAt: '2026-12-18T03:13:00+01:00',
      verifiedAt: '2026-12-18T03:14:00+01:00',
    },
  },
} as const;

export const ADVICE_REFUSED = [
  {
    call: 'rules.suggestions',
    input: { language: 'en', person: 'owner' },
    why: 'only the current owner can read suggestions',
  },
  {
    call: 'rules.suggestions.set',
    input: { language: 'nl', op: 'enable' },
    why: 'needs the current revision',
  },
  { call: 'updates.rehearsal', input: { install: true }, why: 'cannot start an update or a test' },
  { call: 'backup.verification', input: { restore: true }, why: 'this reads the result only' },
] as const;

/** One fictional week in the direct, sealed and standalone demo boxes. */
export function createAdviceExample(empty = false) {
  let on = false;
  let dismissed = false;
  let version = 0;
  function read(language: Lang) {
    const item =
      language === 'nl'
        ? {
            ...suggestion,
            title: 'Het licht in de keuken',
            explanation: 'Het licht ging op vijf avonden rond 21.30 uur aan.',
            change: 'Zet het licht in de keuken elke dag om 21.30 uur aan.',
            draft: { ...suggestion.draft, name: 'Avondlicht' },
          }
        : suggestion;
    return HomeSuggestions.parse({
      enabled: on,
      since: on ? since : null,
      revision: String(version),
      items: on && !empty && !dismissed ? [item] : [],
      truncated: false,
    });
  }
  return {
    read,
    change(choice: HomeSuggestionChoice) {
      if (choice.revision !== String(version)) return null;
      if (choice.op === 'dismiss') {
        if (!on || empty || dismissed || choice.id !== suggestion.id) return null;
        dismissed = true;
      } else {
        on = choice.op === 'enable';
        if (!on) dismissed = false;
      }
      version++;
      return read(choice.language);
    },
    rehearsal(now: number) {
      if (empty) return { state: 'never' } as const;
      return {
        ...ADVICE_CALL_EXAMPLES['updates.rehearsal'].output,
        checkedAt: new Date(now - 3_600_000).toISOString(),
      };
    },
    verification(now: number) {
      if (empty) return { state: 'never' } as const;
      const copy = new Date(now - 3_600_000).toISOString();
      return {
        state: 'verified',
        backupAt: copy,
        verifiedBackupAt: copy,
        attemptedAt: new Date(now - 3_500_000).toISOString(),
        verifiedAt: new Date(now - 3_400_000).toISOString(),
      } as const;
    },
  };
}
