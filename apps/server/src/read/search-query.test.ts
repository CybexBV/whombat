/**
 * The search's tsquery across languages (docs/decisions/resourceful-agents.md RA-26, RA-DS20): English stems and the
 * words as written, English stopwords left out of the natural question's words, web-search syntax kept in each half.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isThreadedUnreadRoom } from '../chats/unread';
import { UNSEARCHABLE_PROVENANCE } from '../domain/search-index';
import { combinedTsQuery, withoutStopwords } from './search';

describe('combinedTsQuery', () => {
  it('matches a natural question by English stems or the words as written, any of them', () => {
    expect(combinedTsQuery('deploy failed', "'deploy' & 'fail'", "'deploy' & 'failed'", [])).toBe(
      "( 'deploy' | 'fail' ) | ( 'deploy' | 'failed' )",
    );
  });

  it('leaves English stopwords out of the words as written', () => {
    expect(
      combinedTsQuery('what about the factuur', "'factuur'", "'what' & 'about' & 'the' & 'factuur'", [
        'what',
        'about',
        'the',
      ]),
    ).toBe("'factuur'");
  });

  it('keeps web-search syntax in each half, either half matching', () => {
    expect(combinedTsQuery('"de deploy"', "'deploy'", "'de' <-> 'deploy'", [])).toBe(
      "( 'deploy' ) | ( 'de' <-> 'deploy' )",
    );
    expect(combinedTsQuery('"the who"', '', "'the' <-> 'who'", ['the', 'who'])).toBe("'the' <-> 'who'");
  });

  it('keeps stopword exclusions from the simple half when English drops them', () => {
    expect(combinedTsQuery('backup -was', "'backup'", "'backup' & !'was'", ['was'])).toBe(
      "'backup' & !'was'",
    );
  });

  it('is nothing when nothing is left to search for', () => {
    expect(combinedTsQuery('the', '', "'the'", ['the'])).toBeNull();
    expect(combinedTsQuery('', '', '', [])).toBeNull();
  });
});

describe('withoutStopwords', () => {
  const dutch = ['de', 'het', 'andere', 'van', 'of'];

  it('leaves out the stopwords, whatever their case or punctuation', () => {
    expect(withoutStopwords('De andere facturen van Jansen', dutch)).toBe('facturen Jansen');
    expect(withoutStopwords('andere, factuur?', dutch)).toBe('factuur?');
  });

  it('keeps quoted phrases whole and every word with a minus before it', () => {
    expect(withoutStopwords('"de andere klant" -het factuur', dutch)).toBe('"de andere klant" -het factuur');
    expect(withoutStopwords('-Jansen de factuur', dutch)).toBe('-Jansen factuur');
  });

  it('keeps a left-out stopword left out, so neither half brings it back', () => {
    expect(withoutStopwords('backup -andere', dutch)).toBe('backup -andere');
    expect(withoutStopwords('backup -Andere, de factuur', dutch)).toBe('backup -Andere, factuur');
    // A minus alone is not a word to leave out.
    expect(withoutStopwords('backup - andere', dutch)).toBe('backup');
  });

  it('keeps or between words and drops an or left alone', () => {
    expect(withoutStopwords('factuur or offerte', dutch)).toBe('factuur or offerte');
    expect(withoutStopwords('de or factuur', dutch)).toBe('factuur');
    expect(withoutStopwords('factuur or andere', dutch)).toBe('factuur');
  });
});

describe('unsearchable partial index guard', () => {
  it('keeps UNSEARCHABLE_PROVENANCE aligned with messages_unsearchable_idx', () => {
    expect([...UNSEARCHABLE_PROVENANCE]).toEqual(['feedback_assessment']);
    const migration = readFileSync(
      resolve(import.meta.dirname, '../db/migrations/0136_unread_search_indexes.sql'),
      'utf8',
    );
    expect(migration).toContain('messages_unsearchable_idx');
    expect(migration).toContain(`"outsiders_run" OR "finance" OR "provenance" = 'feedback_assessment'`);
  });
});

describe('isThreadedUnreadRoom', () => {
  it('matches channels, Chat and Feedback, and excludes flat rooms and old project chats', () => {
    expect(isThreadedUnreadRoom({ kind: 'channel', dmAgentId: null, dmPersonId: null, taskKey: null })).toBe(
      true,
    );
    expect(isThreadedUnreadRoom({ kind: 'dm', dmAgentId: 'a', dmPersonId: 'p', taskKey: null })).toBe(true);
    expect(isThreadedUnreadRoom({ kind: 'dm', dmAgentId: 'a', dmPersonId: 'p', taskKey: 'feedback' })).toBe(
      true,
    );
    expect(
      isThreadedUnreadRoom({ kind: 'dm', dmAgentId: 'a', dmPersonId: 'p', taskKey: 'code-project:cdp_1' }),
    ).toBe(false);
    expect(isThreadedUnreadRoom({ kind: 'dm', dmAgentId: 'a', dmPersonId: 'p', taskKey: 'task-1' })).toBe(
      false,
    );
    expect(isThreadedUnreadRoom({ kind: 'dm', dmAgentId: null, dmPersonId: 'p', taskKey: null })).toBe(false);
    expect(isThreadedUnreadRoom({ kind: 'dm', dmAgentId: 'a', dmPersonId: null, taskKey: null })).toBe(false);
    expect(isThreadedUnreadRoom({ kind: 'branch', dmAgentId: null, dmPersonId: null, taskKey: null })).toBe(
      false,
    );
  });
});
