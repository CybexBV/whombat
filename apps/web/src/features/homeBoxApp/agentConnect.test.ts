import { fakePeerId } from '@whombat/client/fake';
import type { ApplianceSummary, LinkAccount, LinkedBox } from '@whombat/client/managed';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noteWebHomeAgentReopen, takeWebHomeAgentReopen, webHomeAgentDirectory } from './agentConnect';

const STUDIO = fakePeerId('studio');
const OFFICE = fakePeerId('office');
const LINDEN = fakePeerId('linden');

const box = (device: string, peerId: string, extra: Partial<LinkedBox> = {}): LinkedBox => ({
  device,
  name: 'Studio',
  state: 'on',
  since: 1_765_000_000,
  graceEndsAt: null,
  label: null,
  host: null,
  lastSeenAt: 1_766_000_000,
  kind: 'whombat',
  peerId,
  ...extra,
});
const account = (boxes: LinkedBox[]) =>
  ({ plan: { trialAvailable: false, boxes: boxes.length }, boxes }) as unknown as LinkAccount;
const orgWhombat = (device: string, peer: string): ApplianceSummary => ({
  device,
  orgId: 'org_1',
  name: 'Office',
  state: 'claimed',
  contentPeerId: peer,
  lastSeenAt: null,
  revocationsPending: 0,
});

describe('the account’s Whombats for a home’s assistant page', () => {
  it('reads a personal account’s Whombat Link list, never its Home boxes', async () => {
    const control = {
      appliances: vi.fn(),
      linkAccount: vi.fn(async () =>
        account([box('dev_studio', STUDIO), box('dev_linden', LINDEN, { kind: 'homebox' })]),
      ),
    };
    const read = webHomeAgentDirectory(control);
    expect(await read?.()).toEqual([
      expect.objectContaining({ device: 'dev_studio', contentPeerId: STUDIO, state: 'claimed' }),
    ]);
    expect(control.appliances).not.toHaveBeenCalled();
  });

  it('reads an organization’s directory and its Link list together', async () => {
    const control = {
      appliances: vi.fn(async () => [orgWhombat('dev_office', OFFICE)]),
      linkAccount: vi.fn(async () => account([box('dev_studio', STUDIO)])),
    };
    const list = await webHomeAgentDirectory(control, 'org_1')?.();
    expect(list?.map((a) => a.device)).toEqual(['dev_office', 'dev_studio']);
    expect(control.appliances).toHaveBeenCalledWith('org_1');
  });

  it('has nothing to read without an organization or a Link list', async () => {
    const appliances = vi.fn(async () => [orgWhombat('dev_office', OFFICE)]);
    expect(webHomeAgentDirectory({ appliances })).toBeUndefined();
    expect((await webHomeAgentDirectory({ appliances }, 'org_1')?.())?.length).toBe(1);
  });

  it('fails when either list fails, so a broken list never reads as no Whombats', async () => {
    const brokenLink = {
      appliances: vi.fn(async () => [orgWhombat('dev_office', OFFICE)]),
      linkAccount: vi.fn(async () => {
        throw new Error('unavailable');
      }),
    };
    await expect(webHomeAgentDirectory(brokenLink, 'org_1')?.()).rejects.toThrow('unavailable');
    const brokenOrg = {
      appliances: vi.fn(async () => {
        throw new Error('unavailable');
      }),
      linkAccount: vi.fn(async () => account([])),
    };
    await expect(webHomeAgentDirectory(brokenOrg, 'org_1')?.()).rejects.toThrow('unavailable');
  });
});

describe('the note a home’s assistant page keeps across opening again after Connect', () => {
  const who = { home: LINDEN, person: 'prn_mara' };
  beforeEach(() => sessionStorage.clear());

  it('names no Whombat, and is read once by the same home and person', () => {
    noteWebHomeAgentReopen(who, 1_000);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(STUDIO);
    expect(takeWebHomeAgentReopen({ ...who, person: 'prn_other' }, 2_000)).toBe(false);
    expect(takeWebHomeAgentReopen({ ...who, home: OFFICE }, 2_000)).toBe(false);
    expect(takeWebHomeAgentReopen(who, 2_000)).toBe(true);
    expect(takeWebHomeAgentReopen(who, 2_000)).toBe(false);
  });

  it('forgets a stale note, and drops an older page’s note naming a Whombat to pick unread', () => {
    noteWebHomeAgentReopen(who, 0);
    expect(takeWebHomeAgentReopen(who, 5 * 60_000)).toBe(false);
    expect(sessionStorage.length).toBe(0);
    sessionStorage.setItem(
      'whombat:home-agent-connected',
      JSON.stringify({ box: LINDEN, appliance: STUDIO, at: 0 }),
    );
    expect(takeWebHomeAgentReopen(who, 1)).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it('reads a broken note as none', () => {
    sessionStorage.setItem('whombat:home-agent-reopen', '{');
    expect(takeWebHomeAgentReopen(who)).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });
});
