import type { Principal } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { activeMention, channelMentionables, insertMention, mentionMatches } from './mentionList';

const person = (id: string, name: string, shortName?: string) =>
  ({ id, kind: 'person', name, ...(shortName ? { shortName } : {}) }) as Principal;
const neo = { id: 'prn_neo', kind: 'agent', name: 'Neo' } as Principal;
const people = [
  person('prn_sam', 'Sam Rivera', 'Sam'),
  person('prn_ines', 'Ines Laurent'),
  neo,
  person('prn_me', 'Mara Okafor'),
];

describe('the @ list', () => {
  it('finds the @word the caret is in', () => {
    expect(activeMention('hi @sa', 6)).toEqual({ start: 3, query: 'sa' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMention('mail me@example.com', 19)).toBeNull();
    expect(activeMention('hi @sam there', 13)).toBeNull();
  });

  it('offers the assistant first, then people by any of their names, never the viewer', () => {
    expect(mentionMatches(people, '', 'prn_me').map((p) => p.id)).toEqual(['prn_neo', 'prn_ines', 'prn_sam']);
    expect(mentionMatches(people, 'lau', 'prn_me').map((p) => p.id)).toEqual(['prn_ines']);
    expect(mentionMatches(people, 'sam', 'prn_me').map((p) => p.id)).toEqual(['prn_sam']);
    expect(mentionMatches(people, 'mara', 'prn_me')).toEqual([]);
  });

  it('puts @Name and a space in the @word’s place', () => {
    const sam = mentionMatches(people, 'sa', undefined)[0];
    if (!sam) throw new Error('no match');
    expect(insertMention('ask @sa now', 4, 7, sam)).toEqual({ text: 'ask @Sam now', caret: 9 });
    expect(insertMention('@', 0, 1, sam)).toEqual({ text: '@Sam ', caret: 5 });
  });

  it('puts the full name in when someone else there is named by the same word', () => {
    const other = person('prn_sam2', 'Sam Okoro', 'Sam');
    const sam = people[0] as Extract<Principal, { kind: 'person' }>;
    expect(insertMention('@sa', 0, 3, sam, [...people, other]).text).toBe('@Sam Rivera ');
    expect(insertMention('@sa', 0, 3, sam, people).text).toBe('@Sam ');
  });
});

describe('channelMentionables', () => {
  it('offers only who is in the channel, not the owner’s other agents', () => {
    const all = [
      { id: 'agt_neo', kind: 'agent', name: 'Neo' },
      { id: 'agt_feedback', kind: 'agent', name: 'Feedback' },
      { id: 'prn_ines', kind: 'person', name: 'Inès Laurent' },
      { id: 'sys', kind: 'system', name: 'Whombat' },
    ] as unknown as Principal[];
    const here = channelMentionables(all, [{ id: 'agt_neo' }, { id: 'prn_ines' }, { id: 'sys' }]);
    expect(here.map((p) => p.id)).toEqual(['agt_neo', 'prn_ines']);
  });

  it('never offers a member who was removed', () => {
    const all = [
      { id: 'agt_neo', kind: 'agent', name: 'Neo' },
      { id: 'prn_ines', kind: 'person', name: 'Inès Laurent' },
    ] as unknown as Principal[];
    const here = channelMentionables(all, [{ id: 'agt_neo' }, { id: 'prn_ines', removed: true }]);
    expect(here.map((p) => p.id)).toEqual(['agt_neo']);
  });
});
