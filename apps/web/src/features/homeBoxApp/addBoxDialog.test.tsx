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
import {
  homeBoxAppWords,
  homeInviteLink,
  type InviteThroughOutcome,
  type JoinThroughOutcome,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { PasskeyCancelled } from '@whombat/client/managed';
import { fingerprint } from '@whombat/secure-channel';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { fixtureServices } from '../../test/renderApp';
import { AddBoxDialog } from './AddBoxDialog';
import type { FoundHomeBox, HomeBoxHub, HomeBoxWhombat } from './hub';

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
const HANDLE = fingerprint(FAKE_HOME_BOX.key).replace(/-/g, '').slice(0, 8).toLowerCase();
const INVITE_URL = homeInviteLink({
  box: FAKE_HOME_BOX.key as never,
  code: 'qrstuvwxyzABCDEFGHIJKL',
});

const linkedBox = {
  state: 'linked' as const,
  box: FAKE_HOME_BOX.key,
  fingerprint: FAKE_HOME_BOX.fingerprint,
  name: 'Home',
  version: '1.0.0',
  api: { major: 2, minor: 0 },
  link: { state: 'connected' as const, since: '2026-12-12T03:12:00+01:00' },
  you: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor', role: 'owner' as const },
  jobs: [],
  since: '2026-12-10T19:40:00+01:00',
};

const NO_ENTRIES: readonly never[] = [];

function makeHub(overrides: Partial<HomeBoxHub> = {}): HomeBoxHub {
  const whombats: HomeBoxWhombat[] = [
    { device: 'dev_1', name: 'Office', online: true, owner: true, speaksHome: true, key: FAKE_HOME_BOX.key },
    { device: 'dev_2', name: 'Studio', online: true, owner: true, speaksHome: true, key: FAKE_HOME_BOX.key },
  ];
  return {
    subscribe: () => () => {},
    entries: () => NO_ENTRIES,
    whombats: () => whombats,
    whombatName: (d) => whombats.find((w) => w.device === d)?.name ?? null,
    connection: () => null,
    whombatApi: () => null,
    haApi: () => null,
    find: vi.fn(
      async (): Promise<FoundHomeBox[]> => [
        { box: HANDLE as never, address: '10.100.0.5', since: '2026-12-01T00:00:00Z', claimed: false },
      ],
    ),
    join: vi.fn(async () => ({ ok: false, error: { code: 'unreachable' } }) as never),
    invite: vi.fn(
      async () => ({ ok: true, box: FAKE_HOME_BOX.key, linked: { state: 'linked', name: 'Home' } }) as never,
    ),
    inviteDirect: vi.fn(async () => ({ ok: false, error: { code: 'unreachable' } }) as never),
    heardOwnLink: () => {},
    joinCode: vi.fn(async () => '123-456'),
    remember: vi.fn(),
    forget: vi.fn(),
    refresh: vi.fn(),
    open: vi.fn(),
    openWhombat: vi.fn(),
    lend: () => () => {},
    ...overrides,
  };
}

function renderDialog(hub: HomeBoxHub, start: 'choose' | 'home' = 'home') {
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
      return <AddBoxDialog open={open} start={start} onClose={() => setOpen(false)} />;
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

describe('AddBoxDialog error handling and invite cancellation', () => {
  it('clears busy and displays an error when hub.join rejects', async () => {
    const user = userEvent.setup();
    const hub = makeHub({
      join: vi.fn(async () => {
        throw new Error('identity unavailable');
      }),
    });
    renderDialog(hub, 'home');

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-add-box-found]')).not.toBeNull());
    await user.type(dialog.querySelector('[data-add-box-letters]') as HTMLInputElement, 'KXQMTR');
    await user.type(dialog.querySelector('[data-add-box-name]') as HTMLInputElement, 'Mara');

    const submit = within(dialog).getByRole('button', { name: W.join.submit }) as HTMLButtonElement;
    await user.click(submit);

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBeTruthy();
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it('clears busy and displays an error when hub.invite rejects', async () => {
    const user = userEvent.setup();
    const hub = makeHub({
      invite: vi.fn(async () => {
        throw new Error('identity read failed');
      }),
    });
    renderDialog(hub, 'home');

    const dialog = await screen.findByRole('dialog');
    await user.click(dialog.querySelector('[data-add-box-invite]') as HTMLElement);
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);

    const submit = within(dialog).getByRole('button', { name: W.join.inviteSubmit }) as HTMLButtonElement;
    await user.click(submit);

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBeTruthy();
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it('stops invite discovery when dismissed and skips navigation if dismissed while invite is in flight', async () => {
    const user = userEvent.setup();
    let resolveFirstFind = (_boxes: FoundHomeBox[]) => {};
    let callCount = 0;
    const find = vi.fn(async (device: string): Promise<FoundHomeBox[]> => {
      callCount += 1;
      if (device === 'dev_1' && callCount === 2) {
        return new Promise((resolve) => {
          resolveFirstFind = resolve;
        });
      }
      return [];
    });
    const invite = vi.fn(
      async (): Promise<InviteThroughOutcome> => ({
        ok: true,
        box: FAKE_HOME_BOX.key,
        person: 'hp_maraokaforaaaaaa',
        you: 'Mara Okafor',
        role: 'owner',
        linked: linkedBox,
      }),
    );
    const hub = makeHub({ find, invite });
    const { history } = renderDialog(hub, 'home');

    const dialog = await screen.findByRole('dialog');
    await user.click(dialog.querySelector('[data-add-box-invite]') as HTMLElement);
    await user.type(dialog.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);
    await user.click(within(dialog).getByRole('button', { name: W.join.inviteSubmit }));

    // Dismiss while discovery is waiting on dev_1.
    await waitFor(() => expect(find).toHaveBeenCalledWith('dev_1'));
    await user.click(within(dialog).getByRole('button', { name: W.join.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    resolveFirstFind([]);
    await new Promise((r) => setTimeout(r, 20));
    // Must not probe dev_2 or call invite after dismissal.
    expect(find).not.toHaveBeenCalledWith('dev_2');
    expect(invite).not.toHaveBeenCalled();

    // Now test dismissal while hub.invite itself is in flight: must not navigate after dismissal.
    let resolveInvite = (_out: InviteThroughOutcome) => {};
    const invite2 = vi.fn(
      () =>
        new Promise<InviteThroughOutcome>((resolve) => {
          resolveInvite = resolve;
        }),
    );
    const hub2 = makeHub({ invite: invite2 });
    const app2 = renderDialog(hub2, 'home');
    const dialog2 = await screen.findByRole('dialog');
    await user.click(dialog2.querySelector('[data-add-box-invite]') as HTMLElement);
    await user.type(dialog2.querySelector('[data-add-box-invite-link]') as HTMLInputElement, INVITE_URL);
    await user.click(within(dialog2).getByRole('button', { name: W.join.inviteSubmit }));

    await waitFor(() => expect(invite2).toHaveBeenCalledTimes(1));
    await user.click(within(dialog2).getByRole('button', { name: W.join.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    resolveInvite({
      ok: true,
      box: FAKE_HOME_BOX.key,
      person: 'hp_maraokaforaaaaaa',
      you: 'Mara Okafor',
      role: 'owner',
      linked: linkedBox,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(history.location.pathname).toBe('/');
    expect(app2.history.location.pathname).toBe('/');
  });
});

describe('its own Link, offered right after claiming a Home box on the web', () => {
  const claimedAs = (role: 'owner' | 'member') => {
    const hub = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: () => {},
      openWhombat: () => {},
      joinMs: 1,
    });
    const join = vi.fn(
      async (): Promise<JoinThroughOutcome> => ({
        ok: true,
        box: FAKE_HOME_BOX.key as never,
        fingerprint: FAKE_HOME_BOX.fingerprint,
        home: 'Linden Lane',
        person: 'hp_maraokaforaaaaaa',
        you: 'Mara Okafor',
        role,
        linked: null,
      }),
    );
    return { hub: { ...hub, join, remember: vi.fn() }, app: hub.app };
  };

  const claim = async (user: ReturnType<typeof userEvent.setup>) => {
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-add-box-found]')).not.toBeNull());
    await user.type(dialog.querySelector('[data-add-box-letters]') as HTMLInputElement, 'KXQMTR');
    await user.type(dialog.querySelector('[data-add-box-name]') as HTMLInputElement, 'Mara');
    await user.click(within(dialog).getByRole('button', { name: W.join.submit }));
    await waitFor(() => expect(dialog.querySelector('[data-add-box="done"]')).not.toBeNull());
    return dialog;
  };

  it('turns it on over the Home box’s session for its owner, then shows the code for their account', async () => {
    const user = userEvent.setup();
    const { hub, app } = claimedAs('owner');
    app.setOwnLinkPending({
      code: 'KXQM-TRWA',
      url: 'https://app.whombat.com/link',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    });
    renderDialog(hub, 'home');
    const dialog = await claim(user);
    const offer = await waitFor(() => {
      const found = dialog.querySelector('[data-add-box-own-link="ask"]');
      if (!found) throw new Error('no offer yet');
      return found as HTMLElement;
    });
    expect(offer.textContent).toContain('app.whombat.com');
    // While it offers, the dialog doesn't open the Home box yet.
    expect(dialog.querySelector('[data-add-box-open]')).toBeNull();
    const on = dialog.querySelector('[data-add-box-own-link-on]') as HTMLButtonElement;
    await waitFor(() => expect(on.disabled).toBe(false));
    await user.click(on);
    const code = await waitFor(() => {
      const found = dialog.querySelector('[data-home-own-link-code]');
      if (!found) throw new Error('no code yet');
      return found as HTMLElement;
    });
    expect(code.textContent).toBe('KXQM-TRWA');
    const add = new URL((dialog.querySelector('[data-home-own-link-add]') as HTMLAnchorElement).href);
    expect(add.searchParams.get('code')).toBe('KXQM-TRWA');
    expect(add.searchParams.get('home')).toBe(FAKE_HOME_BOX.key);
    expect(dialog.querySelector('[data-add-box-open]')).not.toBeNull();
  });

  it('leaves it off on Not now', async () => {
    const user = userEvent.setup();
    const { hub } = claimedAs('owner');
    renderDialog(hub, 'home');
    const dialog = await claim(user);
    await user.click(
      await within(dialog).findByRole('button', { name: W.standalone.web.linkLater }, { timeout: 2_000 }),
    );
    expect(dialog.querySelector('[data-add-box-own-link]')).toBeNull();
    expect(dialog.querySelector('[data-add-box-open]')).not.toBeNull();
  });

  it('isn’t offered to someone who joined without owning it', async () => {
    const user = userEvent.setup();
    const { hub } = claimedAs('member');
    renderDialog(hub, 'home');
    const dialog = await claim(user);
    expect(dialog.querySelector('[data-add-box-open]')).not.toBeNull();
    expect(dialog.querySelector('[data-add-box-own-link]')).toBeNull();
  });
});

describe('your passkey, offered right after claiming or joining a Home box on the web', () => {
  const claimed = (role: 'owner' | 'member') => {
    const hub = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: () => {},
      openWhombat: () => {},
      joinMs: 1,
    });
    const join = vi.fn(
      async (): Promise<JoinThroughOutcome> => ({
        ok: true,
        box: FAKE_HOME_BOX.key as never,
        fingerprint: FAKE_HOME_BOX.fingerprint,
        home: 'Linden Lane',
        person: 'hp_maraokaforaaaaaa',
        you: 'Mara Okafor',
        role,
        linked: null,
      }),
    );
    return { ...hub, join, remember: vi.fn() };
  };

  const join = async (user: ReturnType<typeof userEvent.setup>) => {
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.querySelector('[data-add-box-found]')).not.toBeNull());
    await user.type(dialog.querySelector('[data-add-box-letters]') as HTMLInputElement, 'KXQMTR');
    await user.type(dialog.querySelector('[data-add-box-name]') as HTMLInputElement, 'Mara');
    await user.click(within(dialog).getByRole('button', { name: W.join.submit }));
    await waitFor(() => expect(dialog.querySelector('[data-add-box="done"]')).not.toBeNull());
    return dialog;
  };

  it('asks for the person’s passkey before its own Link, and Not now goes on to it', async () => {
    const user = userEvent.setup();
    passkeys.on = true;
    renderDialog(claimed('owner'), 'home');
    const dialog = await join(user);
    expect(dialog.querySelector('[data-add-box-passkey="link"]')).not.toBeNull();
    expect(dialog.querySelector('[data-add-box-own-link]')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: W.passkey.later }));
    expect(dialog.querySelector('[data-add-box-passkey]')).toBeNull();
    expect(await waitFor(() => dialog.querySelector('[data-add-box-own-link="ask"]'))).not.toBeNull();
  });

  it('asks for the passkey over the Home box’s session, and offers to make one when none was picked', async () => {
    const user = userEvent.setup();
    passkeys.on = true;
    passkeys.get.mockRejectedValue(new PasskeyCancelled());
    renderDialog(claimed('member'), 'home');
    const dialog = await join(user);
    const use = dialog.querySelector('[data-add-box-passkey-use]') as HTMLButtonElement;
    await waitFor(() => expect(use.disabled).toBe(false));
    await user.click(use);
    await waitFor(() => expect(dialog.querySelector('[data-add-box-passkey="make"]')).not.toBeNull());
    expect(passkeys.get).toHaveBeenCalledTimes(1);
    expect(passkeys.get.mock.calls[0]?.[0]).toMatchObject({ rpId: 'app.whombat.com' });
    expect(within(dialog).getByRole('button', { name: W.passkey.make })).toBeTruthy();
  });

  it('isn’t offered in a browser without passkeys', async () => {
    const user = userEvent.setup();
    renderDialog(claimed('member'), 'home');
    const dialog = await join(user);
    expect(dialog.querySelector('[data-add-box-passkey]')).toBeNull();
    expect(dialog.querySelector('[data-add-box-open]')).not.toBeNull();
  });
});
