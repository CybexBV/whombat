/**
 * The web's Home-only pages (docs/decisions/home.md): a person with a Whombat Home box and no Whombat in this browser
 * opens its pages at `/homebox/<key>` and its invites at `/home/join`, reached straight at the Home box's own address.
 * Against fixture mode's made-up Home box, seen as its owner with no Whombat at all. Words come from the shared tree.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  type HomeConnection,
  homeBoxAppWords,
  homeBoxPath,
  type InviteThroughOutcome,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_KEYS, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { ADD_PAGE_PATH, accountSiteUrl, PasskeyCancelled } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { EN_HOME_SETTINGS } from '../../i18n/en-home-settings';
import '../../test/renderApp';
import type { UnifiedSwitch } from '../unified/unifiedSwitch';
import { homeBoxOpener } from './context';
import { HomeFrameAccountProvider } from './frameAccount';
import { inviteOfHash } from './HomeJoinPage';
import { HomeOnlyApp } from './HomeOnlyApp';
import { isHomeOnlyPath } from './homeOnlyPath';
import type { HomeBoxHub } from './hub';

// A browser with passkeys only where a test says so; the person's touch is a stand-in.
const passkeys = vi.hoisted(() => ({ on: false, get: vi.fn() }));
vi.mock('../../managed/passkeyEnv', async (original) => ({
  ...(await original<typeof import('../../managed/passkeyEnv')>()),
  webAuthnExists: () => passkeys.on,
  PASSKEYS: { get: passkeys.get },
}));
afterEach(() => {
  passkeys.on = false;
  passkeys.get.mockReset();
});

const W = homeBoxAppWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const CODE = 'qrstuvwxyzABCDEFGHIJKL';

/**
 * The made-up Home box with no Whombat: this browser reaches it at its own address through its own Link, and no
 * Whombat of the person's carries it.
 */
function homeOnlyHub(extra: Partial<HomeBoxHub> = {}) {
  const base = fixtureHomeBoxHub({
    as: 'owner',
    whombatName: 'Unused',
    open: () => {},
    openWhombat: () => {},
    joinMs: 1,
  });
  let from: readonly HomeBoxEntry[] | null = null;
  let entries: readonly HomeBoxEntry[] = [];
  const hub: HomeBoxHub & { app: typeof base.app } = {
    ...base,
    entries() {
      const now = base.entries();
      if (now !== from) {
        from = now;
        entries = now.map((e) => ({
          ...e,
          via: [],
          reach: [{ route: 'own_link', host: FAKE_HOME_OWN_HOST }],
        }));
      }
      return entries;
    },
    ...extra,
  };
  return hub;
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

describe('a Home link in a new browser', () => {
  it.each([true, false])(
    'keeps the assistant route and unlocks only the requested home (account signed in %s)',
    async (signedIn) => {
      passkeys.on = true;
      const user = userEvent.setup();
      const before: readonly HomeBoxEntry[] = [];
      const home = homeOnlyHub();
      const listeners = new Set<() => void>();
      let opened = false;
      const hub = homeOnlyHub({
        entries: () => (opened ? home.entries() : before),
        subscribe: (fn) => {
          listeners.add(fn);
          return () => {
            listeners.delete(fn);
          };
        },
      });
      const run = vi
        .fn()
        .mockRejectedValueOnce(new PasskeyCancelled())
        .mockResolvedValueOnce('missing')
        .mockImplementation(async () => {
          opened = true;
          for (const listener of listeners) listener();
          return 'open';
        });
      const prepareHomeUnlock = vi.fn(async () => run);
      render(
        <HomeFrameAccountProvider
          value={{
            signedIn,
            onAccount: vi.fn(),
            onSignOut: null,
            whombats: { endpoint: 'fixture', connect: vi.fn(), prepareHomeUnlock },
          }}
        >
          <HomeOnlyApp hub={hub} initial={`${BASE}/assistant`} onLeave={() => {}} />
        </HomeFrameAccountProvider>,
      );
      const action = async () => screen.findByRole('button', { name: W.passkey.signIn });
      await action();
      expect(prepareHomeUnlock).toHaveBeenCalledWith(FAKE_HOME_BOX.key);
      expect(run).not.toHaveBeenCalled();
      expect(screen.queryByText(W.session.notFound)).toBeNull();
      expect(
        (await screen.findByText(signedIn ? W.menu.homes : W.session.signInHome)).getAttribute('href'),
      ).toBe(signedIn ? '/homebox/homes' : '/homebox/welcome?assistant=1');
      await user.click(await action());
      await waitFor(() => expect(prepareHomeUnlock).toHaveBeenCalledTimes(2));
      expect(screen.queryByText(W.session.passkey)).toBeNull();
      await user.click(await action());
      await screen.findByText(W.session.missingPasskey);
      await user.click(await action());
      await waitForEl('[data-home-assistant-page]');
      expect(run).toHaveBeenCalledTimes(3);
    },
  );

  it('keeps the wall restricted and ignores malformed box links', async () => {
    passkeys.on = true;
    const entries: HomeBoxEntry[] = [];
    const prepareHomeUnlock = vi.fn();
    for (const initial of [`${BASE}/wall`, homeBoxPath('bad-key')]) {
      const { unmount } = render(
        <HomeFrameAccountProvider
          value={{
            signedIn: true,
            onAccount: vi.fn(),
            onSignOut: null,
            whombats: { endpoint: 'fixture', connect: vi.fn(), prepareHomeUnlock },
          }}
        >
          <HomeOnlyApp hub={homeOnlyHub({ entries: () => entries })} initial={initial} onLeave={() => {}} />
        </HomeFrameAccountProvider>,
      );
      await screen.findByText(W.session.notFound);
      unmount();
    }
    expect(prepareHomeUnlock).not.toHaveBeenCalled();
  });
});

describe('the Home-only pages’ addresses', () => {
  it('are a Home box’s pages and an invite, nothing else', () => {
    for (const path of [BASE, `${BASE}/people`, `${BASE}/settings`, '/home/join'])
      expect(isHomeOnlyPath(path)).toBe(true);
    for (const path of ['/', '/whombats', '/home', '/home/rooms', '/homebox', '/homebox/', '/add'])
      expect(isHomeOnlyPath(path)).toBe(false);
  });

  it('reads an invite from the address’s fragment, and nothing that isn’t one', () => {
    const link = `${FAKE_HOME_BOX.key}.${CODE}.${FAKE_HOME_OWN_HOST}`;
    expect(inviteOfHash(`#${link}`)).toBe(link);
    expect(inviteOfHash(`#${encodeURIComponent(link)}`)).toBe(link);
    expect(inviteOfHash('')).toBeNull();
    expect(inviteOfHash('#not-an-invite')).toBeNull();
    expect(inviteOfHash('#%E0%A4%A')).toBeNull();
  });
});

describe('a Whombat Home box with no Whombat', () => {
  it('offers the local address form in browser settings and while offline, never on a shared wall', async () => {
    const connectLocal = vi.fn(async () => null);
    const hub = homeOnlyHub({ connectLocal });
    const name = EN_HOME_SETTINGS['homeLan.title'];
    const user = userEvent.setup();
    const settings = render(
      <HomeOnlyApp hub={hub} initial={`${BASE}/settings?section=web`} onLeave={() => {}} />,
    );
    await user.click(await screen.findByRole('button', { name }));
    await screen.findByRole('dialog', { name });
    settings.unmount();
    hub.app.setReachable(false);
    const offline = render(<HomeOnlyApp hub={hub} initial={BASE} onLeave={() => {}} />);
    await user.click(await screen.findByRole('button', { name }));
    await screen.findByRole('textbox', { name: EN_HOME_SETTINGS['homeLan.address'] });
    offline.unmount();
    render(<HomeOnlyApp hub={hub} initial={`${BASE}/wall`} onLeave={() => {}} />);
    await screen.findByRole('button', { name: W.session.retry });
    expect(screen.queryByRole('button', { name })).toBeNull();
    expect(connectLocal).not.toHaveBeenCalled();
  });

  it('opens its pages in a frame of its own, read straight from the Home box', async () => {
    render(<HomeOnlyApp hub={homeOnlyHub()} initial={BASE} onLeave={() => {}} />);
    await waitForEl('[data-home-section="paired"]');
    expect(await screen.findByText('Kitchen')).toBeTruthy();
    const places = screen.getByRole('navigation', { name: W.nav.label });
    expect(within(places).getByRole('link', { name: W.nav.settings })).toBeTruthy();
    expect((await waitForEl('[data-homebox-me]')).getAttribute('data-role')).toBe('owner');
  });

  it('has no Whombat in its menu, and goes back to the person’s Whombats from there', async () => {
    const user = userEvent.setup();
    const onLeave = vi.fn();
    render(<HomeOnlyApp hub={homeOnlyHub()} initial={BASE} onLeave={onLeave} />);
    await waitForEl('[data-home-section="paired"]');
    await user.click(document.querySelector('[data-whombat-switcher]') as HTMLElement);
    const homes = await screen.findByRole('list', { name: W.menu.homes });
    expect(within(homes).getAllByRole('button')).toHaveLength(1);
    expect(document.querySelector('[data-whombat]')).toBeNull();
    await user.click(document.querySelector('[data-home-only-whombats]') as HTMLElement);
    await waitFor(() => expect(onLeave).toHaveBeenCalled());
  });

  it('says how to come in from this browser when it doesn’t know the Home box', async () => {
    render(
      <HomeOnlyApp hub={homeOnlyHub()} initial={homeBoxPath('12D3KooWNotOneOfYours')} onLeave={() => {}} />,
    );
    expect(await screen.findByText(W.session.notFound)).toBeTruthy();
  });

  it('says once that this browser isn’t one of the person’s ways in, with what to do and nothing to try again', async () => {
    const refused = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const hub = homeOnlyHub();
    // The Home box answers this browser's key with “unknown”, every time.
    hub.connection = (box) => ({
      box,
      state: () => refused,
      subscribe: () => () => {},
      session: () => null,
      onLive: () => () => {},
      retry: () => {},
      signInWithPasskey: async () => 'unknown_key',
      close: () => {},
    });
    render(<HomeOnlyApp hub={hub} initial={BASE} onLeave={() => {}} />);
    const line = await screen.findByText(/^This browser isn’t one of your ways into/);
    expect(line.closest('[role="alert"]')).toBeTruthy();
    expect(screen.getByText(/make an invite for yourself in its People/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: W.session.retry })).toBeNull();
    expect(document.querySelector('[data-home-section="paired"]')).toBeNull();
    // A browser without passkeys has no passkey to offer.
    expect(document.querySelector('[data-home-passkey-sign-in]')).toBeNull();
  });

  it('signs this browser in with the person’s passkey, over the Home box’s own challenge', async () => {
    const user = userEvent.setup();
    passkeys.on = true;
    passkeys.get.mockRejectedValue(new PasskeyCancelled());
    const refused = { phase: 'refused', refusal: { t: 'app_refused', reason: 'unknown_key' } } as const;
    const signIn = vi.fn<HomeConnection['signInWithPasskey']>(async (make) => {
      await make({
        homeBoxPeerId: FAKE_HOME_BOX.key as never,
        appPeerId: FAKE_HOME_KEYS.maraBrowser,
        nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
      });
      return 'unknown_key';
    });
    const hub = homeOnlyHub();
    hub.connection = (box) => ({
      box,
      state: () => refused,
      subscribe: () => () => {},
      session: () => null,
      onLive: () => () => {},
      retry: () => {},
      signInWithPasskey: signIn,
      close: () => {},
    });
    render(<HomeOnlyApp hub={hub} initial={BASE} onLeave={() => {}} />);
    await user.click(await screen.findByRole('button', { name: W.passkey.signIn }));
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1));
    // Asked under the hosted app's RP ID, the only one this page may use; dismissed, nothing more is said.
    expect(passkeys.get.mock.calls[0]?.[0]).toMatchObject({
      rpId: 'app.whombat.com',
      userVerification: 'required',
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: W.passkey.signIn }).hasAttribute('disabled')).toBe(false),
    );
    expect(document.querySelector('[data-home-passkey-sign-in] [role="alert"]')).toBeNull();
  });

  it('keeps Link off while the owner chooses direct updates', async () => {
    const hub = homeOnlyHub();
    const user = userEvent.setup();
    render(<HomeOnlyApp hub={hub} initial={`${BASE}/settings?section=updates`} onLeave={() => {}} />);
    const toggle = await screen.findByRole('switch', { name: /Updates without Link/i });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(document.querySelector('[data-home-own-link-updates]')).toBeNull();
    expect((await hub.app.session.call('ownLink', {})).on).toBe(false);
  });

  it('explains that Link includes updates', async () => {
    render(
      <HomeOnlyApp hub={homeOnlyHub()} initial={`${BASE}/settings?section=connections`} onLeave={() => {}} />,
    );
    const updates = await waitForEl('[data-home-own-link-updates]');
    expect(updates.textContent).toBe(W.standalone.phone.getUpdates);
  });

  it('shows the code that adds it to the account while its Link waits, with the account’s Link page', async () => {
    const user = userEvent.setup();
    const hub = homeOnlyHub();
    hub.app.setOwnLinkPending({
      code: 'KXQM-TRWA',
      url: 'https://app.whombat.com/link',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    });
    render(<HomeOnlyApp hub={hub} initial={`${BASE}/settings?section=connections`} onLeave={() => {}} />);
    await user.click(await waitForEl('[data-home-own-link]'));
    expect((await waitForEl('[data-home-own-link-code]')).textContent).toBe('KXQM-TRWA');
    const add = document.querySelector('[data-home-own-link-add]') as HTMLAnchorElement;
    const url = new URL(add.href);
    expect(url.pathname).toBe('/add');
    expect(url.searchParams.get('code')).toBe('KXQM-TRWA');
    expect(url.searchParams.get('home')).toBe(FAKE_HOME_BOX.key);
    // On, its own Link brings the updates: the line goes.
    expect(document.querySelector('[data-home-own-link-updates]')).toBeNull();
  });
});

describe('where a Home box opens', () => {
  it('always on its own pages: the app’s where it holds the person’s Whombats, else this page’s router', () => {
    // app.whombat.com, with several Whombats or one: the app leaves the Whombat's pages for the Home box's own.
    expect(homeBoxOpener({ unified: {} as UnifiedSwitch })).toBe('app');
    expect(homeBoxOpener({})).toBe('app');
    // The Home box's own pages already, and a Whombat's own page at its own address, have them in their router.
    expect(homeBoxOpener(null)).toBe('here');
    expect(homeBoxOpener({ page: { kind: 'box', secure: true } })).toBe('here');
  });
});

describe('a Whombat Home box’s own pages with the person’s Whombats in the app', () => {
  const snapshot = (device: string, name: string) =>
    ({
      device,
      name,
      burrowSlug: device,
      purpose: null,
      accent: 'green',
      isolationRisk: 'standard',
      host: null,
      status: 'open',
      waitingCount: 0,
      unreadChatCount: 0,
      needsYou: [],
      conversations: [],
      homeChats: [],
      updatedAt: '2026-12-09T10:00:00Z',
      error: null,
      focused: false,
    }) as never;

  it('lists them in its menu, none of them open, and opens one from there', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const boxes = [snapshot('dev_home', 'Home Whombat'), snapshot('dev_office', 'Office')];
    const unified: UnifiedSwitch = {
      subscribe: () => () => {},
      snapshots: () => boxes,
      openAll: vi.fn(),
      open,
    };
    render(<HomeOnlyApp hub={homeOnlyHub()} unified={unified} initial={BASE} onLeave={() => {}} />);
    await waitForEl('[data-home-section="paired"]');
    await user.click(document.querySelector('[data-whombat-switcher]') as HTMLElement);
    const all = await waitForEl('[data-whombat="all"]');
    expect(all.getAttribute('aria-current')).toBeNull();
    for (const device of ['dev_home', 'dev_office'])
      expect(document.querySelector(`[data-whombat="${device}"]`)?.getAttribute('aria-current')).toBeNull();
    const homes = screen.getByRole('list', { name: W.menu.homes });
    expect(within(homes).getByRole('button').getAttribute('aria-current')).toBe('true');
    await user.click(document.querySelector('[data-whombat="dev_office"]') as HTMLElement);
    expect(open).toHaveBeenCalledWith('dev_office');
  });
});

describe('an invite opened on the web with no Whombat', () => {
  it('goes straight to the Home box’s own address in the invite, and opens it', async () => {
    const outcome: InviteThroughOutcome = {
      ok: true,
      box: FAKE_HOME_BOX.key as never,
      person: 'hp_mara',
      you: 'Mara',
      role: 'owner',
      linked: null,
    };
    const inviteDirect = vi.fn(async () => outcome);
    const remember = vi.fn();
    const hub = homeOnlyHub({ inviteDirect, remember });
    render(
      <HomeOnlyApp
        hub={hub}
        initial={`/home/join#${FAKE_HOME_BOX.key}.${CODE}.${FAKE_HOME_OWN_HOST}`}
        onLeave={() => {}}
      />,
    );
    await waitFor(() => expect(inviteDirect).toHaveBeenCalledTimes(1));
    expect(inviteDirect).toHaveBeenCalledWith({
      invite: { box: FAKE_HOME_BOX.key, code: CODE, host: FAKE_HOME_OWN_HOST },
    });
    // Kept with its own address, so the next session goes straight there; then its pages open.
    expect(remember).toHaveBeenCalledWith(
      expect.objectContaining({ box: FAKE_HOME_BOX.key, ownLink: true, host: FAKE_HOME_OWN_HOST }),
    );
    await waitForEl('[data-home-section="paired"]');
  });

  it('says plainly that an invite without the Home box’s address can’t be used here', async () => {
    const inviteDirect = vi.fn();
    render(
      <HomeOnlyApp
        hub={homeOnlyHub({ inviteDirect })}
        initial={`/home/join#${FAKE_HOME_BOX.key}.${CODE}`}
        onLeave={() => {}}
      />,
    );
    expect(await screen.findByText(W.standalone.web.inviteNoRoute)).toBeTruthy();
    expect(inviteDirect).not.toHaveBeenCalled();
  });

  it('leaves for the person’s Whombats when it is closed', async () => {
    const user = userEvent.setup();
    const onLeave = vi.fn();
    render(<HomeOnlyApp hub={homeOnlyHub()} initial="/home/join" onLeave={onLeave} />);
    await user.click(await screen.findByRole('button', { name: W.join.cancel }));
    await waitFor(() => expect(onLeave).toHaveBeenCalled());
  });
});

describe('Add a box with no Whombat', () => {
  it('links to /add when Add a box is shown in the switcher', async () => {
    const user = userEvent.setup();
    render(<HomeOnlyApp hub={homeOnlyHub()} initial={BASE} onLeave={() => {}} />);
    await waitForEl('[data-home-section="paired"]');
    await user.click(document.querySelector('[data-whombat-switcher]') as HTMLElement);
    const link = screen.getByRole('link', { name: W.menu.add });
    expect(link.getAttribute('href')).toBe(accountSiteUrl(ADD_PAGE_PATH));
  });
});
