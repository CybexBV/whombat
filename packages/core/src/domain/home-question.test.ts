/**
 * The title of the assistant's question in the Inbox (Whombat inbox.md): the question itself, plain words, cut at a
 * word's end.
 */
import { describe, expect, it } from 'vitest';
import { questionTitle } from './home.js';

describe('questionTitle', () => {
  it('takes the last sentence that asks, not the first line', () => {
    const text = 'Dentist, Tue 2 Dec at 14:30, a reminder the day before.\n\nShall I add it like this?';
    expect(questionTitle(text)).toBe('Shall I add it like this?');
  });

  it('finds the question inside a paragraph and after closing quotes', () => {
    expect(questionTitle('I found two. Which one should I keep? The older one is bigger.')).toBe(
      'Which one should I keep?',
    );
    expect(questionTitle('Should I call it “Garage door?”')).toBe('Should I call it “Garage door?”');
  });

  it('falls back to the first line without a question', () => {
    expect(questionTitle('**Backups are late**\nThey stopped on Friday.')).toBe('Backups are late');
  });

  it('drops markdown marks, keeps a link’s words and underscores inside words', () => {
    expect(questionTitle('- Want me to restart `sensor.living_room`?')).toBe(
      'Want me to restart sensor.living_room?',
    );
    expect(questionTitle('> Can I read [the invoice](https://example.com/a?b=1)?')).toBe(
      'Can I read the invoice?',
    );
  });

  it('never takes a question from a code block', () => {
    expect(questionTitle('Run this:\n```\nare you sure?\n```\nThen tell me.')).toBe('Run this:');
  });

  it('cuts a long question at a word’s end', () => {
    const long = `Would you like me to ${'check the thing '.repeat(20)}now?`;
    const title = questionTitle(long, 60);
    expect(title?.length).toBeLessThanOrEqual(60);
    expect(title?.endsWith('…')).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });

  it('has nothing to say for empty words', () => {
    expect(questionTitle('  \n ')).toBeNull();
    expect(questionTitle('```\nonly code?\n```')).toBeNull();
  });
});
