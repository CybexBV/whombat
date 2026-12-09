/**
 * A shared Home box's People page, its owner's Control switch and update channel, Add a box and a Whombat's Whombat Home links (docs/decisions/home.md), against the
 * fixture world's made-up Home box (`@whombat/client/home-box-app/fake`), seen by its owner or a member. Words come from
 * the shared tree, so rewording doesn't mean editing these.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxChannelChoice } from '@whombat/client/home-box';
import type { HomeConnection } from '@whombat/client/home-box-app';
import { fillWords, homeBoxAppWords, readHomeInviteLink } from '@whombat/client/home-box-app';
import { FAKE_HOME_KEYS, FAKE_HOME_LETTERS, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo } from 'react';
import { describe, expect, it } from 'vitest';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { AddBoxDialog } from './AddBoxDialog';
import { HomeBoxProvider, useHomeBoxEntries, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomePeoplePage } from './HomePeoplePage';
import { WhombatHomeLinks } from './WhombatHomeLinks';

const W = homeBoxAppWords('en');

function services(as: 'owner' | 'admin' | 'member'): AppServices {
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

function renderIn(app: AppServices, ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

/** The made-up Home box open, as its pages are inside the Home box's frame (`seen` changes what its session answers). */
function InHomeBox({
  children,
  seen,
}: {
  children: ReactNode;
  seen?: (connection: HomeConnection) => HomeConnection;
}) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const found = hub && entry ? hub.connection(entry.box) : null;
  const connection = useMemo(() => (found && seen ? seen(found) : found), [found, seen]);
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

const all = (selector: string) => document.querySelectorAll(selector);

describe('People on a shared Home box', () => {
  it('lets the owner decide, and a join said yes to joins everyone', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomePeoplePage />
      </InHomeBox>,
    );
    const joins = await waitFor(() => {
      const found = document.querySelector('[data-home-joins]');
      if (!found) throw new Error('no joins yet');
      return found as HTMLElement;
    });
    // The owner gives roles, removes people and makes invites; their own browser can't be removed here.
    expect(all('[data-home-role-select]').length).toBeGreaterThan(0);
    expect(all('[data-home-person-remove]').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-home-invites]')).toBeTruthy();
    expect(document.querySelector('[data-home-this-one]')).toBeTruthy();
    // The owner can't leave: there is always one.
    expect(screen.queryByRole('button', { name: W.people.leave })).toBeNull();

    // A role changes from its menu, and a Whombat's jobs unfold under it.
    const admin = document.querySelector('[data-home-person][data-home-role="admin"]') as HTMLElement;
    const person = admin.getAttribute('data-home-person');
    await user.selectOptions(within(admin).getByRole('combobox'), 'member');
    await waitFor(() =>
      expect(document.querySelector(`[data-home-person="${person}"]`)?.getAttribute('data-home-role')).toBe(
        'member',
      ),
    );
    const unfold = document.querySelector('[data-home-jobs-toggle]') as HTMLElement;
    await user.click(unfold);
    expect(unfold.getAttribute('aria-expanded')).toBe('true');
    expect(
      within(document.querySelector('[data-home-jobs]') as HTMLElement).getAllByRole('switch'),
    ).toHaveLength(4);

    const people = all('[data-home-person]').length;
    const join = joins.querySelector('[data-home-join]') as HTMLElement;
    expect(within(join).getByText(/OVY6U 23KBC 4NJRO/)).toBeTruthy();
    await user.click(within(join).getByRole('button', { name: W.people.approveMember }));
    await waitFor(() => expect(all('[data-home-person]').length).toBe(people + 1));
    expect(document.querySelector('[data-home-joins]')).toBeNull();
  });

  it('lists the phone the owner’s passkey signed in under that passkey, with its own Remove', async () => {
    const passkey = 'hw_marapasskeyaaaaa';
    const phone = 'hw_maraphoneaaaaaaa';
    // The Home box says the passkey let a phone in (`via`), as Home API 2.5 does.
    const withPhone = (connection: HomeConnection): HomeConnection => ({
      ...connection,
      session() {
        const session = connection.session();
        if (!session) return null;
        return {
          ...session,
          call: (async (name: string, input: never) => {
            const out = await session.call(name as never, input);
            if (name !== 'me') return out;
            const me = out as { ways: unknown[] };
            const device = {
              way: phone,
              kind: 'phone',
              name: 'Pixel',
              key: FAKE_HOME_KEYS.maraWhombat,
              since: '2026-12-09T11:00:00+01:00',
              lastSeen: null,
              jobs: [],
              thisOne: false,
              via: passkey,
            };
            return { ...me, ways: [...me.ways, device] };
          }) as typeof session.call,
        };
      },
    });
    renderIn(
      services('owner'),
      <InHomeBox seen={withPhone}>
        <HomePeoplePage />
      </InHomeBox>,
    );
    const devices = await waitFor(() => {
      const found = document.querySelector(`[data-home-way-devices="${passkey}"]`);
      if (!found) throw new Error('no devices yet');
      return found as HTMLElement;
    });
    const row = devices.querySelector(`[data-home-way="${phone}"]`) as HTMLElement;
    expect(row.hasAttribute('data-home-way-under')).toBe(true);
    expect(row.querySelector('[data-home-way-remove]')).toBeTruthy();
    // Listed once, under its passkey, and the passkey says how many it signed in.
    expect(all(`[data-home-way="${phone}"]`).length).toBe(1);
    const own = document.querySelector(`[data-home-way="${passkey}"]`) as HTMLElement;
    expect(own.textContent).toContain(W.people.signedIn(1, { count: 1 }));
  });

  it('shows a member names and roles only, with nothing to decide', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomePeoplePage />
      </InHomeBox>,
    );
    expect(await screen.findByText(W.people.othersHidden)).toBeTruthy();
    expect(all('[data-home-person]').length).toBe(3);
    expect(all('[data-home-role-select]').length).toBe(0);
    expect(all('[data-home-jobs-toggle]').length).toBe(0);
    expect(all('[data-home-person-remove]').length).toBe(0);
    expect(document.querySelector('[data-home-joins]')).toBeNull();
    expect(document.querySelector('[data-home-invites]')).toBeNull();
    expect(screen.getByRole('button', { name: W.people.leave })).toBeTruthy();
  });
});

describe('Control on a shared Home box', () => {
  const controlRow = () => document.querySelector('[data-home-box-row="control"]') as HTMLElement | null;

  it('lets its owner pause all control in its own Settings', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const row = await waitFor(() => {
      const found = controlRow();
      if (!found) throw new Error('no Control row yet');
      return found;
    });
    const sw = within(row).getByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
  });

  it('gives a member no Control switch', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    // Once the Home box has said the role, a member's settings are drawn: no Control row among them.
    await waitFor(() => expect(document.querySelector('[data-home-box-row="you"]')).toBeTruthy());
    expect(controlRow()).toBeNull();
  });
});

describe('Its own Link on a shared Home box', () => {
  const ownLinkRow = () => document.querySelector('[data-home-box-row="own-link"]') as HTMLElement | null;

  it('lets its owner switch it on, shows its address, and puts that address in a new invite', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
        <HomePeoplePage />
      </InHomeBox>,
    );
    const row = await waitFor(() => {
      const found = ownLinkRow();
      if (!found) throw new Error('no own Link row yet');
      return found;
    });
    const sw = within(row).getByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    expect(row.querySelector('[data-home-own-link-state]')).toBeNull();
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    await waitFor(() =>
      expect(row.querySelector('[data-home-own-link-state]')?.textContent).toContain(FAKE_HOME_OWN_HOST),
    );

    // An invite made now works from anywhere: its link carries the Home box's own address.
    await user.click(document.querySelector('[data-home-invite-make]') as HTMLElement);
    const d = await screen.findByRole('dialog');
    await user.click(within(d).getByRole('button', { name: W.people.makeSubmit }));
    const link = await waitFor(() => {
      const found = d.querySelector('[data-home-invite-link]')?.textContent;
      if (!found) throw new Error('no link yet');
      return found;
    });
    expect(readHomeInviteLink(link)?.host).toBe(FAKE_HOME_OWN_HOST);
  });

  it('gives a member no own Link switch', async () => {
    renderIn(
      services('member'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await waitFor(() => expect(document.querySelector('[data-home-box-row="you"]')).toBeTruthy());
    expect(ownLinkRow()).toBeNull();
  });
});

describe('Updates on a shared Home box', () => {
  const C = homeBoxChannelChoice({ locale: 'en' });
  const updatesRow = () => document.querySelector('[data-home-box-row="updates"]') as HTMLElement | null;
  const row = () =>
    waitFor(() => {
      const found = updatesRow();
      if (!found) throw new Error('no Updates row yet');
      return found;
    });

  it('lets its owner choose Production or Beta, and says moving to Production never goes back', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const updates = await row();
    const group = within(updates).getByRole('radiogroup', { name: C.label });
    const production = within(group).getByRole('radio', { name: 'Production' });
    const beta = within(group).getByRole('radio', { name: 'Beta' });
    expect((production as HTMLInputElement).checked).toBe(true);
    expect(updates.querySelector('[data-home-channel-note]')?.textContent).toBe(C.note);
    await user.click(beta);
    await waitFor(() => expect((beta as HTMLInputElement).checked).toBe(true));
    expect(await screen.findByText(C.switched('beta'))).toBeTruthy();
  });

  it('shows an admin which channel, with nothing to choose', async () => {
    renderIn(
      services('admin'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    const updates = await row();
    expect(within(updates).queryByRole('radiogroup')).toBeNull();
    expect(updates.textContent).toContain('Production updates.');
  });
});

describe('Add a box', () => {
  it('joins by the letters: a wrong try says so, the right ones wait for the owner with a code', async () => {
    const user = userEvent.setup();
    renderIn(services('owner'), <AddBoxDialog open onClose={() => {}} start="home" />);
    const d = await screen.findByRole('dialog');
    await waitFor(() => expect(d.querySelector('[data-add-box-found]')).toBeTruthy());
    const letters = within(d).getByLabelText(W.join.letters) as HTMLInputElement;
    await user.type(within(d).getByLabelText(W.join.yourName), 'Noor');
    await user.type(letters, 'AAAAAA');
    await user.click(within(d).getByRole('button', { name: W.join.submit }));
    expect((await within(d).findByRole('alert')).textContent).toBe(W.errors.wrongLetters);
    expect(letters.value).toBe('');

    await user.type(letters, FAKE_HOME_LETTERS.toLowerCase());
    await user.click(within(d).getByRole('button', { name: W.join.submit }));
    expect(await within(d).findByText(W.join.waitingTitle)).toBeTruthy();
    expect(d.querySelector('[data-add-box-code]')?.textContent).toMatch(
      /^[A-Z2-7]{5} [A-Z2-7]{5} [A-Z2-7]{5}$/,
    );
  });
});

describe('Whombat Home on a Whombat', () => {
  it('lists the Home box it carries, and removing it leaves none', async () => {
    const user = userEvent.setup();
    const app = services('owner');
    const device = app.homeBoxes?.whombats()[0]?.device ?? '';
    const name = app.homeBoxes?.whombatName(device) ?? '';
    renderIn(app, <WhombatHomeLinks device={device} />);
    const card = await waitFor(() => {
      const found = document.querySelector('[data-whombat-home-box]');
      if (!found) throw new Error('no box yet');
      return found as HTMLElement;
    });
    expect(card.getAttribute('data-whombat-home-state')).toBe('linked');
    expect(within(card).getByRole('button', { name: W.whombat.open })).toBeTruthy();
    await user.click(
      within(card).getByRole('button', { name: fillWords(W.whombat.unlink, { whombat: name }) }),
    );
    const d = await screen.findByRole('dialog');
    await user.click(within(d).getByRole('button', { name: W.whombat.unlinkConfirm }));
    await waitFor(() => expect(document.querySelector('[data-whombat-home-box]')).toBeNull());
    expect(screen.getByText(fillWords(W.whombat.none, { whombat: name }))).toBeTruthy();
  });
});
