/** The cloud session at start (AP-920…AP-922), and your passkey's list when the account signed in here leaves. */
import {
  type ControlSession,
  createPersonalPasskeyListStore,
  type SyncStorage,
} from '@whombat/client/managed';
import { base64urlEncode } from '@whombat/protocol';
import {
  newPasskeyOwner,
  type PersonalPasskeyList,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { homeInboxTargets } from '../all/homeIssues';
import {
  accountOnPhone,
  awaitSession,
  CLOUD_SESSION_KEY,
  cloudSessionStore,
  keptSession,
  parseKeptSession,
  SESSION_CHECK_TIMEOUT_MS,
} from './cloudSession';
import type { SecretStore } from './keys';
import { createPersonalNudgeMemory } from './yourPasskey';

const SESSION: ControlSession = {
  account: { accountId: 'acc_1', email: 'mara@example.com', name: 'Mara' },
  orgs: [{ orgId: 'org_1', name: 'Lumio' }],
};

function memoryStore(fail: { get?: boolean; set?: boolean } = {}) {
  const values = new Map<string, string>();
  const store: SecretStore = {
    get: async (k) => {
      if (fail.get) throw new Error('locked');
      return values.get(k) ?? null;
    },
    set: async (k, v) => {
      if (fail.set) throw new Error('locked');
      values.set(k, v);
    },
    remove: async (k) => {
      values.delete(k);
    },
  };
  return { store: { ...store, set: vi.fn(store.set), remove: vi.fn(store.remove) }, values };
}

describe('the kept cloud session (AP-921)', () => {
  it('keeps the account and organizations, field by field: never a token', async () => {
    const withToken = { ...SESSION, token: 'secret', account: { ...SESSION.account, token: 'x' } };
    expect(keptSession(withToken as ControlSession)).toEqual(SESSION);
    const { store, values } = memoryStore();
    await cloudSessionStore(store).set(withToken as ControlSession);
    expect(values.get(CLOUD_SESSION_KEY)).not.toContain('secret');
    expect(await cloudSessionStore(store).get()).toEqual(SESSION);
  });

  it('writes only when it changed, and clears', async () => {
    const { store, values } = memoryStore();
    const kept = cloudSessionStore(store);
    expect(await kept.get()).toBeNull();
    await kept.set(SESSION);
    await kept.set({ ...SESSION });
    expect(store.set).toHaveBeenCalledTimes(1);
    await kept.set({ ...SESSION, orgs: [...SESSION.orgs, { orgId: 'org_2', name: 'Two' }] });
    expect(store.set).toHaveBeenCalledTimes(2);
    await kept.clear();
    await kept.clear();
    expect(values.has(CLOUD_SESSION_KEY)).toBe(false);
    expect(store.remove).toHaveBeenCalledTimes(1);
  });

  it('a session too large for the store is not kept, and the older one goes', async () => {
    const { store, values } = memoryStore();
    const kept = cloudSessionStore(store);
    await kept.set(SESSION);
    const many = Array.from({ length: 60 }, (_, i) => ({
      orgId: `org_${i}`,
      name: `Org ${i}`,
    }));
    await kept.set({ ...SESSION, orgs: many });
    expect(values.has(CLOUD_SESSION_KEY)).toBe(false);
  });

  it('a keystore that refuses keeps nothing and never throws', async () => {
    const { store } = memoryStore({ get: true, set: true });
    const kept = cloudSessionStore(store);
    expect(await kept.get()).toBeNull();
    await expect(kept.set(SESSION)).resolves.toBeUndefined();
  });

  it('reads only what it wrote', () => {
    expect(parseKeptSession(JSON.stringify(SESSION))).toEqual(SESSION);
    expect(parseKeptSession(null)).toBeNull();
    expect(parseKeptSession('{')).toBeNull();
    expect(parseKeptSession(JSON.stringify({ account: SESSION.account }))).toBeNull();
    expect(parseKeptSession(JSON.stringify({ ...SESSION, orgs: [{ orgId: '', name: 'n' }] }))).toBeNull();
    expect(
      parseKeptSession(JSON.stringify({ ...SESSION, account: { email: 'x@y.z', name: null } })),
    ).toBeNull();
  });
});

describe('control’s answer at start (AP-922)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('an answer in time is the answer; signed out is an answer too', async () => {
    const on = { answered: vi.fn(), unreachable: vi.fn() };
    awaitSession(Promise.resolve(null), on);
    await vi.advanceTimersByTimeAsync(0);
    expect(on.answered).toHaveBeenCalledWith(null);
    expect(on.unreachable).not.toHaveBeenCalled();
  });

  it('no answer in time is unreachable; a late answer still counts', async () => {
    let answer: (s: ControlSession) => void = () => {};
    const on = { answered: vi.fn(), unreachable: vi.fn() };
    awaitSession(new Promise((ok) => (answer = ok)), on);
    await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS);
    expect(on.unreachable).toHaveBeenCalledTimes(1);
    answer(SESSION);
    await vi.advanceTimersByTimeAsync(0);
    expect(on.answered).toHaveBeenCalledWith(SESSION);
  });

  it('a failure is unreachable once; nothing after it was stopped', async () => {
    const on = { answered: vi.fn(), unreachable: vi.fn() };
    awaitSession(Promise.reject(new Error('offline')), on);
    await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS);
    expect(on.unreachable).toHaveBeenCalledTimes(1);

    const later = { answered: vi.fn(), unreachable: vi.fn() };
    let answer: (s: ControlSession) => void = () => {};
    const stop = awaitSession(new Promise((ok) => (answer = ok)), later);
    stop();
    answer(SESSION);
    await vi.advanceTimersByTimeAsync(SESSION_CHECK_TIMEOUT_MS);
    expect(later.answered).not.toHaveBeenCalled();
    expect(later.unreachable).not.toHaveBeenCalled();
  });
});

/** A PeerId of the right form for a name. */
function peer(name: string): string {
  const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let body = '';
  for (let i = 0; body.length < 44; i++) body += base58[(name.charCodeAt(i % name.length) * (i + 7)) % 58];
  return `12D3KooW${body}`;
}

/** A person's signed list as a passkey sign-in keeps it: a Whombat and a home at its own address. */
function listOf(credentialId: string, whombat: string, home: string, host: string): PersonalPasskeyList {
  const owner = newPasskeyOwner();
  const record = signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId,
      userHandle: owner.userHandle,
      publicKey: base64urlEncode(new Uint8Array([1, 2, 3])),
      revision: 1,
      appliances: [whombat, home],
      sealedSeed: sealPasskeyOwner(owner.seed, new Uint8Array(32).fill(7), credentialId),
    },
    owner.seed,
  );
  return { record, places: [{ appliance: home, host }], homeBoxes: [home] };
}

describe('your passkey’s list when the account signed in here leaves', () => {
  const MARA = listOf('Y3JlZC1tYXJh', peer('work'), peer('linden'), 'linden.whombat.app');
  const SAM = listOf('Y3JlZC1zYW0', peer('shop'), peer('cabin'), 'cabin.whombat.app');

  /** The phone's one file for the list and the passkey nudge's Not now. */
  function phone() {
    const data = new Map<string, string>();
    const file: SyncStorage = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
    const list = createPersonalPasskeyListStore(file);
    const nudge = createPersonalNudgeMemory(file);
    const homes = () => homeInboxTargets(list.get(), list.unlinked()).map((t) => t.box);
    return { list, nudge, homes, account: accountOnPhone(list) };
  }

  it('signing out here takes it before anything is sent: the next account’s Inbox shows none of its homes', () => {
    const { list, nudge, homes, account } = phone();
    expect(account.seen('acc_mara')).toBeNull();
    list.put(MARA, [{ appliance: MARA.record.appliances[0] as string, kind: 'failed' }]);
    nudge.later('dev_work', 'endpoint');
    expect(homes()).toEqual(MARA.homeBoxes);

    account.signingOut();
    expect(list.get()).toBeNull();
    expect(list.unlinked()).toEqual([]);
    expect(account.seen(null)).toBeNull();
    // Someone else signs in by email or a computer's code.
    expect(account.seen('acc_sam')).toBeNull();
    expect(homes()).toEqual([]);
    // Only the list goes: what else this phone keeps in the same file stays.
    expect(nudge.shows('dev_work', 'endpoint')).toBe(false);
  });

  it('checks the saved account even when the first server answer wins the race at startup', () => {
    for (const next of [null, 'acc_sam']) {
      const { list, homes, account } = phone();
      list.put(MARA);
      expect(account.seen(next, 'acc_mara')).toBe(next ? 'another' : 'left');
      expect(homes()).toEqual([]);
      // The saved session belongs to startup only. A later sign-in must keep the new list.
      list.put(SAM);
      expect(account.seen('acc_sam', 'acc_mara')).toBeNull();
      expect(homes()).toEqual(SAM.homeBoxes);
    }
  });

  it('goes when control says the session ended, and when another account takes the phone', () => {
    const { list, homes, account } = phone();
    account.seen('acc_mara');
    list.put(MARA);
    expect(account.seen(null)).toBe('left');
    expect(homes()).toEqual([]);

    account.seen('acc_mara');
    list.put(MARA);
    expect(account.seen('acc_sam')).toBe('another');
    expect(list.get()).toBeNull();
  });

  it('keeps the whole list a passkey sign-in saved, for the person who made it', () => {
    const { list, homes, account } = phone();
    // A phone signed out at start: a passkey sign-in without an account keeps the list, and so does that person's
    // later sign-in to their account and control's answers for it.
    expect(account.seen(null)).toBeNull();
    list.put(MARA);
    expect(account.seen('acc_mara')).toBeNull();
    expect(account.seen('acc_mara')).toBeNull();
    expect(list.get()).toEqual(MARA);
    expect(homes()).toEqual(MARA.homeBoxes);

    // After a sign-out, the next person's own passkey sign-in keeps their whole list.
    account.signingOut();
    account.seen(null);
    list.put(SAM);
    expect(account.seen('acc_sam')).toBeNull();
    expect(list.get()).toEqual(SAM);
    expect(homes()).toEqual(SAM.homeBoxes);
  });
});
