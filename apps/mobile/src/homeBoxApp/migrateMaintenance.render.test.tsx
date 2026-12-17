/**
 * The maintenance review on the phone (Home API 2.35), drawn in the light and the dark theme over a stand-in Home box
 * that answers `migration.maintenance` and its confirmation for a made-up home, Birch Row: an older Home box and a
 * member are never asked; an admin and a Whombat's relay read every job but confirm none; the owner at home confirms
 * once at the revision read; a lost answer reads the review again and sends nothing again; a job off in Home Assistant
 * is still accounted for and each step says why; and where the move stands opens on the review. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  fillWords,
  type HomeAppApi,
  homeMaintenanceReviewWords,
  homeMigrateWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import type { HomeBoxHere } from './here';
import { MaintenanceBody, maintenanceOffered } from './MigrateMaintenance';
import { StatusScreen } from './MigrateStatus';
import type { MoveCtx } from './migrateFrame';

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
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text } = await import('react-native');
  return {
    Field: () => null,
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const W = homeMaintenanceReviewWords('en');
const NW = homeMaintenanceReviewWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;

/* Birch Row: 12 automations and scripts brought in, 3 of them maintenance. */

const REFS = {
  prune: 'lo_birchprunehistry',
  backup: 'lo_birchbackupnight',
  cleanup: 'lp_birchcleanupfile',
} as const;

const PRUNE = {
  source: 'automation',
  ref: REFS.prune,
  name: 'Prune old history',
  enabled: true,
  outcome: 'obsolete',
  maintenance: 'obsolete',
  effects: ['history_kept'],
  steps: [
    {
      path: 'actions[0]',
      service: 'recorder.purge',
      effect: 'history_kept',
      outcome: 'obsolete',
      reason: 'own_history',
    },
  ],
  moreSteps: 0,
  needsOwner: true,
  confirmed: null,
};
const BACKUP = {
  source: 'automation',
  ref: REFS.backup,
  name: 'Back up at night',
  enabled: false,
  outcome: 'home_feature',
  maintenance: 'home_feature',
  effects: ['backup_made'],
  steps: [
    {
      path: 'actions[0]',
      service: 'hassio.backup_full',
      effect: 'backup_made',
      outcome: 'home_feature',
      reason: 'own_backups',
    },
  ],
  moreSteps: 2,
  needsOwner: true,
  confirmed: null,
};
const CLEANUP = {
  source: 'script',
  ref: REFS.cleanup,
  name: 'Tidy the downloads',
  enabled: true,
  outcome: 'stays',
  maintenance: 'stays',
  effects: ['unknown'],
  steps: [
    {
      path: 'sequence[0]',
      service: 'shell_command.*',
      effect: 'unknown',
      outcome: 'stays',
      reason: 'runs_code',
    },
  ],
  moreSteps: 0,
  needsOwner: false,
  confirmed: null,
};

type Input = Record<string, unknown>;

function homeBox(
  confirm: (input: Input, revision: number) => unknown = (input, revision) => ({
    status: 'done',
    revision: revision + 1,
    row: { ...PRUNE, confirmed: input.confirm ? { at: new Date().toISOString() } : null },
  }),
) {
  const reads: Input[] = [];
  const sent: Input[] = [];
  let revision = 7;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'migration.maintenance') {
        reads.push(input);
        return {
          status: 'review',
          revision,
          version: 2,
          totals: {
            sources: 12,
            maintenance: 3,
            obsolete: 1,
            homeFeature: 1,
            stays: 1,
            mixed: 0,
            notMaintenance: 9,
            unjudged: 0,
            confirmed: 0,
          },
          skipped: 0,
          rows: [PRUNE, BACKUP, CLEANUP],
          next: null,
        };
      }
      if (call === 'migration.maintenance.confirm') {
        sent.push(input);
        const out = confirm(input, revision);
        revision += 1;
        return out;
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, reads, sent };
}

function ctxOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    minor = 35,
    locale = 'en',
  }: {
    role?: 'owner' | 'admin' | 'member';
    route?: 'home_network' | 'whombat' | 'own_link';
    minor?: number;
    locale?: string;
  } = {},
): MoveCtx {
  const version = { major: 2, minor } as Version;
  const here = {
    box: 'box-a',
    name: 'Birch Row',
    role,
    powers: { setUp: role !== 'member', decide: role !== 'member' },
    version,
    app,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
  return {
    here,
    home: 'Birch Row',
    o: { locale, timeZone: 'Europe/Amsterdam' },
    w: homeMigrateWords(locale),
    back: 'Home',
    leave: () => {},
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
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const of = (action: string, name: string, w = W) => fillWords(w.act.of, { action, name });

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

const ready = (screen: Drawn) => until(screen, () => hasId(screen, `home-maintenance-row-${REFS.prune}`));
const confirms = (screen: Drawn) =>
  roles(screen, 'button').filter((n) => String(n.props.accessibilityLabel).startsWith(`${W.act.confirm} · `));

describe('who sees the review on the phone', () => {
  it('owners and admins of a Home box from 2.35', () => {
    const { app } = homeBox();
    expect(maintenanceOffered(ctxOf(app))).toBe(true);
    expect(maintenanceOffered(ctxOf(app, { role: 'admin' }))).toBe(true);
    expect(maintenanceOffered(ctxOf(app, { role: 'member' }))).toBe(false);
    expect(maintenanceOffered(ctxOf(app, { minor: 34 }))).toBe(false);
  });

  it.each([
    ['an older Home box', { minor: 34 }],
    ['a member', { role: 'member' as const }],
  ])('never asks for %s', async (_, over) => {
    const { app, reads } = homeBox();
    const screen = await draw('light', <MaintenanceBody ctx={ctxOf(app, over)} />);
    try {
      await screen.settle();
      expect(screen.texts()).toEqual([]);
      expect(reads).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});

describe.each<Theme>(['light', 'dark'])('the maintenance review on the phone, %s', (theme) => {
  it('an admin reads every job, a job off in Home Assistant too, and confirms none', async () => {
    const { app } = homeBox();
    const screen = await draw(theme, <MaintenanceBody ctx={ctxOf(app, { role: 'admin' })} />);
    try {
      await ready(screen);
      expect(hasId(screen, 'home-maintenance-why-admin')).toBe(true);
      expect(screen.texts()).toContain(W.waitingOwner);
      expect(screen.texts().join(' | ')).toContain(W.disabled);
      expect(confirms(screen)).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('through a Whombat the owner reads the review and confirms only at home', async () => {
    const { app } = homeBox();
    const screen = await draw(theme, <MaintenanceBody ctx={ctxOf(app, { route: 'whombat' })} />);
    try {
      await ready(screen);
      expect(hasId(screen, 'home-maintenance-why-route')).toBe(true);
      expect(confirms(screen)).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('the owner confirms once, at the revision read', async () => {
    const { app, sent, reads } = homeBox();
    const screen = await draw(theme, <MaintenanceBody ctx={ctxOf(app)} />);
    try {
      await ready(screen);
      // Only the jobs Home takes over ask the owner: what stays with Home Assistant has nothing to confirm.
      expect(confirms(screen).map((n) => n.props.accessibilityLabel)).toEqual([
        of(W.act.confirm, PRUNE.name),
        of(W.act.confirm, BACKUP.name),
      ]);
      await press(screen, 'button', of(W.act.confirm, PRUNE.name));
      await until(screen, () => hasId(screen, 'home-maintenance-said-done') && reads.length > 1);
      expect(sent).toEqual([{ revision: 7, ref: REFS.prune, confirm: true }]);
    } finally {
      await screen.unmount();
    }
  });

  it('a lost answer reads the review again and sends nothing again', async () => {
    const { app, sent, reads } = homeBox(() => {
      throw new Error('the line dropped');
    });
    const screen = await draw(theme, <MaintenanceBody ctx={ctxOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', of(W.act.confirm, PRUNE.name));
      await until(screen, () => hasId(screen, 'home-maintenance-said-lost') && reads.length > 1);
      expect(screen.texts()).toContain(W.lost);
      expect(sent).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('shows a job’s steps with Home’s reason for each', async () => {
    const { app } = homeBox();
    const screen = await draw(theme, <MaintenanceBody ctx={ctxOf(app)} />);
    try {
      await ready(screen);
      await press(screen, 'button', of(W.act.details, BACKUP.name));
      expect(hasId(screen, `home-maintenance-steps-${REFS.backup}`)).toBe(true);
      const texts = screen.texts();
      expect(texts).toContain(W.reasons.own_backups);
      expect(texts).toContain(W.moreSteps(2, { count: 2 }));
    } finally {
      await screen.unmount();
    }
  });
});

describe('where the move stands, and in Dutch', () => {
  it('opens on the maintenance jobs', async () => {
    const { app } = homeBox();
    const screen = await draw(
      'light',
      <StatusScreen ctx={ctxOf(app)} backLabel="Home" onBack={() => {}} onAction={() => {}} maintenance />,
    );
    try {
      await ready(screen);
      const pill = roles(screen, 'radio').find((n) => n.props.testID === 'home-move-in-view-maintenance');
      expect(pill?.props.accessibilityState?.checked).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it('reads in Dutch', async () => {
    const { app } = homeBox();
    const screen = await draw('light', <MaintenanceBody ctx={ctxOf(app, { locale: 'nl' })} />);
    try {
      await ready(screen);
      expect(screen.texts()).toContain(NW.title);
      expect(
        roles(screen, 'button').some(
          (n) => n.props.accessibilityLabel === of(NW.act.confirm, PRUNE.name, NW),
        ),
      ).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});
