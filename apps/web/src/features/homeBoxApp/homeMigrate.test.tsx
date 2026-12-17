/**
 * Migrate from Home Assistant on a shared Home box (Home API 2.23, `docs/design-handoff/home-migrate/`): Connect, Bring
 * in and Take over, Hand back, What still needs Home Assistant with Start over, the card on Rooms and the row in
 * Settings, against the fixture world's made-up Home box and Whombat (`@whombat/client/home-box-app/fake`), as its
 * owner, an admin or a member. Words come from the shared tree.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeMoveFill, homeMoveWords } from '@whombat/client/home-box-app';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HOME_MIGRATION_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomeMigratePage } from './HomeMigratePage';
import { HomeMigrateCard } from './HomeMigrateParts';

const W = homeMoveWords('en');

function services(as: 'owner' | 'admin' | 'member', migration: FakeMigrationScenario): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
  localStorage.removeItem('whombat:fixture-home-api');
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

function InHomeBox({ children }: { children: ReactNode }) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const connection = hub && entry ? hub.connection(entry.box) : null;
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

const page = (as: 'owner' | 'admin' | 'member', migration: FakeMigrationScenario, at = '/') =>
  renderIn(
    services(as, migration),
    <InHomeBox>
      <HomeMigratePage />
    </InHomeBox>,
    at,
  );

/** The element once it is there. */
async function found(selector: string, timeout = 5_000): Promise<HTMLElement> {
  return waitFor(
    () => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el as HTMLElement;
    },
    { timeout },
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

const shown = (text: string) => (document.body.textContent ?? '').includes(text);

describe('Connect and Bring in', () => {
  it('chooses the one Home Assistant that works, brings the home in on one page and says what Home guessed', async () => {
    const user = userEvent.setup();
    page('owner', 'not_started');
    await found('[data-home-migrate-step="connect"]');
    // The one that works is chosen by itself; the one that can't be used can't be.
    const works = await found('[data-home-migrate-ha-state="works"]');
    await waitFor(() => expect(works.getAttribute('aria-checked')).toBe('true'));
    expect(
      document.querySelector('[data-home-migrate-ha-state="cant_use"]')?.getAttribute('aria-disabled'),
    ).toBe('true');
    expect(shown(W.connect.leadOne)).toBe(true);
    // The address and a token stay one press away, and the list one press back.
    await user.click(await found('[data-home-migrate-manual]'));
    await found('[data-home-migrate-ha-url]');
    await user.click(await found('[data-home-migrate-from-whombats]'));
    await found('[data-home-migrate-ha-state="works"]');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));

    // Bring in reads Home Assistant by itself and shows what comes in, with no rooms step after it.
    await found('[data-home-migrate-step="bring_in"]');
    await found('[data-home-migrate-card="devices"]');
    await user.click(await enabled('[data-home-migrate-primary="bring-in"]'));

    // Brought in: the rooms by floor, each guess in place with Change; Home only reads until Take over.
    await found('[data-home-migrate-step="brought_in"]', 10_000);
    await found('[data-home-migrate-guess] [data-home-migrate-change]');
    expect(shown(W.broughtIn.quiet)).toBe(true);
    await user.click(await enabled('[data-home-migrate-primary="brought-in"]'));
    await found('[data-home-migrate-step="take_over"]');
  });

  it('moves a guessed device to another room, and says who moved it', async () => {
    const user = userEvent.setup();
    page('owner', 'shadow', '/?step=brought_in');
    await found('[data-home-migrate-step="brought_in"]');
    const change = await found('[data-home-migrate-change="place"]');
    const guess = change.closest('[data-home-migrate-guess]') as HTMLElement;
    await user.click(change);
    const pick = guess.querySelector('[data-home-migrate-room-pick]') as HTMLSelectElement;
    const other = [...pick.options].find((x) => x.value !== pick.value);
    expect(other).toBeTruthy();
    await user.selectOptions(pick, other?.value ?? '');
    await user.click(guess.querySelector('[data-home-migrate-move]') as HTMLElement);
    await waitFor(() => expect(shown(W.guess.movedBy.split('{')[0] ?? '')).toBe(true), { timeout: 5_000 });
  });

  it('connects Home Assistant by its address and a token for someone with no Whombat of theirs', async () => {
    const user = userEvent.setup();
    page('admin', 'not_started');
    // No Whombat reaches one: the lead says none, and the form is one press away.
    await user.click(await found('[data-home-migrate-manual]'));
    await user.type(await found('[data-home-migrate-ha-url]'), 'http://homeassistant.local:8123');
    await user.type(await found('[data-home-migrate-ha-token]'), 'example-ha-admin-token-0000');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));
    await found('[data-home-migrate-step="bring_in"]');
  });

  it('says an address that isn’t one under the address', async () => {
    const user = userEvent.setup();
    page('admin', 'not_started', '/?manual=true');
    await user.type(await found('[data-home-migrate-ha-url]'), '10.100.20.10:8123');
    await user.type(await found('[data-home-migrate-ha-token]'), 'example-ha-admin-token-0000');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));
    await waitFor(() => expect(shown(W.manual.badUrl)).toBe(true));
    expect(document.querySelector('[data-home-migrate-ha-url]')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    page('member', 'shadow');
    await found('[data-home-migrate="member"]');
    expect(document.querySelector('[data-home-migrate-step]')).toBeNull();
  });

  it('says a Home box below Home API 2.23 updates itself first', async () => {
    localStorage.setItem('whombat:fixture-home-api', '2.22');
    page('owner', 'shadow');
    await found('[data-home-migrate="old"]');
    expect(document.querySelector('[data-home-migrate-step]')).toBeNull();
  });
});

describe('Take over', () => {
  it('takes over control, each room and the energy manager with one button, then Home runs it', async () => {
    const user = userEvent.setup();
    page('owner', 'shadow');
    await found('[data-home-migrate-step="take_over"]');
    expect(
      document
        .querySelector('[data-home-migrate-take="control"]')
        ?.getAttribute('data-home-migrate-take-show'),
    ).toBe('ready');
    await user.click(await enabled('[data-home-migrate-primary="take-over"]'));
    // Every row done, or one needing a look with Take over the rest: what went over stays Home's.
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-home-migrate-step="runs"]') ??
            (shown(W.takeOver.rest) ? document.body : null),
        ).not.toBeNull(),
      { timeout: 15_000 },
    );
  });

  it('leaves control to the owner: an admin reads why instead of the button', async () => {
    page('admin', 'shadow');
    await found('[data-home-migrate-owner-only]');
    expect(document.querySelector('[data-home-migrate-primary="take-over"]')).toBeNull();
  });

  it('hands a room back, then hands everything back after asking once', async () => {
    const user = userEvent.setup();
    page('owner', 'done');
    await found('[data-home-migrate-step="runs"]');
    const back = await enabled('[data-home-migrate-hand-back]');
    const key = back.getAttribute('data-home-migrate-hand-back') as string;
    await user.click(back);
    await waitFor(
      () =>
        expect(
          document
            .querySelector(`[data-home-migrate-take="${key}"]`)
            ?.getAttribute('data-home-migrate-take-show'),
        ).toBe('handed'),
      { timeout: 5_000 },
    );
    await user.click(await enabled('[data-home-migrate-everything]'));
    await found('[data-home-migrate-dialog="hand-back"]');
    await user.click(await enabled('[data-home-migrate-everything-confirm]'));
    // Home only reads again: Take over, step 3, with its button.
    await found('[data-home-migrate-step="take_over"]', 10_000);
    await enabled('[data-home-migrate-primary="take-over"]');
  });
});

describe('What still needs Home Assistant', () => {
  it('lists what Home Assistant still runs and what only it reaches; Start over asks once, then Connect', async () => {
    const user = userEvent.setup();
    page('owner', 'done', '/?status=true');
    await found('[data-home-migrate-step="status"]');
    await found('[data-home-migrate-card="still-runs"]');
    await found('[data-home-migrate-card="reach"]');
    await user.click(await enabled('[data-home-migrate-start-over]'));
    await found('[data-home-migrate-dialog="start-over"]');
    // Home runs the home: it hands everything back first, and the check unlocks Start over.
    const confirm = await found('[data-home-migrate-start-over-confirm]');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(await found('[data-home-migrate-start-over-sure]'));
    await user.click(await enabled('[data-home-migrate-start-over-confirm]'));
    await found('[data-home-migrate-step="connect"]', 10_000);
  });

  it('offers Home’s AI where it is set up, and shows what it suggests once it is done', async () => {
    const user = userEvent.setup();
    page('owner', 'done', '/?status=true');
    const offer = await found('[data-home-migrate-ai="offer"]');
    expect(offer.textContent).toContain(W.still.ai);
    await user.click(offer.querySelector('button') as HTMLElement);
    await found('[data-home-migrate-ai="working"]');
    await found('[data-home-migrate-ai="head"], [data-home-migrate-ai="none"]', 12_000);
  }, 20_000);

  it('gives an admin no Start over', async () => {
    page('admin', 'done', '/?status=true');
    await found('[data-home-migrate-step="status"]');
    await found('[data-home-migrate-again]');
    expect(document.querySelector('[data-home-migrate-start-over]')).toBeNull();
  });
});

describe('Rooms and Settings', () => {
  function Card() {
    const here = useHomeBoxHere();
    const overview = useHomeOverview(here?.state.phase === 'open' ? here.api : null);
    return here && overview.data ? <HomeMigrateCard here={here} overview={overview.data} /> : null;
  }

  it('says on Rooms that Home only reads, with Go on for an owner', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="reads"]');
    expect(card.textContent).toContain(W.card.reads);
    expect(card.querySelector('[data-home-migrate-card-open]')?.textContent).toBe(W.goOn);
  });

  it('gives a member the card without its button', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="reads"]');
    expect(card.querySelector('[data-home-migrate-card-open]')).toBeNull();
  });

  it('closes the card after Take over on this device', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'done'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    await found('[data-home-migrate-card="done"]');
    await user.click(await found('[data-home-migrate-card-close]'));
    await waitFor(() => expect(document.querySelector('[data-home-migrate-card="done"]')).toBeNull());
  });

  it('shows where the move stands in Settings, one row', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const row = await found('[data-home-box-row="migrate"]');
    expect(row.textContent).toContain(homeMoveFill(W.settings.brought, {}));
    expect(row.querySelector('[data-home-migrate-row="shadow"]')?.textContent).toBe(W.open);
    expect(document.querySelector('[data-home-box-row="home-assistant"]')).toBeNull();
  });

  it('gives a member no row', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await found('[data-home-box-row="you"]');
    expect(document.querySelector('[data-home-box-row="migrate"]')).toBeNull();
  });
});
