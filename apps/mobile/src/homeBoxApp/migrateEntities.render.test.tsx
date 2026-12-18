/**
 * Entity coverage on the phone (Home API 2.27), drawn in the light and the dark theme over a stand-in Home box that
 * answers `migration.entities` for a made-up home, Elm Court: the score worked out from its counts with an exact
 * percentage, none for a list not read whole; what Home can't support kept apart by kind; a lamp Home Assistant still
 * switches never as on Home alone; an admin and a Whombat's relay reading only the summary and the queue; the owner
 * moving the fixed list with one confirmation, a lost one sent again only on Try again with the same request; Dutch
 * with its decimal comma.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAppApi,
  homeEntitiesWords,
  homeMoveWords,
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
import { EntitiesBody, entitiesOffered } from './MigrateEntities';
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
  const { Text } = await import('react-native');
  return {
    Field: () => null,
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const EW = homeEntitiesWords('en');
const NW = homeEntitiesWords('nl');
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

/* Elm Court: 20 entries in its second fixed list, 4 on Home alone (20.00 %), 19 needed. */

const AT1 = '2026-12-14T20:00:00+01:00';
const AT2 = '2026-12-16T18:00:00+01:00';
const REF = {
  kitchen: 'ec_elmkitchentempaa',
  landing: 'ec_elmlandinglampaa',
  backDoor: 'ec_elmbackdoormotio',
} as const;
const TOKEN = '5ab1'.repeat(16);
const stages = (identified: number, bound: number, ready: number, verified: number, independent: number) => ({
  identified,
  bound,
  locally_ready: ready,
  verified,
  independent,
});
const unsupportedCounts = { any: 3, hardware: 1, account: 1, field_type: 1, ha_only: 0 };
const SCORE = {
  baseline: { version: 2, frozen: AT2, by: 'owner', inventory: 2 },
  complete: true,
  total: 20,
  present: 20,
  absent: 0,
  independent: 4,
  needed: 19,
  remaining: 15,
  percentBp: 2000,
  met: false,
  stages: stages(8, 4, 2, 2, 4),
  unsupported: unsupportedCounts,
  truncated: false,
  includeProblems: 0,
  independentBy: { local: 4, internet: 0, vendor_account: 0, unknown: 0 },
  enabled: { enabled: 18, disabled: 2, unknown: 0, disabledIndependent: 0 },
  quality: {
    missing: 0,
    conflicting: 0,
    invalid: 0,
    changed: 1,
    notInBaseline: 1,
    compatibilityOnly: 1,
    emptyWidget: 0,
    staleReading: 1,
    unavailableApi: 0,
  },
};
const EARLIER = {
  baseline: { version: 1, frozen: AT1, superseded: AT2, inventory: 1 },
  complete: true,
  total: 18,
  present: 18,
  absent: 0,
  independent: 2,
  needed: 18,
  remaining: 16,
  percentBp: 1111,
  met: false,
  stages: stages(10, 4, 2, 0, 2),
  unsupported: unsupportedCounts,
};
const empty = (track: string) => ({
  track,
  total: 0,
  independent: 0,
  remaining: 0,
  essential: 0,
  routines: 0,
  unsupported: 0,
  gaps: {},
  blockers: [],
});
const TRACKS = [
  {
    track: 'telemetry',
    total: 10,
    independent: 3,
    remaining: 7,
    essential: 2,
    routines: 3,
    unsupported: 1,
    gaps: { awaiting_independent_evidence: 4, missing_binding: 2, unsupported_field_type: 1 },
    blockers: [
      { blocker: 'no_evidence', entries: 4 },
      { blocker: 'unbound', entries: 2 },
    ],
  },
  empty('settings'),
  empty('app_sensor'),
  empty('template'),
  empty('broker'),
  {
    track: 'cloud',
    total: 2,
    independent: 0,
    remaining: 2,
    essential: 0,
    routines: 1,
    unsupported: 1,
    gaps: { missing_credentials: 1, missing_binding: 1 },
    blockers: [{ blocker: 'unsupported_account', entries: 1 }],
  },
  {
    track: 'other',
    total: 8,
    independent: 1,
    remaining: 7,
    essential: 0,
    routines: 2,
    unsupported: 1,
    gaps: { new_capability: 6, unavailable_hardware: 1 },
    blockers: [{ blocker: 'compatibility_only', entries: 1 }],
  },
];
const SUMMARY = {
  revision: 9,
  checked: AT2,
  inventory: {
    version: 2,
    read: AT2,
    release: '2026.12.1',
    complete: true,
    truncated: false,
    includeProblems: 0,
    live: true,
    files: false,
  },
  score: SCORE,
  earlier: EARLIER,
  current: {
    total: 21,
    present: 20,
    absent: 1,
    independent: 4,
    stages: stages(9, 4, 2, 2, 4),
    unsupported: unsupportedCounts,
    notInBaseline: 1,
    changed: 1,
  },
  tracks: TRACKS,
  unsupported: {
    any: 3,
    primary: { hardware: 1, account: 1, field_type: 1, ha_only: 0 },
    overlapping: { hardware: 1, account: 1, field_type: 1, ha_only: 0 },
    platforms: [
      { kind: 'hardware', platform: 'zwave_js', entries: 1 },
      { kind: 'account', platform: 'tado', entries: 1 },
    ],
    platformsMore: 0,
    fieldTypes: [{ fieldType: 'number', why: 'unit', entries: 1 }],
  },
  queue: { buckets: 1, entries: 16 },
  observer: { trusted: true },
};
const BUCKETS = [
  {
    tier: 'essential_dependency',
    family: 'telemetry',
    track: 'telemetry',
    platform: 'knx',
    domain: 'sensor',
    gap: 'awaiting_independent_evidence',
    phase: 'required_fields',
    blocker: 'no_evidence',
    locality: 'local',
    unsupported: [],
    entries: 4,
    enabled: 4,
    disabled: 0,
    essentialTasks: 2,
    routinesUnblocked: 1,
    routinesTouched: 2,
    dashboards: 1,
    missing: { read: 4, event: 0, write: 0, freshness: 4 },
  },
];
const nothing = { required: 0, ready: 0, proven: 0 };
const enabledOn = { registryDisabled: false, hidden: false, live: 'on', frozen: true };
const row = <T extends { entry: string; blockers: string[] }>(over: T) => ({
  domain: 'sensor',
  platform: 'knx',
  family: 'telemetry',
  track: 'telemetry',
  fieldType: 'number',
  origin: 'entity_registry',
  completeness: 'complete',
  present: true,
  safety: false,
  enabled: enabledOn,
  version: 2,
  baseline: 2,
  tier: 'essential_dependency',
  phase: 'required_fields',
  blockersMore: 0,
  unsupported: [],
  essentialTasks: 0,
  routines: 0,
  dashboards: 0,
  valuesMore: 0,
  ...over,
});
const ROWS = {
  kitchen: row({
    entry: REF.kitchen,
    name: 'Kitchen temperature',
    origin: 'knx_yaml',
    stage: 'independent',
    gap: 'none',
    blockers: [],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: { required: 1, ready: 1, proven: 1 },
      event: nothing,
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 1 },
    },
    essentialTasks: 1,
    dashboards: 1,
    values: ['kitchen-climate.temperature'],
    proof: { at: AT2, fresh: true },
  }),
  landing: row({
    entry: REF.landing,
    name: 'Landing lamp',
    domain: 'light',
    platform: 'custom_other',
    family: 'control',
    track: 'other',
    fieldType: 'boolean',
    stage: 'identified',
    tier: 'remaining_routine_dependency',
    gap: 'new_capability',
    blockers: ['compatibility_only', 'ha_dependent', 'no_evidence'],
    locality: { inherent: 'local', operating: 'home_assistant' },
    requirements: {
      read: { required: 1, ready: 0, proven: 0 },
      event: { required: 1, ready: 0, proven: 0 },
      write: { required: 2, ready: 0, proven: 0 },
      freshness: { required: 1, ready: 0, proven: 0 },
    },
    routines: 2,
    dashboards: 1,
    values: [],
    proof: { at: null, fresh: false },
  }),
  backDoor: row({
    entry: REF.backDoor,
    name: 'Back door motion',
    domain: 'binary_sensor',
    platform: 'hue',
    family: 'event_input',
    track: 'other',
    fieldType: 'boolean',
    version: 3,
    baseline: 2,
    stage: 'locally_ready',
    gap: 'source_issue',
    blockers: ['source_changed', 'evidence_version_mismatch'],
    locality: { inherent: 'local', operating: 'local' },
    requirements: {
      read: nothing,
      event: { required: 1, ready: 1, proven: 0 },
      write: nothing,
      freshness: { required: 1, ready: 1, proven: 0 },
    },
    essentialTasks: 1,
    routines: 2,
    values: ['back-door.motion'],
    proof: { at: AT2, fresh: false },
  }),
};
const REQUIREMENTS = [
  {
    class: 'event',
    capability: 'state_change',
    valueType: 'boolean',
    unit: null,
    maxAgeSeconds: null,
    maxLatencyMs: 2_000,
    local: 'ok',
    proof: 'stale',
  },
  {
    class: 'freshness',
    capability: 'availability',
    valueType: 'boolean',
    unit: null,
    maxAgeSeconds: 3_600,
    maxLatencyMs: null,
    local: 'ok',
    proof: 'stale',
  },
];

const checkedNow = () => new Date(Date.now() - 1000).toISOString();
const summary = (over: Record<string, unknown> = {}) => ({
  status: 'summary',
  summary: { ...SUMMARY, checked: checkedNow(), ...over },
});
/** After the owner took the back door's change into a third list, the second kept beside it. */
const accepted = () => ({
  ...SUMMARY,
  revision: 10,
  checked: checkedNow(),
  score: {
    ...SCORE,
    baseline: { version: 3, frozen: checkedNow(), by: 'owner', inventory: 2 },
    quality: { ...SCORE.quality, changed: 0 },
  },
  earlier: {
    ...EARLIER,
    baseline: { version: 2, frozen: AT2, superseded: checkedNow(), inventory: 2 },
    total: 20,
    present: 20,
    independent: 4,
    needed: 19,
    remaining: 15,
    percentBp: 2000,
    stages: SCORE.stages,
  },
  current: { ...SUMMARY.current, changed: 0 },
});
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const preview = (accept: unknown) => ({
  status: 'preview',
  revision: 9,
  accept,
  confirm: TOKEN,
  expires: inMinutes(5),
  baseline: { from: 2, to: 3 },
  entries: 20,
  restart: 1,
  differences: { added: 0, removed: 0, changed: 1, enabledChanged: 0 },
  complete: true,
  keeps: SCORE,
});
const saved = (request: unknown, again = false) => ({
  status: 'saved',
  request,
  again,
  baseline: 3,
  summary: accepted(),
});

type Input = { action: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

function homeBox(over: Partial<Record<string, Answer>> = {}) {
  const sent: Input[] = [];
  const answers: Record<string, Answer> = {
    summary: () => summary(),
    queue: () => ({ status: 'queue', revision: 9, buckets: BUCKETS, next: null }),
    entries: (input) => ({
      status: 'entries',
      revision: 9,
      rows: input.changed ? [ROWS.backDoor] : [ROWS.backDoor, ROWS.landing, ROWS.kitchen],
      next: null,
    }),
    entry: (input) => {
      const r = Object.values(ROWS).find((x) => x.entry === input.entry);
      if (!r) return { status: 'refused', why: 'unknown_ref', revision: 9 };
      return {
        status: 'entry',
        revision: 9,
        row: r,
        blockers: r.blockers,
        requirements: r.entry === REF.backDoor ? REQUIREMENTS : [],
        requirementsMore: 0,
      };
    },
    'baseline.preview': (input) => preview(input.accept),
    'baseline.confirm': (input) => saved(input.request),
    ...over,
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call !== 'migration.entities') throw new Error(`unexpected ${call}`);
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
    minor = 27,
    locale = 'en',
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat';
    minor?: number;
    locale?: string;
  } = {},
): MoveCtx {
  const version = { major: 2, minor } as Version;
  const here = {
    box: 'box-a',
    name: 'Elm Court',
    role,
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
  return {
    here,
    home: 'Elm Court',
    o: { locale, timeZone: 'Europe/Amsterdam' },
    w: homeMoveWords(locale),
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
const sentOf = (sent: Input[], action: string) => sent.filter((s) => s.action === action);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);

/** Presses what a person would by its role and spoken label. */
async function press(screen: Drawn, role: string, label: string | ((l: string) => boolean)) {
  const node = roles(screen, role).find(
    (n) =>
      !n.props.disabled &&
      (typeof label === 'string'
        ? n.props.accessibilityLabel === label
        : label(String(n.props.accessibilityLabel))),
  );
  if (!node)
    throw new Error(
      `no ${role} ${String(label)}: ${roles(screen, role)
        .map((n) => `${n.props.accessibilityLabel}${n.props.disabled ? ' (off)' : ''}`)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
const enabled = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).some((n) => n.props.accessibilityLabel === label && !n.props.disabled);

describe('who is offered entity coverage', () => {
  it('only from 2.27, and only to owners and admins', () => {
    const { app } = homeBox();
    expect(entitiesOffered(ctxOf(app))).toBe(true);
    expect(entitiesOffered(ctxOf(app, { role: 'admin' }))).toBe(true);
    expect(entitiesOffered(ctxOf(app, { role: 'member' }))).toBe(false);
    expect(entitiesOffered(ctxOf(app, { minor: 26 }))).toBe(false);
  });

  it('never asks an older Home box', async () => {
    const { app, sent } = homeBox();
    const screen = await draw('light', <EntitiesBody ctx={ctxOf(app, { minor: 26 })} />);
    try {
      await screen.settle();
      expect(ids(screen).some((id) => id.startsWith('home-entities'))).toBe(false);
      expect(sent).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });
});

describe.each<Theme>(['light', 'dark'])('entity coverage on the phone, %s', (theme) => {
  it('shows the score from its counts with an exact percentage, and keeps what Home can’t support apart', async () => {
    const { app } = homeBox();
    const screen = await draw(theme, <EntitiesBody ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-entities-score'));
      const text = screen.texts().join(' | ');
      expect(text).toContain('20.00 %');
      expect(text).toContain('11.11 %');
      expect(hasId(screen, 'home-entities-percent')).toBe(true);
      expect(ids(screen).filter((id) => id.startsWith('home-entities-stage-'))).toHaveLength(5);
      for (const kind of ['hardware', 'account', 'field_type'])
        expect(hasId(screen, `home-entities-unsupported-${kind}`)).toBe(true);
      expect(hasId(screen, 'home-entities-unsupported-ha_only')).toBe(false);
      expect(hasId(screen, 'home-entities-track-telemetry')).toBe(true);
      expect(hasId(screen, 'home-entities-track-settings')).toBe(false);
      await until(screen, () => hasId(screen, 'home-entities-bucket-essential_dependency'));
    } finally {
      await screen.unmount();
    }
  });

  it('opens entries at home, never a lamp Home Assistant switches as on Home alone, and checks only when opened', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <EntitiesBody ctx={ctxOf(app)} />);
    try {
      await until(screen, () => roles(screen, 'tab').length === 3);
      await press(screen, 'tab', (l) => l.startsWith(EW.sections.entries));
      await until(screen, () => hasId(screen, `home-entities-row-${REF.landing}`));
      expect(hasId(screen, `home-entities-row-${REF.landing}-not-counted`)).toBe(true);
      expect(hasId(screen, `home-entities-row-${REF.kitchen}-counts`)).toBe(true);
      expect(sentOf(sent, 'entry')).toEqual([]);
      await press(screen, 'button', (l) => l.startsWith('Back door motion'));
      await until(screen, () => hasId(screen, `home-entities-detail-${REF.backDoor}`));
      expect(ids(screen).filter((id) => id.startsWith('home-entities-requirement-'))).toHaveLength(2);
      expect(sentOf(sent, 'entry')).toEqual([{ action: 'entry', entry: REF.backDoor }]);
    } finally {
      await screen.unmount();
    }
  });

  it('only shows an admin and an owner through a Whombat the summary and the queue', async () => {
    for (const asker of [{ role: 'admin' as const }, { route: 'whombat' as const }]) {
      const { app, sent } = homeBox();
      const screen = await draw(theme, <EntitiesBody ctx={ctxOf(app, asker)} />);
      try {
        await until(screen, () => hasId(screen, 'home-entities-checked'));
        expect(screen.texts().join(' | ')).toContain(asker.route ? EW.access.relay : EW.access.admin);
        expect(roles(screen, 'tab')).toHaveLength(1);
        expect(hasId(screen, 'home-entities-owner-only')).toBe(true);
        // Stages only read: nothing opens entries.
        expect(
          roles(screen, 'button').some((n) => String(n.props.accessibilityLabel).startsWith(EW.stages.bound)),
        ).toBe(false);
        await until(screen, () => hasId(screen, 'home-entities-bucket-essential_dependency'));
        expect(sentOf(sent, 'entries')).toEqual([]);
      } finally {
        await screen.unmount();
      }
    }
  });

  it('moves the fixed list with one confirmation of the token the preview gave', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <EntitiesBody ctx={ctxOf(app)} />);
    try {
      await until(screen, () => roles(screen, 'tab').length === 3);
      await press(screen, 'tab', (l) => l.startsWith(EW.sections.changes));
      await until(screen, () => roles(screen, 'checkbox').length > 0);
      await press(screen, 'checkbox', `${EW.row.pick}: Back door motion`);
      await press(screen, 'button', EW.baseline.accept);
      await until(screen, () => hasId(screen, 'home-entities-preview'));
      expect(sentOf(sent, 'baseline.preview')).toEqual([
        {
          action: 'baseline.preview',
          revision: 9,
          accept: { kind: 'changes', entries: [{ entry: REF.backDoor, version: 3 }] },
        },
      ]);
      await press(screen, 'button', EW.baseline.confirm);
      await until(screen, () => hasId(screen, 'home-entities-saved-new'));
      expect(sentOf(sent, 'baseline.confirm')).toEqual([
        { action: 'baseline.confirm', confirm: TOKEN, request: expect.any(String) },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('sends a lost confirmation again only on Try again, the same request', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      'baseline.confirm': (input) => {
        if (lose) {
          lose = false;
          throw new Error('connection dropped');
        }
        return saved(input.request, true);
      },
    });
    const screen = await draw(theme, <EntitiesBody ctx={ctxOf(app)} />);
    try {
      await until(screen, () => roles(screen, 'tab').length === 3);
      await press(screen, 'tab', (l) => l.startsWith(EW.sections.changes));
      // Offered once the changes are read at the summary's revision.
      await until(screen, () => enabled(screen, 'button', EW.baseline.freeze));
      await press(screen, 'button', EW.baseline.freeze);
      await until(screen, () => hasId(screen, 'home-entities-preview'));
      await press(screen, 'button', EW.baseline.confirm);
      await until(screen, () => hasId(screen, 'home-entities-lost'));
      expect(sentOf(sent, 'baseline.confirm')).toHaveLength(1);
      await press(screen, 'button', EW.baseline.tryAgain);
      await until(screen, () => hasId(screen, 'home-entities-saved-again'));
      const [first, second] = sentOf(sent, 'baseline.confirm');
      expect(second).toEqual(first);
    } finally {
      await screen.unmount();
    }
  });
});

describe('what the phone never claims', () => {
  it('shows no percentage for a fixed list not read whole, and never calls it met', async () => {
    const { app } = homeBox({
      summary: () =>
        summary({
          inventory: { ...SUMMARY.inventory, complete: false, includeProblems: 1 },
          score: {
            ...SCORE,
            complete: false,
            includeProblems: 1,
            independent: 0,
            remaining: 19,
            percentBp: null,
            stages: stages(8, 4, 4, 4, 0),
            independentBy: { local: 0, internet: 0, vendor_account: 0, unknown: 0 },
          },
          earlier: null,
          current: { ...SUMMARY.current, independent: 0, stages: stages(9, 4, 4, 4, 0) },
          queue: { buckets: 1, entries: 20 },
          tracks: TRACKS.map((t) =>
            t.track === 'telemetry'
              ? { ...t, independent: 0, remaining: 10, gaps: { ...t.gaps, awaiting_independent_evidence: 7 } }
              : t.track === 'other'
                ? { ...t, independent: 0, remaining: 8, gaps: { new_capability: 7, unavailable_hardware: 1 } }
                : t,
          ),
        }),
    });
    const screen = await draw('light', <EntitiesBody ctx={ctxOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-entities-score'));
      expect(hasId(screen, 'home-entities-no-percent')).toBe(true);
      const text = screen.texts().join(' | ');
      expect(text).toContain(EW.score.noPercent);
      expect(text).not.toContain(EW.score.met);
      expect(text).not.toMatch(/\d+[.,]\d{2} %/);
    } finally {
      await screen.unmount();
    }
  });

  it('speaks Dutch, with the Dutch decimal mark', async () => {
    const { app } = homeBox();
    const screen = await draw('dark', <EntitiesBody ctx={ctxOf(app, { locale: 'nl' })} />);
    try {
      await until(screen, () => hasId(screen, 'home-entities-score'));
      const text = screen.texts().join(' | ');
      expect(text).toContain('20,00 %');
      expect(text).toContain(NW.tracks.label);
      expect(text).not.toContain('20.00 %');
    } finally {
      await screen.unmount();
    }
  });
});
