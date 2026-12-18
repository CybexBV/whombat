/**
 * Players and screens on the phone (Home API 2.35), drawn in the light and the dark theme over a stand-in Home box for a
 * made-up home, Larkspur Lane: the card shows only from 2.35 and asks nothing before; each press is one request, sent
 * once, and a lost answer is said as unknown and never sent again; “Ask me” sends only after the person's yes, as a new
 * request; a player that isn't connected sends nothing. An automation's review chooses no grant length, grants the
 * review read and says when Home found the steps changed. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeDoForm,
  homeEditorChoices,
  homeMediaChoices,
  homeMediaNames,
  homeMediaWords,
} from '@whombat/client/home-box';
import {
  type HomeAppApi,
  homeMediaAccess,
  type MediaPlayerRow,
  type MediaReviewOutput,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { HomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { HomeMediaReviewCard } from './HomeMediaGrant';
import { MediaStepRows } from './HomeRuleEditorMedia';
import { HouseholdMedia } from './HouseholdMedia';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../../i18n', async (original) => ({
  ...(await original<typeof import('../../i18n')>()),
  useI18n: () => ({ rawLocale: locale.current }),
}));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeMediaWords('en');
const NW = homeMediaWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;

const SPEAKER: MediaPlayerRow = {
  player: 'lounge-speaker',
  device: 'lounge-speaker',
  name: 'Lounge speaker',
  room: 'lounge',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: new Date(Date.now() - 60_000).toISOString(),
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 20,
  muted: false,
  source: null,
  radio: null,
  screen: null,
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'allowed',
    acts: ['set_volume', 'step_volume', 'set_mute'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 60,
  },
};
const PROJECTOR: MediaPlayerRow = {
  ...SPEAKER,
  player: 'cinema-projector',
  device: 'cinema-projector',
  name: 'Cinema projector',
  room: 'cinema',
  kind: 'projector',
  power: 'standby',
  playback: 'idle',
  volume: null,
  may: { permission: 'ask', acts: ['display_power'], sources: [], presets: [], keys: [], maxVolume: 0 },
};
const PORCH: MediaPlayerRow = {
  ...SPEAKER,
  player: 'porch-speaker',
  device: 'porch-speaker',
  name: 'Porch speaker',
  room: 'porch',
  availability: 'offline',
  fresh: false,
};

const REVIEW = {
  status: 'review',
  subject: { rule: 'r_evening' },
  review: 'a'.repeat(64),
  family: 1,
  fanOut: 1,
  steps: [
    {
      index: 0,
      path: 'do.0',
      player: 'lounge-speaker',
      room: null,
      act: { kind: 'set_volume', percent: 30 },
      crossRoom: false,
      reaches: ['lounge-speaker'],
      problem: null,
    },
  ],
  blocks: false,
  grant: null,
} as MediaReviewOutput;

function homeBox({ lose = false } = {}) {
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'media') return { players: [SPEAKER, PROJECTOR, PORCH], groups: [], next: null };
      if (call === 'media.act') {
        // The connection went before an answer came.
        if (lose) throw new Error('connection closed');
        return { status: 'confirmed', request: input.request, player: input.player, again: false };
      }
      if (call === 'media.review') return REVIEW;
      if (call === 'media.grant') return { status: 'refused', why: 'stale' };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(app: HomeAppApi, { minor = 35, role = 'member', route = 'home_network' } = {}) {
  return {
    app,
    box: 'hb_larkspur',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `hp_ada|${role}|${route}`,
  } as HomeCamerasPlace;
}

const ROOMS = new Map([
  ['lounge', 'Lounge'],
  ['cinema', 'Cinema'],
  ['porch', 'Porch'],
]);

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function draw(theme: Theme, page: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>
    </ThemeProvider>,
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const pressable = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).find((n) => n.props.accessibilityLabel === label);

async function press(screen: Drawn, role: string, label: string) {
  const node = pressable(screen, role, label);
  if (!node || node.props.disabled)
    throw new Error(
      `no ${role} ${label}: ${roles(screen, role)
        .map((n) => `${n.props.accessibilityLabel}${n.props.disabled ? ' (off)' : ''}`)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
const acts = (sent: { call: string; input: Input }[]) => sent.filter((s) => s.call === 'media.act');
const of = (text: string, name: string) => `${text} · ${name}`;
const control = (name: string) => W.row.open.replace('{name}', name);

async function openPlayer(screen: Drawn, name: string) {
  await until(screen, () => pressable(screen, 'button', control(name)) !== undefined);
  await press(screen, 'button', control(name));
  await until(screen, () => hasId(screen, 'media-player'));
}

describe.each<Theme>(['light', 'dark'])('players and screens on the phone, %s', (theme) => {
  it('sends one press once with a request of its own, and says what came of it', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw(
      theme,
      <HouseholdMedia place={placeOf(app)} o={{ locale: 'en' }} rooms={ROOMS} />,
    );
    try {
      await openPlayer(screen, 'Lounge speaker');
      // Only what the speaker lists: no power.
      expect(pressable(screen, 'button', of(W.control.on, 'Lounge speaker'))).toBeUndefined();
      await press(screen, 'button', of(W.control.mute, 'Lounge speaker'));
      await until(screen, () => screen.texts().some((t) => t.includes('confirmed it')));
      await press(screen, 'button', of(W.control.louder, 'Lounge speaker'));
      await until(screen, () => acts(sent).length === 2);
      const [first, second] = acts(sent).map((s) => s.input);
      expect(first).toMatchObject({ act: { kind: 'set_mute', muted: true }, confirmed: false });
      expect(second).toMatchObject({ act: { kind: 'step_volume', direction: 'up', stepPct: 5 } });
      expect(first?.request).not.toBe(second?.request);
    } finally {
      await screen.unmount();
    }
  });

  it('asks before an “Ask me” player acts, and sends only the yes', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw(
      theme,
      <HouseholdMedia place={placeOf(app)} o={{ locale: 'en' }} rooms={ROOMS} />,
    );
    try {
      await openPlayer(screen, 'Cinema projector');
      await press(screen, 'button', of(W.control.on, 'Cinema projector'));
      await until(screen, () => hasId(screen, 'media-ask'));
      expect(acts(sent)).toEqual([]);
      await press(screen, 'button', W.control.askYes);
      await until(screen, () => acts(sent).length === 1);
      expect(acts(sent)[0]?.input).toMatchObject({
        act: { kind: 'display_power', on: true },
        confirmed: true,
      });
    } finally {
      await screen.unmount();
    }
  });

  it('says a lost answer as unknown, never sends it again, and sends nothing to a player that isn’t connected', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox({ lose: true });
    const screen = await draw(
      theme,
      <HouseholdMedia place={placeOf(app)} o={{ locale: 'en' }} rooms={ROOMS} />,
    );
    try {
      await openPlayer(screen, 'Lounge speaker');
      await press(screen, 'button', of(W.control.mute, 'Lounge speaker'));
      await until(screen, () => hasId(screen, 'media-lost'));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(acts(sent)).toHaveLength(1);
      await press(screen, 'button', W.control.close);
      await openPlayer(screen, 'Porch speaker');
      expect(hasId(screen, 'media-player-offline')).toBe(true);
      expect(pressable(screen, 'button', of(W.control.mute, 'Porch speaker'))?.props.disabled).toBe(true);
      expect(acts(sent)).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('grants the review read, for the length chosen, and says when Home found it changed', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const access = homeMediaAccess(
      { major: 2, minor: 35 },
      { role: 'owner', route: 'home_network', connected: true },
    );
    const screen = await draw(
      theme,
      <HomeMediaReviewCard
        app={app}
        box="hb_larkspur"
        subject={{ rule: 'r_evening' }}
        access={access}
        body={null}
        names={homeMediaNames([SPEAKER], [], (id) => ROOMS.get(id) ?? null)}
        o={{ locale: 'en' }}
      />,
    );
    try {
      await until(screen, () => hasId(screen, 'home-media-days'));
      expect(roles(screen, 'radio').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      expect(pressable(screen, 'button', W.review.grant)?.props.disabled).toBe(true);
      await press(screen, 'radio', W.review.d30);
      await press(screen, 'button', W.review.grant);
      await until(screen, () => hasId(screen, 'home-media-change-refused'));
      expect(sent.filter((s) => s.call === 'media.grant').map((s) => s.input)).toEqual([
        { subject: { rule: 'r_evening' }, reviewed: 'a'.repeat(64), days: 30 },
      ]);
      expect(screen.texts()).toContain(W.review.grantRefused.stale);
    } finally {
      await screen.unmount();
    }
  });
});

describe('who sees players on the phone', () => {
  it('shows nothing and asks nothing below 2.35', async () => {
    locale.current = 'en';
    const { app, sent } = homeBox();
    const screen = await draw(
      'light',
      <HouseholdMedia place={placeOf(app, { minor: 34 })} o={{ locale: 'en' }} rooms={ROOMS} />,
    );
    try {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(screen.texts()).not.toContain(W.title);
      expect(sent).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('speaks Dutch', async () => {
    locale.current = 'nl';
    const { app } = homeBox();
    const screen = await draw(
      'dark',
      <HouseholdMedia place={placeOf(app)} o={{ locale: 'nl' }} rooms={ROOMS} />,
    );
    try {
      await until(screen, () => screen.texts().includes(NW.title));
      await until(
        screen,
        () => pressable(screen, 'button', NW.row.open.replace('{name}', 'Porch speaker')) !== undefined,
      );
      await press(screen, 'button', NW.row.open.replace('{name}', 'Porch speaker'));
      await until(screen, () => screen.texts().includes(NW.control.offlineOne));
    } finally {
      await screen.unmount();
    }
  });
});

describe('a player step in the phone editor', () => {
  it('keeps a step on a player Home doesn’t list exactly as it is, and says so', async () => {
    locale.current = 'en';
    const changes: HomeDoForm[] = [];
    const choices = {
      ...homeEditorChoices([], [{ id: 'lounge', name: 'Lounge' }], [], []),
      media: homeMediaChoices([SPEAKER], [], (id) => ROOMS.get(id) ?? null),
    };
    const screen = await draw(
      'light',
      <MediaStepRows
        step={{
          do: 'media',
          player: 'attic-radio',
          act: { kind: 'remote_action', key: 'play' },
          room: 'attic',
        }}
        onChange={(step) => changes.push(step)}
        choices={choices}
        locale="en"
      />,
    );
    try {
      expect(hasId(screen, 'home-media-unknown')).toBe(true);
      expect(screen.texts()).toContain(W.editor.unknown);
      expect(screen.texts().some((t) => t.includes('attic-radio'))).toBe(true);
      expect(screen.texts()).toContain(W.keys.play);
      expect(changes).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });
});
