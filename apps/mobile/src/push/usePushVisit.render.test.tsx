import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AllWhombatsHost, useAllWhombats } from '../all/host';
import { deferred } from '../test/deferred';
import { usePushVisit } from './usePushVisit';
import { senderScope } from './visit';

const phone = vi.hoisted(() => ({
  focus: vi.fn(),
  wipe: new Set<() => void>(),
  load: vi.fn(async (_scope: string) => null as { endpoint: string; device: string; code: string } | null),
  token: vi.fn(async () => 'current-token'),
  leave: vi.fn((go: () => void) => go()),
}));
vi.mock('@react-native-community/netinfo', () => ({ default: { addEventListener: () => () => {} } }));
vi.mock('../managed/secureStore', () => ({
  secureStore: { get: async () => '1', set: vi.fn(), remove: vi.fn() },
}));
vi.mock('../navigation/hooks', () => ({ navigationRef: { isReady: () => false }, openAppUrl: vi.fn() }));
vi.mock('@whombat/client/session', async (original) => {
  const mod = await original<typeof import('@whombat/client/session')>();
  const snapshots: never[] = [];
  return {
    ...mod,
    createSessionPool: () => ({
      sync: vi.fn(),
      focus: phone.focus,
      close: vi.fn(),
      setConnectBackground: vi.fn(),
      subscribe: () => () => {},
      snapshots: () => snapshots,
    }),
  };
});
vi.mock('../data/secureBoxNative', () => ({
  deviceBox: () => ({
    onWipe: (cb: () => void) => {
      phone.wipe.add(cb);
      return () => phone.wipe.delete(cb);
    },
    load: phone.load,
  }),
}));
vi.mock('../data/leaveUnsent', () => ({ leaveChecked: phone.leave }));
vi.mock('../managed/nativePush', () => ({ expoNativePush: { token: phone.token } }));

function appliance(device: string, orgId = 'business'): KnownAppliance {
  return {
    device,
    peerId: device,
    orgId,
    accountId: 'local-account',
    name: device,
    enrolled: true,
    pinSource: 'add-link',
    kitPending: false,
  };
}
function registry(records: KnownAppliance[]) {
  return {
    list: () => records,
    lastUsed: () => records[0]?.device ?? null,
    get: (device: string) => records.find((row) => row.device === device),
  };
}
function tap(device: string) {
  return { kind: 'message', ref: 'a'.repeat(22), from: pushFromCode('current-token', device) };
}

describe('a notification visit above the active Whombat and All Whombats', () => {
  const office = appliance('office');
  const studio = appliance('studio');
  const cloud = registry([office, studio]);
  const joined = registry([appliance('member-peer', 'community')]);
  const base = {
    endpoint: 'phone',
    account: 'signed-in',
    cloud,
    joined,
    inJoined: false,
    starting: false,
    readAddress: async () => 'current-token',
  };
  let view: ReturnType<typeof usePushVisit>;
  let rendered: ReactTestRenderer;
  function App(props: Parameters<typeof usePushVisit>[0]) {
    view = usePushVisit(props);
    return null;
  }
  const draw = async (input: Partial<Parameters<typeof usePushVisit>[0]> = {}) => {
    await act(async () => {
      const node = <App {...base} {...input} />;
      if (rendered) rendered.update(node);
      else rendered = create(node);
    });
  };
  beforeEach(() => {
    vi.clearAllMocks();
    phone.load.mockResolvedValue(null);
    rendered = undefined as unknown as ReactTestRenderer;
  });
  afterEach(async () => {
    if (rendered) await act(async () => rendered.unmount());
  });

  it('keeps All Whombats on, lending the right session to a notification and returning it to the pool on Back', async () => {
    const records = {
      ...cloud,
      put: vi.fn(),
      setLastUsed: vi.fn(),
      saved: () => true,
      remove: vi.fn(),
      clear: vi.fn(),
    };
    const open = vi.fn();
    const seen = vi.fn();
    function Mode() {
      seen(useAllWhombats()?.on);
      return null;
    }
    function All() {
      view = usePushVisit({ ...base, cloud: records });
      return (
        <AllWhombatsHost
          registry={records}
          mounted={view.visit?.target.device ?? 'office'}
          storeKey="watch-all"
          connect={vi.fn()}
          open={open}
        >
          <Mode />
        </AllWhombatsHost>
      );
    }
    await act(async () => {
      rendered = create(<All />);
    });
    expect(seen).toHaveBeenLastCalledWith(true);
    expect(phone.focus).toHaveBeenLastCalledWith('office');
    await act(async () => view.receive(tap('studio')));
    expect(phone.focus).toHaveBeenLastCalledWith('studio');
    expect(seen).toHaveBeenLastCalledWith(true);
    await act(async () => view.visit?.back());
    expect(phone.focus).toHaveBeenLastCalledWith('office');
    expect(seen).toHaveBeenLastCalledWith(true);
    expect(open).not.toHaveBeenCalled();
    expect(records.setLastUsed).not.toHaveBeenCalled();
  });

  it('does not retarget a tap to a re-enrolment while waiting for the native token', async () => {
    const slow = deferred<string>();
    const records = [office, studio];
    await draw({ cloud: registry(records), joined: registry([]), readAddress: () => slow.promise });
    await act(async () => view.receive(tap('studio')));
    records[1] = { ...studio, accountId: 'replacement-person' };
    await act(async () => slow.resolve('current-token'));
    expect(view.visit).toBeNull();
  });

  it('keeps a cold tap through startup, retries just that item, and returns to the original selection', async () => {
    await draw({ starting: true, endpoint: null, account: null, cloud: null });
    await act(async () => view.receive(tap('studio')));
    expect(view.visit).toBeNull();
    await draw();
    expect(view.visit?.target).toEqual(studio);
    expect(cloud.lastUsed()).toBe('office');
    expect(phone.leave).toHaveBeenCalledTimes(1);
    await act(async () => view.visit?.show('offline'));
    expect(view.visit?.phase).toBe('offline');
    await act(async () => view.visit?.retry());
    expect(view.visit).toMatchObject({ attempt: 1, phase: 'pending', tap: tap('studio'), target: studio });
    await act(async () => view.visit?.back());
    expect(view.visit).toBeNull();
    expect(cloud.lastUsed()).toBe('office');
  });

  it('matches a joined member by the id returned to that phone, without a cloud sign-in', async () => {
    const scope = senderScope('member-peer', 'local-account');
    phone.load.mockImplementation(async (key) =>
      key === scope
        ? { endpoint: 'phone', device: 'registered-device', code: tap('registered-device').from }
        : null,
    );
    await draw({ cloud: null, account: null, inJoined: true, readAddress: async () => 'old-token' });
    await act(async () => view.receive(tap('registered-device')));
    expect(view.visit?.target.device).toBe('member-peer');
    expect(phone.token).toHaveBeenCalledOnce();
    expect(phone.leave).not.toHaveBeenCalled();
    await draw({ endpoint: 'other-phone', cloud: null, account: null, inJoined: true });
    expect(view.visit).toBeNull();
    await act(async () => view.receive(tap('registered-device')));
    expect(view.visit).toBeNull();
  });

  it('uses the saved sender code for a joined box only when a cold launch cannot reach the token service', async () => {
    const notice = tap('joined-device');
    phone.load.mockResolvedValue({ endpoint: 'phone', device: 'joined-device', code: notice.from });
    await draw({ cloud: null, account: null, inJoined: true, readAddress: async () => null });
    await act(async () => view.receive(notice));
    expect(view.visit?.target.device).toBe('member-peer');
    await act(async () => view.visit?.close());
    await draw({ cloud: null, account: null, inJoined: true, readAddress: async () => 'rotated' });
    phone.token.mockRejectedValueOnce(Error('offline'));
    await act(async () => view.receive(notice));
    expect(view.visit).toBeNull();
  });

  it('does not open a stale tap after a wipe, a new tap, an account change or forgetting the pin', async () => {
    const slow = deferred<string>();
    const readAddress = vi.fn(async () => 'current-token').mockImplementationOnce(() => slow.promise);
    await draw({ readAddress });
    await act(async () => view.receive(tap('studio')));
    await act(async () => {
      for (const wipe of phone.wipe) wipe();
    });
    await act(async () => view.receive(tap('office')));
    await act(async () => slow.resolve('current-token'));
    expect(view.visit?.target).toBe(office);
    const previous = view.visit;
    await act(async () => view.receive(tap('studio')));
    await act(async () => previous?.close());
    expect(view.visit?.target).toBe(studio);
    await draw({ cloud: registry([office]) });
    expect(view.visit).toBeNull();
    await draw();
    expect(view.visit).toBeNull();
    await act(async () => view.receive(tap('studio')));
    await draw({ account: 'someone-else' });
    expect(view.visit).toBeNull();
  });

  it('asks once about unsent messages and ignores an old confirmation after a different sign-in', async () => {
    const choices: Array<() => void> = [];
    phone.leave.mockImplementationOnce((go) => {
      choices.push(go);
    });
    await draw();
    await act(async () => view.receive(tap('studio')));
    await draw({ cloud: registry([office, studio]) });
    expect(phone.leave).toHaveBeenCalledOnce();
    expect(view.visit).toBeNull();
    await draw({ account: 'someone-else' });
    await act(async () => choices[0]?.());
    expect(view.visit).toBeNull();
  });

  it('never sends an unmarked tap to a guessed account or a stale code to the open Whombat', async () => {
    await draw();
    await act(async () => view.receive({ kind: 'message', ref: 'x'.repeat(22) }));
    expect(view.visit).toBeNull();
    await act(async () => view.receive(tap('retired')));
    expect(view.visit).toBeNull();
    expect(phone.leave).not.toHaveBeenCalled();
  });
});
