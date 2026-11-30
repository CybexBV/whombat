import { describe, expect, it } from 'vitest';
import { inviteState } from './invites';

const now = new Date('2026-11-29T12:00:00Z');
const later = new Date('2026-12-06T12:00:00Z');
const earlier = new Date('2026-11-28T12:00:00Z');

describe('an invitation’s state', () => {
  it('is open until it is used, withdrawn or its time is over', () => {
    expect(inviteState({ usedAt: null, withdrawnAt: null, expiresAt: later }, now)).toBe('open');
    expect(inviteState({ usedAt: earlier, withdrawnAt: null, expiresAt: later }, now)).toBe('used');
    expect(inviteState({ usedAt: null, withdrawnAt: earlier, expiresAt: later }, now)).toBe('withdrawn');
    expect(inviteState({ usedAt: null, withdrawnAt: null, expiresAt: now }, now)).toBe('expired');
  });

  it('says it was used or withdrawn rather than only that it ran out', () => {
    expect(inviteState({ usedAt: earlier, withdrawnAt: null, expiresAt: earlier }, now)).toBe('used');
    expect(inviteState({ usedAt: null, withdrawnAt: earlier, expiresAt: earlier }, now)).toBe('withdrawn');
  });
});
