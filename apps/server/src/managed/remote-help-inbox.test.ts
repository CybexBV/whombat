/** The Inbox's heads-up while someone is in this Whombat through remote help: one per visit, gone when it ends. */
import type { SupportState } from '@whombat/control-contracts/local';
import { needsYouGroupOf } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { remoteHelpVisitItems } from './remote-help-inbox';

const state = (connected: SupportState['connected'], grant = true): SupportState => ({
  v: 1,
  available: true,
  foreverAllowed: true,
  helpCodeRequired: false,
  environment: 'local',
  hostKey: null,
  grant: grant
    ? {
        level: 'look',
        since: '2026-11-29T09:00:00.000Z',
        until: null,
        grantedBy: { accountId: 'acc_mara', name: 'Mara' },
        helpCode: null,
        wrongCodes: 0,
      }
    : null,
  connected,
});

describe('remote help in the Inbox', () => {
  it('is one calm heads-up per visit, the newest first, naming who and leading to where it stops', () => {
    const items = remoteHelpVisitItems(
      state([
        { visitId: 'v_1', who: 'Support (opr_1)', since: '2026-11-29T10:00:00Z' },
        { visitId: 'v_2', who: 'Mara', since: '2026-11-29T11:00:00Z' },
      ]),
    );
    expect(items.map((i) => [i.id, i.title])).toEqual([
      ['remote_help:v_2', 'Mara is looking at your Whombat'],
      ['remote_help:v_1', 'Support is looking at your Whombat'],
    ]);
    for (const item of items) {
      expect(needsYouGroupOf(item)).toBe('fyi');
      expect(item.body).toContain('Help and about');
      expect(item.href).toContain('#remote-help');
      expect(item.actions[0]?.href).toBe(item.href);
    }
    expect(items[1]?.at).toBe('2026-11-29T10:00:00.000Z');
  });

  it('says it in the person’s language', () => {
    const [item] = remoteHelpVisitItems(
      state([{ visitId: 'v_1', who: 'Support', since: '2026-11-29T10:00:00Z' }]),
      'nl-NL',
    );
    expect(item?.title).toBe('Support kijkt mee op je Whombat');
  });

  it('is gone when nobody is connected or remote help is off', () => {
    expect(remoteHelpVisitItems(null)).toEqual([]);
    expect(remoteHelpVisitItems(state([]))).toEqual([]);
    expect(
      remoteHelpVisitItems(state([{ visitId: 'v_1', who: 'Support', since: '2026-11-29T10:00:00Z' }], false)),
    ).toEqual([]);
  });
});
