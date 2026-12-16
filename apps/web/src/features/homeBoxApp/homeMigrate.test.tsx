/**
 * The move from Home Assistant on a shared Home box (docs/decisions/home.md): the wizard's steps, Shadow, Take over and
 * Hand back, and Settings' two rows, against the fixture world's made-up Home box and Whombat
 * (`@whombat/client/home-box-app/fake`), as its owner, an admin or a member. Words come from the shared tree.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeMigrateWords } from '@whombat/client/home-box-app';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOME_HEALTH_FIXTURE_KEY,
  HOME_MIGRATION_FIXTURE_KEY,
  HOME_SAFETY_NOW_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomeMigratePage } from './HomeMigratePage';
import { HomeMigrateCard } from './HomeMigrateParts';

const W = homeMigrateWords('en');

function services(as: 'owner' | 'admin' | 'member', migration: FakeMigrationScenario): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
  localStorage.removeItem(HOME_SAFETY_NOW_FIXTURE_KEY);
  localStorage.removeItem(HOME_HEALTH_FIXTURE_KEY);
});

/** A Home box from before the familiar move-in (it says Home API 2.7), where Shadow has its score and its week. */
const older = () => localStorage.setItem(HOME_HEALTH_FIXTURE_KEY, 'legacy');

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

/** The element once it is there. */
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

describe('the wizard', () => {
  it('picks the Home Assistant the person’s Whombat reaches, brings the home in, checks a guess and starts Shadow', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'not_started'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    // The one that works is picked by itself; the one that can't be used can't be picked.
    const works = await found('[data-home-migrate-ha-state="works"]');
    expect(works.getAttribute('aria-checked')).toBe('true');
    expect(
      document.querySelector('[data-home-migrate-ha-state="cant_use"]')?.getAttribute('aria-disabled'),
    ).toBe('true');
    // The address and a token stay one press away, and the list one press back.
    await user.click(await found('[data-home-migrate-direct]'));
    await found('[data-home-migrate-ha-url]');
    await user.click(await found('[data-home-migrate-from-whombats]'));
    await found('[data-home-migrate-ha-state="works"]');
    await user.click(await enabled('[data-home-migrate-continue]'));

    // Bring in reads Home Assistant at once, then brings it in.
    await found('[data-home-migrate-step="bring_in"]');
    await found('[data-home-migrate-group="devices"]');
    await user.click(await enabled('[data-home-migrate-continue]'));

    // At 2.22 each person's start comes first: the familiar one is copied and shown before the rest of the move.
    await found('[data-home-move-in="starts"]');
    await found('[data-home-move-in-copies]');
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-in="starts-done"]');
    await found('[data-home-move-in-open]');
    await user.click(await enabled('[data-home-migrate-continue]'));

    // Home's AI may sort out the rest: step 3 of 5, skipped here.
    await found('[data-home-move-ai="start"]');
    await user.click(await enabled('[data-home-move-ai-skip]'));

    // A guess answered Right says it was checked.
    await found('[data-home-migrate-step="rooms"]');
    const right = await found('[data-home-migrate-guess] [data-home-migrate-right]');
    const guess = right.closest('[data-home-migrate-guess]')?.getAttribute('data-home-migrate-guess');
    await user.click(right);
    await waitFor(() =>
      expect(
        document.querySelector(`[data-home-migrate-guess="${guess}"] [data-home-migrate-right]`),
      ).toBeNull(),
    );
    await user.click(await enabled('[data-home-migrate-continue]'));

    await found('[data-home-migrate-step="choose"]');
    await user.click(await enabled('[data-home-migrate-start-shadow]'));
    // At 2.22 Shadow only pauses control: what proves nothing was sent, and no score to wait for.
    await found('[data-home-migrate-screen="shadow"][data-home-migrate-shadow="paused"]');
    await found('[data-home-migrate-sent]');
    expect(document.querySelector('[data-home-migrate-tile]')).toBeNull();
  });

  it('connects Home Assistant by its address and a token for someone with no Whombat of theirs', async () => {
    const user = userEvent.setup();
    renderIn(
      services('admin', 'not_started'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await user.type(await found('[data-home-migrate-ha-url]'), 'http://homeassistant.local:8123');
    await user.type(await found('[data-home-migrate-ha-token]'), 'example-ha-admin-token-0000');
    expect(document.querySelector('[data-home-migrate-from-whombats]')).toBeNull();
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-migrate-step="bring_in"]');
  });

  it('goes back a step, and the move keeps where it is', async () => {
    const user = userEvent.setup();
    renderIn(
      services('admin', 'rooms'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate-step="rooms"]');
    // Back is Sort it out, step 3 of 5, which changes nothing until Start; Skip comes back.
    await user.click(await enabled('[data-home-migrate-back]'));
    await found('[data-home-move-ai="start"]');
    await user.click(await enabled('[data-home-move-ai-skip]'));
    await found('[data-home-migrate-step="rooms"]');
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate="not-yours"]');
    expect(document.querySelector('[data-home-migrate-step]')).toBeNull();
  });
});

describe('Shadow on an older Home box', () => {
  it('keeps the day’s score, the week and Take over now while the seventh good day is to come', async () => {
    older();
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate-screen="shadow"]');
    await found('[data-home-migrate-tile="matched"]');
    await found('[data-home-migrate-tile="good"]');
    await found('[data-home-migrate-week]');
    expect(document.querySelector('[data-home-migrate-shadow="paused"]')).toBeNull();
    expect(document.querySelector('[data-home-migrate-take-now]')).not.toBeNull();
    expect(document.querySelector('[data-home-migrate-ready]')).toBeNull();
  });

  it('draws the good days on Home’s card', async () => {
    older();
    function Card() {
      const here = useHomeBoxHere();
      const overview = useHomeOverview(here?.state.phase === 'open' ? here.api : null);
      return here && overview.data ? <HomeMigrateCard here={here} overview={overview.data} /> : null;
    }
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="shadow"]');
    expect(card.querySelector('[data-home-migrate-dots]')).not.toBeNull();
  });

  it('chooses Shadow with its daily score', async () => {
    older();
    renderIn(
      services('owner', 'choose'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    const shadow = await found('[data-home-migrate-option="shadow"]');
    expect(shadow.textContent).toContain(W.choose.s3);
    expect(shadow.textContent).toContain(W.choose.s4);
  });
});

describe('Sort it out', () => {
  // The made-up Home box suggests what the contract's examples do: three safe ones, one about safety, one that stays.
  const SAFETY = 'hm_blindswindaaaaaa';
  const PANTRY = 'hm_pantrylightaaaaa';
  const DASHBOARD = 'hm_halltabletaaaaaa';
  const RULE = 'hm_hallmotionaaaaaa';

  it('is offered on Shadow’s page, opens there without the move’s steps, and Not now goes back', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate-screen="shadow"]');
    const note = await found('[data-home-move-ai-note]');
    expect(note.getAttribute('data-home-move-ai-note')).toBe('offer');
    expect(note.textContent).toContain(W.ai.offer);
    await user.click(await enabled('[data-home-move-ai-open]'));
    const start = await found('[data-home-move-ai="start"]');
    expect(start.textContent).not.toContain('Step 3 of 5');
    const notNow = await enabled('[data-home-move-ai-skip]');
    expect(notNow.textContent).toBe(W.ai.notNow);
    await user.click(notNow);
    await found('[data-home-migrate-screen="shadow"]');
  });

  it('shows what goes to the AI, runs once started, and accepts the safe suggestions; safety stays the owner’s', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'rooms'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
      '/?sort=1',
    );
    const start = await found('[data-home-move-ai="start"]');
    expect(start.textContent).toContain('Step 3 of 5');
    expect(start.textContent).toContain(W.ai.no1);
    expect(document.querySelector<HTMLInputElement>('[data-home-move-ai-part="answers"]')?.checked).toBe(
      true,
    );
    await user.click(await enabled('[data-home-move-ai-start]'));
    await found('[data-home-move-ai="running"]');
    expect(document.querySelector('[data-home-move-ai-cancel]')).not.toBeNull();

    await found('[data-home-move-ai="ready"]');
    expect(document.querySelector('[data-home-move-ai-tile="safe"]')?.textContent).toContain('3');
    expect(document.querySelector(`[data-home-move-ai-accept="${SAFETY}"]`)).not.toBeNull();
    // Each card says what it does in Home's words, beside the AI's sentence: the safety rule's own step and what it
    // takes over.
    const does = await found(`[data-home-move-ai-does="${SAFETY}"]`);
    expect(does.querySelector('[data-home-move-ai-row="then"]')).not.toBeNull();
    expect(does.querySelector('[data-home-move-ai-row="takesOver"]')?.textContent).toContain(
      'automation.living_room_blinds_wind',
    );
    expect(document.querySelector(`[data-home-move-ai-does="${DASHBOARD}"]`)?.textContent).toContain(
      'Hall tablet',
    );
    await user.click(await enabled('[data-home-move-ai-accept-all]'));
    await found(`[data-home-move-ai-proposal="${PANTRY}"][data-state="accepted"]`);
    expect(
      document.querySelector(`[data-home-move-ai-proposal="${SAFETY}"]`)?.getAttribute('data-state'),
    ).toBe('proposed');
    // The accepted dashboard opens, by the id the decision gave, and is offered as the person's own start.
    const open = await found('[data-home-move-ai-open]');
    const saved = open.getAttribute('data-home-move-ai-open') ?? '';
    expect(saved).toMatch(/^hb_/);
    expect(open.getAttribute('href')).toContain(saved);
    await user.click(await enabled('[data-home-move-ai-make-start]'));
    await waitFor(() => expect(document.querySelector('[data-home-move-ai-make-start]')).toBeNull());

    // Try again shows what goes to the AI once more before a new run.
    await user.click(await enabled('[data-home-move-ai-again]'));
    await found('[data-home-move-ai="start"]');
  });

  it('leaves a safety suggestion to the owner when an admin looks', async () => {
    const user = userEvent.setup();
    renderIn(
      services('admin', 'rooms'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
      '/?sort=1',
    );
    await user.click(await enabled('[data-home-move-ai-start]'));
    const safety = await found(`[data-home-move-ai-proposal="${SAFETY}"]`);
    expect(safety.textContent).toContain(W.ai.ownerOnly);
    expect(document.querySelector(`[data-home-move-ai-accept="${SAFETY}"]`)).toBeNull();
  });

  it('says a suggestion that became a safety item needs the owner, and shows it as one', async () => {
    localStorage.setItem(HOME_SAFETY_NOW_FIXTURE_KEY, 'on');
    const user = userEvent.setup();
    renderIn(
      services('admin', 'rooms'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
      '/?sort=1',
    );
    await user.click(await enabled('[data-home-move-ai-start]'));
    // The Home box made it a safe rule; it counts it as a safety item now, and says so when it is accepted.
    await user.click(await enabled(`[data-home-move-ai-accept="${RULE}"]`));
    await found(`[data-home-move-ai-safety-now="${RULE}"]`);
    const rule = await found(`[data-home-move-ai-proposal="${RULE}"]`);
    expect(rule.getAttribute('data-state')).toBe('proposed');
    expect(rule.textContent).toContain(W.ai.ownerOnly);
    expect(rule.textContent).toContain(W.ai.safetyNowOwner);
    expect(document.querySelector(`[data-home-move-ai-accept="${RULE}"]`)).toBeNull();
    await waitFor(() =>
      expect(document.querySelector('[role="status"]')?.textContent).toContain(
        W.ai.safetyNowDoneOwner(1, { count: 1 }),
      ),
    );
  });
});

describe('Take over', () => {
  it('takes a room over and hands it back, then hands everything back to Shadow', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'taking_over'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate-screen="take_over"]');
    expect(
      document
        .querySelector('[data-home-migrate-stage="control"]')
        ?.getAttribute('data-home-migrate-stage-state'),
    ).toBe('done');
    expect(
      document
        .querySelector('[data-home-migrate-stage="energy"]')
        ?.getAttribute('data-home-migrate-stage-state'),
    ).toBe('wait');

    const take = await enabled('[data-home-migrate-take-group]');
    const group = take.getAttribute('data-home-migrate-take-group') as string;
    const row = () => document.querySelector(`[data-home-migrate-group="${group}"]`);
    await user.click(take);
    await waitFor(() => expect(row()?.getAttribute('data-home-migrate-group-state')).toBe('taken'), {
      timeout: 5_000,
    });
    await user.click(await enabled(`[data-home-migrate-hand-back-group="${group}"]`));
    await waitFor(() => expect(row()?.getAttribute('data-home-migrate-group-state')).toBe('ready'), {
      timeout: 5_000,
    });

    await user.click(await enabled('[data-home-migrate-everything]'));
    await user.click(await enabled('[data-home-migrate-everything-yes]'));
    // At 2.22 back to Shadow as a pause, with Take over again at once.
    await found('[data-home-migrate-screen="shadow"][data-home-migrate-shadow="paused"]');
    await enabled('[data-home-migrate-take-now]');
  });

  it('keeps the Home Assistant it took over from: Change from Settings shows Take over instead', async () => {
    renderIn(
      services('owner', 'taking_over'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
      '/?pick=true',
    );
    await found('[data-home-migrate-screen="take_over"]');
    expect(document.querySelector('[data-home-migrate-step="home_assistant"]')).toBeNull();
  });

  it('leaves taking control to the owner', async () => {
    renderIn(
      services('admin', 'ready'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    const user = userEvent.setup();
    await user.click(await found('[data-home-migrate-take-now]'));
    const control = await found('[data-home-migrate-take="control"]');
    expect((control as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Take over after seven good days on an older Home box, and leaves control to the owner there too', async () => {
    older();
    renderIn(
      services('admin', 'ready'),
      <InHomeBox>
        <HomeMigratePage />
      </InHomeBox>,
    );
    const user = userEvent.setup();
    await found('[data-home-migrate-ready]');
    expect(document.querySelector('[data-home-migrate-take-now]')).toBeNull();
    await user.click(await found('[data-home-migrate-take]'));
    const control = await found('[data-home-migrate-take="control"]');
    expect((control as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Settings', () => {
  it('shows an owner the Home Assistant it moves from and where the move stands', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const ha = await found('[data-home-box-row="home-assistant"]');
    expect(ha.querySelector('[data-home-migrate-ha-change]')).toBeTruthy();
    const move = await found('[data-home-box-row="migrate"]');
    expect(move.querySelector('[data-home-migrate-row="shadow"]')).toBeTruthy();
    // Control paused for Shadow says so.
    await waitFor(() =>
      expect(document.querySelector('[data-home-box-row="control"]')?.textContent).toContain(
        W.settings.paused,
      ),
    );
  });

  it('holds Change while Home runs part of the home, and says why', async () => {
    renderIn(
      services('owner', 'taking_over'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const change = (await found('[data-home-migrate-ha-change]')) as HTMLButtonElement;
    expect(change.getAttribute('data-home-migrate-ha-change')).toBe('waits');
    expect(change.disabled).toBe(true);
    const why = document.getElementById(change.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe(W.settings.haChangeWaits);
  });

  it('counts the good days on an older Home box', async () => {
    older();
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await found('[data-home-box-row="migrate"] [data-home-migrate-row="shadow"]');
    // `Shadow · 6 of 7 good days`: the row's own words around the count.
    const strong = document.querySelector('[data-home-box-row="migrate"] b')?.textContent ?? '';
    expect(strong.startsWith(W.settings.rowShadow.split('{')[0] ?? '')).toBe(true);
    expect(strong).toMatch(/\d+ of 7/);
  });

  it('gives a member neither row', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await found('[data-home-box-row="you"]');
    expect(document.querySelector('[data-home-box-row="home-assistant"]')).toBeNull();
    expect(document.querySelector('[data-home-box-row="migrate"]')).toBeNull();
  });
});
