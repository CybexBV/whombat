/** The agent's name and way of talking on the phone. */
import { agentFaceStyle, agentTalkName, agentWords } from '@whombat/client';
import { AGENT_NAME_FORM_TEXT, AGENT_NAME_RESERVED_TEXT } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { agentNameProblem, canSaveName, talkChoices, updateRefusalText } from './agentName';
import { agentParts } from './agentPage';
import { chatsCopy } from './chats';

describe('what the agent is called (AP-4966)', () => {
  it('says its name in the phone’s boxes, else “your agent”, never “Whombat”', () => {
    const named = agentWords('Neo');
    expect([named.askShort, named.reply, chatsCopy().newChatField(named)]).toEqual([
      'Ask Neo…',
      'Reply to Neo…',
      'Ask Neo',
    ]);
    expect(agentWords(null).name).toBe('your agent');
    expect(named.talkLine).toContain('Neo');
  });
});

describe('Name and way of talking', () => {
  it('is the part’s name, and offers the four ways of talking, by how each talks', () => {
    expect(agentParts('Rex').find((p) => p.key === 'profile')?.label).toBe('Name and way of talking');
    // The captain isn't offered any more.
    expect(talkChoices().map((c) => c.value)).toEqual(['dusty', 'banjo', 'neo', 'hazel']);
    expect(talkChoices().find((c) => c.value === 'neo')?.title).toBe(agentFaceStyle('neo'));
    expect(talkChoices('nl').find((c) => c.value === 'banjo')?.name).toBe(agentTalkName('banjo', 'nl'));
    // No character names: only how each talks.
    expect(talkChoices().some((c) => /Banjo|Skipper|Hazel/.test(c.title + c.name))).toBe(false);
  });

  it('saves only a different name, and checks it as the server does: the box’s name and the form, nothing taken', () => {
    expect(canSaveName('Neo', 'Neo')).toBe(false);
    expect(canSaveName('  ', 'Neo')).toBe(false);
    expect(canSaveName(' Rex ', 'Neo')).toBe(true);
    expect(agentNameProblem('Rex')).toBeNull();
    expect(agentNameProblem('whombat')).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(agentNameProblem('rex')).toBe(AGENT_NAME_FORM_TEXT);
    expect(agentNameProblem('Rex Junior')).toBe(AGENT_NAME_FORM_TEXT);
    // A person's first name is no problem: there is no other agent to clash with.
    expect(agentNameProblem('Joris')).toBeNull();
  });

  it('shows the server’s words for a refused field under it', () => {
    const message = 'Use one word.';
    expect(updateRefusalText({ fields: { name: [message] }, message: 'Invalid' }, 'name')).toBe(message);
    expect(updateRefusalText({ fields: { 'body.face': [message] } }, 'face')).toBe(message);
    expect(updateRefusalText({ fields: {}, message: 'Not now.' }, 'face')).toBe('Not now.');
    expect(updateRefusalText(null, 'name')).toBeNull();
  });
});
