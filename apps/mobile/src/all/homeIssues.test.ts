/**
 * The person's homes in Whombat's Inbox, the pure part: which homes it may ask (the signed list's Home boxes at their
 * own address only), how one read is signed (exactly the list's passkey, one prompt), what each outcome leaves on
 * screen, the rows a summary makes and the choice that keeps it off until the person turns it on.
 */
import { PasskeyCancelled, PasskeyError } from '@whombat/client/managed';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { generateIdentity } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import {
  checkAfter,
  homeInboxChoice,
  homeInboxSigner,
  homeInboxTargets,
  homeIssueRows,
  homeWebUrl,
} from './homeIssues';

const peer = async () => (await generateIdentity()).peerId;
const [WORK, LINDEN, CABIN, BARN, STRANGER] = await Promise.all([peer(), peer(), peer(), peer(), peer()]);

function listOf(input: {
  appliances: string[];
  homeBoxes?: string[];
  places?: { appliance: string; host: string }[];
}): PersonalPasskeyList {
  return {
    record: { credentialId: 'cred-mara', userHandle: 'owner-mara', appliances: input.appliances },
    places: input.places ?? [],
    ...(input.homeBoxes ? { homeBoxes: input.homeBoxes } : {}),
  } as unknown as PersonalPasskeyList;
}

describe('which homes the Inbox may ask', () => {
  const list = listOf({
    appliances: [WORK, LINDEN, CABIN, BARN],
    homeBoxes: [LINDEN, CABIN, BARN, STRANGER],
    places: [
      { appliance: WORK, host: 'work.example.com' },
      { appliance: LINDEN, host: 'Linden.Example.com' },
      { appliance: CABIN, host: 'not a host' },
      { appliance: STRANGER, host: 'stranger.example.com' },
    ],
  });

  it('takes the signed list’s Home boxes at their own address, and nothing else', () => {
    const targets = homeInboxTargets(list);
    expect(targets.map((t) => t.box)).toEqual([LINDEN]);
    expect(targets[0]?.host).toBe('linden.example.com');
    expect(targets[0]?.short.length).toBeGreaterThan(0);
  });

  it('leaves out a home whose link didn’t go through yet', () => {
    expect(homeInboxTargets(list, [LINDEN])).toEqual([]);
  });

  it('asks nothing without a list, or when control doesn’t say which boxes are homes', () => {
    expect(homeInboxTargets(null)).toEqual([]);
    expect(homeInboxTargets(listOf({ appliances: [LINDEN], places: list.places }))).toEqual([]);
  });
});

describe('signing one read', () => {
  const request = () => ({
    homeBoxPeerId: LINDEN,
    appPeerId: WORK,
    nonce: 'nonce',
    challenge: 'Y2hhbGxlbmdl',
    home: 'Linden Lane',
    signal: new AbortController().signal,
  });
  const answer = (id: string) => ({
    id,
    rawId: id,
    type: 'public-key',
    response: { clientDataJSON: 'cA', authenticatorData: 'YQ', signature: 'cw' },
    clientExtensionResults: {},
  });

  it('asks for exactly the list’s passkey, over the read’s own challenge', async () => {
    const get = vi.fn(async () => answer('cred-mara'));
    const touch = await homeInboxSigner({ get } as never, 'cred-mara')(request());
    expect(touch?.id).toBe('cred-mara');
    expect(get).toHaveBeenCalledTimes(1);
    const [options] = get.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(options).toMatchObject({
      challenge: 'Y2hhbGxlbmdl',
      rpId: 'app.whombat.com',
      allowCredentials: [{ id: 'cred-mara', type: 'public-key' }],
      userVerification: 'required',
    });
  });

  it('tries the earlier RP ID only when the phone has no passkey under the first', async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(new PasskeyError('none'))
      .mockResolvedValueOnce(answer('cred-mara'));
    const touch = await homeInboxSigner({ get } as never, 'cred-mara')(request());
    expect(touch?.id).toBe('cred-mara');
    expect(get.mock.calls.map(([o]) => (o as { rpId: string }).rpId)).toEqual([
      'app.whombat.com',
      'whombat.app',
    ]);
  });

  it('ends the read on a dismissed prompt, another passkey or anything else, without asking again', async () => {
    for (const fail of [new PasskeyCancelled(), new PasskeyError('failed'), new Error('boom')]) {
      const get = vi.fn().mockRejectedValue(fail);
      expect(await homeInboxSigner({ get } as never, 'cred-mara')(request())).toBeUndefined();
      expect(get).toHaveBeenCalledTimes(1);
    }
    const other = vi.fn(async () => answer('cred-someone-else'));
    expect(await homeInboxSigner({ get: other } as never, 'cred-mara')(request())).toBeUndefined();
  });

  it('asks nothing once the read was stopped', async () => {
    const stopped = new AbortController();
    stopped.abort();
    const get = vi.fn(async () => answer('cred-mara'));
    expect(
      await homeInboxSigner({ get } as never, 'cred-mara')({ ...request(), signal: stopped.signal }),
    ).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });
});

describe('what a read leaves on screen', () => {
  const at = new Date('2026-12-18T14:05:00Z');

  it('shows a summary’s issues, the web for an older home, and drops the rest', () => {
    const found = checkAfter(
      {
        kind: 'summary',
        box: LINDEN,
        summary: { home: 'Linden Lane', joins: 2, backupLate: true, devices: 0, paused: false },
      },
      at,
    );
    expect(found).toMatchObject({ state: 'found', home: 'Linden Lane', at });
    expect(found.state === 'found' && found.issues.map((i) => i.kind)).toEqual(['joins', 'backup_late']);
    expect(
      checkAfter({ kind: 'unsupported', api: { major: 2, minor: 40 }, whoMustUpdate: 'home_box' }, at),
    ).toEqual({ state: 'older', who: 'home_box' });
    expect(checkAfter({ kind: 'refused', reason: 'passkey' }, at)).toEqual({ state: 'refused' });
    expect(checkAfter({ kind: 'cancelled' }, at)).toEqual({ state: 'idle' });
    expect(checkAfter({ kind: 'unreachable' }, at)).toEqual({ state: 'unreachable' });
    expect(checkAfter({ kind: 'malformed' }, at)).toEqual({ state: 'unreachable' });
  });
});

describe('a summary as the Inbox’s rows', () => {
  const home = { box: LINDEN, name: 'Linden Lane' };
  const rows = homeIssueRows(
    home,
    [
      { kind: 'joins', count: 2 },
      { kind: 'backup_late', count: 1 },
      { kind: 'devices', count: 3 },
      { kind: 'paused', count: 1 },
    ],
    'en',
  );

  it('opens People for joins, Settings for a late backup and Rooms for the rest', () => {
    expect(rows.map((r) => [r.kind, r.path, r.group])).toEqual([
      ['joins', '/people', 'you'],
      ['backup', '/settings', 'you'],
      ['devices', '', 'you'],
      ['paused', '', 'fyi'],
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(4);
  });

  it('says the counts and names the home for a screen reader', () => {
    expect(rows[0]?.title).toContain('2');
    expect(rows[2]?.title).toContain('3');
    for (const row of rows) {
      expect(row.home).toBe('Linden Lane');
      expect(row.label).toContain('Linden Lane');
      expect(row.hint).toContain('Linden Lane');
    }
  });

  it('speaks Dutch too', () => {
    const nl = homeIssueRows(home, [{ kind: 'joins', count: 2 }], 'nl');
    expect(nl[0]?.title).not.toBe(rows[0]?.title);
    expect(nl[0]?.label).toContain('Linden Lane');
  });
});

describe('the choice to check homes from here', () => {
  function memory() {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
  }

  it('is off until the person turns it on, and only for them', () => {
    const storage = memory();
    const choice = homeInboxChoice(() => storage);
    const told = vi.fn();
    choice.subscribe(told);
    expect(choice.on('owner-mara')).toBe(false);
    choice.set('owner-mara', true);
    expect(choice.on('owner-mara')).toBe(true);
    expect(choice.on('owner-teo')).toBe(false);
    expect(choice.on(null)).toBe(false);
    choice.set('owner-mara', false);
    expect(choice.on('owner-mara')).toBe(false);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it('reads as off when its file can’t be read', () => {
    const choice = homeInboxChoice(() => {
      throw new Error('no file');
    });
    choice.set('owner-mara', true);
    expect(choice.on('owner-mara')).toBe(false);
  });
});

describe('the web for an older home', () => {
  it('opens the home’s own page on the hosted app', () => {
    expect(homeWebUrl('https://app.example.com/', LINDEN)).toBe(
      `https://app.example.com/homebox/${encodeURIComponent(LINDEN)}`,
    );
  });
});
