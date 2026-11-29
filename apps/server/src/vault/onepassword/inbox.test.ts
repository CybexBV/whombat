/**
 * The 1Password cards in the Inbox: each its own ref and its own line, so settling one never takes another with it,
 * and each ref names the line it settles.
 */
import { describe, expect, it } from 'vitest';
import { onePasswordItems, onePasswordRefLine } from './inbox';

const AT = new Date('2026-11-29T08:00:00.000Z');

describe('onePasswordItems', () => {
  it('gives the guard, a sync that can’t finish, the limit’s wait and a read-only token distinct refs', () => {
    const items = onePasswordItems(
      { id: 'con_1p', label: '1Password' },
      {
        outcome: 'paused',
        problem: null,
        readOnly: true,
        removals: { token: 'tok', since: AT.toISOString(), entries: [{ entryId: 'e1', name: 'Router' }] },
        nextTryAt: null,
        checkedAt: AT,
        updatedAt: AT,
        failures: 0,
      } as Parameters<typeof onePasswordItems>[1],
      'Europe/Amsterdam',
    );
    const refs = items.map((i) => `${i.ref.kind}:${i.ref.id}`);
    expect(refs).toEqual(['connection:con_1p', 'onepassword:con_1p:read-only']);
    expect(new Set(refs).size).toBe(refs.length);
    // The guard's question and the read-only token go by one check, each as a line of its own.
    const lines = items.map((i) => [i.watch?.check, i.watch?.subject?.id ?? '']);
    expect(lines).toEqual([
      ['onepassword.paused', ''],
      ['onepassword.paused', 'read-only'],
    ]);
  });

  it('reads the connection and the check back from a card’s ref, and nothing from another', () => {
    expect(onePasswordRefLine('con_1p:failing')).toEqual({
      thing: 'connection:con_1p',
      notice: { check: 'onepassword.unreachable' },
    });
    expect(onePasswordRefLine('con_1p:limit')?.notice.check).toBe('onepassword.limit');
    expect(onePasswordRefLine('con_1p:read-only')?.notice).toEqual({
      check: 'onepassword.paused',
      subject: 'read-only',
    });
    expect(onePasswordRefLine('con_1p:removals')?.notice).toEqual({ check: 'onepassword.paused' });
    expect(onePasswordRefLine('con_1p')).toBeNull();
    expect(onePasswordRefLine('con_1p:elsewhere')).toBeNull();
  });
});
