/** The two phone apps only navigate. The browser independently chooses what to share and checks the suggestion. */
import {
  type HomeThread,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHandoffWords,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { msg_dm_dusty_dusty_0913, msg_dm_dusty_mara_0912 } from '@whombat/fixtures';
import type { ReactNode } from 'react';
import { Linking } from 'react-native';
import { expect, it, vi } from 'vitest';
import { homeProductUrl } from '../managed/homeProductLink';
import { renderOnPhone } from '../test/render';
import { HomeAsk, HomeSuggestion } from './HomeQuestion';
import { HomeBoxHereProvider } from './here';
import { HomeWebHostProvider } from './questionHost';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/sheet', async () => {
  const { ScrollView } = await import('react-native');
  return {
    Sheet: ({ visible, children }: { visible?: boolean; children?: ReactNode }) =>
      visible ? children : null,
    SheetScrollView: ScrollView,
    useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
  };
});

it.each(['en', 'nl'])(
  'opens Home from an ordinary private Chat card without any search or review data (%s)',
  async (locale) => {
    const link = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const root = { ...msg_dm_dusty_mara_0912, card: null };
    const thread: HomeThread = {
      conversationId: root.conversationId,
      root,
      replies: [
        {
          ...msg_dm_dusty_dusty_0913,
          threadRootId: root.id,
          card: {
            kind: 'pill',
            tone: 'neutral',
            text: 'Whombat Home',
            homeConnector: { intent: 'start', query: 'Hue' },
          },
        },
      ],
    };
    const c = homeQuestionWords(locale).connector;
    const screen = await renderOnPhone(<HomeSuggestion thread={thread} />, { locale });
    try {
      expect(screen.texts()).toContain(c.intent.start);
      expect(screen.texts()).toContain(c.manual);
      expect(link).not.toHaveBeenCalled();
      await screen
        .buttons()
        .find((button) => button.label === c.open)
        ?.press();
      expect(link).toHaveBeenCalledWith(homeProductUrl());
      expect(homeProductUrl()).toMatch(/\/homebox$/);
    } finally {
      await screen.unmount();
      link.mockRestore();
    }
  },
);

it('hands only the current home and its Connectors path to the browser on a Home phone', async () => {
  const fake = createFakeHomeApp({ as: 'owner' });
  const app = homeAppApi(() => fake.session);
  const state = fake.connection.state();
  const entry = fake.entry();
  const name = homeBoxName(entry);
  const here = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'nl'),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: 'owner' as const,
    powers: homePowers('owner'),
    forget: vi.fn(),
  };
  const browser = vi.fn(async (_url: string) => ({ type: 'cancel' }));
  const read = vi.fn();
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <HomeWebHostProvider
        value={{
          origin: 'https://app.example.com',
          opener: { platform: 'ios', browser, system: vi.fn(), watch: vi.fn() },
        }}
      >
        <HomeAsk start={{ kind: 'connector', intent: 'resume', read, question: 'Hue beneden?' }} />
      </HomeWebHostProvider>
    </HomeBoxHereProvider>,
    { locale: 'nl' },
  );
  try {
    await screen.settle();
    await screen
      .buttons()
      .find((button) => button.label === homeQuestionWords('nl').ask)
      ?.press();
    expect(browser).not.toHaveBeenCalled();
    expect(screen.texts()).toContain(homeHandoffWords('nl').private);
    await screen
      .buttons()
      .find((button) => button.label === homeHandoffWords('nl').open)
      ?.press();
    expect(browser).toHaveBeenCalledWith(`https://app.example.com/homebox/${fake.box}/connectors`);
    expect(read).not.toHaveBeenCalled();
  } finally {
    await screen.unmount();
  }
});
