import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxAppWords, homeInviteLink, type InviteThroughOutcome } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { PasskeyCancelled } from '@whombat/client/managed';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { AddBoxDialog } from './AddBoxDialog';
import type { HomeBoxHub } from './hub';

// A browser with passkeys only where a test says so; the person's touch is a stand-in.
const passkeys = vi.hoisted(() => ({ on: false, get: vi.fn() }));
vi.mock('../../managed/passkeyEnv', async (original) => ({
  ...(await original<typeof import('../../managed/passkeyEnv')>()),
  webAuthnExists: () => passkeys.on,
  PASSKEYS: { get: passkeys.get, create: vi.fn(), prf: vi.fn(), forget: vi.fn() },
}));
afterEach(() => {
  passkeys.on = false;
  passkeys.get.mockReset();
});

const W = homeBoxAppWords('en');
const INVITE_URL = homeInviteLink({
  box: FAKE_HOME_BOX.key as never,
  code: 'qrstuvwxyzABCDEFGHIJKL',
  host: FAKE_HOME_OWN_HOST,
});

const NO_ENTRIES: readonly never[] = [];

function makeHub(overrides: Partial<HomeBoxHub> = {}): HomeBoxHub {
  return {
    subscribe: () => () => {},
    entries: () => NO_ENTRIES,
    connection: () => null,
    inviteDirect: vi.fn(async () => ({ ok: false, error: { code: 'unreachable' } }) as never),
    heardOwnLink: () => {},
    joinCode: vi.fn(async () => '123-456'),
    remember: vi.fn(),
    forget: vi.fn(),
    refresh: vi.fn(),
    open: vi.fn(),
    openWhombat: vi.fn(),
    ...overrides,
  };
}

function renderDialog(hub: HomeBoxHub, invite?: string) {
  const services = fixtureServices();
  services.homeBoxes = hub;
  const history = createMemoryHistory({ initialEntries: ['/'] });
  const root = createRootRoute({ component: () => <Outlet /> });
  let setOpenExternal: ((open: boolean) => void) | null = null;
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: function Host() {
      const [open, setOpen] = useState(true);
      setOpenExternal = setOpen;
      return <AddBoxDialog open={open} {...(invite ? { invite } : {})} onClose={() => setOpen(false)} />;
    },
  });
  const catchAll = createRoute({
    getParentRoute: () => root,
    path: '$',
    component: () => <div data-navigated="" />,
  });
  const router = createRouter({ routeTree: root.addChildren([index, catchAll]), history });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return {
    history,
    close: () => setOpenExternal?.(false),
  };
}

describe('AddBoxDialog invite handling and cancellation', () => {
  it('clears busy and displays an error when hub.inviteDirect rejects', async () => {
    const user = userEvent.setup();
    const hub = makeHub({
      inviteDirect: vi.fn(async () => {
        throw new Error('identity read failed');
      }),
    });
    renderDialog(hub);

    const dialog = await screen.findByRole('dialog');
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);

    const submit = within(dialog).getByRole('button', { name: W.join.inviteSubmit }) as HTMLButtonElement;
    await user.click(submit);

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBeTruthy();
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it('skips navigation when dismissed while hub.inviteDirect is in flight', async () => {
    const user = userEvent.setup();
    let resolveInvite = (_out: InviteThroughOutcome) => {};
    const inviteDirect = vi.fn(
      () =>
        new Promise<InviteThroughOutcome>((resolve) => {
          resolveInvite = resolve;
        }),
    );
    const hub = makeHub({ inviteDirect });
    const { history } = renderDialog(hub);

    const dialog = await screen.findByRole('dialog');
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);
    await user.click(within(dialog).getByRole('button', { name: W.join.inviteSubmit }));

    await waitFor(() => expect(inviteDirect).toHaveBeenCalledTimes(1));
    await user.click(within(dialog).getByRole('button', { name: W.join.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    resolveInvite({
      ok: true,
      box: FAKE_HOME_BOX.key,
      person: 'hp_maraokaforaaaaaa',
      you: 'Mara Okafor',
      role: 'member',
      linked: null,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(history.location.pathname).toBe('/');
  });
});

describe('your passkey, offered right after joining a Home box by invite on the web', () => {
  const joined = (role: 'owner' | 'member') => {
    const hub = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: () => {},
      openWhombat: () => {},
      joinMs: 1,
    });
    const inviteDirect = vi.fn(
      async (): Promise<InviteThroughOutcome> => ({
        ok: true,
        box: FAKE_HOME_BOX.key as never,
        person: 'hp_maraokaforaaaaaa',
        you: 'Mara Okafor',
        role,
        linked: null,
      }),
    );
    return { ...hub, inviteDirect, remember: vi.fn() };
  };

  const redeem = async (user: ReturnType<typeof userEvent.setup>) => {
    const dialog = await screen.findByRole('dialog');
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);
    await user.click(within(dialog).getByRole('button', { name: W.join.inviteSubmit }));
    await waitFor(() => expect(dialog.querySelector('[data-add-box="done"]')).not.toBeNull());
    return dialog;
  };

  it('defaults to creating a passkey when none is saved yet, with a toggle to use an existing passkey', async () => {
    const user = userEvent.setup();
    passkeys.on = true;
    passkeys.get.mockRejectedValue(new PasskeyCancelled());
    renderDialog(joined('member'));
    const dialog = await redeem(user);
    expect(dialog.querySelector('[data-add-box-passkey="make"]')).not.toBeNull();
    expect(within(dialog).getByRole('button', { name: W.passkey.make })).toBeTruthy();

    // Switching to an existing passkey and cancelling returns cleanly to creating one.
    await user.click(dialog.querySelector('[data-add-box-passkey-existing]') as HTMLButtonElement);
    expect(dialog.querySelector('[data-add-box-passkey="link"]')).not.toBeNull();
    const use = dialog.querySelector('[data-add-box-passkey-use]') as HTMLButtonElement;
    await waitFor(() => expect(use.disabled).toBe(false));
    await user.click(use);
    await waitFor(() => expect(dialog.querySelector('[data-add-box-passkey="make"]')).not.toBeNull());
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    expect(passkeys.get.mock.calls[0]?.[0]).toMatchObject({ rpId: 'app.whombat.com' });
  });

  it('lets Not now proceed to Open Whombat Home', async () => {
    const user = userEvent.setup();
    passkeys.on = true;
    renderDialog(joined('owner'));
    const dialog = await redeem(user);
    expect(dialog.querySelector('[data-add-box-passkey="make"]')).not.toBeNull();
    await user.click(within(dialog).getByRole('button', { name: W.passkey.later }));
    expect(dialog.querySelector('[data-add-box-passkey]')).toBeNull();
    expect(dialog.querySelector('[data-add-box-open]')).not.toBeNull();
  });

  it('opens the Home box immediately without offering a passkey in a browser without passkeys', async () => {
    const user = userEvent.setup();
    const { history } = renderDialog(joined('member'));
    const dialog = await screen.findByRole('dialog');
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);
    await user.click(within(dialog).getByRole('button', { name: W.join.inviteSubmit }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(history.location.pathname).toContain(FAKE_HOME_BOX.key);
  });
});
