/**
 * Ask my Whombat about the move, on the phone: only owners and admins on a Home box that says where the move stands see
 * it; what goes is counts and Home's own reasons with the person's words, a screenshot only when they added one, and
 * nothing before they share. Words come from the catalog, so these check facts (labels, what Chat was sent).
 */
import {
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import type { ApplianceSession } from '@whombat/client/session';
import { DEFAULT_PREFERENCES } from '@whombat/core';
import { burrow, cnv_dm_dusty, DM_DUSTY_MESSAGES, dusty, mara } from '@whombat/fixtures';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { MoveAsk } from './MoveQuestion';

const hops = vi.hoisted(() => ({ run: vi.fn() }));
const chats = vi.hoisted(() => ({ sources: [] as unknown[] }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null, runHop: hops.run }));
vi.mock('./questionHost', () => ({ useHomeChats: () => chats.sources }));
// Home's own pages over the app close before the thread opens; drawn without navigation here.
vi.mock('./over', () => ({ homePagesOver: { close: vi.fn() } }));
vi.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: vi.fn(async () => ({
    canceled: false,
    assets: [{ uri: 'file:///picked.png', width: 1600, height: 900, fileName: 'IMG_0001.png' }],
  })),
}));
vi.mock('../data/photoUpload', () => ({
  prepareFinancePhoto: vi.fn(async () => ({
    uri: 'file:///cache/shot.jpg',
    name: 'IMG_0001.jpg',
    type: 'image/jpeg',
    size: 120_000,
  })),
}));
vi.mock('../data/uploadCopies', () => ({ releasePrepared: vi.fn() }));

const w = homeQuestionWords('en');
const m = w.move;
const PRIVATE = /Bedside|Bedroom|Attic|Mara|mk_|IMG_0001/;
const STATUS = {
  checked: '2026-12-16T09:30:00+01:00',
  broughtIn: { at: '2026-12-15T10:20:00+01:00', live: true, files: true },
  compatibility: { enabled: true, available: true, why: null, since: null, by: 'Mara Okafor' },
  totals: {
    things: 151,
    byState: { native: 118, connected: 14, read_only: 13, attention: 6 },
    withoutHomeAssistant: { keepsWorking: 118, partly: 0, stops: 33 },
    routines: { total: 42, home: 3, homeAssistant: 5, stay: 34, toCheck: 2 },
    review: { guesses: 4, suggestions: 7 },
  },
  readiness: { ready: false, blockers: [{ blocker: 'home_assistant_needed', count: 33 }] },
  rows: [],
  next: null,
};

function chat() {
  const sent: { text: string; homeQuestion?: { topic: string } }[] = [];
  const session = {
    state: () => ({
      status: 'open',
      info: {
        channel: 'app',
        account: { id: 'acc_mara' },
        appliance: { id: 'Mine' },
        endpointId: 'ep_phone',
        authzGeneration: 1,
      },
    }),
    async call(ep: { id: string }, input: { body: { text: string; homeQuestion: { topic: string } } }) {
      if (ep.id === 'me.get')
        return {
          status: 200,
          body: {
            account: {
              id: 'acc_mara',
              name: mara.name,
              email: 'mara@example.com',
              title: '',
              createdAt: burrow.createdAt,
            },
            preferences: DEFAULT_PREFERENCES,
            memberships: [
              {
                role: 'owner',
                burrowId: burrow.id,
                burrowSlug: burrow.slug,
                burrowName: burrow.name,
                principalId: mara.id,
              },
            ],
          },
        };
      if (ep.id === 'chats.list')
        return {
          status: 200,
          body: {
            chats: [
              {
                id: cnv_dm_dusty.id,
                title: dusty.name,
                unread: 0,
                lastAt: null,
                room: 'chat',
                default: true,
                homeAssistantId: dusty.id,
              },
            ],
          },
        };
      if (ep.id !== 'chats.start') throw new Error(ep.id);
      sent.push(input.body);
      const root = {
        ...DM_DUSTY_MESSAGES[0],
        authorId: mara.id,
        id: 'msg_move',
        text: input.body.text,
        threadRootId: null,
        card: {
          kind: 'pill',
          text: 'Whombat Home',
          tone: 'neutral',
          homeQuestion: input.body.homeQuestion.topic,
        },
      };
      return { status: 201, body: { conversation: cnv_dm_dusty, message: root } };
    },
  } as unknown as ApplianceSession;
  return { source: { name: 'Mine', device: 'Mine', owner: true, session }, sent };
}

async function draw(as: 'owner' | 'member') {
  const fake = createFakeHomeApp({ as });
  const before = fake.session.state();
  const way = (await fake.session.call('me', {})).ways.find((x) => x.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test session');
  vi.spyOn(fake.session, 'state').mockReturnValue({ ...before, route: 'own_link', way: way.way });
  const real = fake.session.call.bind(fake.session);
  vi.spyOn(fake.session, 'call').mockImplementation((async (name: string, input: unknown) =>
    name === 'migration.status' ? STATUS : real(name as never, input as never)) as never);
  const assistant = chat();
  chats.sources = [assistant.source];
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.connection.session());
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <MoveAsk start={{ kind: 'needs' }} />
    </HomeBoxHereProvider>,
  );
  const until = async (check: () => boolean, ms = 4000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check()).toBe(true);
  };
  const buttons = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button');
  const button = (label: string) => buttons().find((n) => n.props.accessibilityLabel === label);
  const press = async (label: string) => {
    const node = button(label);
    expect(node, label).toBeDefined();
    await act(async () => {
      node?.props.onPress?.({});
    });
  };
  const preview = () => screen.all('View').find((n) => n.props.testID === 'move-preview');
  const words = (node: ReturnType<typeof preview>) =>
    node
      ?.findAll((n) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string)
      .join('\n') ?? '';
  return { screen, assistant, button, press, until, preview, words };
}

afterEach(() => {
  vi.restoreAllMocks();
  hops.run.mockClear();
});

it('asks only with counts and an optional screenshot, and only once the person shares', async () => {
  const phone = await draw('owner');
  await phone.press(w.ask);
  await phone.until(() => !!phone.preview());
  const text = phone.words(phone.preview());
  expect(text).toContain('151');
  expect(text).not.toMatch(PRIVATE);
  expect(phone.assistant.sent).toHaveLength(0);
  await phone.press(m.picture.add);
  await phone.until(() => !!phone.button(m.picture.remove));
  expect(phone.screen.all('Image').some((n) => n.props.source?.uri === 'file:///cache/shot.jpg')).toBe(true);
  expect(phone.words(phone.preview())).toContain(m.follows);
  await phone.press(m.picture.remove);
  await phone.until(() => !phone.words(phone.preview()).includes(m.follows));
  await phone.until(() => phone.button(w.send)?.props.accessibilityState?.disabled === false);
  await phone.press(w.send);
  await phone.until(() => phone.assistant.sent.length === 1);
  expect(phone.assistant.sent[0]?.homeQuestion?.topic).toBe('device');
  expect(phone.assistant.sent[0]?.text).not.toMatch(PRIVATE);
  await phone.until(() => hops.run.mock.calls.length === 1);
});

it('shows nothing to a member', async () => {
  const phone = await draw('member');
  expect(phone.button(w.ask)).toBeUndefined();
});
