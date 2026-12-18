/**
 * Whombat Home's part of the account's Whombat Link: an unclaimed home is claimed with the claim link control gave for
 * it, a typed code is a code of eight letters, only a Home box's code goes into the account from Home's app, adding
 * one waits for its claim link (or finds it set up already, or runs out of time), and the account's Link teaches this
 * phone's own list a home's device id and new address.
 */
import type { OwnHomeBox } from '@whombat/client/home-box-app';
import type { LinkAccount, LinkedBox } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import {
  homeClaimTargetOf,
  homeLinkCodeOf,
  lookupIsHome,
  ownHomesFromLink,
  waitForHomeClaim,
} from './homeLinkAccount';

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const HOST = 'linden-lane.whombat.app';

const kept = (over: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: BOX,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  name: 'Linden Lane',
  handle: 'nhzrp4zb',
  address: '192.168.1.40',
  ownLink: true,
  host: HOST,
  joined: '2026-12-09T19:30:00+01:00',
  ...over,
});

/** The account's Link with one Home box in it, as control lists it. */
function accountWith(box: Partial<LinkedBox>): LinkAccount {
  return {
    boxes: [
      {
        device: 'wb-home-1',
        kind: 'homebox',
        name: null,
        host: HOST,
        state: 'on',
        ...box,
      } as LinkedBox,
    ],
  } as unknown as LinkAccount;
}

describe('the claim of an unclaimed home', () => {
  it('comes from the claim link control gave, at the home’s own address (keeping peerId from control or #p=)', () => {
    expect(homeClaimTargetOf({ device: 'wb-home-1', claimUrl: `https://${HOST}/c/kxmprt` })).toEqual({
      device: 'wb-home-1',
      host: HOST,
      claim: 'kxmprt',
    });
    expect(
      homeClaimTargetOf({ device: 'wb-home-1', claimUrl: `https://${HOST}/c/kxmprt`, peerId: BOX }),
    ).toEqual({
      device: 'wb-home-1',
      host: HOST,
      claim: 'kxmprt',
      peerId: BOX,
    });
    expect(homeClaimTargetOf({ device: 'wb-home-1', claimUrl: `https://${HOST}/c/kxmprt#p=${BOX}` })).toEqual(
      {
        device: 'wb-home-1',
        host: HOST,
        claim: 'kxmprt',
        peerId: BOX,
      },
    );
  });

  it('is none for a link that isn’t a claim link', () => {
    expect(homeClaimTargetOf({ device: 'wb-home-1', claimUrl: null })).toBeNull();
    expect(homeClaimTargetOf({ device: 'wb-home-1', claimUrl: `https://${HOST}/homebox` })).toBeNull();
    expect(homeClaimTargetOf({ device: 'wb-home-1', claimUrl: 'not a link' })).toBeNull();
  });
});

describe('a Home box’s code of eight letters', () => {
  it('takes the letters however they were typed', () => {
    expect(homeLinkCodeOf(' abcd efgh ')).toEqual({ code: 'ABCD-EFGH' });
    expect(homeLinkCodeOf('ABCD-EFG')).toEqual({ problem: 'badCode' });
  });

  it('goes into the account only for a Home box: a Whombat’s code, or one without a kind, is Whombat’s', () => {
    expect(lookupIsHome({ kind: 'homebox' })).toBe(true);
    expect(lookupIsHome({ kind: 'whombat' })).toBe(false);
    expect(lookupIsHome({})).toBe(false);
  });
});

describe('waiting for the added Home box', () => {
  const clock = () => {
    let at = 0;
    return {
      now: () => at,
      sleep: async (ms: number) => {
        at += ms;
      },
    };
  };

  it('claims it once control gives its claim link (preserving peerId when control has it)', async () => {
    const answers = [
      accountWith({ state: 'starting', host: null }),
      accountWith({ claimUrl: `https://${HOST}/c/kxmprt`, peerId: BOX }),
    ];
    const got = await waitForHomeClaim({
      device: 'wb-home-1',
      load: async () => answers.shift() ?? accountWith({}),
      ...clock(),
    });
    expect(got).toEqual({
      kind: 'claim',
      target: { device: 'wb-home-1', host: HOST, claim: 'kxmprt', peerId: BOX },
    });
  });

  it('finds a Home box set up already in the person’s list', async () => {
    const got = await waitForHomeClaim({
      device: 'wb-home-1',
      load: async () => accountWith({ name: 'Linden Lane' }),
      ...clock(),
    });
    expect(got).toEqual({ kind: 'listed' });
  });

  it('says it is slow when the address never comes, and stops when the screen went', async () => {
    const slow = await waitForHomeClaim({
      device: 'wb-home-1',
      load: async () => accountWith({ state: 'starting', host: null }),
      ...clock(),
    });
    expect(slow).toEqual({ kind: 'slow' });
    const stopped = await waitForHomeClaim({
      device: 'wb-home-1',
      load: async () => accountWith({ state: 'starting', host: null }),
      live: () => false,
      ...clock(),
    });
    expect(stopped).toBe('stopped');
  });
});

describe('what the account’s Link teaches this phone’s list', () => {
  it('gives a home found by its address its device id, and a new address', () => {
    expect(ownHomesFromLink([kept()], [{ kind: 'homebox', device: 'wb-home-1', host: HOST }])).toEqual([
      kept({ device: 'wb-home-1' }),
    ]);
    const moved = ownHomesFromLink(
      [kept({ device: 'wb-home-1' })],
      [{ kind: 'homebox', device: 'wb-home-1', host: 'oak-row.whombat.app' }],
    );
    expect(moved).toEqual([kept({ device: 'wb-home-1', host: 'oak-row.whombat.app' })]);
  });

  it('leaves a record that knows it already, another box’s and a Whombat alone', () => {
    const known = kept({ device: 'wb-home-1' });
    expect(ownHomesFromLink([known], [{ kind: 'homebox', device: 'wb-home-1', host: HOST }])).toEqual([]);
    expect(ownHomesFromLink([kept()], [{ kind: 'whombat', device: 'wb-work-1', host: HOST }])).toEqual([]);
    expect(
      ownHomesFromLink(
        [kept({ device: 'wb-other' })],
        [{ kind: 'homebox', device: 'wb-home-1', host: HOST }],
      ),
    ).toEqual([]);
  });
});
