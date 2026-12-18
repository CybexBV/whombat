import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import {
  createHomeIssuesChoice,
  HOME_ISSUES_TOUCH_MS,
  homeIssueRows,
  homeIssueSigner,
  homeIssueStateOf,
  homeIssueTargets,
} from './allHomesSummary';

const LINDEN = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const BEACH = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';
const WORK = '12D3KooWBrowserEndpoint11111111111111111111111111111';
const CABIN = '12D3KooWBrowserTestKey111111111111111111111111111111';

function list(over: Partial<PersonalPasskeyList> = {}): PersonalPasskeyList {
  return {
    record: { credentialId: 'cred-1', userHandle: 'owner-1', appliances: [WORK, BEACH, LINDEN, CABIN] },
    places: [
      { appliance: WORK, host: 'work.whombat.app' },
      { appliance: LINDEN, host: 'linden.whombat.app' },
      { appliance: BEACH, host: 'beach.whombat.app' },
    ],
    homeBoxes: [LINDEN, BEACH, CABIN],
    ...over,
  } as unknown as PersonalPasskeyList;
}

describe('the homes a check may read', () => {
  it('takes the signed list’s Home boxes in its order, each at its own address', () => {
    expect(homeIssueTargets(list())).toEqual([
      { box: BEACH, reach: [{ route: 'own_link', host: 'beach.whombat.app' }] },
      { box: LINDEN, reach: [{ route: 'own_link', host: 'linden.whombat.app' }] },
    ]);
  });

  it('never reads a box the signature doesn’t cover, one without an address or one shown elsewhere', () => {
    const outside = '12D3KooWOutsideTheList1111111111111111111111111111';
    const targets = homeIssueTargets(list({ homeBoxes: [LINDEN, BEACH, CABIN, outside] }), [BEACH]);
    expect(targets.map((x) => x.box)).toEqual([LINDEN]);
  });

  it('reads nothing without a list or without control saying which boxes are homes', () => {
    expect(homeIssueTargets(null)).toEqual([]);
    expect(homeIssueTargets(list({ homeBoxes: undefined }))).toEqual([]);
  });
});

describe('the touch for one check', () => {
  it('asks only the list’s passkey, under this page’s RP ID, with the read’s challenge', async () => {
    const get = vi.fn(async () => ({ id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: {} }));
    const signal = new AbortController().signal;
    const sign = homeIssueSigner({ get } as never, 'cred-1', 'app.whombat.com');
    await sign({
      challenge: 'chal',
      homeBoxPeerId: LINDEN,
      appPeerId: WORK,
      nonce: 'n',
      home: 'Linden',
      signal,
    });
    expect(get).toHaveBeenCalledWith(
      {
        challenge: 'chal',
        rpId: 'app.whombat.com',
        allowCredentials: [{ id: 'cred-1', type: 'public-key' }],
        userVerification: 'required',
        timeout: HOME_ISSUES_TOUCH_MS,
      },
      { signal },
    );
  });

  it('gives no touch when the prompt is dismissed or another passkey answers', async () => {
    const signal = new AbortController().signal;
    const request = { challenge: 'c', homeBoxPeerId: LINDEN, appPeerId: WORK, nonce: 'n', home: 'L', signal };
    const dismissed = homeIssueSigner(
      {
        get: async () => {
          throw new Error('dismissed');
        },
      },
      'cred-1',
      'app.whombat.com',
    );
    expect(await dismissed(request)).toBeUndefined();
    const other = homeIssueSigner(
      { get: async () => ({ id: 'cred-2', rawId: 'cred-2', type: 'public-key', response: {} }) } as never,
      'cred-1',
      'app.whombat.com',
    );
    expect(await other(request)).toBeUndefined();
  });
});

describe('a home’s issues as rows', () => {
  it('opens People for joins, Settings for a late backup and Rooms for devices and a pause', () => {
    const rows = homeIssueRows({ box: LINDEN, name: 'Linden' }, [
      { kind: 'joins', count: 2 },
      { kind: 'backup_late', count: 1 },
      { kind: 'devices', count: 3 },
      { kind: 'paused', count: 1 },
    ]);
    expect(rows.map((r) => [r.kind, r.path, r.tone])).toEqual([
      ['joins', '/people', 'info'],
      ['backup_late', '/settings', 'warn'],
      ['devices', '', 'warn'],
      ['paused', '', 'info'],
    ]);
    expect(rows.every((r) => r.box === LINDEN && r.home === 'Linden' && r.label.includes('Linden'))).toBe(
      true,
    );
    expect(rows[0]?.title).toContain('2');
    expect(rows[2]?.title).toContain('3');
    expect(new Set(rows.map((r) => r.key)).size).toBe(4);
  });

  it('says them in Dutch on a Dutch page', () => {
    const [row] = homeIssueRows({ box: LINDEN, name: 'Linden' }, [{ kind: 'joins', count: 1 }], 'nl-NL');
    expect(row?.hint).toContain('Mensen');
  });
});

describe('how a read leaves a home’s line', () => {
  it('keeps the issues only from a summary; anything else drops them', () => {
    expect(
      homeIssueStateOf({
        kind: 'summary',
        box: LINDEN,
        summary: { home: 'Linden', joins: 1, backupLate: false, devices: 0, paused: true },
      }),
    ).toEqual({
      kind: 'summary',
      name: 'Linden',
      issues: [
        { kind: 'joins', count: 1 },
        { kind: 'paused', count: 1 },
      ],
    });
    expect(
      homeIssueStateOf({ kind: 'unsupported', api: { major: 2, minor: 40 }, whoMustUpdate: 'home_box' }),
    ).toEqual({ kind: 'older', who: 'home_box' });
    expect(homeIssueStateOf({ kind: 'refused', reason: 'passkey' })).toEqual({ kind: 'refused' });
    expect(homeIssueStateOf({ kind: 'cancelled' })).toEqual({ kind: 'idle' });
    expect(homeIssueStateOf({ kind: 'unreachable' })).toEqual({ kind: 'unreachable' });
    expect(homeIssueStateOf({ kind: 'malformed' })).toEqual({ kind: 'unreachable' });
  });
});

describe('the person’s choice', () => {
  function memory() {
    const kept = new Map<string, string>();
    return {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    } as unknown as Storage;
  }

  it('starts off, is kept per person and tells who listens', () => {
    const choice = createHomeIssuesChoice(() => memory());
    const storage = memory();
    const kept = createHomeIssuesChoice(() => storage);
    const heard = vi.fn();
    const stop = kept.subscribe(heard);
    expect(choice.get('owner-1')).toBe(false);
    kept.set('owner-1', true);
    expect(kept.get('owner-1')).toBe(true);
    expect(kept.get('owner-2')).toBe(false);
    kept.set('owner-1', false);
    expect(kept.get('owner-1')).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('reads as off where storage fails', () => {
    const choice = createHomeIssuesChoice(() => {
      throw new Error('storage off');
    });
    choice.set('owner-1', true);
    expect(choice.get('owner-1')).toBe(false);
  });
});
