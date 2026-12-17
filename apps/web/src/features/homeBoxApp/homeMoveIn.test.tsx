/**
 * The familiar move-in on a Home box speaking Home API 2.22: each person's start screen right after Bring in, where each
 * thing stands with the owner's compatibility switch, Bring in from a Whombat's folder, a dashboard light Home
 * reaches only through Home Assistant, and Shadow as only a pause (no score, nothing to wait for). Against the fixture world's made-up Home box and Whombat
 * (`@whombat/client/home-box-app/fake`), as its owner, an admin or a member.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { type HomeAppApi, homeMigrateWords, homeMoveInWords } from '@whombat/client/home-box-app';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_DASHBOARDS_FIXTURE_KEY, HOME_MIGRATION_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { EN_HOME_MOVE } from '../../i18n/en-home-move';
import { HomeDashboardPage } from '../homeDashboards/HomeDashboard';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomeMigratePage } from './HomeMigratePage';
import { HomeMigrateCard } from './HomeMigrateParts';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const W = homeMigrateWords('en');
const MW = homeMoveInWords('en');

function services(
  as: 'owner' | 'admin' | 'member',
  migration: FakeMigrationScenario,
  dashboards: 'none' | 'family' = 'none',
): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, dashboards);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
  localStorage.removeItem(HOME_DASHBOARDS_FIXTURE_KEY);
});

function renderIn(app: AppServices, ui: ReactNode, at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: [at] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

/** The Home box's own query client in the test that runs, to see which calls its pages read. */
const box: { client: QueryClient | null } = { client: null };

/** The Home box's calls the page has read so far, or is reading, by name; a query left switched off reads nothing. */
function readCalls(): Set<string> {
  const asked = (box.client?.getQueryCache().findAll() ?? []).filter(
    (q) => q.state.dataUpdateCount + q.state.errorUpdateCount > 0 || q.state.fetchStatus !== 'idle',
  );
  return new Set(asked.map((q) => (q.queryKey[2] as { call?: string } | undefined)?.call ?? ''));
}

function InHomeBox({ children }: { children: ReactNode }) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const connection = hub && entry ? hub.connection(entry.box) : null;
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  box.client = client;
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

const migrate = (as: 'owner' | 'admin' | 'member', scenario: FakeMigrationScenario, at: string) =>
  renderIn(
    services(as, scenario),
    <InHomeBox>
      <HomeMigratePage />
    </InHomeBox>,
    at,
  );

async function found(selector: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el as HTMLElement;
    },
    { timeout: 5_000 },
  );
}

const enabled = async (selector: string) =>
  waitFor(
    () => {
      const el = document.querySelector(selector) as HTMLButtonElement | null;
      if (!el || el.disabled) throw new Error(`${selector} isn't ready`);
      return el;
    },
    { timeout: 5_000 },
  );

const checked = (selector: string) => (document.querySelector(selector) as HTMLInputElement | null)?.checked;

describe('restarting the move', () => {
  it.each(['choose', 'shadow'] as const)(
    'starts with the connection from %s after confirmation',
    async (stage) => {
      const user = userEvent.setup();
      migrate('admin', stage, '/?restart=true');
      expect((await found('[data-home-migrate-restart-confirm]')).textContent).toContain(MW.restart.pick);
      expect(readCalls().has('import.preview')).toBe(false);
      await user.click(await enabled('[data-home-restart-begin]'));
      await found('[data-home-migrate-step="home_assistant"]');
      await user.click(await enabled('[data-home-migrate-continue]'));
      await found('[data-home-migrate-step="bring_in"]');
      await user.click(await enabled('[data-home-migrate-continue]'));
      await found('[data-home-move-in="starts"]');
    },
  );
  it.each(['taking_over', 'done'] as const)('keeps the existing connection during %s', async (stage) => {
    const user = userEvent.setup();
    migrate('owner', stage, '/?restart=true');
    expect((await found('[data-home-migrate-restart-confirm]')).textContent).toContain(MW.restart.locked);
    await user.click(await enabled('[data-home-restart-begin]'));
    await found('[data-home-migrate-step="bring_in"]');
    await user.click(await enabled('[data-home-migrate-back]'));
    await found('[data-home-migrate-restart-confirm]');
  });
  it('keeps the restart link private to people allowed to set up Home', async () => {
    migrate('member', 'shadow', '/?restart=true');
    await found('[data-home-migrate="not-yours"]');
    expect(document.querySelector('[data-home-restart-begin]')).toBeNull();
  });
});

/** Hands the page's Home box connection to `on` before the page asks it anything. */
function Tap({ on }: { on: (app: HomeAppApi) => void }) {
  const app = useHomeBoxHere()?.app;
  useState(() => app && on(app));
  return null;
}

/** The clear page, with every `migration.clearImport` answer passed through `edit` (by how many came before). */
function clearPage(
  scenario: FakeMigrationScenario,
  edit?: (out: Record<string, unknown>, n: number) => Record<string, unknown>,
) {
  const calls: Record<string, unknown>[] = [];
  const box: { app: HomeAppApi | null } = { app: null };
  const tap = (app: HomeAppApi) => {
    box.app = app;
    const real = app.call.bind(app);
    vi.spyOn(app, 'call').mockImplementation((async (call: string, input: Record<string, unknown>) => {
      const out = await real(call as never, input as never);
      if (call !== 'migration.clearImport') return out;
      calls.push(input);
      return edit ? edit(out as Record<string, unknown>, calls.length - 1) : out;
    }) as never);
  };
  renderIn(
    services('owner', scenario),
    <InHomeBox>
      <Tap on={tap} />
      <HomeMigratePage />
    </InHomeBox>,
    '/?clear=true',
  );
  return Object.assign(calls, { box });
}

describe('clearing the Home Assistant import', () => {
  it('shows what goes, needs an explicit yes and opens the move fresh', async () => {
    const user = userEvent.setup();
    const calls = clearPage('shadow');
    const counts = await found('[data-home-clear-import-counts]');
    expect(counts.textContent).toContain(MW.clear.removes);
    expect([...calls]).toEqual([{}]);
    const submit = await found('[data-home-clear-import-submit]');
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.click(await found('[data-home-clear-import-sure]'));
    await user.click(await enabled('[data-home-clear-import-submit]'));
    await found('[data-home-migrate-step="home_assistant"]');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({ confirm: expect.any(String) });
    expect(document.querySelector('[data-home-clear-import]')).toBeNull();
  });
  it('asks again when the import changed since the preview', async () => {
    const user = userEvent.setup();
    const calls = clearPage('shadow');
    await user.click(await found('[data-home-clear-import-sure]'));
    // Someone else changes the move meanwhile.
    await calls.box.app?.call('migration.set', { do: 'keep_listening' });
    await user.click(await enabled('[data-home-clear-import-submit]'));
    expect((await found('[data-home-clear-import="stale"] [data-home-clear-import-note]')).textContent).toBe(
      MW.clear.stale,
    );
    expect(checked('[data-home-clear-import-sure]')).toBe(false);
    expect((document.querySelector('[data-home-clear-import-submit]') as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(await found('[data-home-clear-import-sure]'));
    await user.click(await enabled('[data-home-clear-import-submit]'));
    await found('[data-home-migrate-step="home_assistant"]');
    expect(calls).toHaveLength(3);
    expect(calls[2]).not.toEqual(calls[1]);
  });
  it('sends the owner to Hand back everything first while Home runs part of the home', async () => {
    clearPage('taking_over');
    const note = await found('[data-home-clear-import="hand_back"] [data-home-clear-import-note]');
    expect(note.textContent).toBe(MW.clear.handBack);
    expect(document.querySelector('[data-home-clear-import-submit]')).toBeNull();
  });
  it.each([
    ['in_use', MW.clear.inUse],
    ['busy', MW.clear.busy],
  ] as const)('can’t clear while %s and can look again', async (state, text) => {
    const user = userEvent.setup();
    const calls = clearPage('shadow', (out, n) => (n === 0 ? { ...out, state, confirm: null } : out));
    expect((await found('[data-home-clear-import-note]')).textContent).toBe(text);
    expect(document.querySelector('[data-home-clear-import-submit]')).toBeNull();
    await user.click(await enabled('[data-home-clear-import-retry]'));
    await found('[data-home-clear-import="preview"]');
    expect(calls).toHaveLength(2);
  });
  it('says there is nothing to clear', async () => {
    clearPage('not_started');
    expect((await found('[data-home-clear-import="empty"] [data-home-clear-import-note]')).textContent).toBe(
      MW.clear.empty,
    );
    expect(document.querySelector('[data-home-clear-import-sure]')).toBeNull();
  });
  it('is the owner’s alone, in Settings and on its page', async () => {
    renderIn(
      services('owner', 'not_started'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const link = await found('[data-home-migrate-clear]');
    expect(link.textContent).toBe(MW.clear.label);
    expect(link.getAttribute('href')).toContain('clear=true');
  });
  it('isn’t offered to an admin', async () => {
    renderIn(
      services('admin', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
        <HomeMigratePage />
      </InHomeBox>,
      '/?clear=true',
    );
    await found('[data-home-migrate-restart]');
    expect(document.querySelector('[data-home-migrate-clear]')).toBeNull();
    expect(document.querySelector('[data-home-clear-import]')).toBeNull();
  });
});

describe('the start screens', () => {
  it('recommends the owner’s own start, copies it for them alone and shows it before the rest of the move', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    const pick = (await found('[data-home-move-in-start-pick]')) as HTMLSelectElement;
    expect(pick.value).toBe('dashboard-wall');
    expect(checked('[data-home-move-in-layout="familiar"] input')).toBe(true);
    await found('[data-home-move-in-copy="dashboard-wall"]');
    // Private by default: sharing it is the owner's own tick.
    expect(checked('[data-home-move-in-share-yours]')).toBe(false);
    expect(checked('[data-home-move-in-household]')).toBe(false);

    await user.click(await enabled('[data-home-migrate-continue]'));
    const familiar = await found('[data-home-move-in-familiar]');
    expect(familiar.querySelectorAll('li').length).toBeGreaterThan(0);
    // It became their start, so Open it now opens Home itself.
    const open = await found('[data-home-move-in-open]');
    expect(open.getAttribute('href')).not.toContain('/dashboards/');
    expect(document.querySelector('[data-home-move-in="starts-done"] [role="status"]')).not.toBeNull();

    // What the copy left out, folded until the owner opens it: each part as Home Assistant names it, and why.
    const left = await found('[data-home-move-in-left-out-copy]');
    const toggle = left.querySelector('button[aria-expanded]') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const parts = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(parts?.hidden).toBe(true);
    expect(left.textContent).toContain(MW.starts.onlyYou);
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(parts?.hidden).toBe(false);
    const listed = left.querySelectorAll('[data-home-move-in-left-out-part]');
    expect(listed.length).toBe(7);
    expect(left.textContent).toContain(MW.starts.leftOut.count(7));
    expect(left.textContent).toContain('custom:weather-radar-card');
    await user.click(toggle);
    expect(parts?.hidden).toBe(true);

    await found('[data-home-move-in-compat="off"]');
    await user.click(await enabled('[data-home-move-in-compat-on]'));
    await user.click(await enabled('[data-home-move-in-compat-yes]'));
    await found('[data-home-move-in-compat="on"]');
    // The rest of the move comes after: Home's AI, nothing ticked away.
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
    expect(checked('[data-home-move-ai-part="answers"]')).toBe(true);
  });

  it('takes another start the owner picks, and doesn’t copy one Home brought in before a second time', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    const pick = (await found('[data-home-move-in-start-pick]')) as HTMLSelectElement;
    await user.selectOptions(pick, 'lovelace');
    expect(pick.value).toBe('lovelace');
    // The recommendation is now the owner's choice, and the other dashboard isn't copied.
    await waitFor(() =>
      expect(document.querySelector('[data-home-move-in-copy="dashboard-wall"]')).toBeNull(),
    );
    expect(document.querySelector('[data-home-move-in-copy="lovelace"]')).toBeNull();
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
    expect(document.querySelector('[data-home-move-in="starts-done"]')).toBeNull();
  });

  it.each(['choose', 'taking_over'] as const)(
    'asks Home’s AI to improve the layout with only the dashboards ticked during %s',
    async (step) => {
      const user = userEvent.setup();
      migrate('owner', step, '/?starts=true');
      await user.click(await found('[data-home-move-in-layout="improve"] input'));
      await found('[data-home-move-in-ai-next]');
      await user.click(await enabled('[data-home-migrate-continue]'));
      await found('[data-home-move-in="starts-done"] [data-home-move-in-ai-next]');
      await user.click(await enabled('[data-home-migrate-continue]'));
      await found('[data-home-move-ai="start"]');
      expect(checked('[data-home-move-ai-part="dashboards"]')).toBe(true);
      expect(checked('[data-home-move-ai-part="answers"]')).toBe(false);
      expect(checked('[data-home-move-ai-part="automations"]')).toBe(false);
    },
  );

  it('starts fresh without copying anything', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    await user.click(await found('[data-home-move-in-layout="fresh"] input'));
    await waitFor(() => expect(document.querySelector('[data-home-move-in-yours]')).toBeNull());
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
  });
});

describe('where each thing stands', () => {
  it('filters the rows, opens one’s reasons, and switches compatibility on only after the owner’s yes', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?status=true');
    await found('[data-home-move-in-summary]');
    await found('[data-home-move-in-row]');
    // What it says of Home Assistant is what Bring in saw: nothing here is read from it again.
    expect((await found('[data-home-move-in-evidence]')).textContent).toBe(MW.status.evidence);
    const all = document.querySelectorAll('[data-home-move-in-row]').length;

    await user.click(await found('[data-home-move-in-state="native"]'));
    await waitFor(() => {
      const states = [...document.querySelectorAll('[data-home-move-in-row]')].map((r) =>
        r.getAttribute('data-home-move-in-row-state'),
      );
      expect(states.length).toBeGreaterThan(0);
      expect(states.length).toBeLessThan(all);
      expect(new Set(states)).toEqual(new Set(['native']));
    });
    await user.click(await found('[data-home-move-in-filter="all"]'));
    await waitFor(() => expect(document.querySelectorAll('[data-home-move-in-row]').length).toBe(all));

    const head = (await found('[data-home-move-in-row] button[aria-expanded]')) as HTMLButtonElement;
    await user.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(head.getAttribute('aria-controls') ?? '')).not.toBeNull();

    // Off by default; the switch asks first, says when it asks again, and No sends nothing.
    await found('[data-home-move-in-compat="off"]');
    await user.click(await found('[data-home-move-in-compat-on]'));
    const yes = await enabled('[data-home-move-in-compat-yes]');
    expect(yes.closest('[role="dialog"]')?.textContent).toContain(MW.compatibility.renew);
    await user.click(yes);
    await found('[data-home-move-in-compat="on"]');
    expect((await found('[data-home-move-in-compat-renew]')).textContent).toBe(MW.compatibility.renew);
    // Pause is one press, without a question.
    await user.click(await enabled('[data-home-move-in-compat-off]'));
    await found('[data-home-move-in-compat="off"]');
  });

  it('offers no way to enable compatibility in read-only Shadow', async () => {
    migrate('owner', 'shadow', '/?status=true');
    await found('[data-home-move-in-compat-why="paused"]');
    expect(document.querySelector('[data-home-move-in-compat-on]')).toBeNull();
  });

  it('shows an admin where compatibility stands, without the owner’s switch', async () => {
    migrate('admin', 'shadow', '/?status=true');
    await found('[data-home-move-in-compat="off"]');
    expect(document.querySelector('[data-home-move-in-compat-on]')).toBeNull();
    expect(document.querySelector('[data-home-move-in-compat-off]')).toBeNull();
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    migrate('member', 'shadow', '/?status=true');
    await found('[data-home-migrate="not-yours"]');
    expect(document.querySelector('[data-home-move-in="status"]')).toBeNull();
  });

  it('opens the breakdown and the start screens from where the move stands', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/');
    await user.click(await found('[data-home-move-in-entry-open]'));
    await found('[data-home-move-in="status"]');
    await user.click(await found('[data-home-move-in-back]'));
    await user.click(await found('[data-home-move-in-entry-starts]'));
    await found('[data-home-move-in="starts"]');
  });
});

describe('Shadow without a score', () => {
  it('only pauses control: no score, nothing to wait for, Take over at once and no Compare read', async () => {
    const user = userEvent.setup();
    migrate('owner', 'shadow', '/');
    const page = await found('[data-home-migrate-screen="shadow"][data-home-migrate-shadow="paused"]');
    expect(page.textContent).toContain(EN_HOME_MOVE['hmi.shadow.lead']);
    expect((await found('[data-home-migrate-sent]')).textContent).toContain(
      EN_HOME_MOVE['hmi.shadow.nothing'],
    );
    // What still needs Home Assistant, and the start screens, stay below.
    await found('[data-home-move-in-entry]');
    for (const gone of ['tile', 'week', 'ready', 'explain', 'keep', 'day'])
      expect(document.querySelector(`[data-home-migrate-${gone}]`)).toBeNull();
    // The move itself is read; nothing that compares with Home Assistant is.
    expect(readCalls()).toContain('migration');
    for (const call of ['shadow.week', 'compare', 'homeAssistant']) expect(readCalls()).not.toContain(call);

    // Take over's steps at once, control first and the owner's to take.
    await user.click(await enabled('[data-home-migrate-take-now]'));
    await found('[data-home-migrate-screen="take_over"]');
    await enabled('[data-home-migrate-take="control"]');
    await found('[data-home-move-in-entry]');
    for (const call of ['shadow.week', 'compare']) expect(readCalls()).not.toContain(call);
  });

  it('says on Choose that Shadow has no score and no wait, and takes over at once from there', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/');
    const shadow = await found('[data-home-migrate-option="shadow"]');
    expect(shadow.textContent).toContain(EN_HOME_MOVE['hmi.choose.shadowText']);
    expect(shadow.textContent).toContain(EN_HOME_MOVE['hmi.choose.s3']);
    expect(shadow.textContent).toContain(EN_HOME_MOVE['hmi.choose.s4']);
    expect(shadow.textContent).not.toContain(W.choose.s3);
    expect(shadow.textContent).not.toContain(W.choose.s4);
    const take = await found('[data-home-migrate-option="take_over"]');
    expect(take.textContent).toContain(EN_HOME_MOVE['hmi.choose.takeWarn']);
    expect(take.textContent).not.toContain(W.choose.takeWarn);
    await user.click(await enabled('[data-home-migrate-choose-take]'));
    await found('[data-home-migrate-screen="take_over"]');
    await enabled('[data-home-migrate-take="control"]');
  });

  it('keeps an admin’s Take over to the owner’s control step', async () => {
    const user = userEvent.setup();
    migrate('admin', 'shadow', '/');
    await user.click(await enabled('[data-home-migrate-take-now]'));
    const control = (await found('[data-home-migrate-take="control"]')) as HTMLButtonElement;
    expect(control.disabled).toBe(true);
  });
});

/** The move's card as Home's Rooms shows it. */
function Card() {
  const here = useHomeBoxHere();
  const overview = useHomeOverview(here?.state.phase === 'open' ? here.api : null);
  return here && overview.data ? <HomeMigrateCard here={here} overview={overview.data} /> : null;
}

describe('the move on Home and in Settings', () => {
  it('draws no good days on Home’s card while Home listens, and reads no score for it', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card]');
    expect(card.textContent).toContain(EN_HOME_MOVE['hmi.move.shadowLine']);
    expect(card.querySelector('[data-home-migrate-dots]')).toBeNull();
    expect(readCalls()).not.toContain('migration');
  });

  it('offers Take over from Home’s card once Home is ready, without the week', async () => {
    renderIn(
      services('owner', 'ready'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="ready"]');
    expect(card.textContent).toContain(EN_HOME_MOVE['hmi.move.shadowLine']);
    expect(card.textContent).not.toContain(W.card.readyLine);
    expect(card.querySelector('[data-home-migrate-dots]')).toBeNull();
    expect(card.querySelector('[data-home-migrate-card-open]')?.getAttribute('href')).toContain('take=true');
  });

  it('keeps a member’s card in their own words', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card]');
    expect(card.textContent).toContain(W.card.shadowMember);
    expect(card.querySelector('[data-home-migrate-card-open]')).toBeNull();
    expect(card.querySelector('[data-home-migrate-dots]')).toBeNull();
  });

  it('says in Settings where Shadow stands without good days', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await found('[data-home-box-row="migrate"] [data-home-migrate-row="shadow"]');
    const restart = await found('[data-home-migrate-restart]');
    expect(restart.textContent).toBe(MW.restart.label);
    expect(restart.getAttribute('href')).toContain('restart=true');
    expect(document.querySelector('[data-home-box-row="migrate"] b')?.textContent).toBe(
      EN_HOME_MOVE['hmi.move.rowShadow'],
    );
  });

  it('starts the move without a week of listening, on Home’s card and in Settings', async () => {
    renderIn(
      services('owner', 'not_started'),
      <InHomeBox>
        <Card />
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="start"]');
    expect(card.textContent).toContain(EN_HOME_MOVE['hmi.move.startLine']);
    const row = await found('[data-home-box-row="migrate"]');
    await waitFor(() => expect(row.textContent).toContain(EN_HOME_MOVE['hmi.move.startLine']));
    expect(row.textContent).not.toContain(W.settings.rowNone);
    expect(row.querySelector('[data-home-migrate-restart]')).toBeNull();
  });
});

describe('Bring in from a Whombat’s folder', () => {
  it('reads the connection by itself and a folder only on Read it, saying which sources it read', async () => {
    const user = userEvent.setup();
    migrate('owner', 'bring_in', '/');
    await found('[data-home-migrate-group="devices"]');
    await found('[data-home-move-in-sources]');
    expect(checked('[data-home-move-in-source="live"]')).toBe(true);
    await user.click(await found('[data-home-move-in-source="both"]'));
    expect(checked('[data-home-move-in-source="both"]')).toBe(true);
    // Nothing is read until Read it.
    expect(document.querySelector('[data-home-move-in-from-files]')).toBeNull();
    await user.click(await enabled('[data-home-move-in-read]'));
    await found('[data-home-move-in-from-files] li');
    // The start screens come next, so dashboards aren't said to stay behind in Home Assistant.
    const left = await found('[data-home-migrate-group="left"]');
    expect(left.textContent).toContain(MW.sources.rest);
    expect(left.textContent).not.toContain(W.bringIn.rest);
  });
});

/** Switches compatibility on as the owner before the dashboard shows, as the status page's yes would. */
function CompatibilityOn({ children }: { children: ReactNode }) {
  const here = useHomeBoxHere();
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!here?.app || on) return;
    void here.app.call('migration.compatibility', { enabled: true }).then(() => setOn(true));
  }, [here?.app, on]);
  return on ? children : null;
}

function Dashboard({ id = FAKE_DASHBOARD_IDS.evening, page }: { id?: string; page?: string }) {
  const here = useHomeBoxHere();
  return here && here.state.phase === 'open' ? (
    <HomeDashboardPage here={here} id={id} pageKey={page ?? null} o={O} />
  ) : null;
}

describe('a dashboard light Home reaches through Home Assistant', () => {
  it('shows how it goes, and only explicit On and Off once the owner switched compatibility on', async () => {
    const user = userEvent.setup();
    renderIn(
      // Shadow holds every control, so the move is at Choose here.
      services('owner', 'choose', 'family'),
      <InHomeBox>
        <CompatibilityOn>
          <Dashboard />
        </CompatibilityOn>
      </InHomeBox>,
    );
    const lamp = await found('[data-dash-light="bedroom-lamp.on"][data-dash-light-moved]');
    expect(lamp.querySelector('[data-dash-light-via]')?.textContent).toBeTruthy();
    // The reading lamp is Home's own, and stays the card it was.
    expect(
      document.querySelector('[data-dash-light="living-reading-lamp.on"][data-dash-light-moved]'),
    ).toBeNull();
    const reading = () =>
      document.querySelector('[data-dash-light="bedroom-lamp.on"] small:not([data-dash-light-via])')
        ?.textContent;
    const before = reading();
    await user.click(await enabled('[data-dash-light="bedroom-lamp.on"] [data-dash-light-on]'));
    // Home Assistant confirmed it: the card shows the new reading, and Off stays a press of its own.
    await waitFor(() => expect(reading()).not.toBe(before), { timeout: 5_000 });
    expect(await enabled('[data-dash-light="bedroom-lamp.on"] [data-dash-light-off]')).not.toBeNull();
  });

  it('offers no On and Off through Home Assistant while compatibility is off', async () => {
    renderIn(
      services('owner', 'choose', 'family'),
      <InHomeBox>
        <Dashboard />
      </InHomeBox>,
    );
    const lamp = await found('[data-dash-light="bedroom-lamp.on"][data-dash-light-moved]');
    expect(lamp.querySelector('[data-dash-light-on]')).toBeNull();
    expect(lamp.querySelector('[data-dash-light-via]')?.textContent).toBeTruthy();
  });

  it('leaves an admin’s dashboard as it was', async () => {
    renderIn(
      services('admin', 'shadow', 'family'),
      <InHomeBox>
        <Dashboard id={FAKE_DASHBOARD_IDS.family} page="kitchen" />
      </InHomeBox>,
    );
    await found('[data-dash-light]');
    expect(document.querySelector('[data-dash-light-moved]')).toBeNull();
  });
});
