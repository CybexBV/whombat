/**
 * The title of the assistant's question in the Inbox (Whombat inbox.md): the question itself, plain words, cut at a
 * word's end.
 */
import { describe, expect, it } from 'vitest';
import { openQuestion, questionLine, questionParts, questionTitle } from './home.js';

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

describe('questionLine', () => {
  it('takes the sentence before a question too short to stand alone', () => {
    const text = 'The fix isn’t live yet. I’d put it live on Friday at 03:15 instead. Okay?';
    expect(questionLine(text)).toBe('I’d put it live on Friday at 03:15 instead. Okay?');
  });

  it('keeps a question that says enough by itself', () => {
    expect(questionLine('I found two. Which one should I keep? The older one is bigger.')).toBe(
      'Which one should I keep?',
    );
  });

  it('takes the last sentence without a question mark, and nothing from empty words', () => {
    expect(questionLine('Backups are late.\nTell me which disk to use.')).toBe('Tell me which disk to use.');
    expect(questionLine('```\ncode\n```')).toBeNull();
  });
});

describe('openQuestion', () => {
  const agent = (id: string) => id === 'agent';
  const msg = (id: string, authorId: string, extra: Record<string, unknown> = {}) => ({
    id,
    authorId,
    text: `${id}?`,
    suggestions: [] as string[],
    ...extra,
  });

  it('is the newest question of the agent’s with nothing from the viewer after it', () => {
    const list = [
      msg('root', 'me'),
      msg('q1', 'agent', { asks: true, suggestions: [' Yes ', '', 'No', 'Later', 'Never'] }),
      msg('later', 'agent'),
    ];
    expect(openQuestion(list, 'me', agent)).toEqual({
      messageId: 'q1',
      authorId: 'agent',
      question: 'q1?',
      answers: ['Yes', 'No', 'Later'],
    });
  });

  it('is answered by any later message of the viewer, but not a deleted one', () => {
    const asked = msg('q1', 'agent', { asks: true });
    expect(openQuestion([asked, msg('a', 'me')], 'me', agent)).toBeNull();
    expect(
      openQuestion([asked, msg('a', 'me', { deletedAt: '2026-12-03T00:00:00Z' })], 'me', agent)?.messageId,
    ).toBe('q1');
  });

  it('asks nothing from a message that doesn’t ask, nor from a person', () => {
    expect(openQuestion([msg('m', 'agent', { suggestions: ['Yes'] })], 'me', agent)).toBeNull();
    expect(openQuestion([msg('m', 'other', { asks: true })], 'me', agent)).toBeNull();
    expect(openQuestion([msg('m', 'agent', { asks: true })], undefined, agent)).toBeNull();
  });

  it('in a chat’s main list, a question with replies in its thread no longer counts', () => {
    const list = [msg('q1', 'agent', { asks: true, replyCount: 2 })];
    expect(openQuestion(list, 'me', agent, { topLevel: true })).toBeNull();
    expect(openQuestion(list, 'me', agent)?.messageId).toBe('q1');
  });
});
