// @vitest-environment jsdom
/**
 * The owner's online accounts in Settings on the web (Home API 2.35), against a stand-in Home box that answers
 * `online` and `online.set` for a made-up kitchen: an older Home box, an admin, a member, a Whombat's relay and a
 * session that's away are never asked; the card says plainly that the Home box can't sign in yet; each change names
 * the revision the owner saw and is sent once; a refusal or a lost answer reads the accounts again and nothing is sent
 * again by itself; the clock ends a consent whose date has passed; the add form picks nothing for the owner.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fillWords, type HomeAppApi, homeOnlineWords } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeOnlineAccountsCard, homeOnlineAccountsShown } from './HomeOnlineAccounts';

const W = homeOnlineWords('en');
const NW = homeOnlineWords('nl');
type Version = NonNullable<HomeBoxHere['version']>;
const V35 = { major: 2, minor: 35 } as Version;
const V34 = { major: 2, minor: 34 } as Version;

const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/* Birch Row, an invented home: one Home Connect account for the kitchen, signed in nowhere yet. */
const REFS = {
  online: '5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b',
  onlineAfter: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  kitchen: 'oa_7d2c9e4b1a6f3058',
} as const;
const KITCHEN = {
  account: REFS.kitchen,
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: ahead(90),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const PROVIDERS = [{ provider: 'home_connect', offered: ['identify', 'monitor'], signIn: 'not_offered' }];
const LABEL = KITCHEN.label;

type Input = Record<string, unknown>;
type Account = Record<string, unknown>;

function homeBox({
  accounts = [KITCHEN] as Account[],
  set = (): unknown => ({ status: 'done', revision: REFS.onlineAfter, account: null }),
}: {
  accounts?: Account[];
  set?: (input: Input, n: number) => unknown;
} = {}) {
  const reads: Input[] = [];
  const sets: Input[] = [];
  let changed = false;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      if (call === 'online') {
        reads.push(input);
        return {
          status: 'accounts',
          revision: changed ? REFS.onlineAfter : REFS.online,
          on: false,
          accounts,
          providers: PROVIDERS,
        };
      }
      if (call === 'online.set') {
        sets.push(input);
        const out = set(input, sets.length);
        changed = true;
        return out;
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, reads, sets };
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

function show(here: HomeBoxHere, qc = makeHomeBoxQueryClient()) {
  return render(
    <QueryClientProvider client={qc}>
      <HomeOnlineAccountsCard here={here} />
    </QueryClientProvider>,
  );
}

async function found<T extends Element = HTMLElement>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const account = (ref: string = REFS.kitchen) => found<HTMLElement>(`[data-online-account="${ref}"]`);
const button = (action: string, label = LABEL) =>
  screen.getByRole('button', { name: fillWords(W.act.of, { action, label }) });
const sheet = () => found<HTMLElement>('[data-household-sheet]');

afterEach(() => cleanup());

describe('who sees online accounts', () => {
  it('is in Settings only for the owner of a Home box that speaks 2.35', () => {
    expect(homeOnlineAccountsShown({ version: V35, role: 'owner' })).toBe(true);
    expect(homeOnlineAccountsShown({ version: V35, role: 'admin' })).toBe(false);
    expect(homeOnlineAccountsShown({ version: V35, role: 'member' })).toBe(false);
    expect(homeOnlineAccountsShown({ version: V35, role: null })).toBe(false);
    expect(homeOnlineAccountsShown({ version: V34, role: 'owner' })).toBe(false);
  });

  it.each([
    ['an older Home box', { version: V34 }],
    ['an admin', { role: 'admin' as const }],
    ['a member', { role: 'member' as const }],
  ])('never asks for %s', async (_, over) => {
    const { app, reads } = homeBox();
    const { container } = show(hereOf(app, over));
    await act(async () => {});
    expect(container.querySelector('[data-household-card="online-accounts"]')).toBeNull();
    expect(reads).toHaveLength(0);
  });

  it('through a Whombat says where the accounts are and asks nothing', async () => {
    const { app, reads } = homeBox();
    show(hereOf(app, { route: 'whombat' }));
    const away = await found('[data-household-notice="online-away-route"]');
    expect(away.textContent).toBe(W.access.route);
    expect(document.querySelector('[data-online-account]')).toBeNull();
    expect(reads).toHaveLength(0);
  });

  it('offline says so, asks nothing and shows nothing it read before', async () => {
    const { app, reads } = homeBox();
    const qc = makeHomeBoxQueryClient();
    const view = show(hereOf(app), qc);
    await account();
    view.unmount();
    show(hereOf(app, { connected: false }), qc);
    await found('[data-household-notice="online-away-offline"]');
    expect(document.querySelector('[data-online-account]')).toBeNull();
    expect(reads).toHaveLength(1);
  });

  it('reads them through the box’s own Link', async () => {
    const { app, reads } = homeBox();
    show(hereOf(app, { route: 'own_link' }));
    await account();
    expect(reads).toEqual([{}]);
  });
});

describe('the owner’s accounts', () => {
  it('says the Home box can’t sign in yet, and what each account may do', async () => {
    const { app } = homeBox();
    show(hereOf(app));
    const row = await account();
    expect((await found('[data-household-notice="online-sign-in"]')).textContent).toContain(W.signIn.title);
    expect(row.querySelector('[data-online-status]')?.getAttribute('data-online-status')).toBe(
      'needs_sign_in',
    );
    expect(within(row).getByText(LABEL)).toBeTruthy();
    expect(button(W.act.off)).toBeTruthy();
    expect(button(W.act.revoke)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: fillWords(W.act.of, { action: W.act.forget, label: LABEL }) }),
    ).toBe(null);
    expect(document.querySelector('[data-online-owner-only]')?.textContent).toBe(W.ownerOnly);
  });

  it('ends a consent whose date has passed by the clock, and offers Renew', async () => {
    const { app } = homeBox({
      accounts: [{ ...KITCHEN, status: 'active', signedIn: ago(600), consentUntil: ago(5) }],
    });
    show(hereOf(app));
    const row = await account();
    expect(row.querySelector('[data-online-status]')?.getAttribute('data-online-status')).toBe('expired');
    expect(button(W.act.renew)).toBeTruthy();
  });

  it('shows a provider outage and what is left of the day’s reads', async () => {
    const { app } = homeBox({
      accounts: [
        {
          ...KITCHEN,
          status: 'provider_down',
          granted: ['identify', 'monitor'],
          failure: { code: 'provider_down', since: ago(30), count: 3, retryAt: ahead(1) },
          quota: { perDay: 300, perMinute: 6, usedToday: 120 },
        },
      ],
    });
    show(hereOf(app));
    const row = await account();
    expect(row.querySelector('[data-online-failure]')).not.toBeNull();
    expect(row.querySelector('[data-online-quota]')?.getAttribute('data-online-quota')).toBe('180');
  });

  it('a revoked account can only be forgotten', async () => {
    const { app } = homeBox({
      accounts: [{ ...KITCHEN, status: 'revoked', on: false, revoked: { at: ago(60), by: 'owner' } }],
    });
    show(hereOf(app));
    await account();
    expect(button(W.act.forget)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: fillWords(W.act.of, { action: W.act.revoke, label: LABEL }) }),
    ).toBe(null);
    expect(
      screen.queryByRole('button', { name: fillWords(W.act.of, { action: W.act.renew, label: LABEL }) }),
    ).toBe(null);
  });

  it('reads in Dutch', async () => {
    const { app } = homeBox();
    render(
      <WebI18nProvider initialLocale="nl-NL">
        <QueryClientProvider client={makeHomeBoxQueryClient()}>
          <HomeOnlineAccountsCard here={hereOf(app)} />
        </QueryClientProvider>
      </WebI18nProvider>,
    );
    await account();
    expect(screen.getByRole('heading', { name: NW.title })).toBeTruthy();
    expect(screen.getByRole('switch', { name: NW.box.label })).toBeTruthy();
    expect((await found('[data-household-notice="online-sign-in"]')).textContent).toContain(NW.signIn.title);
  });
});

/* An account's row draws its status as its mark, never Home Connect's logo (its maker allows that only with written
 * consent) and never a picture from anywhere: the accounts work offline and fetch nothing of their own. */
const ACTIVE = {
  ...KITCHEN,
  account: 'oa_0a1b2c3d4e5f6071',
  label: 'Birch Row scullery',
  status: 'active',
  signedIn: ago(600),
  granted: ['identify', 'monitor'],
  lastSuccess: ago(3),
  appliances: [
    {
      appliance: 'oap_0f1e2d3c4b5a6978',
      kind: 'dishwasher',
      connected: true,
      operation: 'run',
      door: 'closed',
      remoteControl: false,
      remoteStart: false,
      localControl: false,
      unsupported: 0,
      observed: ago(2),
      fresh: true,
    },
  ],
};
const REVOKED = {
  ...KITCHEN,
  account: 'oa_9f8e7d6c5b4a3021',
  label: 'Birch Row utility',
  status: 'revoked',
  on: false,
  revoked: { at: ago(60), by: 'owner' },
};
/** A label as an owner, or a Home box gone wrong, might send it: markup with an address, which stays words. */
const PICTURE_LABEL = '<img src="https://example.com/hc.png">';
const PICTURE_TAGS = new Set([
  'img',
  'picture',
  'source',
  'image',
  'use',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'canvas',
  'link',
  'script',
]);
const ADDRESS_ATTRIBUTES = ['src', 'srcset', 'href', 'xlink:href', 'poster', 'data', 'background'];

/** Whatever under `root` would show a picture or fetch something: none may. */
function picturesUnder(root: ParentNode): string[] {
  const found: string[] = [];
  for (const el of root.querySelectorAll('*')) {
    const tag = el.localName.toLowerCase();
    if (PICTURE_TAGS.has(tag)) found.push(`<${tag}>`);
    if (el.getAttribute('role') === 'img') found.push(`<${tag} role="img">`);
    for (const name of ADDRESS_ATTRIBUTES) if (el.hasAttribute(name)) found.push(`<${tag} ${name}>`);
    if (/url\(|image-set\(/i.test(el.getAttribute('style') ?? '')) found.push(`<${tag} style>`);
  }
  return found;
}

describe('an account’s mark', () => {
  it('is its status, decorative, beside the provider and the status in words', async () => {
    const accounts = [ACTIVE, KITCHEN, REVOKED];
    const { app } = homeBox({ accounts });
    show(hereOf(app));
    const marks: string[] = [];
    for (const a of accounts) {
      const head = (await account(a.account)).querySelector('[data-household-row]');
      const mark = head?.firstElementChild;
      expect(mark?.getAttribute('aria-hidden')).toBe('true');
      expect(mark?.querySelector('svg')).not.toBeNull();
      expect(head?.textContent).toContain(W.providers.home_connect);
      expect(head?.textContent).toContain(W.status[a.status as keyof typeof W.status]);
      marks.push(mark?.innerHTML ?? '');
    }
    // Active, waiting for a sign-in and revoked each have an icon of their own.
    expect(new Set(marks).size).toBe(accounts.length);
  });

  it('shows no picture and fetches nothing, even for a label that looks like one', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('the accounts fetch nothing'));
    try {
      const { app } = homeBox({ accounts: [{ ...ACTIVE, label: PICTURE_LABEL }, KITCHEN, REVOKED] });
      show(hereOf(app));
      const row = await account(ACTIVE.account);
      await account(REVOKED.account);
      expect(row.querySelector('[data-online-appliance]')).not.toBeNull();
      // The owner's words are shown as words.
      expect(within(row).getByText(PICTURE_LABEL)).toBeTruthy();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: W.act.add }).hasAttribute('disabled')).toBe(false),
      );
      fireEvent.click(screen.getByRole('button', { name: W.act.add }));
      await sheet();
      expect(picturesUnder(document.body)).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('styles the accounts without a picture or an outside address', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'HomeOnlineAccounts.module.css'), 'utf8');
    expect(css).not.toMatch(/url\(|image-set\(|@import/i);
  });
});

describe('the owner’s changes', () => {
  it('switches the Home box’s online accounts on, once, at the revision read', async () => {
    const { app, sets, reads } = homeBox();
    show(hereOf(app));
    await account();
    fireEvent.click(screen.getByRole('switch', { name: W.box.label }));
    await found('[data-household-notice="online-done"]');
    expect(sets).toEqual([{ action: 'switch', revision: REFS.online, on: true }]);
    await waitFor(() => expect(reads.length).toBeGreaterThan(1));
  });

  it('revokes after asking, and says so', async () => {
    const { app, sets } = homeBox();
    show(hereOf(app));
    await account();
    fireEvent.click(button(W.act.revoke));
    const dialog = await sheet();
    fireEvent.click(within(dialog).getByRole('button', { name: W.revoke.confirm }));
    await waitFor(() => expect(document.querySelector('[data-household-sheet]')).toBeNull());
    expect(sets).toEqual([{ action: 'revoke', revision: REFS.online, account: REFS.kitchen }]);
  });

  it('renews only for a length the owner picked', async () => {
    const { app, sets } = homeBox();
    show(hereOf(app));
    await account();
    fireEvent.click(button(W.act.renew));
    const dialog = await sheet();
    fireEvent.click(within(dialog).getByRole('button', { name: W.renew.confirm }));
    await waitFor(() => expect(within(dialog).getByText(W.form.choose.days)).toBeTruthy());
    expect(sets).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('radio', { name: W.days.d180 }));
    fireEvent.click(within(dialog).getByRole('button', { name: W.renew.confirm }));
    await waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toEqual({ action: 'renew', revision: REFS.online, account: REFS.kitchen, days: 180 });
  });

  it('a lost answer reads again and sends nothing again', async () => {
    const { app, sets, reads } = homeBox({
      set: () => {
        throw new Error('the line dropped');
      },
    });
    show(hereOf(app));
    await account();
    fireEvent.click(button(W.act.off));
    const lost = await found('[data-household-notice="online-lost"]');
    expect(lost.getAttribute('role')).toBe('alert');
    expect(lost.textContent).toBe(W.lost);
    await waitFor(() => expect(reads.length).toBeGreaterThan(1));
    expect(sets).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('a stale refusal reads again, and the next press names the new revision', async () => {
    const { app, sets, reads } = homeBox({
      set: (_, n) =>
        n === 1
          ? { status: 'refused', why: 'stale', revision: REFS.onlineAfter }
          : { status: 'done', revision: REFS.online, account: null },
    });
    show(hereOf(app));
    await account();
    fireEvent.click(button(W.act.off));
    const refused = await found('[data-household-notice="online-refused"]');
    expect(refused.textContent).toBe(W.refused.stale);
    await waitFor(() => expect(reads.length).toBe(2));
    await waitFor(() => expect(button(W.act.off).hasAttribute('disabled')).toBe(false));
    fireEvent.click(button(W.act.off));
    await waitFor(() => expect(sets).toHaveLength(2));
    expect(sets[1]?.revision).toBe(REFS.onlineAfter);
  });

  it('adds an account only once every part is picked, with nothing picked for the owner', async () => {
    const { app, sets } = homeBox();
    show(hereOf(app));
    await account();
    fireEvent.click(screen.getByRole('button', { name: W.act.add }));
    const dialog = await sheet();
    fireEvent.click(within(dialog).getByRole('button', { name: W.form.add }));
    for (const what of ['label', 'scopes', 'days', 'budget'] as const)
      expect(within(dialog).getByText(W.form.choose[what])).toBeTruthy();
    expect(sets).toHaveLength(0);
    // Only what the provider offers for reading can be asked for.
    expect(within(dialog).queryByRole('checkbox', { name: W.scopes.control })).toBeNull();
    expect(within(dialog).queryByRole('checkbox', { name: W.scopes.settings })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText(W.form.label), { target: { value: '  Dishwasher  ' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: W.scopes.monitor }));
    fireEvent.click(within(dialog).getByRole('radio', { name: W.days.d90 }));
    fireEvent.click(within(dialog).getByRole('radio', { name: W.form.budgets.low }));
    fireEvent.click(within(dialog).getByRole('button', { name: W.form.add }));
    await waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toEqual({
      action: 'create',
      revision: REFS.online,
      provider: 'home_connect',
      label: 'Dishwasher',
      scopes: ['monitor'],
      consentDays: 90,
      perDay: 100,
      perMinute: 2,
    });
  });
});
