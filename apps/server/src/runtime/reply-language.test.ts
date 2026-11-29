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

  it('keeps the setting on turns the agent starts itself, and on words Whombat put under their name', () => {
    const earlier = [said('Can you check the backups on the NAS?')];
    for (const trigger of [
      'schedule',
      'ahead',
      'look',
      't3_thread',
      'automation',
      'undo_requested',
      'council',
      'delegation',
      'task_finished',
      'notify',
    ] as const)
      expect(
        turnReplyLanguage({
          trigger,
          personId: person,
          message: said('Please undo this: the new rule'),
          earlier,
          setting: 'nl',
        }),
      ).toBe('nl');
  });

  it('keeps the setting when the turn is for nobody', () => {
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
