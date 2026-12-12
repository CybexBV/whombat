import { describe, expect, it } from 'vitest';
import { turnReplyLanguage } from './reply-language';

const person = 'prn_mara';
const dusty = 'prn_dusty';
const said = (text: string, authorId = person) => ({ authorId, text });

describe('the language a turn answers in', () => {
  it('follows what the person wrote, whatever their setting', () => {
    const base = { personId: person, earlier: [], setting: 'nl' as const };
    expect(
      turnReplyLanguage({ ...base, trigger: 'dm', message: said('is the docs page updated too?') }),
    ).toBe('en');
    expect(
      turnReplyLanguage({
        ...base,
        trigger: 'mention',
        message: said('why do the two show a different version?'),
      }),
    ).toBe('en');
  });

  it('reads their earlier messages when theirs is too short, then the setting', () => {
    const earlier = [
      said('Here is the answer you asked for.', dusty),
      said('Can you check the backups on the NAS?'),
    ];
    expect(
      turnReplyLanguage({ trigger: 'dm', personId: person, message: said('ja'), earlier, setting: 'nl' }),
    ).toBe('en');
    expect(
      turnReplyLanguage({ trigger: 'dm', personId: person, message: said('👍'), earlier: [], setting: 'nl' }),
    ).toBe('nl');
  });

  it('reads their earlier messages after a yes or no on a card', () => {
    const earlier = [said('Waarom draait de back-up niet meer?')];
    for (const trigger of ['approval_granted', 'approval_declined'] as const)
      expect(
        turnReplyLanguage({
          trigger,
          personId: person,
          message: said('Shall I push the branch?', dusty),
          earlier,
          setting: 'en',
        }),
      ).toBe('nl');
  });

  it('goes on in the language of the reply “More detail” opens, else the setting', () => {
    const earlier = [said('Can you check the backups on the NAS?')];
    const expand = (text: string) =>
      turnReplyLanguage({
        trigger: 'expand',
        personId: person,
        message: said(text, dusty),
        earlier,
        setting: 'en',
      });
    expect(expand('De back-up van de NAS is weer gelukt.')).toBe('nl');
    expect(expand('Done.')).toBe('en');
  });

  it('follows the person in the thread across a schedule and a job, ignoring the job’s words', () => {
    for (const trigger of [
      'schedule',
      'notify',
      't3_thread',
      'task_finished',
      'council',
      'delegation',
      'project',
    ] as const) {
      expect(
        turnReplyLanguage({
          trigger,
          personId: person,
          earlier: [said('The build passed.', dusty), said('Waarom draait de back-up niet meer?')],
          message: null,
          setting: 'en',
        }),
      ).toBe('nl');
    }
  });

  it('keeps the setting on turns the agent starts itself, on words Whombat put under their name, and for nobody', () => {
    const earlier = [said('Can you check the backups on the NAS?')];
    // Automatic work unrelated to a conversation follows the setting.
    for (const trigger of ['automation', 'undo_requested', 'look'] as const)
      expect(
        turnReplyLanguage({
          trigger,
          personId: person,
          message: said('Please undo this: the new rule'),
          earlier,
          setting: 'nl',
        }),
      ).toBe('nl');
    expect(
      turnReplyLanguage({
        trigger: 'dm',
        personId: null,
        message: said('is the docs page updated too?'),
        earlier: [],
        setting: 'nl',
      }),
    ).toBe('nl');
  });
});
