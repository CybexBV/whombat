import { describe, expect, it } from 'vitest';
import { cleanThreadTitle, THREAD_TITLE_MAX, threadName } from './thread-title';

describe('a title as a row shows it', () => {
  it('keeps one line of words: no marks, quotes, label or full stop', () => {
    expect(cleanThreadTitle('\n  **Title:** “Backup failing on the NAS.”  \nmore')).toBe(
      'Backup failing on the NAS',
    );
    expect(cleanThreadTitle('# `Plan` the   office move')).toBe('Plan the office move');
    expect(cleanThreadTitle('Titel: "Kantoor verhuizen"')).toBe('Kantoor verhuizen');
    expect(cleanThreadTitle('snake_case_name stays')).toBe('snake_case_name stays');
    expect(cleanThreadTitle(' \n ')).toBe('');
  });

  it('cuts a long one at a word', () => {
    const cut = cleanThreadTitle(
      'Keep an eye on the heat pump temperatures and tell me when the flow drops below normal',
    );
    expect([...cut].length).toBeLessThanOrEqual(THREAD_TITLE_MAX);
    expect(cut.endsWith(' …') || cut.endsWith('…')).toBe(true);
    expect(cut.startsWith('Keep an eye on the heat pump')).toBe(true);
  });

  it('names a thread by its title, else its first line', () => {
    expect(threadName({ title: { text: 'Van keys', by: 'person' } }, 'Who has the van keys?')).toBe(
      'Van keys',
    );
    expect(threadName({ title: null }, 'Who has the van keys?')).toBe('Who has the van keys?');
  });
});
