/**
 * Signing an online account in from Settings on the phone (Home API 2.42), in the light and the dark theme, over the
 * stand-in Home box and provider for Birch Row, an invented home: the owner at home sees Sign in only for a provider the
 * Home box offers; the form shows the allowed page as words with a button that opens it only when pressed, and the code
 * spelled out for a screen reader; nothing is checked until the owner presses Check now, and not before the Home box
 * allows; signing in closes the form and reads the accounts again; cancelling sends one cancel; a new session puts the
 * code away. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  fillWords,
  homeOnlineSignInWords,
  homeOnlineWords,
  type OnlineAccountRow,
} from '@whombat/client/home-box-app';
import { createFakeOnlineHome, FAKE_HOME_CONNECT_PAGE } from '@whombat/client/home-box-app/fake';
import { HOME_ONLINE_SIGN_IN_TICK, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { Linking } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import type { HomeBoxHere } from './here';
import { HomeOnlineAccountsPart } from './OnlineAccountsPart';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../navigation/appNavigation', () => ({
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
const S = homeOnlineSignInWords('en');
const NS = homeOnlineSignInWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
const START = Date.parse('2026-12-17T19:15:00Z');

/* Birch Row, an invented home: the kitchen's account, waiting for a sign-in. */
const KITCHEN: OnlineAccountRow = {
  account: 'oa_7d2c9e4b1a6f3058',
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: new Date(START + 90 * 86_400_000).toISOString(),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const LABEL = KITCHEN.label;

beforeEach(() => {
  locale.current = 'en';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ONLINE_SIGN_IN_TICK.ms = 10;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  HOME_ONLINE_SIGN_IN_TICK.ms = 1_000;
});

function hereOf(
  box: ReturnType<typeof createFakeOnlineHome>,
  route: 'home_network' | 'own_link' = 'home_network',
) {
  box.as({ route });
  const version = { major: 2, minor: 42 };
  return {
    box: 'box-a',
    name: 'Birch Row',
    role: 'owner',
    version,
    app: box.api,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
}

function page(theme: Theme, here: HomeBoxHere, qc = makeHomeBoxQueryClient()) {
  return (
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <QueryClientProvider client={qc}>
        <HomeOnlineAccountsPart here={here} />
      </QueryClientProvider>
    </ThemeProvider>
  );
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
const buttons = (screen: Drawn) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button');
const button = (screen: Drawn, label: string) =>
  buttons(screen).find((n) => n.props.accessibilityLabel === label);
const ready = (screen: Drawn, label: string) => {
  const node = button(screen, label);
  return !!node && !node.props.disabled;
};

async function press(screen: Drawn, label: string) {
  await until(screen, () => ready(screen, label));
  await act(async () => {
    button(screen, label)?.props.onPress?.({});
  });
  await screen.settle();
}

const signIn = fillWords(W.act.of, { action: S.act.signIn, label: LABEL });

async function codeShown(screen: Drawn) {
  await press(screen, signIn);
  await press(screen, S.act.start);
  await until(screen, () => hasId(screen, 'online-sign-in-code'));
}

describe.each<Theme>(['light', 'dark'])('signing in on the phone, %s', (theme) => {
  it('shows the allowed page and the code, checks only when asked, and signs in', async () => {
    const open = vi.spyOn(Linking, 'openURL');
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const screen = await renderOnPhone(page(theme, hereOf(box)));
    try {
      await codeShown(screen);
      const [userCode] = box.provider.open();
      if (!userCode) throw new Error('no code at the provider');
      expect(screen.all('Text').find((n) => n.props.testID === 'online-sign-in-page')?.props.children).toBe(
        FAKE_HOME_CONNECT_PAGE,
      );
      const code = screen.all('Text').find((n) => n.props.testID === 'online-sign-in-user-code');
      expect(code?.props.children).toBe(userCode);
      expect(code?.props.accessibilityLabel).toContain(`${[...userCode.slice(0, 4)].join(' ')},`);
      // The page opens only when the owner presses for it.
      expect(open).not.toHaveBeenCalled();
      await press(screen, fillWords(S.act.open, { host: 'api.home-connect.com' }));
      expect(open).toHaveBeenCalledWith(FAKE_HOME_CONNECT_PAGE);
      // Not before the Home box allows it, and nothing by itself while time passes.
      expect(ready(screen, S.act.check)).toBe(false);
      vi.setSystemTime(START + 5_000);
      await until(screen, () => ready(screen, S.act.check));
      expect(box.callsOf('online.signIn')).toHaveLength(1);
      await press(screen, S.act.check);
      await until(screen, () => hasId(screen, 'online-sign-in-pending'));
      box.provider.approve(userCode);
      vi.setSystemTime(START + 10_000);
      const reads = box.callsOf('online').length;
      await press(screen, S.act.check);
      await until(screen, () => hasId(screen, 'online-sign-in-outcome') && !hasId(screen, 'online-sign-in'));
      await until(
        screen,
        () => box.callsOf('online').length > reads && hasId(screen, 'online-status-active'),
      );
      expect(box.callsOf('online.signIn').map((i) => (i as { action: string }).action)).toEqual([
        'start',
        'check',
        'check',
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('cancelling sends one cancel and puts the code away', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const screen = await renderOnPhone(page(theme, hereOf(box)));
    try {
      await codeShown(screen);
      await press(screen, S.act.cancel);
      await until(
        screen,
        () => box.callsOf('online.signIn').length === 2 && !hasId(screen, 'online-sign-in'),
      );
      expect(box.callsOf('online.signIn')[1]).toMatchObject({ action: 'cancel' });
      expect(hasId(screen, 'online-sign-in-user-code')).toBe(false);
      await until(screen, () => screen.texts().includes(S.status.cancelled));
    } finally {
      await screen.unmount();
    }
  });

  it('a new session puts the code away and sends nothing', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const here = hereOf(box);
    const qc = makeHomeBoxQueryClient();
    const screen = await renderOnPhone(page(theme, here, qc));
    try {
      await codeShown(screen);
      await screen.rerender(page(theme, { ...here, state: { ...here.state } } as HomeBoxHere, qc));
      await until(
        screen,
        () => !hasId(screen, 'online-sign-in-user-code') && hasId(screen, 'online-sign-in-session'),
      );
      expect(box.callsOf('online.signIn')).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('through the box’s own Link says to sign in at home, and offers no button', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const screen = await renderOnPhone(page(theme, hereOf(box, 'own_link')));
    try {
      await until(screen, () => hasId(screen, 'online-sign-in-away'));
      expect(button(screen, signIn)).toBeUndefined();
      expect(screen.texts().join(' | ')).toContain(S.notice.away.title);
    } finally {
      await screen.unmount();
    }
  });
});

describe('signing in, in Dutch', () => {
  it('reads in Dutch', async () => {
    locale.current = 'nl';
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const screen = await renderOnPhone(page('light', hereOf(box)));
    try {
      await press(screen, fillWords(homeOnlineWords('nl').act.of, { action: NS.act.signIn, label: LABEL }));
      expect(screen.texts()).toContain(fillWords(NS.sheet.title, { label: LABEL }));
      expect(button(screen, NS.act.start)).toBeDefined();
    } finally {
      await screen.unmount();
    }
  });
});
