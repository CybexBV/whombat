// @vitest-environment jsdom
/**
 * Signing an online account in from Settings on the web (Home API 2.42), over the stand-in Home box and provider for
 * Birch Row, an invented home: the owner at home sees Sign in only for a provider the Home box offers; the sheet shows
 * the allowed page as words with a link the owner opens, and the code spelled out for a screen reader; nothing is
 * checked until the owner presses Check now, and not before the Home box allows; signing in closes the sheet and reads
 * the accounts again; closing the sheet cancels once; a new session puts the code away; the code is kept nowhere. The
 * page's address stays exact and breaks only after a slash or before a hyphen.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  fillWords,
  homeOnlineSignInWords,
  homeOnlineWords,
  type OnlineAccountRow,
} from '@whombat/client/home-box-app';
import { createFakeOnlineHome, FAKE_HOME_CONNECT_PAGE } from '@whombat/client/home-box-app/fake';
import { HOME_ONLINE_SIGN_IN_TICK, makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebI18nProvider } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import { HomeOnlineAccountsCard } from './HomeOnlineAccounts';
import { homeOnlineSignInPageParts } from './HomeOnlineSignIn';

const W = homeOnlineWords('en');
const S = homeOnlineSignInWords('en');
const NS = homeOnlineSignInWords('nl');
const START = Date.parse('2026-12-17T19:15:00Z');
type Version = NonNullable<HomeBoxHere['version']>;
const V42 = { major: 2, minor: 42 } as Version;

/* Birch Row, an invented home: the kitchen's account, waiting for a sign-in. */
const KITCHEN: OnlineAccountRow = {
  account: 'oa_7d2c9e4b1a6f3058',
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: new Date(START + 90 * 86_400_000).toISOString(),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const LABEL = KITCHEN.label;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  HOME_ONLINE_SIGN_IN_TICK.ms = 10;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  HOME_ONLINE_SIGN_IN_TICK.ms = 1_000;
});

function hereOf(
  box: ReturnType<typeof createFakeOnlineHome>,
  { route = 'home_network', version = V42 }: { route?: 'home_network' | 'own_link'; version?: Version } = {},
): HomeBoxHere {
  box.as({ route, minor: version.minor });
  return {
    box: 'box-a',
    base: '/homebox/box-a',
    role: 'owner',
    version,
    app: box.api,
    state: { phase: 'open', route, api: version, you: null, reach: null },
  } as unknown as HomeBoxHere;
}

function show(here: HomeBoxHere, qc = makeHomeBoxQueryClient(), locale?: string) {
  const card = (h: HomeBoxHere) => (
    <QueryClientProvider client={qc}>
      <HomeOnlineAccountsCard here={h} />
    </QueryClientProvider>
  );
  const view = render(
    locale ? <WebI18nProvider initialLocale={locale}>{card(here)}</WebI18nProvider> : card(here),
  );
  return { ...view, again: (h: HomeBoxHere) => view.rerender(card(h)), qc };
}

async function found<T extends Element = HTMLElement>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`no ${selector} yet`);
    return el as T;
  });
}

const enabled = (el: Element) => !el.hasAttribute('disabled');
const signInButton = () =>
  screen.findByRole('button', { name: fillWords(W.act.of, { action: S.act.signIn, label: LABEL }) });
const sheet = () => found<HTMLElement>('[data-household-sheet="online-sign-in"]');
const signIns = (box: ReturnType<typeof createFakeOnlineHome>) => box.callsOf('online.signIn');

async function codeShown(box: ReturnType<typeof createFakeOnlineHome>) {
  fireEvent.click(await signInButton());
  const dialog = await sheet();
  await waitFor(() => expect(enabled(within(dialog).getByRole('button', { name: S.act.start }))).toBe(true));
  fireEvent.click(within(dialog).getByRole('button', { name: S.act.start }));
  await found('[data-online-sign-in-code]');
  const started = signIns(box)[0] as { revision: string };
  return { dialog, started };
}

describe('who is offered a sign-in', () => {
  it('the owner at home, for the provider the Home box offers, and the account says how it gets one', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box));
    await signInButton();
    const row = await found(`[data-online-account="${KITCHEN.account}"]`);
    expect(row.querySelector('[data-online-status]')?.textContent).toBe(S.statusLine.offered);
    expect(document.querySelector('[data-household-notice^="online-sign-in"]')).toBeNull();
  });

  it('through the box’s own Link says to sign in at home, and offers no button', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box, { route: 'own_link' }));
    const notice = await found('[data-household-notice="online-sign-in-away"]');
    expect(notice.textContent).toContain(S.notice.away.title);
    expect(screen.queryByRole('button', { name: new RegExp(S.act.signIn) })).toBeNull();
  });

  it('a Home box set up without a sign-in says so', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN], settings: [] });
    show(hereOf(box));
    const notice = await found('[data-household-notice="online-sign-in-missing"]');
    expect(notice.textContent).toContain(S.notice.missing.title);
    expect(screen.queryByRole('button', { name: new RegExp(S.act.signIn) })).toBeNull();
  });

  it('with Read online accounts off says to switch it on first', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN], on: false });
    show(hereOf(box));
    const blocked = await found('[data-online-sign-in-blocked="off"]');
    expect(blocked.textContent).toBe(S.blocked.off);
  });
});

describe('the sign-in', () => {
  it('shows the allowed page and the code, checks only when asked, and signs in', async () => {
    const open = vi.spyOn(window, 'open');
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box));
    const { dialog, started } = await codeShown(box);
    expect(started).toEqual({
      action: 'start',
      revision: box.revision(),
      account: KITCHEN.account,
      scopes: ['identify', 'monitor'],
    });
    const [userCode] = box.provider.open();
    if (!userCode) throw new Error('no code at the provider');
    // The page as words, and a link only the owner opens.
    expect(dialog.querySelector('[data-online-sign-in-page]')?.textContent).toBe(FAKE_HOME_CONNECT_PAGE);
    const link = within(dialog).getByRole('link', {
      name: fillWords(S.act.open, { host: 'api.home-connect.com' }),
    });
    expect(link.getAttribute('href')).toBe(FAKE_HOME_CONNECT_PAGE);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(open).not.toHaveBeenCalled();
    // The code big for the eye, letter by letter for a screen reader, sized by its number of letters.
    const shownCode = dialog.querySelector<HTMLElement>('[data-online-sign-in-user-code]');
    expect(shownCode?.getAttribute('aria-hidden')).toBe('true');
    expect(shownCode?.style.getPropertyValue('--code-letters')).toBe(String(userCode.length));
    expect(
      within(dialog).getByText(new RegExp(`${[...userCode.replace('-', '')].slice(0, 4).join(' ')}`)),
    ).toBeTruthy();
    // Not before the Home box allows it, and nothing by itself while time passes.
    const check = within(dialog).getByRole('button', { name: S.act.check });
    expect(enabled(check)).toBe(false);
    expect(dialog.querySelector('[data-online-sign-in-check-in]')).not.toBeNull();
    // The start already said whose sign-in this is; the code's steps don't say it again.
    expect(dialog.textContent).not.toContain(fillWords(S.code.trust, { provider: 'Home Connect' }));
    vi.setSystemTime(START + 5_000);
    await waitFor(() => expect(enabled(check)).toBe(true));
    expect(signIns(box)).toHaveLength(1);
    fireEvent.click(check);
    const pending = await found('[data-household-notice="online-sign-in-pending"]');
    expect(pending.getAttribute('role')).toBe('status');
    // The owner says yes at the provider's page.
    box.provider.approve(userCode);
    vi.setSystemTime(START + 10_000);
    await waitFor(() => expect(enabled(check)).toBe(true));
    const reads = box.callsOf('online').length;
    fireEvent.click(check);
    await waitFor(() => expect(document.querySelector('[data-household-sheet="online-sign-in"]')).toBeNull());
    const outcome = await found('[data-household-notice="online-sign-in-outcome"]');
    expect(outcome.textContent).toContain(LABEL);
    await waitFor(() => expect(box.callsOf('online').length).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(
        document
          .querySelector(`[data-online-account="${KITCHEN.account}"] [data-online-status]`)
          ?.getAttribute('data-online-status'),
      ).toBe('active'),
    );
    expect(signIns(box).map((i) => (i as { action: string }).action)).toEqual(['start', 'check', 'check']);
    open.mockRestore();
  });

  it('shows the page exactly, with a line ending only after a slash or before a hyphen', async () => {
    expect(homeOnlineSignInPageParts(FAKE_HOME_CONNECT_PAGE)).toEqual([
      'https://',
      'api.home',
      '-connect.com/',
      'security/',
      'oauth/',
      'device_verify',
    ]);
    for (const page of ['https://example.com/a--b/c-/', 'https://example.com', 'example']) {
      expect(homeOnlineSignInPageParts(page).join('')).toBe(page);
    }
    expect(homeOnlineSignInPageParts('https://example.com/a--b/c-/')).toEqual([
      'https://',
      'example.com/',
      'a',
      '--b/',
      'c',
      '-/',
    ]);
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box));
    const { dialog } = await codeShown(box);
    const page = dialog.querySelector('[data-online-sign-in-page]');
    if (!page) throw new Error('no page shown');
    // Copying it gives every letter: the breaks add nothing to the words.
    expect(page.textContent).toBe(FAKE_HOME_CONNECT_PAGE);
    expect(page.querySelectorAll('wbr')).toHaveLength(
      homeOnlineSignInPageParts(FAKE_HOME_CONNECT_PAGE).length - 1,
    );
    // The hyphen keeps the letter after it, so no line ends right after it.
    expect([...page.querySelectorAll('span')].map((part) => part.textContent)).toEqual(['-c']);
  });

  it('closing the sheet cancels once and puts the code away', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box));
    const { dialog } = await codeShown(box);
    fireEvent.click(within(dialog).getByRole('button', { name: S.act.cancel }));
    await waitFor(() => expect(document.querySelector('[data-household-sheet="online-sign-in"]')).toBeNull());
    await waitFor(() => expect(signIns(box)).toHaveLength(2));
    expect(signIns(box)[1]).toMatchObject({ action: 'cancel' });
    expect((await found('[data-household-notice="online-sign-in-outcome"]')).textContent).toBe(
      S.status.cancelled,
    );
    expect(document.querySelector('[data-online-sign-in-user-code]')).toBeNull();
    expect(box.signIn.held()).toBeNull();
  });

  it('a new session puts the code away and sends nothing', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const here = hereOf(box);
    const view = show(here);
    await codeShown(box);
    view.again({ ...here, state: { ...here.state } } as HomeBoxHere);
    await waitFor(() => expect(document.querySelector('[data-online-sign-in-user-code]')).toBeNull());
    expect((await found('[data-household-notice="online-sign-in-session"]')).getAttribute('role')).toBe(
      'alert',
    );
    expect(signIns(box)).toHaveLength(1);
  });

  it('a refused start says why as an alert, with no code', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box));
    fireEvent.click(await signInButton());
    const dialog = await sheet();
    box.setEgress(false);
    await waitFor(() =>
      expect(enabled(within(dialog).getByRole('button', { name: S.act.start }))).toBe(true),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: S.act.start }));
    const refused = await found('[data-household-notice="online-sign-in-refused"]');
    expect(refused.getAttribute('role')).toBe('alert');
    expect(refused.textContent).toContain('Home Connect');
    expect(document.querySelector('[data-online-sign-in-code]')).toBeNull();
    // The owner may try again, by pressing.
    expect(enabled(within(dialog).getByRole('button', { name: S.act.startAgain }))).toBe(true);
  });

  it('keeps the code out of the query cache and the browser’s storage', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    const view = show(hereOf(box));
    await codeShown(box);
    const [userCode] = box.provider.open();
    const cached = JSON.stringify(
      view.qc
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
    expect(cached).not.toContain(userCode);
    expect(JSON.stringify({ ...localStorage })).not.toContain(userCode);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(userCode);
  });

  it('reads in Dutch', async () => {
    const box = createFakeOnlineHome({ rows: [KITCHEN] });
    show(hereOf(box), makeHomeBoxQueryClient(), 'nl-NL');
    fireEvent.click(
      await screen.findByRole('button', {
        name: fillWords(homeOnlineWords('nl').act.of, { action: NS.act.signIn, label: LABEL }),
      }),
    );
    const dialog = await sheet();
    expect(
      within(dialog).getByRole('heading', { name: fillWords(NS.sheet.title, { label: LABEL }) }),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: NS.act.start })).toBeTruthy();
  });
});

it('the sheet’s styles fetch nothing', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const css = readFileSync(resolve(import.meta.dirname, 'HomeOnlineSignIn.module.css'), 'utf8');
  expect(css).not.toMatch(/url\(|image-set\(|@import/i);
  await act(async () => {});
});
