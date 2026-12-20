import { type KnownAppliance, knownSummaries, switcherRows } from '@whombat/client/managed';
import {
  channelGroups,
  channelGroupWords,
  listedWhombat,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import type { Channel } from '@whombat/core';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ManagedContext, type ManagedContextValue } from '../managed/context';
import { PreviewSendersContext, previewSenders } from '../push/previewSenders';
import { WhombatTag } from '../screens/inbox/WhombatTag';
import { renderOnPhone } from '../test/render';
import { WhombatButton } from '../ui/whombatButton';
import { useRowWhombats } from './AllChat';
import { ChatDestination, useChatBox } from './ChatDestination';
import { AllDataProvider } from './data';
import { type ChannelList, type InboxList, useAllData } from './dataContext';
import { GroupedChannels } from './GroupedChannels';
import { useInboxSources } from './inboxSources';
import { newChatHop } from './model';
import type { ScopeValue } from './scope';
import { WhoAnswers } from './WhoAnswers';

const env = vi.hoisted(() => ({ all: true, hop: vi.fn(), pool: [] as WhombatPoolSnapshot[] }));
vi.mock('./host', () => ({
  useAllOn: () => env.all,
  useAllWhombats: () => ({ on: env.all, hop: env.hop, leave: vi.fn() }),
  useAllSnapshots: () => env.pool,
}));
vi.mock('./scope', () => ({
  ForeignScope: () => null,
  RowScope: ({ children }: { children: ReactNode }) => children,
  useForeignHop: () => null,
  useScopeValue: () => null,
}));
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }));
vi.mock('../data/role', () => ({ useIsOwner: () => false, useManagesChannels: () => false }));
vi.mock('../data/BurrowProvider', () => ({
  useBurrowName: () => 'Burrow HQ',
  useBurrowBase: () => ({ mode: 'managed', slug: 'hq', people: { agent: { name: 'Dusty' } } }),
  useBurrowAgent: () => null,
}));
vi.mock('../data/secureBoxNative', () => ({ deviceBox: vi.fn() }));
vi.mock('../data/leaveUnsent', () => ({ leaveChecked: (go: () => void) => go() }));
vi.mock('../screens/ChatRoomScreen', () => ({}));
vi.mock('../screens/ChatInbox', () => ({}));
vi.mock('../navigation/hooks', () => ({}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/topRow', () => ({}));
vi.mock('../ui/newChatButton', () => ({}));
vi.mock('../ui/workingDot', () => ({ WorkingDot: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/swipeRow', () => ({}));
vi.mock('../ui/nativeMenu', () => ({}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (go: () => void) => go(), onDismissed: vi.fn() }),
}));

const name = 'Studio for the design and production of community events';
const first = `UWY56 · ${name}`;
const second = `M4E4H · ${name}`;
const a: KnownAppliance = {
  device: 'box-a',
  peerId: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  name,
  orgId: 'org',
  enrolled: true,
  pinSource: 'claim',
  kitPending: false,
};
const b = { ...a, device: 'box-b', peerId: '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur' };

function setup(all = true) {
  const saved = [a, b];
  const known = (device: string) => saved.find((box) => box.device === device);
  const previews = previewSenders(
    'phone',
    { get: known, list: () => saved },
    { get: () => undefined, list: () => [] },
  );
  const directory = knownSummaries(saved);
  const open = vi.fn();
  const managed = {
    applianceId: a.device,
    applianceName: name,
    appliancePeerId: a.peerId,
    orgId: a.orgId,
    whombats: { known, open, list: async () => directory },
  } as unknown as ManagedContextValue;
  env.all = all;
  env.pool = all
    ? saved.map((appliance) => ({
        ...listedWhombat({
          device: appliance.device,
          name: 'Burrow HQ',
          status: 'open',
          assistantName: 'Dusty',
        }),
        appliance,
        viewerRole: 'owner',
        burrowSlug: 'hq',
      }))
    : [];
  const page = (children: ReactNode) => (
    <PreviewSendersContext.Provider value={previews}>
      <ManagedContext.Provider value={managed}>
        <AllDataProvider>{children}</AllDataProvider>
      </ManagedContext.Provider>
    </PreviewSendersContext.Provider>
  );
  return { page, open, previews, directory, known };
}

function Destination() {
  const box = useChatBox(true);
  return box && <ChatDestination box={box} channel="general" />;
}

function InboxTags() {
  const data = useAllData();
  const inboxes = new Map([
    [a.device, { device: a.device, scope: null } as InboxList],
    [b.device, { device: b.device, scope: { device: b.device } } as InboxList],
  ]);
  const sources = useInboxSources(data && { ...data, inboxes });
  return Array.from(sources, ([device, { tag }]) => <WhombatTag key={device} source={tag} inline />);
}

function Groups() {
  const data = useAllData();
  const boxes = useRowWhombats(data);
  if (!data) return null;
  const channel = { name: 'general', id: 'cnv_general', unread: 0 } as Channel;
  const lists = data.devices.map(
    (device): ChannelList => ({
      device,
      channels: [channel],
      prefs: { collapsed: true, favouriteIds: [channel.id] },
      scope: device === data.mounted ? null : ({ device } as ScopeValue),
      failed: false,
      loading: false,
      refetch: vi.fn(),
      toggle: vi.fn(),
    }),
  );
  const channels = new Map(lists.map((list) => [list.device, list]));
  return <GroupedChannels boxes={boxes} data={{ ...data, channels, groups: channelGroups(lists) }} />;
}

it('keeps the pin visible on each heading and favourite, in Who answers and at the composer', async () => {
  const { page } = setup();
  const words = channelGroupWords('en');
  const w = unifiedWords('en').switcher;
  const phone = await renderOnPhone(
    page(
      <>
        <Groups />
        <WhoAnswers typed={() => 'Hello'} />
        <Destination />
      </>,
    ),
  );
  try {
    expect(phone.texts().filter((text) => text === 'S')).toHaveLength(6);
    for (const label of [first, second]) {
      expect(phone.texts().filter((text) => text === label)).toHaveLength(label === first ? 3 : 2);
      expect(phone.buttons().map((button) => button.label)).toContain(words.groupLabel(label, true));
      expect(phone.buttons().map((button) => button.label)).toContain(words.channelOn('general', label));
    }
    await phone
      .buttons()
      .find((button) => button.label.includes(w.agentOn('Dusty', first)))
      ?.press();
    await phone
      .buttons()
      .find((button) => button.label === w.agentOn('Dusty', second))
      ?.press();
    expect(env.hop).toHaveBeenCalledWith(b.device, newChatHop(), 'Hello');
    expect(env.pool.map((box) => box.name)).toEqual(['Burrow HQ', 'Burrow HQ']);
  } finally {
    await phone.unmount();
  }
});

it('matches a notification to the switcher with All off and passes only raw directory names back', async () => {
  const { page, open, previews, directory, known } = setup(false);
  const phone = await renderOnPhone(
    page(
      <>
        <WhombatButton />
        <Destination />
      </>,
    ),
  );
  try {
    expect(phone.texts()).toContain(first);
    await phone
      .buttons()
      .find((button) => button.label.includes(first))
      ?.press();
    expect(phone.texts()).toContain(second);
    expect(previews.records().map((box) => box.name)).toEqual([name, name]);
    await phone
      .buttons()
      .find((button) => button.label.includes(second))
      ?.press();
    expect(open).toHaveBeenCalledWith(directory[1]);
    expect(open.mock.calls[0]?.[0].name).toBe(name);

    // A real name that starts like a label still keeps its own initial after a rename.
    const renamed = 'ABCDE · Studio';
    const rows = switcherRows(knownSummaries([{ ...a, name: renamed }, b]), { current: a.device, known });
    await act(async () => previews.directory(rows));
    expect(phone.texts()).toContain(renamed);
    expect(phone.texts()).toContain('A');
    expect(phone.texts()).not.toContain(first);
  } finally {
    await phone.unmount();
  }
});

it('updates mixed Inbox and Automations tags when a rename resolves a duplicate', async () => {
  const { page, previews, known } = setup();
  const phone = await renderOnPhone(page(<InboxTags />));
  try {
    expect(phone.texts()).toEqual(['S', first, 'S', second]);
    const rows = switcherRows(knownSummaries([a, { ...b, name: 'Work' }]), { current: a.device, known });
    await act(async () => previews.directory(rows));
    expect(phone.texts()).toEqual(['S', name, 'W', 'Work']);
  } finally {
    await phone.unmount();
  }
});
