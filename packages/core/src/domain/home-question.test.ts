/**
 * The title of the assistant's question in the Inbox (Whombat inbox.md): the question itself, plain words, cut at a
 * word's end.
 */
import { describe, expect, it } from 'vitest';
import { questionParts, questionTitle } from './home.js';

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

  it('keeps a question whole across short forms and numbers', () => {
    expect(questionTitle('Move it to e.g. Tuesday?')).toBe('Move it to e.g. Tuesday?');
    expect(questionTitle('Zal ik het verplaatsen naar bijv. dinsdag?')).toBe(
      'Zal ik het verplaatsen naar bijv. dinsdag?',
    );
    expect(questionTitle('Copy the photos, i.e. the ones from May?')).toBe(
      'Copy the photos, i.e. the ones from May?',
    );
    expect(questionTitle('Wil je ook o.a. de foto’s? Of bv. alleen video’s?')).toBe('Of bv. alleen video’s?');
    expect(questionTitle('Photos, videos etc. Shall I copy them all?')).toBe(
      'Photos, videos etc. Shall I copy them all?',
    );
    expect(questionTitle('Version 3.5 is out. Shall I update to 3.5 or wait for 3.6?')).toBe(
      'Shall I update to 3.5 or wait for 3.6?',
    );
    expect(questionTitle('No. Shall I try again?')).toBe('Shall I try again?');
  });
});

describe('questionParts', () => {
  it('gives the question and, as the rest, what was said around it', () => {
    expect(
      questionParts(
        'Dentist, Tue 2 Dec at 14:30.\n\nShall I add it like this? A reminder comes the day before.',
      ),
    ).toEqual({
      title: 'Shall I add it like this?',
      rest: 'Dentist, Tue 2 Dec at 14:30. A reminder comes the day before.',
    });
  });

  it('keeps the first line as the title and the lines after it as the rest without a question', () => {
    expect(questionParts('Backups are late\nThey stopped on Friday.')).toEqual({
      title: 'Backups are late',
      rest: 'They stopped on Friday.',
    });
    expect(questionParts('Restart Plex?')).toEqual({ title: 'Restart Plex?', rest: '' });
  });
});
