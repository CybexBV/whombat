/**
 * The owner's online accounts in Settings on the phone (Home API 2.35), drawn in the light and the dark theme over a
 * stand-in Home box that answers `online` and `online.set` for a made-up kitchen, Birch Row: an older Home box, an
 * admin and a Whombat's relay are never asked; the part says plainly that the Home box can't sign in yet; each change
 * names the revision the owner saw and is sent once; a refusal or a lost answer reads the accounts again and nothing is
 * sent again by itself; the add form picks nothing for the owner. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { fillWords, type HomeAppApi, homeOnlineWords } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import type { HomeBoxHere } from './here';
import { HomeOnlineAccountsPart, homeOnlineAccountsPartShown } from './OnlineAccountsPart';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../navigation/hooks', () => ({
  useAppNavigation: () => ({
    navigate: vi.fn(),
    goBack: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
    canGoBack: () => true,
  }),
}));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: locale.current }) }));
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeOnlineWords('en');
const NW = homeOnlineWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;

const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/* Birch Row, an invented home: one Home Connect account for the kitchen, signed in nowhere yet. */
const REFS = {
  online: '5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b',
  onlineAfter: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  kitchen: 'oa_7d2c9e4b1a6f3058',
} as const;
const KITCHEN = {
  account: REFS.kitchen,
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: ahead(90),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const LABEL = KITCHEN.label;

type Input = Record<string, unknown>;

function homeBox(
  set: (input: Input, n: number) => unknown = () => ({
    status: 'done',
    revision: REFS.onlineAfter,
    account: null,
  }),
) {
  const reads: Input[] = [];
  const sets: Input[] = [];
  let changed = false;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'online') {
        reads.push(input);
        return {
          status: 'accounts',
          revision: changed ? REFS.onlineAfter : REFS.online,
          on: false,
          accounts: [KITCHEN],
          providers: [{ provider: 'home_connect', offered: ['identify', 'monitor'], signIn: 'not_offered' }],
        };
      }
      if (call === 'online.set') {
        sets.push(input);
        const out = set(input, sets.length);
        changed = true;
        return out;
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, reads, sets };
}

function hereOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    minor = 35,
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat' | 'own_link';
    minor?: number;
  } = {},
): HomeBoxHere {
  const version = { major: 2, minor } as Version;
  return {
    box: 'box-a',
    name: 'Birch Row',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
}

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
  ['View', 'Pressable', 'ScrollView', 'Text', 'Switch'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const of = (action: string, label = LABEL) => fillWords(W.act.of, { action, label });

async function press(screen: Drawn, role: string, label: string) {
  const node = roles(screen, role).find((n) => n.props.accessibilityLabel === label && !n.props.disabled);
  if (!node)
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

const ready = (screen: Drawn) => until(screen, () => hasId(screen, `online-account-${REFS.kitchen}`));

beforeEach(() => {
  locale.current = 'en';
});

describe('who sees online accounts on the phone', () => {
  it('only the owner of a Home box from 2.35', () => {
    const { app } = homeBox();
    expect(homeOnlineAccountsPartShown(hereOf(app))).toBe(true);
    expect(homeOnlineAccountsPartShown(hereOf(app, { role: 'admin' }))).toBe(false);
    expect(homeOnlineAccountsPartShown(hereOf(app, { role: 'member' }))).toBe(false);
    expect(homeOnlineAccountsPartShown(hereOf(app, { minor: 34 }))).toBe(false);
  });
});

describe.each<Theme>(['light', 'dark'])('online accounts on the phone, %s', (theme) => {
  it('says the Home box can’t sign in yet and shows what the account may do', async () => {
    const { app, reads } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      expect(hasId(screen, 'online-sign-in')).toBe(true);
      expect(hasId(screen, 'online-status-needs_sign_in')).toBe(true);
      expect(hasId(screen, 'online-owner-only')).toBe(true);
      expect(roles(screen, 'button').some((n) => n.props.accessibilityLabel === of(W.act.revoke))).toBe(true);
      expect(roles(screen, 'button').some((n) => n.props.accessibilityLabel === of(W.act.forget))).toBe(
        false,
      );
      expect(reads).toEqual([{}]);
    } finally {
      await screen.unmount();
    }
  });

  it('asks nothing through a Whombat, and says where the accounts are', async () => {
    const { app, reads } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app, { route: 'whombat' })} />);
    try {
      await until(screen, () => hasId(screen, 'online-away-route'));
      expect(screen.texts()).toContain(W.access.route);
      expect(hasId(screen, `online-account-${REFS.kitchen}`)).toBe(false);
      expect(reads).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('draws nothing for an admin and asks nothing', async () => {
    const { app, reads } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app, { role: 'admin' })} />);
    try {
      await screen.settle();
      expect(hasId(screen, 'online-accounts')).toBe(false);
      expect(reads).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('switches the Home box’s online accounts on, once, at the revision read', async () => {
    const { app, sets } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      const toggle = screen.all('Switch').find((n) => n.props.testID === 'online-switch');
      expect(toggle?.props.accessibilityLabel).toBe(W.box.label);
      await act(async () => {
        toggle?.props.onValueChange?.(true);
      });
      await until(screen, () => hasId(screen, 'online-done'));
      expect(sets).toEqual([{ action: 'switch', revision: REFS.online, on: true }]);
    } finally {
      await screen.unmount();
    }
  });

  it('revokes after asking', async () => {
    const { app, sets } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', of(W.act.revoke));
      expect(hasId(screen, 'online-revoke')).toBe(true);
      expect(sets).toHaveLength(0);
      await press(screen, 'button', W.revoke.confirm);
      await until(screen, () => hasId(screen, 'online-done'));
      expect(sets).toEqual([{ action: 'revoke', revision: REFS.online, account: REFS.kitchen }]);
      expect(hasId(screen, 'online-revoke')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('a lost answer reads again and sends nothing again', async () => {
    const { app, sets, reads } = homeBox(() => {
      throw new Error('the line dropped');
    });
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', of(W.act.off));
      await until(screen, () => hasId(screen, 'online-lost') && reads.length > 1);
      expect(screen.texts()).toContain(W.lost);
      expect(sets).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('a stale refusal says so and the next press names the new revision', async () => {
    const { app, sets, reads } = homeBox((_, n) =>
      n === 1
        ? { status: 'refused', why: 'stale', revision: REFS.onlineAfter }
        : { status: 'done', revision: REFS.online, account: null },
    );
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', of(W.act.off));
      await until(screen, () => hasId(screen, 'online-refused') && reads.length > 1);
      expect(screen.texts()).toContain(W.refused.stale);
      await until(screen, () =>
        roles(screen, 'button').some(
          (n) => n.props.accessibilityLabel === of(W.act.off) && !n.props.disabled,
        ),
      );
      await press(screen, 'button', of(W.act.off));
      await until(screen, () => sets.length === 2);
      expect(sets[1]?.revision).toBe(REFS.onlineAfter);
    } finally {
      await screen.unmount();
    }
  });

  it('adds an account only once every part is picked, with nothing picked for the owner', async () => {
    const { app, sets } = homeBox();
    const screen = await draw(theme, <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', W.act.add);
      expect(roles(screen, 'checkbox').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      expect(roles(screen, 'radio').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      await press(screen, 'button', W.form.add);
      const shown = screen.texts().join(' | ');
      for (const what of ['scopes', 'days', 'budget'] as const) expect(shown).toContain(W.form.choose[what]);
      expect(sets).toHaveLength(0);
      // Only what the provider offers for reading can be asked for.
      expect(roles(screen, 'checkbox').map((n) => n.props.accessibilityLabel)).toEqual([
        W.scopes.identify,
        W.scopes.monitor,
      ]);
      const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.form.label);
      await act(async () => {
        field?.props.onChangeText?.('  Dishwasher  ');
      });
      await press(screen, 'checkbox', W.scopes.monitor);
      await press(screen, 'radio', W.days.d90);
      await press(screen, 'radio', W.form.budgets.low);
      await press(screen, 'button', W.form.add);
      await until(screen, () => sets.length === 1);
      expect(sets[0]).toEqual({
        action: 'create',
        revision: REFS.online,
        provider: 'home_connect',
        label: 'Dishwasher',
        scopes: ['monitor'],
        consentDays: 90,
        perDay: 100,
        perMinute: 2,
      });
    } finally {
      await screen.unmount();
    }
  });
});

describe('online accounts in Dutch', () => {
  it('reads in Dutch', async () => {
    locale.current = 'nl';
    const { app } = homeBox();
    const screen = await draw('light', <HomeOnlineAccountsPart here={hereOf(app)} />);
    try {
      await ready(screen);
      const texts = screen.texts();
      expect(texts).toContain(NW.title);
      expect(texts.join(' | ')).toContain(NW.signIn.title);
      expect(screen.all('Switch')[0]?.props.accessibilityLabel).toBe(NW.box.label);
    } finally {
      await screen.unmount();
    }
  });
});
