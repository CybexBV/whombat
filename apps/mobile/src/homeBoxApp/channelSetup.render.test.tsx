/**
 * Channels and local devices on the phone (Home API 2.25), drawn in the light and the dark theme over a stand-in Home
 * box that answers `devices.channels` and `push.setup` for a made-up home: only the owner at home or on the box's own
 * Link is asked; a writer choice and a push change are previewed, then confirmed once with the preview's token, which
 * never shows; a lost confirmation goes again with the same request; a change that doesn't fit has nothing to confirm.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeAppApi, homeChannelsWords, homePushWords } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import { ChannelReview } from './ChannelSetupPage';
import type { HomeBoxHere } from './here';
import { PushSetup } from './PushSetupParts';
import type { SetupCtx } from './setupParts';

const nav = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: vi.fn(),
  push: vi.fn(),
  setParams: vi.fn(),
  canGoBack: () => true,
}));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true, useNavigation: () => nav }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// The pages' frame (back bar and scrolling) is every settings page's; drawn here as its title and parts alone.
vi.mock('../settings/SettingsPageFrame', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, null, title), children),
  };
});
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text } = await import('react-native');
  return {
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const CW = homeChannelsWords('en');
const PW = homePushWords('en');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;
const V25 = { major: 2, minor: 25 } as Version;
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const now = () => new Date(Date.now() - 1000).toISOString();

/* A made-up home, Rowan Yard: one lamp found twice over Matter, a held routine, a broker and an ESPHome node. */

const REV = 4;
const PUSH_REV = 9;
const READ = '2026-12-17T08:30:00+01:00';
const fresh = { availability: 'available', at: READ } as const;
const REF = {
  tie: 'pt_rowanlampaaaaaaa',
  rule: 'hr_rowanlampaaaaaaa',
  broker: 'pc_rowanbrokeraaaaa',
  node: 'pn_rowannodeaaaaaaa',
  key: 'pk_rowankeyaaaaaaaa',
  keyNext: 'pk_rowankeybbbbbbbb',
  heater: 'pd_rowanheateraaaaa',
  door: 'pd_rowandooraaaaaaa',
} as const;
const TOKEN = { writer: '7b3d'.repeat(16), push: '91c5'.repeat(16) } as const;

const channelSummary = (revision = REV) => ({
  revision,
  checked: now(),
  values: 5,
  writes: 2,
  readOnly: 1,
  inferred: 0,
  secondary: 0,
  unavailable: 0,
  stale: 0,
  ties: { waiting: 1, lapsed: 0, chosen: 0 },
  held: 1,
});
const claimant = (device: string, name: string) =>
  ({ device, name, room: 'shed', protocol: 'matter', values: 1, availability: 'available' }) as const;
const tie = {
  tie: REF.tie,
  scope: 'radio',
  state: 'waiting',
  lapsed: false,
  claimants: [claimant('shed-lamp', 'Shed lamp'), claimant('shed-lamp-2', 'Shed lamp (found again)')],
  values: 2,
  rules: 1,
  chosen: null,
};
const writerSaved = (request: unknown, again = false) => ({
  status: 'saved',
  request,
  again,
  tie: { ...tie, state: 'chosen', chosen: { device: 'shed-lamp', by: 'Noor Haddad', at: READ } },
  summary: { ...channelSummary(REV + 1), ties: { waiting: 0, lapsed: 0, chosen: 1 } },
});

const pushSummary = (revision = PUSH_REV) => ({
  revision,
  checked: now(),
  connections: [
    {
      connection: REF.broker,
      name: 'Loft broker',
      state: 'connected',
      since: READ,
      sessions: 1,
      candidates: 2,
      endpoints: 0,
    },
  ],
  nodes: 1,
  keys: 2,
  capacity: { mqtt: { endpoints: 0, max: 48 }, esphome: { endpoints: 0, max: 48, nodes: 1, nodesMax: 32 } },
  candidates: { ready: 1, unsupported: 0, ambiguous: 1, native_route: 0, unavailable: 0, changed: 0 },
  endpoints: { live: 0, waiting: 0, stopped: 0 },
});
const candidate = (ref: string, name: string, status: 'ready' | 'ambiguous', canWrite: boolean) => ({
  candidate: ref,
  family: 'mqtt',
  connection: REF.broker,
  node: null,
  name,
  type: 'switch',
  unit: null,
  canWrite,
  status,
  unsupported: [],
  unsupportedMore: 0,
  fresh,
  endpoint: null,
  seen: READ,
});
const pushPreview = (change: unknown, fits: boolean) => ({
  status: 'preview',
  revision: PUSH_REV,
  change,
  fits,
  ...(fits ? { confirm: TOKEN.push, expires: soon() } : {}),
  capacity: {
    mqtt: { endpoints: fits ? 1 : 49, max: 48 },
    esphome: { endpoints: 0, max: 48, nodes: 1, nodesMax: 32 },
  },
  nodes: [],
  endpoints: [
    {
      candidate: REF.heater,
      endpoint: null,
      family: 'mqtt',
      name: 'Shed heater',
      effect: 'add',
      write: 'ask',
    },
  ],
  endpointsMore: 0,
  rules: [],
  rulesMore: 0,
});

type Input = { action: string; request?: string; confirm?: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: (Input & { call: string })[] = [];
  const channels: Record<string, Answer> = {
    summary: () => ({ status: 'summary', summary: channelSummary() }),
    ties: () => ({ status: 'ties', revision: REV, ties: [tie], next: null }),
    approvals: () => ({
      status: 'approvals',
      revision: REV,
      approvals: [
        {
          rule: REF.rule,
          name: 'Shed lamp at dusk',
          values: [{ value: 'shed-lamp.on', scene: null, why: 'writer_unconfirmed' }],
          valuesMore: 0,
          next: ['choose_writer', 'check_rule'],
        },
      ],
      next: null,
    }),
    channels: () => ({ status: 'channels', revision: REV, rows: [], next: null }),
    'writer.preview': () => ({
      status: 'preview',
      tie: REF.tie,
      revision: REV,
      choose: { kind: 'confirm', device: 'shed-lamp' },
      confirm: TOKEN.writer,
      expires: soon(),
      values: [
        { value: 'shed-lamp.on', device: 'shed-lamp', gang: null, before: 'tie', after: 'chosen' },
        { value: 'shed-lamp-2.on', device: 'shed-lamp-2', gang: null, before: 'tie', after: 'not_chosen' },
      ],
      valuesMore: 0,
      rules: [{ rule: REF.rule, name: 'Shed lamp at dusk', effect: 'held', values: 1 }],
      rulesMore: 0,
    }),
    'writer.confirm': (input) => writerSaved(input.request),
  };
  const push: Record<string, Answer> = {
    summary: () => ({ status: 'summary', summary: pushSummary() }),
    nodes: () => ({
      status: 'nodes',
      revision: PUSH_REV,
      nodes: [
        {
          node: REF.node,
          name: 'shed-node',
          state: 'connected',
          key: { key: REF.key, name: 'Shed node key', state: 'current' },
          since: READ,
          capacity: { node: REF.node, entities: 0, max: 48 },
          candidates: 0,
        },
      ],
      next: null,
    }),
    keys: () => ({
      status: 'keys',
      revision: PUSH_REV,
      keys: [
        { key: REF.key, name: 'Shed node key', node: REF.node, added: READ },
        { key: REF.keyNext, name: 'Shed node key, new', node: null, added: READ },
      ],
      next: null,
    }),
    candidates: () => ({
      status: 'candidates',
      revision: PUSH_REV,
      candidates: [
        candidate(REF.heater, 'Shed heater', 'ready', true),
        candidate(REF.door, 'Shed door', 'ambiguous', false),
      ],
      next: null,
    }),
    endpoints: () => ({ status: 'endpoints', revision: PUSH_REV, endpoints: [], next: null }),
    preview: (input) => pushPreview(input.change, true),
    confirm: (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      summary: pushSummary(PUSH_REV + 1),
    }),
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, ...input });
      const answer =
        over[`${call} ${input.action}`] ?? (call === 'push.setup' ? push : channels)[input.action];
      if (!answer) throw new Error(`unexpected ${call} ${input.action}`);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function ctxOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    version = V25,
    locale = 'en',
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat' | 'own_link';
    version?: Version;
    locale?: string;
  } = {},
): SetupCtx {
  const here = {
    box: 'box-r',
    name: 'Rowan Yard',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
  return { here, o: { locale, timeZone: 'Europe/Amsterdam' }, cw: homeChannelsWords(locale) };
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
  ['View', 'Pressable', 'ScrollView', 'Text'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const pressables = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);

/** Presses what a person would by its role and spoken label. */
async function press(screen: Drawn, role: string, label: string | ((l: string) => boolean)) {
  const node = pressables(screen, role).find(
    (n) =>
      !n.props.disabled &&
      (typeof label === 'string'
        ? n.props.accessibilityLabel === label
        : label(String(n.props.accessibilityLabel))),
  );
  if (!node)
    throw new Error(
      `no ${role} ${String(label)}: ${pressables(screen, role)
        .map((n) => n.props.accessibilityLabel)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}

const confirms = (sent: Input[]) =>
  sent.filter((s) => s.action === 'writer.confirm' || s.action === 'confirm');
const noToken = (screen: Drawn) => {
  const shown = screen.texts().join(' | ');
  for (const t of Object.values(TOKEN)) expect(shown).not.toContain(t);
};

describe('who is asked', () => {
  it('never asks an older Home box, an admin, or through a Whombat', async () => {
    const cases = [
      { version: { major: 2, minor: 24 } as Version, why: 'older' },
      { role: 'admin' as const, why: 'role' },
      { route: 'whombat' as const, why: 'route' },
    ];
    for (const { why, ...o } of cases) {
      const { app, sent } = homeBox();
      const screen = await draw('light', <ChannelReview ctx={ctxOf(app, o)} />);
      try {
        await until(screen, () => hasId(screen, `home-setup-channels-${why}`));
        expect(sent).toEqual([]);
      } finally {
        await screen.unmount();
      }
    }
  });

  it('asks the owner on the box’s own Link', async () => {
    const { app } = homeBox();
    const screen = await draw('light', <PushSetup ctx={ctxOf(app, { route: 'own_link' })} />);
    try {
      await until(screen, () => hasId(screen, `home-push-candidate-${REF.heater}`));
    } finally {
      await screen.unmount();
    }
  });
});

describe.each<Theme>(['light', 'dark'])('channels and local devices on the phone, %s', (theme) => {
  it('previews a writer and confirms it once with the preview’s token, never shown', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <ChannelReview ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-channels-choose-shed-lamp'));
      await press(screen, 'button', (l) => l.endsWith(': Shed lamp'));
      await until(screen, () => hasId(screen, 'home-setup-preview-writer'));
      noToken(screen);
      await press(screen, 'button', CW.preview.confirm);
      await until(screen, () => hasId(screen, 'home-setup-saved-saved'));
      // What it came to is said as it appears.
      const outcome = screen.all('View').find((n) => n.props.testID === 'home-setup-saved-saved');
      expect(outcome?.props.accessibilityLiveRegion).toBe('polite');
      expect(confirms(sent)).toEqual([
        expect.objectContaining({ call: 'devices.channels', confirm: TOKEN.writer }),
      ]);
      expect(hasId(screen, 'home-setup-confirm')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('tries a lost confirmation again with the same request and token', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'devices.channels writer.confirm': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return writerSaved(input.request, true);
      },
    });
    const screen = await draw(theme, <ChannelReview ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-channels-choose-shed-lamp'));
      await press(screen, 'button', (l) => l.endsWith(': Shed lamp'));
      await until(screen, () => hasId(screen, 'home-setup-confirm'));
      await press(screen, 'button', CW.preview.confirm);
      await until(screen, () => hasId(screen, 'home-setup-try-again'));
      const lost = screen.all('View').find((n) => n.props.testID === 'home-setup-lost');
      expect(lost?.findAll((n) => n.props.accessibilityLiveRegion === 'polite').length).toBeGreaterThan(0);
      await press(screen, 'button', CW.outcome.tryAgain);
      await until(screen, () => hasId(screen, 'home-setup-saved-again'));
      const [first, again] = confirms(sent);
      expect(again?.request).toBe(first?.request);
      expect(again?.confirm).toBe(first?.confirm);
    } finally {
      await screen.unmount();
    }
  });

  it('adds a ready device at Ask me after a preview that fits, once; an unclear one is never offered', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <PushSetup ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, `home-push-add-${REF.heater}`));
      expect(hasId(screen, `home-push-add-${REF.door}`)).toBe(false);
      await press(screen, 'checkbox', (l) => l.includes('Shed heater'));
      await press(screen, 'checkbox', PW.candidate.ask);
      await press(screen, 'button', PW.draft.add(1, { count: '1' }));
      await until(screen, () => hasId(screen, 'home-push-preview-fits-yes'));
      expect(sent.find((s) => s.action === 'preview')?.change).toEqual({
        kind: 'add',
        candidates: [{ candidate: REF.heater, write: true }],
      });
      noToken(screen);
      await press(screen, 'button', CW.preview.confirm);
      await until(screen, () => hasId(screen, 'home-setup-saved-saved'));
      expect(confirms(sent)).toEqual([expect.objectContaining({ call: 'push.setup', confirm: TOKEN.push })]);
    } finally {
      await screen.unmount();
    }
  });

  it('offers nothing to confirm when the change doesn’t fit', async () => {
    const { app } = homeBox({ 'push.setup preview': (input) => pushPreview(input.change, false) });
    const screen = await draw(theme, <PushSetup ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, `home-push-add-${REF.heater}`));
      await press(screen, 'checkbox', (l) => l.includes('Shed heater'));
      await press(screen, 'button', PW.draft.add(1, { count: '1' }));
      await until(screen, () => hasId(screen, 'home-push-preview-fits-no'));
      expect(hasId(screen, 'home-setup-confirm')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('changes a node’s key by name through a preview, never offering its current one', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <PushSetup ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-push-section-connections'));
      await press(screen, 'tab', (l) => l.startsWith(PW.sections.connections));
      await until(screen, () => hasId(screen, `home-push-key-pick-${REF.keyNext}`));
      expect(hasId(screen, `home-push-key-pick-${REF.key}`)).toBe(false);
      await press(screen, 'radio', 'Shed node key, new');
      await press(screen, 'button', PW.node.rotate);
      await until(screen, () => hasId(screen, 'home-setup-preview-push'));
      expect(sent.find((s) => s.action === 'preview')?.change).toEqual({
        kind: 'key.set',
        node: REF.node,
        key: REF.keyNext,
      });
      noToken(screen);
    } finally {
      await screen.unmount();
    }
  });
});

describe('in Dutch', () => {
  it('names the parts in Dutch', async () => {
    const { app } = homeBox();
    const nl = homePushWords('nl');
    const screen = await draw('dark', <PushSetup ctx={ctxOf(app, { locale: 'nl' })} />);
    try {
      await until(screen, () => hasId(screen, 'home-push-section-connections'));
      expect(
        pressables(screen, 'tab').some((n) =>
          String(n.props.accessibilityLabel).startsWith(nl.sections.connections),
        ),
      ).toBe(true);
      expect(nl.sections.connections).not.toBe(PW.sections.connections);
    } finally {
      await screen.unmount();
    }
  });
});
