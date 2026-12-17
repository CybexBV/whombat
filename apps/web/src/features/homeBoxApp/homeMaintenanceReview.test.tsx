// @vitest-environment jsdom
/**
 * The maintenance review on the web (Home API 2.35), against a stand-in Home box that answers `migration.maintenance`
 * and its confirmation for a made-up home, Birch Row: an older Home box and a member are never asked; an admin and a
 * Whombat's relay read every job but confirm none; the owner at home confirms once at the revision read; a refusal or a
 * lost answer reads the review again and sends nothing again; a job off in Home Assistant is still accounted for; the
 * next page is read on Show more; and What still needs Home Assistant opens the review as a tab of its own, kept in the
 * address and reached by keyboard.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useNavigate,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  fillWords,
  type HomeAppApi,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMoveWords,
  type Migration,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeBoxHere } from './context';
import { MaintenanceReview, maintenanceReviewShown } from './HomeMaintenanceReview';
import type { MoveCtx } from './HomeMigrateBits';
import { StatusScreen } from './HomeMigrateStatus';

const W = homeMaintenanceReviewWords('en');
const NW = homeMaintenanceReviewWords('nl');
type Version = NonNullable<HomeBoxHere['version']>;
const V35 = { major: 2, minor: 35 } as Version;
const V34 = { major: 2, minor: 34 } as Version;
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

/* Birch Row: 12 automations and scripts brought in, 3 of them maintenance. */

const REFS = {
  prune: 'lo_birchprunehistry',
  backup: 'lo_birchbackupnight',
  cleanup: 'lp_birchcleanupfile',
  restart: 'lo_birchrestartweek',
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
  confirmed: null as { at: string } | null,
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
const RESTART = {
  source: 'automation',
  ref: REFS.restart,
  name: 'Restart every Sunday',
  enabled: true,
  outcome: 'obsolete',
  maintenance: 'obsolete',
  effects: ['system_restarted'],
  steps: [
    {
      path: 'actions[0]',
      service: 'homeassistant.restart',
      effect: 'system_restarted',
      outcome: 'obsolete',
      reason: 'self_restarting',
    },
  ],
  moreSteps: 0,
  needsOwner: true,
  confirmed: null,
};

const TOTALS = {
  sources: 12,
  maintenance: 4,
  obsolete: 2,
  homeFeature: 1,
  stays: 1,
  mixed: 0,
  notMaintenance: 8,
  unjudged: 0,
  confirmed: 0,
};

const page = (revision: number, rows: unknown[], next: string | null = null) => ({
  status: 'review',
  revision,
  version: 2,
  totals: TOTALS,
  skipped: 0,
  rows,
  next,
});

type Input = Record<string, unknown>;

function homeBox({
  pages = (input: Input, revision: number): unknown =>
    input.after ? page(revision, [RESTART]) : page(revision, [PRUNE, BACKUP, CLEANUP], 'p2'),
  confirm = (input: Input, revision: number): unknown => ({
    status: 'done',
    revision: revision + 1,
    row: { ...PRUNE, confirmed: input.confirm ? { at: new Date().toISOString() } : null },
  }),
}: {
  pages?: (input: Input, revision: number) => unknown;
  confirm?: (input: Input, revision: number) => unknown;
} = {}) {
  const reads: Input[] = [];
  const sent: Input[] = [];
  let revision = 7;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'migration.maintenance') {
        reads.push(input);
        return pages(input, revision);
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

function hereOf(
  app: HomeAppApi,
  {
    role = 'owner',
    route = 'home_network',
    connected = true,
    version = V35,
  }: {
    role?: 'owner' | 'admin' | 'member' | null;
    route?: 'home_network' | 'whombat' | 'own_link';
    connected?: boolean;
    version?: Version;
  } = {},
): HomeBoxHere {
  return {
    box: 'box-a',
    base: '/homebox/box-a',
    role,
    version,
    app,
    state: connected
      ? { phase: 'open', route, api: version, you: null, reach: null }
      : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
  } as unknown as HomeBoxHere;
}

const ctxOf = (here: HomeBoxHere, locale = 'en') => ({ here, o: { ...O, locale } });

/** What still needs Home Assistant, as the move opens it once the home was brought in, its tabs in this address. */
function Status({ here }: { here: HomeBoxHere }) {
  const navigate = useNavigate();
  const ctx: MoveCtx = {
    ...ctxOf(here),
    home: 'Birch Row',
    w: homeMoveWords('en'),
    m: { state: 'done', step: null, takeOver: null } as unknown as Migration,
    owner: null,
    role: here.role === 'owner' ? 'owner' : 'admin',
    go: (search, replace = false) => void navigate({ to: '/', search: search as never, replace }),
    later: () => {},
    fail: () => {},
  };
  return <StatusScreen ctx={ctx} />;
}

function show(ui: ReactNode, qc = makeHomeBoxQueryClient(), at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <QueryClientProvider client={qc}>{ui}</QueryClientProvider>,
    }),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return Object.assign(render(<RouterProvider router={router} />), { router });
}

async function found<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): Promise<T> {
  return waitFor(() => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const job = (ref: string) => found<HTMLElement>(`[data-home-maintenance-row="${ref}"]`);
const confirmButton = (name: string) =>
  screen.getByRole('button', { name: fillWords(W.act.of, { action: W.act.confirm, name }) });

afterEach(() => cleanup());

describe('who sees the review', () => {
  it('is offered to owners and admins of a Home box that speaks 2.35', () => {
    const { app } = homeBox();
    expect(maintenanceReviewShown({ here: hereOf(app) })).toBe(true);
    expect(maintenanceReviewShown({ here: hereOf(app, { role: 'admin' }) })).toBe(true);
    expect(maintenanceReviewShown({ here: hereOf(app, { role: 'member' }) })).toBe(false);
    expect(maintenanceReviewShown({ here: hereOf(app, { role: null }) })).toBe(false);
    expect(maintenanceReviewShown({ here: hereOf(app, { version: V34 }) })).toBe(false);
  });

  it.each([
    ['an older Home box', { version: V34 }],
    ['a member', { role: 'member' as const }],
  ])('never asks for %s', async (_, over) => {
    const { app, reads } = homeBox();
    const { container } = show(<MaintenanceReview ctx={ctxOf(hereOf(app, over))} />);
    await waitFor(() => expect(container.querySelector('[data-home-maintenance]')).toBeNull());
    expect(reads).toHaveLength(0);
  });

  it('an admin reads every job and confirms none', async () => {
    const { app } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app, { role: 'admin' }))} />);
    const prune = await job(REFS.prune);
    expect((await found('[data-home-maintenance-why]')).textContent).toBe(W.access.admin);
    expect(prune.querySelector('[data-home-maintenance-state]')?.textContent).toBe(W.waitingOwner);
    expect(document.querySelector('[data-home-maintenance-confirm]')).toBeNull();
  });

  it('through a Whombat the owner reads the review, and confirms only at home', async () => {
    const { app } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app, { route: 'whombat' }))} />);
    await job(REFS.prune);
    expect((await found('[data-home-maintenance-why]')).textContent).toBe(W.access.route);
    expect(document.querySelector('[data-home-maintenance-confirm]')).toBeNull();
  });

  it('offline asks nothing', async () => {
    const { app, reads } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app, { connected: false }))} />);
    expect((await found('[data-home-maintenance="offline"]')).textContent).toContain(W.access.offline);
    expect(reads).toHaveLength(0);
  });

  it('says when nothing was brought in yet', async () => {
    const { app } = homeBox({ pages: () => ({ status: 'none' }) });
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    expect((await found('[data-home-maintenance="none"]')).textContent).toContain(W.access.none);
  });
});

describe('the review', () => {
  it('accounts for every job, a job off in Home Assistant too, and shows each step’s reason', async () => {
    const { app } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    await job(REFS.prune);
    expect(document.querySelector('[data-home-maintenance-sources]')?.textContent).toBe(
      W.totals.sources(12, { count: 12 }),
    );
    expect(document.querySelector('[data-home-maintenance-outcome="obsolete"]')?.textContent).toBe(
      W.totals.obsolete(2, { count: 2 }),
    );
    const backup = await job(REFS.backup);
    expect(backup.textContent).toContain(W.disabled);
    const cleanup = await job(REFS.cleanup);
    expect(cleanup.querySelector('[data-home-maintenance-state]')?.textContent).toBe(W.nothingToConfirm);
    expect(cleanup.querySelector('[data-home-maintenance-confirm]')).toBeNull();
    const toggle = within(backup).getByRole('button', {
      name: fillWords(W.act.of, { action: W.act.details, name: BACKUP.name }),
    });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const steps = await found('[data-home-maintenance-steps]', backup);
    expect(steps.textContent).toContain(W.reasons.own_backups);
    expect(steps.textContent).toContain('hassio.backup_full');
    expect(steps.textContent).toContain(W.moreSteps(2, { count: 2 }));
  });

  it('reads the next page on Show more', async () => {
    const { app, reads } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    await job(REFS.prune);
    expect(document.querySelector(`[data-home-maintenance-row="${REFS.restart}"]`)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: W.access.more }));
    await job(REFS.restart);
    expect(reads).toEqual([{}, { after: 'p2' }]);
    expect(screen.queryByRole('button', { name: W.access.more })).toBeNull();
  });

  it('reads in Dutch', async () => {
    const { app } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app), 'nl')} />);
    await job(REFS.prune);
    expect(screen.getByRole('heading', { name: NW.title })).toBeTruthy();
    expect(
      screen.getAllByRole('button', {
        name: fillWords(NW.act.of, { action: NW.act.confirm, name: PRUNE.name }),
      }),
    ).toHaveLength(1);
  });
});

describe('the owner’s confirmation', () => {
  it('confirms once, at the revision read, and says so', async () => {
    const { app, sent, reads } = homeBox();
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    await job(REFS.prune);
    fireEvent.click(confirmButton(PRUNE.name));
    const said = await found('[data-home-maintenance-outcome-said="done"]');
    expect(said.textContent).toBe(fillWords(W.done.confirmed, { name: PRUNE.name }));
    expect(sent).toEqual([{ revision: 7, ref: REFS.prune, confirm: true }]);
    await waitFor(() => expect(reads.length).toBeGreaterThan(1));
  });

  it('a lost answer reads the review again and sends nothing again', async () => {
    const { app, sent, reads } = homeBox({
      confirm: () => {
        throw new Error('the line dropped');
      },
    });
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    await job(REFS.prune);
    fireEvent.click(confirmButton(PRUNE.name));
    const lost = await found('[data-home-maintenance-outcome-said="lost"]');
    expect(lost.getAttribute('role')).toBe('alert');
    expect(lost.textContent).toBe(W.lost);
    await waitFor(() => expect(reads.length).toBeGreaterThan(1));
    expect(sent).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('a stale refusal reads again, and the next press names the new revision', async () => {
    const { app, sent } = homeBox({
      confirm: (_, revision) =>
        sent.length === 1
          ? { status: 'refused', why: 'stale', revision: revision + 1 }
          : {
              status: 'done',
              revision: revision + 1,
              row: { ...PRUNE, confirmed: { at: new Date().toISOString() } },
            },
    });
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    await job(REFS.prune);
    fireEvent.click(confirmButton(PRUNE.name));
    expect((await found('[data-home-maintenance-outcome-said="refused"]')).textContent).toBe(W.refused.stale);
    await found('[data-home-maintenance-revision="8"]');
    await waitFor(() => expect(confirmButton(PRUNE.name).hasAttribute('disabled')).toBe(false));
    fireEvent.click(confirmButton(PRUNE.name));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ revision: 8, ref: REFS.prune, confirm: true });
  });

  it('a confirmed job can be withdrawn', async () => {
    const { app, sent } = homeBox({
      pages: (_, revision) =>
        page(revision, [{ ...PRUNE, confirmed: { at: new Date().toISOString() } }, BACKUP, CLEANUP]),
    });
    show(<MaintenanceReview ctx={ctxOf(hereOf(app))} />);
    const prune = await job(REFS.prune);
    expect(
      prune.querySelector('[data-home-maintenance-state]')?.getAttribute('data-home-maintenance-state'),
    ).toBe('confirmed');
    fireEvent.click(
      screen.getByRole('button', { name: fillWords(W.act.of, { action: W.act.withdraw, name: PRUNE.name }) }),
    );
    await waitFor(() => expect(sent).toEqual([{ revision: 7, ref: REFS.prune, confirm: false }]));
  });
});

describe('on What still needs Home Assistant', () => {
  it('opens the review as a tab of its own, kept in the address, and leaves it by keyboard', async () => {
    const { app } = homeBox();
    const { router } = show(
      <Status here={hereOf(app)} />,
      makeHomeBoxQueryClient(),
      '/?status=true&maintenance=true',
    );
    await job(REFS.prune);
    const tabs = within(screen.getByRole('tablist', { name: homeLedgerWords('en').views.label }));
    expect(tabs.getAllByRole('tab')).toHaveLength(4);
    const review = tabs.getByRole('tab', { name: W.view });
    expect(review.getAttribute('aria-selected')).toBe('true');
    expect(router.state.location.search).toEqual({ status: true, maintenance: true });
    review.focus();
    fireEvent.keyDown(review, { key: 'Home' });
    await waitFor(() => expect(router.state.location.search).toEqual({ status: true }));
    await found('[data-home-migrate-still]');
    expect(document.querySelector('[data-home-maintenance]')).toBeNull();
  });

  it('offers no review below 2.35, even from the address, and asks nothing', async () => {
    const { app, reads } = homeBox();
    show(
      <Status here={hereOf(app, { version: V34 })} />,
      makeHomeBoxQueryClient(),
      '/?status=true&maintenance=true',
    );
    await found('[data-home-migrate-still]');
    expect(screen.queryByRole('tab', { name: W.view })).toBeNull();
    expect(reads).toEqual([]);
  });
});
