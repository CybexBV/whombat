/**
 * Search across All Whombats on the phone: what two Whombats find shows together, each result with its Whombat's name,
 * a result opens on its own Whombat, and Ask goes to the one Whombat the person picked.
 */

import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { unifiedWords } from '@whombat/client/unified';
import type { SearchAnswer, SearchResult } from '@whombat/core';
import type { ComponentProps, ReactNode } from 'react';
import { useEffect } from 'react';
import { Linking } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { searchCopy } from '../data/search';
import { renderOnPhone } from '../test/render';
import { useDisplayBoxes, WhombatNames } from '../ui/useWhombatNames';
import { whombatNames } from '../ui/whombatNames';
import type { BoxSearch, ReportSearch } from './searchReader';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  SheetScrollView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/whombatButton', () => ({
  Mark: () => null,
  useWhombatName: () => 'Home',
  whombatAccentColor: () => '#888888',
}));
vi.mock('../avatars/Avatars', () => ({ WhombatAvatar: () => null }));
vi.mock('./AllChat', () => ({ UnreachableLine: () => null }));
vi.mock('./host', () => ({ useAllOn: () => true }));
vi.mock('@react-navigation/native', () => ({ StackActions: { popTo: vi.fn() }, useIsFocused: () => true }));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../settings/useSettingsFacts', () => ({ useSettingsPagesHere: () => [] }));
vi.mock('../ui/places', () => ({
  PlacesButton: () => null,
  PLACE_ICONS: new Proxy({}, { get: () => () => null }),
  SHELL_TARGET: 44,
  useServerFacts: () => [],
}));
vi.mock('../data/role', () => ({ useIsOwner: () => true }));
vi.mock('../managed/context', () => ({ useManaged: () => ({ applianceId: 'box-a' }) }));

const LINDEN = '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH';
const BEACH = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';
const env = {
  passkeys: { get: vi.fn() },
  openRoute: vi.fn(),
  uiOrigin: 'https://app.example.com',
  choice: { subscribe: () => () => {}, on: vi.fn(() => false) },
  list: {
    get: () => ({
      record: { userHandle: 'mara', appliances: [LINDEN, BEACH] },
      homeBoxes: [LINDEN, BEACH],
      places: [
        { appliance: LINDEN, host: 'linden.example.com' },
        { appliance: BEACH, host: 'beach.example.com' },
      ],
    }),
    unlinked: () => [],
  },
};
vi.mock('./homeInboxEnv', () => ({ homeInboxEnv: () => env }));
const openHome = vi.fn();
vi.mock('../managed/homeProductLink', () => ({ openHomeProduct: openHome }));

const hops: { device: string; href: string }[] = [];
vi.mock('./scope', () => ({
  ForeignScope: ({ children }: { children: ReactNode }) => children,
  openHrefOn: (hop: ((target: unknown) => void) | null, href: string) => {
    hops.push({ device: hop ? 'box-b' : 'box-a', href });
  },
}));

function snapshot(device: string, name: string): WhombatPoolSnapshot {
  return {
    device,
    name,
    burrowSlug: device === 'box-a' ? 'home' : 'work',
    purpose: null,
    accent: 'amber' as never,
    isolationRisk: null as never,
    host: null,
    assistantName: 'Dusty',
    status: 'open',
    waitingCount: 0,
    unreadChatCount: 0,
    needsYou: [],
    conversations: [],
    homeChats: [],
    viewerRole: 'owner',
    updatedAt: null,
    error: null,
    focused: device === 'box-a',
  };
}

const BOXES = [snapshot('box-a', 'Home'), snapshot('box-b', 'Work')];
const DATA = {
  devices: ['box-a', 'box-b'],
  boxes: BOXES,
  mounted: 'box-a',
  chats: new Map(),
  inboxes: new Map(),
};
vi.mock('./dataContext', () => ({ useAllData: () => ({ ...DATA, boxes: useDisplayBoxes(DATA.boxes) }) }));

function result(id: string, snippet: string, createdAt: string): SearchResult {
  return {
    id,
    type: 'MESSAGE',
    where: 'Chat',
    authorId: 'p_1',
    snippet,
    citedAs: null,
    link: { type: 'run', number: 7 } as never,
    createdAt,
    status: null,
  } as SearchResult;
}

const searches: { device: string; q: string }[] = [];
const asks: { device: string; q: string }[] = [];
const READS: Record<string, Pick<BoxSearch, 'agent' | 'results'>> = {
  'box-a': { agent: 'Dusty', results: [result('msg_a', 'Backup of the photos', '2026-12-10T09:00:00Z')] },
  'box-b': { agent: 'Penny', results: [result('msg_b', 'Backup failed on the NAS', '2026-12-11T09:00:00Z')] },
};
vi.mock('./searchReader', () => ({
  BoxSearchReader: ({ device, q, report }: { device: string; q: string; report: ReportSearch }) => {
    useEffect(() => {
      searches.push({ device, q });
      const read = READS[device];
      if (!read) return;
      const answer: SearchAnswer = {
        id: `ans_${device}`,
        status: 'pending',
        text: '',
        citations: [],
        actions: [],
        durationMs: null,
      } as unknown as SearchAnswer;
      report(device, {
        device,
        q,
        results: q ? read.results : [],
        things: [],
        loading: false,
        failed: false,
        agent: read.agent,
        look: null,
        answer: null,
        scope: device === 'box-a' ? null : ({ hop: () => {} } as never),
        ask: async (question) => {
          asks.push({ device, q: question });
          return answer;
        },
        post: async () => {},
        retry: () => {},
      });
    }, [device, q, report]);
    useEffect(() => () => report(device, null), [device, report]);
    return null;
  },
}));

const { AllSearchScreen } = await import('./AllSearch');

const copy = searchCopy('en');
const w = unifiedWords('en').switcher;

beforeEach(() => {
  searches.length = 0;
  asks.length = 0;
  env.choice.on.mockReturnValue(false);
});

function search(q = '') {
  return renderOnPhone(
    <AllSearchScreen
      route={{ key: 's', name: 'Search', params: { q } }}
      navigation={{} as ComponentProps<typeof AllSearchScreen>['navigation']}
    />,
  );
}

describe('Search across All Whombats on the phone', () => {
  it('uses the same short pin on filters, results and Ask, even after filtering to one namesake', async () => {
    const name = 'Studio for the design and production of community events';
    const labels = whombatNames([
      { device: 'box-a', name, peerId: LINDEN },
      { device: 'box-b', name, peerId: BEACH },
    ]);
    const phone = await renderOnPhone(
      <WhombatNames.Provider value={labels}>
        <AllSearchScreen
          route={{ key: 's', name: 'Search', params: { q: 'backup' } }}
          navigation={{} as ComponentProps<typeof AllSearchScreen>['navigation']}
        />
      </WhombatNames.Provider>,
    );
    try {
      const first = `UWY56 · ${name}`;
      const second = `M4E4H · ${name}`;
      expect(phone.buttons().map((button) => button.label)).toContain(w.searchWhombat(first));
      expect(phone.buttons().find((button) => button.label.includes('NAS'))?.label).toContain(second);
      await phone
        .buttons()
        .find((button) => button.label === w.searchWhombat(second))
        ?.press();
      expect(phone.texts()).toContain(second);
      expect(phone.texts()).not.toContain('Backup of the photos');
      await phone
        .buttons()
        .find((button) => button.label === w.allSearchAsk('Penny', second))
        ?.press();
      expect(asks).toEqual([{ device: 'box-b', q: 'backup' }]);
    } finally {
      await phone.unmount();
    }
  });

  it('shows both Whombats’ chats tagged by Whombat, opens each on its own, and asks the picked one', async () => {
    const navigation = {
      canGoBack: () => true,
      goBack: vi.fn(),
      navigate: vi.fn(),
      setParams: vi.fn(),
      dispatch: vi.fn(),
    } as unknown as ComponentProps<typeof AllSearchScreen>['navigation'];
    const phone = await renderOnPhone(
      <AllSearchScreen
        route={{ key: 's', name: 'Search', params: { q: 'backup' } }}
        navigation={navigation}
      />,
    );
    await phone.settle();
    const texts = phone.texts();
    expect(texts).toContain(w.allSearchTitle);
    expect(texts).toContain(copy.groups.chats);
    // Newest first across both, each with its Whombat's name under it.
    const nas = texts.indexOf('Backup failed on the NAS');
    const photos = texts.indexOf('Backup of the photos');
    expect(nas).toBeGreaterThan(-1);
    expect(photos).toBeGreaterThan(nas);
    expect(texts.slice(nas, photos)).toContain('Work');
    expect(texts.slice(photos)).toContain('Home');

    // A result opens on its own Whombat.
    const buttons = phone.buttons();
    await buttons.find((b) => b.label.includes('NAS'))?.press();
    expect(hops.at(-1)?.device).toBe('box-b');
    await buttons.find((b) => b.label.includes('photos'))?.press();
    expect(hops.at(-1)?.device).toBe('box-a');

    // Ask goes to the open Whombat until the person picks another.
    expect(texts).toContain(w.agentOn('Dusty', 'Home'));
    expect(phone.buttons().some((b) => b.label === w.allSearchAsk('Dusty', 'Home'))).toBe(true);
    await phone
      .buttons()
      .find((b) => b.label.startsWith(`${w.agentOn('Dusty', 'Home')}.`))
      ?.press();
    await phone
      .buttons()
      .find((b) => b.label === w.agentOn('Penny', 'Work'))
      ?.press();
    await phone
      .buttons()
      .find((b) => b.label === w.allSearchAsk('Penny', 'Work'))
      ?.press();
    await phone.settle();
    expect(asks).toEqual([{ device: 'box-b', q: 'backup' }]);
    await phone.unmount();
  });

  it('only searches and asks the selected Whombat and clears its answer on a switch', async () => {
    const phone = await search();
    const press = async (label: string) => {
      const button = phone.buttons().find((b) => b.label === label);
      expect(button).toBeDefined();
      await button?.press();
    };
    expect(phone.buttons().some((b) => b.label.startsWith('Whombat Home'))).toBe(false);
    await press(w.searchWhombat('Work'));
    searches.length = 0;
    await act(async () => phone.all('TextInput')[0]?.props.onChangeText('backup'));
    expect(searches).toEqual([{ device: 'box-b', q: 'backup' }]);
    expect(phone.texts()).toContain('Backup failed on the NAS');
    expect(phone.texts()).not.toContain('Backup of the photos');
    await press(w.allSearchAsk('Penny', 'Work'));
    expect(asks).toEqual([{ device: 'box-b', q: 'backup' }]);
    const answer = () => phone.all('View').some((v) => v.props.testID === 'all-search-answer');
    expect(answer()).toBe(true);
    await press(w.searchWhombat('Home'));
    expect(answer()).toBe(false);
    expect(phone.texts()).toContain('Backup of the photos');
    await press(w.searchAll);
    expect(phone.texts()).toContain('Backup failed on the NAS');
    await phone.unmount();
  });

  it('offers just the enabled Home links, keeps edits local and hands off only the selected destination', async () => {
    env.choice.on.mockReturnValue(true);
    const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const phone = await search();
    const homes = phone.buttons().filter((b) => b.label.startsWith(w.searchHome('')));
    expect(homes).toHaveLength(2);
    expect(homes[0]?.label).not.toBe(homes[1]?.label);
    await homes[1]?.press();
    expect(phone.texts()).toContain(w.searchHomeIntro);
    searches.length = 0;
    const type = async (value: string) =>
      act(async () => phone.all('TextInput')[0]?.props.onChangeText(value));
    await type('energy');
    expect(phone.texts()).toContain(w.searchHomes);
    expect(phone.buttons().some((b) => b.label.startsWith('Ask '))).toBe(false);
    const energy = phone.buttons().filter((b) => b.label.startsWith('Energy,'));
    expect(energy).toHaveLength(1);
    await energy[0]?.press();
    expect(openURL).toHaveBeenCalledWith(`https://app.example.com/homebox/${BEACH}/energy`);
    await type('home');
    await phone
      .buttons()
      .find((b) => b.label.endsWith(', Whombat Home'))
      ?.press();
    expect(openHome).toHaveBeenCalledWith({ screen: 'box', box: BEACH });
    expect(searches).toEqual([]);
    await phone
      .buttons()
      .find((b) => b.label === w.searchAll)
      ?.press();
    expect(searches.filter((s) => s.q)).toEqual([]);
    expect(env.passkeys.get).not.toHaveBeenCalled();
    expect(env.openRoute).not.toHaveBeenCalled();
    openURL.mockRestore();
    await phone.unmount();
  });
});
