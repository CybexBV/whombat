/**
 * An update note's turn (Whombat update-notes.md): its request carries what changed and the changelog as data and ends
 * with update_note; its policy lets it call update_note and nothing else, with no review afterwards.
 */
import { DispatchContext } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { hermesPolicy } from '../hermes/policy';
import { mention } from '../testing/contexts';
import { turnPrompt } from './prompt';
import { updateNoteTurnLines } from './update-note';

const note = DispatchContext.parse({
  ...mention,
  dispatch: { ...mention.dispatch, trigger: 'update_note', messageId: null },
  trigger: null,
  window: [],
  updateNote: {
    at: '2026-11-29T03:00:00.000Z',
    changes: [
      { part: 'assistant', before: '0.23.4', after: '0.23.5' },
      { part: 'system', before: '26.05.20260924.aaa', after: '26.05.20261128.bbb', sameVersion: true },
    ],
    changelog: [{ day: '28 November 2026', points: ['Keep a copy of your backups somewhere else.'] }],
  },
});

describe('an update note’s request', () => {
  it('carries what changed and what’s new as data, and ends with update_note', () => {
    const text = updateNoteTurnLines(note).join('\n');
    expect(text).toContain('[[what changed on the box');
    expect(text).toContain('0.23.4 → 0.23.5');
    expect(text).toContain('security fixes');
    expect(text).toContain('28 November 2026');
    expect(text).toContain('Keep a copy of your backups');
    expect(text).toContain('update_note');
    expect(turnPrompt(note)).toContain('[[what’s new since the earlier update');
  });

  it('says nothing to any other turn', () => {
    expect(updateNoteTurnLines(mention)).toEqual([]);
  });
});

describe('an update note’s tool policy', () => {
  it('allows update_note alone and keeps review off', () => {
    const policy = hermesPolicy(note);
    expect(policy).toMatchObject({ default: 'block', review: false });
    expect(policy.rules[0]).toMatchObject({ action: 'allow' });
    expect(policy.rules[0]?.tools?.every((t) => t.endsWith('__update_note'))).toBe(true);
    expect(policy.rules.at(-1)).toMatchObject({ tools: ['*'], action: 'block' });
    expect(policy.rules).toHaveLength(2);
  });
});
