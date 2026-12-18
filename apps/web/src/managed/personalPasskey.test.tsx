/**
 * Setting your passkey up here as a member of the Whombat (docs/decisions/one-passkey.md), in a browser the Whombat's person
 * may share: nothing at control, no backups, and the list this browser keeps is used or replaced only when the box
 * names its passkey as the member's.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakePeerId } from '@whombat/client/fake';
import {
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  type PersonalPasskeyList,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ME = 'acct_member';
const PEER = fakePeerId('home');
const BROWSER = fakePeerId('browser');

const ops = vi.hoisted(() => ({ passkeysList: vi.fn() }));
vi.mock('@whombat/client/session', async (original) => {
  const real = await original<typeof import('@whombat/client/session')>();
  return { ...real, sessionOps: { ...real.sessionOps, ...ops } };
});
const touch = vi.hoisted(() => ({ setUp: vi.fn(), bind: vi.fn() }));
vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  setUpPersonalPasskeyHere: touch.setUp,
  bindYourKey: touch.bind,
}));
// The page is app.whombat.com, where the person's setup would bind the passkey to the account at control.
vi.mock('@whombat/protocol/session', async (original) => ({
  ...(await original<typeof import('@whombat/protocol/session')>()),
  personalPasskeyRpIdFor: () => 'app.whombat.com',
}));

const { PERSONAL_LIST, usePersonalPasskeySetup } = await import('./personalPasskey');

const session = {
  state: () => ({ status: 'open', info: { account: { id: ME } } }),
} as never;

/** A signed list of the passkey `credentialId`, naming this Whombat. */
function listOf(credentialId: string): PersonalPasskeyList {
  const owner = newPasskeyOwner();
  const record = signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId,
      userHandle: owner.userHandle,
      publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      revision: 1,
      appliances: [PEER],
      sealedSeed: sealPasskeyOwner(owner.seed, new Uint8Array(32).fill(7), credentialId),
    },
    owner.seed,
  );
  return { record, places: [] };
}

/** A passkey the box names, for `accountId`. */
function boxKey(id: string, accountId = ME) {
  return { id, accountId, rpId: HOSTED_APP_RP_ID };
}

/** A control a careless caller might hand a member's setup anyway. */
function personsControl() {
  return {
    session: vi.fn(async () => ({ account: { accountId: 'acct_person' } })),
    setYourKey: vi.fn(async () => null),
  };
}

function memberSetup(extra: Record<string, unknown> = {}) {
  return renderHook(() =>
    usePersonalPasskeySetup({
      session,
      appliance: PEER,
      endpoint: BROWSER,
      member: true,
      ...extra,
    } as never),
  );
}

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('a member setting up their passkey here', () => {
  it('starts on make past a kept list of another passkey, and leaves that list as it was', async () => {
    const persons = listOf('cred_person');
    PERSONAL_LIST.put(persons);
    ops.passkeysList.mockResolvedValue({ passkeys: [boxKey('cred_member_old')] });
    const mine = listOf('cred_member');
    touch.setUp.mockResolvedValue({
      way: 'made',
      passkey: boxKey('cred_member'),
      list: mine,
      yourKeyBind: null,
    });
    const control = personsControl();
    const { result } = memberSetup({ control, armBackups: true, credentialId: 'cred_person' });
    await waitFor(() => expect(ops.passkeysList).toHaveBeenCalled());
    expect(result.current.way).toBe('make');

    await act(async () => {
      await result.current.run();
    });
    const asked = touch.setUp.mock.calls[0]?.[0];
    expect(asked).toMatchObject({ way: 'make', armBackups: false, list: null });
    expect(asked.credentialId).toBeUndefined();
    expect(asked.bindAccountId).toBeUndefined();
    // The person's list stays; nothing at control is read or written.
    expect(PERSONAL_LIST.get()?.record.credentialId).toBe('cred_person');
    expect(control.session).not.toHaveBeenCalled();
    expect(control.setYourKey).not.toHaveBeenCalled();
    expect(touch.bind).not.toHaveBeenCalled();
  });

  it('links with a kept list the box names as theirs, and keeps what the link answered', async () => {
    const mine = listOf('cred_member');
    PERSONAL_LIST.put(mine);
    ops.passkeysList.mockResolvedValue({
      passkeys: [boxKey('cred_member'), boxKey('cred_person', 'acct_person')],
    });
    const linked = listOf('cred_member');
    touch.setUp.mockResolvedValue({
      way: 'linked',
      passkey: boxKey('cred_member'),
      list: linked,
      yourKeyBind: null,
    });
    const { result } = memberSetup();
    await waitFor(() => expect(result.current.way).toBe('link'));

    await act(async () => {
      await result.current.run();
    });
    expect(touch.setUp.mock.calls[0]?.[0]).toMatchObject({ way: 'link', list: mine });
    expect(PERSONAL_LIST.get()?.record.userHandle).toBe(linked.record.userHandle);
  });

  it('links with their own kept list from another Whombat once they pick their passkey', async () => {
    // Made on another Whombat, so this box doesn't name it yet: it starts on make, and linking still carries the list.
    const mine = listOf('cred_member');
    PERSONAL_LIST.put(mine);
    ops.passkeysList.mockResolvedValue({ passkeys: [] });
    touch.setUp.mockResolvedValue({
      way: 'linked',
      passkey: boxKey('cred_member'),
      list: listOf('cred_member'),
      yourKeyBind: null,
    });
    const { result } = memberSetup();
    expect(result.current.way).toBe('make');
    act(() => result.current.again());
    await act(async () => {
      await result.current.run();
    });
    expect(touch.setUp.mock.calls[0]?.[0]).toMatchObject({ way: 'link', list: mine });
  });

  it('keeps their list when the browser had none', async () => {
    ops.passkeysList.mockResolvedValue({ passkeys: [] });
    const mine = listOf('cred_member');
    touch.setUp.mockResolvedValue({
      way: 'made',
      passkey: boxKey('cred_member'),
      list: mine,
      yourKeyBind: null,
    });
    const { result } = memberSetup();
    await waitFor(() => expect(ops.passkeysList).toHaveBeenCalled());
    await act(async () => {
      await result.current.run();
    });
    expect(PERSONAL_LIST.get()?.record.credentialId).toBe('cred_member');
  });
});
