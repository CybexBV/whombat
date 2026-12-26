import { describe, expect, it } from 'vitest';
import { ADVICE_CALL_EXAMPLES as examples } from '../src/v2/advice-examples.js';
import {
  HOME_ADVICE_MINOR,
  HOME_CALLS,
  HOME_REHEARSAL_MINOR,
  HomeBackupVerification,
  HomeSuggestion,
  HomeSuggestions,
  HomeUpdateRehearsal,
} from '../src/v2/index.js';
import { expectHomeCallAt, expectOwnerOnly } from './v2-call-checks.js';

describe('Private routine suggestions and backup checks', () => {
  it('keeps update comparisons private, consistent and read only', () => {
    const call = 'updates.rehearsal';
    const example = examples[call];
    expectHomeCallAt(call, HOME_REHEARSAL_MINOR, { example });
    expectOwnerOnly(call);
    expect(HOME_CALLS[call].changes).toBe('nothing');
    const { output } = example;
    expect(HomeUpdateRehearsal.parse(output)).toEqual(output);
    for (const bad of [
      { complete: true },
      { changed: 0 },
      { checked: 13 },
      { heatingRemoved: 4 },
      { labels: ['lamp'] },
    ]) {
      expect(HomeUpdateRehearsal.safeParse({ ...output, ...bad }).success).toBe(false);
    }
  });

  it('requires an owner and a compatible personal session', () => {
    expect(HOME_ADVICE_MINOR).toBe(64);
    for (const name of ['rules.suggestions', 'rules.suggestions.set', 'backup.verification'] as const) {
      expectHomeCallAt(name, HOME_ADVICE_MINOR, { example: examples[name] });
      expectOwnerOnly(name);
      expect(HOME_CALLS[name].output.parse(examples[name].output)).toEqual(examples[name].output);
    }
    const change = HOME_CALLS['rules.suggestions.set'];
    expect(change.changes).toBe('home_records');
    for (const op of ['enable', 'disable']) {
      const input = { language: 'nl', revision: 'a', op };
      expect(change.input.safeParse(input).success).toBe(true);
      expect(change.input.safeParse({ ...input, id: 'other' }).success).toBe(false);
    }
  });

  it('only prefills a new scheduled action alongside its replay and never exposes disabled data', () => {
    const report = examples['rules.suggestions'].output;
    const idea = report.items[0];
    const draft = idea.draft;
    for (const change of [
      { draft: { ...draft, rule: 'hr_aaaaaaaaaaaaaaaa' } },
      { draft: { ...draft, body: { ...draft.body, do: [{ do: 'mode', mode: 'away' }] } } },
      { kind: 'conflict' },
      { replay: undefined },
      { sources: ['private'] },
    ])
      expect(HomeSuggestion.safeParse({ ...idea, ...change }).success).toBe(false);
    expect(HomeSuggestions.safeParse({ ...report, enabled: false, since: null }).success).toBe(false);
    expect(HomeSuggestions.safeParse({ ...report, items: Array(13).fill(idea) }).success).toBe(false);
  });

  it('cannot present a previous backup as the one that passed', () => {
    const old = { ...examples['backup.verification'].output, backupAt: '2026-12-19T13:00:00Z' };
    expect(HomeBackupVerification.safeParse(old).success).toBe(false);
    expect(HomeBackupVerification.safeParse({ ...old, state: 'failed', reason: 'open' }).success).toBe(true);
    expect(HomeBackupVerification.safeParse({ state: 'verified' }).success).toBe(false);
  });
});
