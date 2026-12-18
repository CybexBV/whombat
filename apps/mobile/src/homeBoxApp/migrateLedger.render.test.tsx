/**
 * The move's ledger on the phone (Home API 2.24), drawn in the light and the dark theme over a stand-in Home box that
 * answers `migration.ledger` for a made-up home: the score and the stages, a row done through Home Assistant never as
 * on Home alone, next steps that open pages that exist today and none that leads nowhere, the owner's choices only on
 * the home network, an admin and a Whombat's relay only reading, and a lost new task tried again with the same request.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAppApi,
  homeLedgerWords,
  homeMoveWords,
  type LedgerOriginal,
  type LedgerSummary,
  type LedgerTask,
  type Migration,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import type { HomeBoxHere } from './here';
import { type LedgerActs, LedgerBody, ledgerNextPress, ledgerOffered } from './MigrateLedger';
import type { MoveCtx } from './moveParts';

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// Marks are drawn with react-native-svg, which a test doesn't load.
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
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, TextInput } = await import('react-native');
  return {
    Field: ({
      label,
      value,
      onChangeText,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText }),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const LW = homeLedgerWords('en');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;

/** Where the move stands is the page's: the bodies read only the Home box and the options. */
const MOVE: Migration = {
  state: 'shadow',
  step: null,
  started: null,
  homeAssistant: null,
  shadow: null,
  takeOver: null,
  done: null,
};

/* A made-up home's ledger: ten automations, three on the page, two tasks. */

const REF = {
  stairs: 'lo_stairlightsduska',
  wake: 'lo_wakeuplampaaaaaa',
  fan: 'lo_toiletfanaaaaaaa',
  stairsTask: 'lt_stairswitchesaaa',
  kitchen: 'lt_kitchenscreenaaa',
  landing: 'lt_landingswitchaaa',
} as const;
const AT = '2026-12-16T18:00:00+01:00';
const counts = {
  total: 10,
  stages: { identified: 3, drafted: 2, accepted: 2, verified: 1, independent: 2 },
  disabled: 1,
  changed: 1,
  incomplete: 1,
  compatibility: 1,
  essential: 2,
};
const essentials = { total: 2, passed: 1, failed: 0, untested: 1, stale: 0 };
const fresh = (revision = 5): LedgerSummary => ({
  revision,
  checked: new Date(Date.now() - 1000).toISOString(),
  homeAssistant: { release: '2026.12.1', read: AT },
  score: { baseline: { version: 2, frozen: AT }, originals: counts, essentials, needed: 10, met: false },
  earlier: null,
  originals: counts,
  essentials,
  groups: 0,
  changes: 1,
});
const on = { configured: null, registryDisabled: false, live: 'on', frozen: true } as const;
const ROWS: LedgerOriginal[] = [
  {
    ref: REF.stairs,
    name: 'Stair lights at dusk',
    group: null,
    source: { completeness: 'complete', origin: 'ui', version: 2, baseline: 2, read: AT },
    enabled: on,
    stage: 'independent',
    controller: 'home',
    essential: true,
    tasks: 1,
    reasons: [],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home',
        writers: 'alone',
        targets: { exact: 2, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: [],
    trials: { pinned: 3, matched: 3, differed: 0, unobserved: 0 },
    rules: 1,
  },
  {
    ref: REF.wake,
    name: 'Wake-up lamp',
    group: null,
    source: { completeness: 'complete', origin: 'ui', version: 1, baseline: 1, read: AT },
    enabled: on,
    stage: 'drafted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [{ reason: 'compatibility', at: null, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'level',
        via: 'compatibility',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['add_device', 'record_trial'],
    trials: { pinned: 0, matched: 0, differed: 0, unobserved: 0 },
    rules: 1,
  },
  {
    ref: REF.fan,
    name: 'Toilet fan after use',
    group: null,
    source: { completeness: 'complete', origin: 'package', version: 4, baseline: 3, read: AT },
    enabled: on,
    stage: 'accepted',
    controller: 'home_assistant',
    essential: false,
    tasks: 0,
    reasons: [{ reason: 'source_changed', at: null, count: 1 }],
    reasonsMore: 0,
    effects: [
      {
        effect: 'power',
        via: 'home_assistant',
        writers: 'alone',
        targets: { exact: 1, inferred: 0, unresolved: 0 },
        recipients: null,
      },
    ],
    next: ['review_change', 'bind_channel'],
    trials: { pinned: 2, matched: 0, differed: 0, unobserved: 2 },
    rules: 1,
  },
];
const TASKS: LedgerTask[] = [
  {
    ref: REF.stairsTask,
    name: 'Stair switches work',
    kind: 'switch',
    from: 'import',
    essential: true,
    originals: [REF.stairs],
    originalsMore: 0,
    result: 'passed',
    at: AT,
    chosen: { by: 'Mara Okafor', at: AT },
  },
  {
    ref: REF.kitchen,
    name: 'Kitchen screen',
    kind: 'dashboard',
    from: 'import',
    essential: false,
    originals: [],
    originalsMore: 0,
    result: 'untested',
    at: null,
    chosen: null,
  },
];
const ADDED: LedgerTask = {
  ref: REF.landing,
  name: 'Landing wall switch',
  kind: 'switch',
  from: 'owner',
  essential: true,
  originals: [],
  originalsMore: 0,
  result: 'untested',
  at: null,
  chosen: { by: 'Mara Okafor', at: AT },
};

type Input = { action: string; [k: string]: unknown };

function homeBox(over: Partial<Record<string, (input: Input) => unknown>> = {}) {
  const sent: Input[] = [];
  const answers: Record<string, (input: Input) => unknown> = {
    summary: () => ({ status: 'summary', summary: fresh() }),
    originals: () => ({ status: 'originals', revision: 5, rows: ROWS, next: null }),
    original: (input) => ({
      status: 'original',
      revision: 5,
      original: ROWS.find((r) => r.ref === input.original),
      parts: [],
      partsMore: 0,
      bindings: [],
      bindingsMore: 0,
      rules: [],
      tasks: [],
    }),
    tasks: () => ({ status: 'tasks', revision: 5, tasks: TASKS, next: null }),
    groups: () => ({ status: 'groups', revision: 5, groups: [], next: null }),
    'essential.set': (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      summary: fresh(6),
    }),
    'task.add': (input) => ({
      status: 'saved',
      request: input.request,
      again: false,
      task: ADDED,
      summary: fresh(6),
    }),
    ...over,
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.ledger') throw new Error(`unexpected ${call}`);
      sent.push(input);
      const answer = answers[input.action];
      if (!answer) throw new Error(`no answer for ${input.action}`);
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
    minor = 24,
  }: { role?: 'owner' | 'admin' | 'member'; route?: 'home_network' | 'whombat'; minor?: number } = {},
): MoveCtx {
  const version = { major: 2, minor } as Version;
  const here = {
    box: 'box-a',
    name: 'Linden Lane',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
  return {
    here,
    home: 'Linden Lane',
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    w: homeMoveWords('en'),
    m: MOVE,
    owner: 'Mara Okafor',
    role: role === 'owner' ? 'owner' : 'admin',
    go: () => {},
    later: () => {},
    from: 'Home',
    fail: () => {},
  };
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

/** Presses what a person would by its role and spoken label. */
async function press(screen: Drawn, role: string, label: string | ((l: string) => boolean)) {
  const node = screen
    .all('Pressable')
    .find(
      (n) =>
        n.props.accessibilityRole === role &&
        !n.props.disabled &&
        (typeof label === 'string'
          ? n.props.accessibilityLabel === label
          : label(String(n.props.accessibilityLabel))),
    );
  if (!node)
    throw new Error(
      `no ${role} ${String(label)}: ${screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === role)
        .map((n) => n.props.accessibilityLabel)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}

const checkboxes = (screen: Drawn) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'checkbox');

describe('who is offered the ledger', () => {
  it('only from 2.24, and only to owners and admins', () => {
    const { app } = homeBox();
    expect(ledgerOffered(ctxOf(app))).toBe(true);
    expect(ledgerOffered(ctxOf(app, { role: 'admin' }))).toBe(true);
    expect(ledgerOffered(ctxOf(app, { role: 'member' }))).toBe(false);
    expect(ledgerOffered(ctxOf(app, { minor: 23 }))).toBe(false);
  });

  it('never asks an older Home box', async () => {
    const { app, sent } = homeBox();
    const screen = await draw('light', <LedgerBody ctx={ctxOf(app, { minor: 23 })} acts={{}} />);
    try {
      await screen.settle();
      expect(ids(screen).some((id) => id.startsWith('home-ledger'))).toBe(false);
      expect(sent).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });
});

describe('where a next step leads', () => {
  const pressed: string[] = [];
  const acts: LedgerActs = {
    bringIn: () => pressed.push('bring in'),
    guesses: () => pressed.push('guesses'),
    channels: () => pressed.push('channels'),
    addDevice: () => pressed.push('add device'),
    routines: () => pressed.push('routines'),
    suggestions: () => pressed.push('suggestions'),
  };

  it('opens the page each step names, and the owner’s parts of this page', () => {
    pressed.length = 0;
    const shown: string[] = [];
    const press = (action: Parameters<typeof ledgerNextPress>[0]) =>
      ledgerNextPress(action, acts, (section) => shown.push(section))?.();
    for (const action of [
      'bring_in_again',
      'review_guess',
      'bind_channel',
      'add_device',
      'build_routine',
      'check_rule',
      'review_suggestion',
    ] as const)
      press(action);
    expect(pressed).toEqual([
      'bring in',
      'guesses',
      'channels',
      'add device',
      'routines',
      'routines',
      'suggestions',
    ]);
    press('review_change');
    press('choose_essential');
    expect(shown).toEqual(['changes', 'tasks']);
  });

  it('offers nothing for a step whose page isn’t at hand, or that is done outside the app', () => {
    for (const action of [
      'bring_in_again',
      'review_guess',
      'bind_channel',
      'add_device',
      'build_routine',
      'review_suggestion',
    ] as const)
      expect(ledgerNextPress(action, {}, () => {})).toBeNull();
    for (const action of ['record_trial', 'keep_in_home_assistant'] as const)
      expect(ledgerNextPress(action, acts, () => {})).toBeNull();
  });
});

describe.each<Theme>(['light', 'dark'])('the ledger on the phone, %s', (theme) => {
  it('shows the score and never a row through Home Assistant as on Home alone; a next step opens its page', async () => {
    const { app } = homeBox();
    const actions: string[] = [];
    const screen = await draw(
      theme,
      <LedgerBody ctx={ctxOf(app)} acts={{ addDevice: () => actions.push('add device') }} />,
    );
    try {
      await until(screen, () => hasId(screen, `home-ledger-row-${REF.wake}`));
      expect(hasId(screen, 'home-ledger-score')).toBe(true);
      expect(ids(screen).filter((id) => id.startsWith('home-ledger-stage-'))).toHaveLength(5);
      await press(screen, 'button', (l) => l.startsWith('Wake-up lamp'));
      await until(screen, () => hasId(screen, 'home-ledger-effect-level-compatibility'));
      const detail = screen.texts().join(' | ');
      expect(detail).toContain(LW.via.compatibility);
      expect(detail).toContain(LW.stages.drafted);
      expect(hasId(screen, 'home-ledger-next-text-record_trial')).toBe(true);
      await press(screen, 'button', `${LW.next.add_device}: Wake-up lamp`);
      expect(actions).toEqual(['add device']);
    } finally {
      await screen.unmount();
    }
  });

  it('shows no button for a next step whose page isn’t at hand, and keeps the words for one done outside', async () => {
    const { app } = homeBox();
    const screen = await draw(theme, <LedgerBody ctx={ctxOf(app)} acts={{}} />);
    try {
      await until(screen, () => hasId(screen, `home-ledger-row-${REF.wake}`));
      await press(screen, 'button', (l) => l.startsWith('Wake-up lamp'));
      await until(screen, () => hasId(screen, 'home-ledger-effect-level-compatibility'));
      expect(hasId(screen, 'home-ledger-next-text-record_trial')).toBe(true);
      expect(screen.buttons().some((b) => b.label === `${LW.next.add_device}: Wake-up lamp`)).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('lets the owner on the home network choose an essential task, saved once', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <LedgerBody ctx={ctxOf(app)} acts={{}} />);
    try {
      await until(screen, () => hasId(screen, 'home-ledger-section-tasks'));
      await press(screen, 'tab', (l) => l.startsWith(LW.sections.tasks));
      await until(screen, () => checkboxes(screen).length > 0);
      await press(screen, 'checkbox', `${LW.tasks.essential}: Kitchen screen`);
      await press(screen, 'button', LW.tasks.save(1, { count: '1' }));
      await until(screen, () => hasId(screen, 'home-ledger-saved-new'));
      const sets = sent.filter((s) => s.action === 'essential.set');
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ revision: 5, tasks: [{ task: REF.kitchen, essential: true }] });
    } finally {
      await screen.unmount();
    }
  });

  it('only shows an admin and an owner through a Whombat the ledger, without choices', async () => {
    for (const asker of [{ role: 'admin' as const }, { route: 'whombat' as const }]) {
      const { app } = homeBox();
      const screen = await draw(theme, <LedgerBody ctx={ctxOf(app, asker)} acts={{}} />);
      try {
        await until(screen, () => hasId(screen, 'home-ledger-checked'));
        expect(screen.texts().join(' | ')).toContain(asker.route ? LW.access.relay : LW.access.admin);
        await press(screen, 'tab', (l) => l.startsWith(LW.sections.tasks));
        await until(screen, () => hasId(screen, `home-ledger-task-${REF.kitchen}`));
        expect(checkboxes(screen)).toHaveLength(0);
      } finally {
        await screen.unmount();
      }
    }
  });

  it('tries a lost new task again with the same request, never as a second one', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'task.add': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return { status: 'saved', request: input.request, again: true, task: ADDED, summary: fresh(6) };
      },
    });
    const screen = await draw(theme, <LedgerBody ctx={ctxOf(app)} acts={{}} />);
    try {
      await until(screen, () => hasId(screen, 'home-ledger-section-tasks'));
      await press(screen, 'tab', (l) => l.startsWith(LW.sections.tasks));
      await until(screen, () => screen.buttons().some((b) => b.label === LW.tasks.add.open && !b.disabled));
      await press(screen, 'button', LW.tasks.add.open);
      const name = screen.all('TextInput').find((n) => n.props.accessibilityLabel === LW.tasks.add.name);
      await act(async () => {
        name?.props.onChangeText('Landing wall switch');
      });
      await press(screen, 'button', LW.tasks.add.submit);
      await until(screen, () => hasId(screen, 'home-ledger-add-again'));
      await press(screen, 'button', LW.tryAgain);
      await until(screen, () => hasId(screen, 'home-ledger-saved-again'));
      const adds = sent.filter((s) => s.action === 'task.add');
      expect(adds).toHaveLength(2);
      expect(adds[1]).toEqual(adds[0]);
      expect(adds[0]).toMatchObject({
        revision: 5,
        name: 'Landing wall switch',
        kind: 'switch',
        originals: [],
      });
    } finally {
      await screen.unmount();
    }
  });
});
