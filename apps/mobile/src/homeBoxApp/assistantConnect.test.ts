import type { HomeAgentCandidate } from '@whombat/client/home-box-app';
import { PasskeyCancelled, type PersonalSignInDeps } from '@whombat/client/managed';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  LINDEN,
  OFFICE,
  STUDIO,
  whombat,
} from '../../../../packages/client/src/homeBoxApp/fakeAgentWhombats';
import { phoneAssistantConnect } from './assistantConnect';
import type { HomeDevice } from './device';

const { signIn, open, loadKey } = vi.hoisted(() => ({ signIn: vi.fn(), open: vi.fn(), loadKey: vi.fn() }));
vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  signInWithPersonalPasskey: signIn,
}));
vi.mock('../managed/env', () => ({ loadEndpointKey: loadKey, PHONE_PLATFORM: 'android' }));
vi.mock('../managed/enrollSession', () => ({ openPhoneSession: open }));

const scope = { app: 'home' as const, only: [OFFICE], integration: [OFFICE] };
const candidate = {
  device: 'dev_office',
  name: 'Office',
  appliance: OFFICE,
  availability: 'closed',
} as HomeAgentCandidate;
const key = { peerId: 'phone-whombat-key' };
const list = { record: { appliances: [OFFICE, STUDIO, LINDEN] }, homeBoxes: [LINDEN] };
const put = vi.fn();
const device = {
  own: { list: () => [{ box: LINDEN }] },
  phoneName: () => 'Home phone',
  passkeys: { platform: {}, list: { put } },
} as unknown as HomeDevice;
const connect = phoneAssistantConnect({} as never, device, 'en');
const pick = () => connect(scope, candidate, new AbortController().signal);
beforeEach(() => {
  vi.resetAllMocks();
  loadKey.mockResolvedValue(key);
  signIn.mockImplementation(async (deps: PersonalSignInDeps) => {
    await deps.openEnroll({ appliance: OFFICE, host: null });
    return { list, outcomes: [{ kind: 'open', appliance: OFFICE, host: null }] };
  });
});

it.each(['owner', 'member'] as const)(
  'checks the private Chat only for an owner, then closes the session (%s)',
  async (role) => {
    const box = whombat({ device: 'dev_office', peer: OFFICE, role });
    const close = vi.fn();
    open.mockResolvedValueOnce({}).mockResolvedValueOnce({ ...box.session, close });
    const answer = await pick();
    expect(signIn).toHaveBeenCalledWith(
      expect.objectContaining({ scope, endpoint: expect.objectContaining({ peerId: key.peerId }) }),
      expect.anything(),
    );
    expect(open.mock.calls.map((c) => c[1])).toMatchObject(
      ['enroll', 'app'].map((channel) => ({ channel, key, peerId: OFFICE, directOnly: true })),
    );
    expect(put).toHaveBeenCalledExactlyOnceWith(list);
    expect(close).toHaveBeenCalledOnce();
    if (role === 'owner') {
      expect(answer).toMatchObject({
        kind: 'ready',
        pin: { device: 'dev_office', appliance: OFFICE, assistant: 'prn_dusty', account: 'acc_mara' },
      });
      expect(box.calls).toContain('chats.list');
    } else {
      expect(answer).toEqual({ kind: 'not_owner' });
      expect(box.calls).toEqual(['me.get']);
    }
  },
);

it('takes a passkey-only Whombat’s name from its owner membership', async () => {
  const box = whombat({ device: 'dev_office', peer: OFFICE });
  open.mockResolvedValueOnce({}).mockResolvedValueOnce({ ...box.session, close: vi.fn() });
  expect(
    await connect(
      scope,
      { ...candidate, device: null, name: OFFICE.slice(-8) },
      new AbortController().signal,
    ),
  ).toMatchObject({ kind: 'ready', pin: { name: 'Home', appliance: OFFICE, device: OFFICE } });
});

it('refreshes a renamed Whombat before allowing the old name to be saved', async () => {
  const updated = { ...list, names: [{ appliance: OFFICE, name: 'Workshop' }] };
  signIn.mockResolvedValueOnce({
    list: updated,
    outcomes: [{ kind: 'open', appliance: OFFICE, host: null }],
  });
  expect(await connect(scope, { ...candidate, device: null }, new AbortController().signal)).toEqual({
    kind: 'changed',
  });
  expect(put).toHaveBeenCalledWith(updated);
  expect(open).not.toHaveBeenCalled();
});

it('refuses broad scope, a different peer and a Home box before touching a key', async () => {
  for (const peer of [STUDIO, LINDEN]) {
    const target = { ...candidate, appliance: peer };
    expect(
      await connect(
        peer === LINDEN ? { ...scope, only: [peer], integration: [peer] } : scope,
        target,
        new AbortController().signal,
      ),
    ).toEqual({ kind: 'unexpected' });
  }
  expect(
    await connect({ ...scope, only: [OFFICE, STUDIO] }, candidate, new AbortController().signal),
  ).toEqual({ kind: 'unexpected' });
  expect(loadKey).not.toHaveBeenCalled();
});

it('never opens the app session after cancellation or a passkey that excludes the target', async () => {
  signIn
    .mockRejectedValueOnce(new PasskeyCancelled())
    .mockResolvedValueOnce({ list: { record: { appliances: [STUDIO] } }, outcomes: [] });
  await expect(pick()).rejects.toBeInstanceOf(PasskeyCancelled);
  expect(await pick()).toEqual({ kind: 'not_listed' });
  expect(open).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
});
