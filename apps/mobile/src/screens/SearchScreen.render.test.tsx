/**
 * Search when one of its reads fails: the settings and places it finds still show, with a calm note and Try again, and
 * Try again asks for the chat rooms again too (without them the chats are never read).
 */
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { searchCopy } from '../data/search';
import { renderOnPhone } from '../test/render';
import { SearchScreen } from './SearchScreen';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../ui/headers', () => ({
  BackBar: () => null,
  Screen: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@react-navigation/native', () => ({ StackActions: { popTo: vi.fn() } }));
vi.mock('../navigation/hooks', () => ({ openHref: vi.fn() }));
vi.mock('../all/host', () => ({ useAllOn: () => false }));
vi.mock('../settings/useSettingsFacts', () => ({ useSettingsPagesHere: () => ['notifications', 'look'] }));
vi.mock('../ui/places', () => ({
  PlacesButton: () => null,
  PLACE_ICONS: new Proxy({}, { get: () => () => null }),
  SHELL_TARGET: 44,
  useServerFacts: () => [],
}));

const copy = searchCopy('en');

describe('Search with a read that failed', () => {
  it('shows what the others found, says some is missing, and Try again reads the rooms again', async () => {
    let roomReads = 0;
    // The chat rooms can't be read; everything else answers.
    const reply = (url: string, answer: Response) => {
      if (!/\/chats(\?|$)/.test(url)) return answer;
      roomReads++;
      return new Response(JSON.stringify({ error: { code: 'internal', message: 'down' } }), { status: 500 });
    };
    const navigation = {
      canGoBack: () => true,
      goBack: vi.fn(),
      navigate: vi.fn(),
      setParams: vi.fn(),
      dispatch: vi.fn(),
    } as unknown as ComponentProps<typeof SearchScreen>['navigation'];
    const phone = await renderOnPhone(
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <SearchScreen
          route={{ key: 's', name: 'Search', params: { q: copy.notifications } }}
          navigation={navigation}
        />
      </BurrowProvider>,
      { inner: createFixtureFetch(), reply, open: true },
    );
    for (let i = 0; i < 4; i++) await phone.settle();
    const texts = phone.texts();
    expect(texts).not.toContain(copy.failedTitle);
    expect(texts).toContain(copy.groups.settings);
    expect(texts).toContain(copy.partial);
    const before = roomReads;
    expect(before).toBeGreaterThan(0);
    await phone
      .buttons()
      .find((b) => b.label === copy.retry)
      ?.press();
    await phone.settle();
    expect(roomReads).toBeGreaterThan(before);
  });
});
