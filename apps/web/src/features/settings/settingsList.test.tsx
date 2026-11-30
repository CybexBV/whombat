/**
 * Settings as one list of pages (docs/decisions/settings-pages.md): the list with its headings beside the open page on
 * a wide screen, the list alone and then the page with its way back at a phone's width, the search over the rows, and
 * what needs you above them, each opening the page that fixes it.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { settingsDetailWords, settingsListWords, settingsPageWords } from '@whombat/client';
import { DESK_TEXT, type DeskUnlockRequest } from '@whombat/client/desk';
import { thisWhombatText } from '@whombat/client/managed';
import { type ApplianceStatus, sessionOps } from '@whombat/client/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppServices } from '../../app/services';
import { fixtureServices, renderApp } from '../../test/renderApp';

/** The screen asking to unlock, when a test says so. */
const desk = vi.hoisted(() => ({ request: null as DeskUnlockRequest | null }));
vi.mock('../desk/useDeskHere', async (original) => {
  const actual = await original<typeof import('../desk/useDeskHere')>();
  return {
    ...actual,
    useDeskUnlockHere: (burrow: string) => {
      const real = actual.useDeskUnlockHere(burrow);
      return desk.request ? { ...real, request: desk.request } : real;
    },
  };
});

/** A box whose backups aren't set up. */
const status = {
  backup: { state: 'unprotected', lastSuccessAt: null, lastFailure: null, coverage: [], unprotected: [] },
  recovery: { kitVerified: true, rotationPending: false },
  update: null,
  policy: {},
} as unknown as ApplianceStatus;

const managed = (): AppServices => ({
  ...fixtureServices({}),
  managed: {} as NonNullable<AppServices['managed']>,
});

/** A phone's width: the app's own breakpoint. */
function phoneWidth() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width: 720px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  desk.request = null;
});

const LIST = settingsListWords();
const list = () => screen.getByRole('navigation', { name: LIST.pagesLabel });
const rowOf = (page: string) => document.querySelector(`[data-settings-row="${page}"]`) as HTMLElement | null;

describe('Settings’ list beside its page', () => {
  it('lists the pages under their headings and opens Profile beside them, marked current', async () => {
    renderApp('/settings', fixtureServices());
    const profile = await screen.findByRole('heading', { level: 1, name: 'Profile' });
    expect(profile).toBeTruthy();
    const nav = list();
    for (const heading of ['You', 'Connected', 'This Whombat'])
      expect(within(nav).getByRole('heading', { name: heading })).toBeTruthy();
    expect(rowOf('profile')?.getAttribute('aria-current')).toBe('page');
    expect(rowOf('network')?.getAttribute('aria-current')).toBeNull();
    // A box's own page shows only on a box; there is no Advanced page.
    expect(rowOf('links')).toBeNull();
    expect(nav.textContent).not.toContain('Advanced');
  });

  it('opens a page from its row, and a detail page from the page with Back to it', async () => {
    const user = userEvent.setup();
    const view = renderApp('/settings', fixtureServices());
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    await user.click(rowOf('security') as HTMLElement);
    const page = settingsPageWords('').security.title;
    expect(await screen.findByRole('heading', { level: 1, name: page })).toBeTruthy();
    expect(view.location()).toMatch(/\/settings\?tab=security$/);
    expect(rowOf('security')?.getAttribute('aria-current')).toBe('page');
    await user.click(
      await screen.findByRole('link', { name: new RegExp(settingsDetailWords('').phone.title) }),
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: settingsDetailWords('').phone.title }),
    ).toBeTruthy();
    const back = screen.getByRole('link', { name: LIST.backTo(page) });
    await user.click(back);
    expect(await screen.findByRole('heading', { level: 1, name: page })).toBeTruthy();
  });

  it('keeps expert things under More options, folded', async () => {
    const user = userEvent.setup();
    renderApp('/settings?tab=security', fixtureServices());
    const more = await screen.findByRole('button', { name: LIST.more });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    const audit = settingsDetailWords('').audit.title;
    expect(screen.queryByRole('link', { name: new RegExp(audit) })).toBeNull();
    await user.click(more);
    expect(screen.getByRole('link', { name: new RegExp(audit) }).getAttribute('href')).toContain(
      'tab=security&part=audit',
    );
  });

  it('filters the rows as you type, by an older name too, and says when nothing matches', async () => {
    const user = userEvent.setup();
    renderApp('/settings', fixtureServices());
    const search = await screen.findByRole('searchbox', { name: LIST.search });
    await user.type(search, 'tailscale');
    expect(rowOf('network')).toBeTruthy();
    expect(rowOf('profile')).toBeNull();
    await user.clear(search);
    await user.type(search, 'advanced');
    expect(rowOf('skills')).toBeTruthy();
    await user.clear(search);
    await user.type(search, 'zebra');
    expect(within(list()).getByRole('status').textContent).toBe(LIST.noMatch('zebra'));
  });
});

describe('Settings at a phone’s width', () => {
  it('shows the list alone, then the page alone with Back to Settings', async () => {
    phoneWidth();
    const user = userEvent.setup();
    renderApp('/settings', fixtureServices());
    expect(await screen.findByRole('heading', { level: 1, name: LIST.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Profile' })).toBeNull();
    await user.click(rowOf('look') as HTMLElement);
    expect(
      await screen.findByRole('heading', { level: 1, name: settingsPageWords('').look.title }),
    ).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: LIST.pagesLabel })).toBeNull();
    await user.click(screen.getByRole('link', { name: LIST.backTo(LIST.title) }));
    expect(await screen.findByRole('navigation', { name: LIST.pagesLabel })).toBeTruthy();
  });
});

describe('What needs you, above the list', () => {
  it('shows each thing as a row to the page that fixes it, the screen asking to unlock first', async () => {
    desk.request = { secondsLeft: 40 } as DeskUnlockRequest;
    vi.spyOn(sessionOps, 'applianceStatus').mockResolvedValue(status);
    vi.spyOn(sessionOps, 'endpointsList').mockResolvedValue({ endpoints: [] });
    renderApp('/settings', managed());
    const backups = await screen.findByText(thisWhombatText('en').backupsOff);
    const needs = document.querySelectorAll('[data-settings-need]');
    expect(needs[0]?.textContent).toContain(DESK_TEXT.unlock.title);
    expect(backups.closest('a')?.getAttribute('href')).toContain('tab=backups');
    expect(backups.closest('a')?.getAttribute('href')).toContain('#set-up');
    expect(needs[0]?.getAttribute('href')).toContain('tab=status');
  });

  it('hides while searching', async () => {
    const user = userEvent.setup();
    vi.spyOn(sessionOps, 'applianceStatus').mockResolvedValue(status);
    vi.spyOn(sessionOps, 'endpointsList').mockResolvedValue({ endpoints: [] });
    renderApp('/settings', managed());
    await screen.findByText(thisWhombatText('en').backupsOff);
    await user.type(screen.getByRole('searchbox', { name: LIST.search }), 'backups');
    await waitFor(() => expect(document.querySelector('[data-settings-needs]')).toBeNull());
  });
});

describe('Settings → Notifications', () => {
  it('starts with whether this browser can notify you', async () => {
    renderApp('/settings?tab=notifications', fixtureServices());
    const browser = await screen.findByRole('region', { name: 'THIS BROWSER' });
    const dnd = screen.getByRole('region', { name: 'DO NOT DISTURB' });
    expect(browser.compareDocumentPosition(dnd) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
