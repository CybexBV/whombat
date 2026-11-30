/** Naming someone in a channel's box (members-channels.md): the `@word` typed, who matches, the name put in. */

import type { ChannelPerson } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { FIXTURE_CHANNEL_PEOPLE as PEOPLE } from '../fixtures/channels';
import {
  MENTION_SUGGESTIONS_MAX,
  mentionName,
  mentionQuery,
  mentionSuggestions,
  withMention,
} from './mentions';

function one(id: string): ChannelPerson {
  const p = PEOPLE.find((x) => x.id === id);
  if (!p) throw new Error(id);
  return p;
}
const SAM = one('prn_sam');
const DUSTY = one('prn_dusty');

describe('mentionQuery', () => {
  it('finds the @word at the end, at the start or after a space', () => {
    expect(mentionQuery('@')).toEqual({ query: '', start: 0 });
    expect(mentionQuery('hi @Du')).toEqual({ query: 'Du', start: 3 });
    expect(mentionQuery('mail@exa')).toBeNull();
    expect(mentionQuery('@Dusty done')).toBeNull();
  });
});

describe('mentionSuggestions', () => {
  it('lists who matches, the viewer left out, the assistant first among equals', () => {
    expect(mentionSuggestions(PEOPLE, '', 'prn_mara').map(mentionName)).toEqual(['Dusty', 'Noor', 'Sam']);
    expect(mentionSuggestions(PEOPLE, 'sa', null).map((p) => p.id)).toEqual(['prn_sam']);
    expect(mentionSuggestions(PEOPLE, 'riv', null).map((p) => p.id)).toEqual(['prn_sam']);
    expect(mentionSuggestions(PEOPLE, 'zz', null)).toEqual([]);
  });

  it('never offers a member who was removed', () => {
    const gone = { ...SAM, removed: true };
    expect(mentionSuggestions([DUSTY, gone], 'sa', null)).toEqual([]);
    expect(mentionSuggestions([DUSTY, gone], '', null).map((p) => p.id)).toEqual(['prn_dusty']);
  });

  it('shows a few at most', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...SAM, id: `prn_s${i}`, name: `Sam ${i}` }));
    expect(mentionSuggestions(many, 's', null)).toHaveLength(MENTION_SUGGESTIONS_MAX);
  });
});

describe('withMention', () => {
  it('puts the short name in place of what was typed', () => {
    const at = mentionQuery('ask @du');
    expect(at && withMention('ask @du', at.start, DUSTY)).toBe('ask @Dusty ');
    expect(withMention('@S', 0, SAM)).toBe('@Sam ');
  });

  it('puts the full name in when someone else is named by the same word', () => {
    const other = { ...SAM, id: 'prn_sam2', name: 'Sam Okoro' };
    expect(withMention('@S', 0, SAM, [SAM, other])).toBe(`@${SAM.name} `);
    expect(withMention('@S', 0, SAM, [SAM, DUSTY])).toBe('@Sam ');
  });
});
