import { defaultCrypto } from '@libp2p/noise/crypto';
import type { KnownAppliance } from '@whombat/client/managed';
import { DEFAULT_WHOMBAT_IDENTITY } from '@whombat/client/unified';
import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { type BoxCrypto, createSecureBox, memoryBoxDeps, type SecureBox } from '../data/secureBox';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { preloadedStorage } from '../managed/stores';
import { phoneRegistry } from '../managed/usePhoneNotifications';
import { deferred } from '../test/deferred';
import { renderOnPhone } from '../test/render';
import { whombatIdentities } from '../ui/whombatIdentity';
import { useChannelChoices } from './channelChoices';

let box: SecureBox;
vi.mock('../data/secureBoxNative', () => ({ deviceBox: () => box }));
vi.mock('../managed/usePush', () => ({}));
vi.mock('../push/usePushVisit', () => ({}));
vi.mock('../push/previewMarks', () => ({}));
vi.mock('expo-notifications', () => ({}));
vi.mock('../managed/expoStores', () => {
  const files = new Map<string, string>();
  return {
    documentTextFile: (name: string) => ({
      read: () => files.get(name) ?? null,
      write: (value: string) => files.set(name, value),
      remove: () => files.delete(name),
    }),
  };
});

const studio: KnownAppliance = {
  device: 'dev_studio',
  peerId: 'peer-studio',
  orgId: 'org',
  name: 'Studio',
  enrolled: true,
  pinSource: 'claim',
  kitPending: false,
};
const lab = { ...studio, peerId: 'peer-lab', device: 'dev_lab' };
const empty = { collapsed: false, favouriteIds: [] };
const pinned = { collapsed: true, favouriteIds: ['cnv_general'] };

beforeEach(() => {
  box = createSecureBox(memoryBoxDeps(defaultCrypto as unknown as BoxCrypto));
});

async function openChoices() {
  let latest!: ReturnType<typeof useChannelChoices>;
  function Reader({ device, viewer }: { device: string; viewer: string }) {
    latest = useChannelChoices(device, viewer);
    return null;
  }
  const phone = await renderOnPhone();
  const open = async (record: KnownAppliance, viewer = 'acc_sam') => {
    const managed = { applianceId: record.device, appliancePeerId: record.peerId } as ManagedContextValue;
    await phone.rerender(
      <ManagedContext.Provider value={managed}>
        <Reader key={record.device} device={record.device} viewer={viewer} />
      </ManagedContext.Provider>,
    );
  };
  const choose = async () => {
    await act(async () => {
      latest.toggle('cnv_general');
      latest.toggle();
    });
  };
  return { open, choose, choices: () => latest, close: phone.unmount };
}

it('keeps Private beside an existing shared favourite only for this viewer and pin', async () => {
  const { open, choose, choices, close } = await openChoices();
  try {
    await open(studio);
    await choose();
    await open(lab);
    await open(studio);
    expect(choices().prefs).toEqual(pinned);
    await act(async () => choices().toggle(null));
    const stale = choices().toggle;
    await open(studio, 'acc_lee');
    await act(async () => stale(null));
    expect(choices().prefs).toEqual(empty);
    await open(lab);
    expect(choices().prefs).toEqual(empty);
    await open(studio);
    expect(choices().prefs).toEqual({ ...pinned, privateFavourite: true });
    await act(async () => choices().toggle(null));
    expect(choices().prefs).toEqual(pinned);
  } finally {
    await close();
  }
});

it('keeps choices through a Link directory change and forgets the pin even without a saved viewer', async () => {
  const registry = phoneRegistry(
    'owner',
    preloadedStorage({ read: () => null, write: vi.fn(), remove: vi.fn() }),
  );
  const choice = { icon: 'music', accent: 'teal' } as const;
  for (const record of [studio, lab]) {
    registry.put(record);
    whombatIdentities.set(record.peerId, choice);
  }
  const { open, choose, choices, close } = await openChoices();
  try {
    await open({ ...studio, device: studio.peerId });
    await choose();
    await open(studio);
    expect(choices().prefs).toEqual(pinned);
    await open(studio, 'acc_lee');
    expect(choices().prefs).toEqual(empty);
    await choose();
    await open(lab);
    expect(choices().prefs).toEqual(empty);
    await choose();
    registry.remove(studio.device);
    expect(whombatIdentities.get(studio.peerId)).toEqual(DEFAULT_WHOMBAT_IDENTITY);
    expect(whombatIdentities.get(lab.peerId)).toEqual(choice);
    registry.put(studio);
    await open(studio);
    expect(choices().prefs).toEqual(empty);
    await open(studio, 'acc_lee');
    expect(choices().prefs).toEqual(empty);
    await open(lab);
    expect(choices().prefs).toEqual(pinned);
    const stale = choices().toggle;
    await act(async () => registry.clear());
    expect(choices().prefs).toEqual(empty);
    expect(whombatIdentities.get(lab.peerId)).toEqual(DEFAULT_WHOMBAT_IDENTITY);
    await act(async () => stale('cnv_stale'));
    registry.put(lab);
    await open(lab);
    expect(choices().prefs).toEqual(empty);
  } finally {
    await close();
  }
});

it('drops pending reads and presses on a secure wipe and accepts fresh choices for the same viewer', async () => {
  const { open, choose, choices, close } = await openChoices();
  try {
    await open(studio);
    await choose();
    const stale = choices().toggle;
    await act(async () => box.wipe());
    expect(choices().prefs).toEqual(empty);
    await act(async () => stale('cnv_stale'));
    expect(choices().prefs).toEqual(empty);
    await choose();
    await open(lab);
    const late = deferred<unknown>();
    const read = box.load.bind(box);
    vi.spyOn(box, 'load').mockImplementationOnce(async (scope, name) => {
      const saved = await read(scope, name);
      await late.promise;
      return saved;
    });
    await open(studio);
    expect(choices().prefs).toBeUndefined();
    await act(async () => box.wipe());
    await act(async () => late.resolve(undefined));
    expect(choices().prefs).toEqual(empty);
    await choose();
    await open(lab);
    await open(studio);
    expect(choices().prefs).toEqual(pinned);
  } finally {
    await close();
  }
});

it('cannot reuse choices or presses from before a wipe while disconnected', async () => {
  const { open, choose, choices, close } = await openChoices();
  try {
    await open(studio);
    await choose();
    const stale = choices().toggle;
    await open(studio, '');
    await act(async () => box.wipe());
    const late = deferred<null>();
    vi.spyOn(box, 'load').mockReturnValueOnce(late.promise);
    await open(studio);
    expect(choices().prefs).toBeUndefined();
    await act(async () => late.resolve(null));
    await act(async () => stale('cnv_stale'));
    expect(choices().prefs).toEqual(empty);
  } finally {
    await close();
  }
});
