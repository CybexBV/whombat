/** The account's own pages on Manage your boxes (docs/decisions/multi-box.md). */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import {
  type ControlApi,
  ControlError,
  type ControlSession,
  type LinkAccount,
  type LinkedBox,
  type OwnPage,
} from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { HomeFlow } from './Home';
import { OWN_PAGES_POLL_MS } from './OwnPages';

afterEach(cleanup);

const session: ControlSession = {
  account: { accountId: 'acc_mara', email: 'mara@example.com', name: 'Mara' },
  orgs: [],
};
const box: LinkedBox = {
  device: 'wb-3fkq-8mzt-2049',
  name: 'Kitchen',
  state: 'on',
  since: 1_790_000_000,
  graceEndsAt: null,
  label: 'kitchen',
  host: 'kitchen.whombat.app',
  lastSeenAt: null,
};
const account = (boxes: LinkedBox[]): LinkAccount => ({
  plan: {
    state: 'none',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialAvailable: false,
    boxes: boxes.length,
  },
  boxes,
});
const workshop: OwnPage = { name: 'Workshop', address: 'https://workshop.app.whombat.com', reachable: true };

function show(ownPages: ControlApi['ownPages'], { boxes = [box], home = false } = {}) {
  const control = { linkAccount: async () => account(boxes), ...(ownPages && { ownPages }) };
  render(
    <HomeFlow
      session={session}
      control={control as unknown as ControlApi}
      onAdd={vi.fn()}
      onAccount={vi.fn()}
      onPhone={vi.fn()}
      onSignOut={vi.fn()}
      {...(home && { product: 'home' as const })}
    />,
  );
}
const section = () => screen.findByRole('region', { name: HOME_TEXT.ownPages });

it('stands after the boxes, says whether it can be reached, and opens by a plain link in this tab', async () => {
  show(async () => [workshop, { name: 'Shed', address: 'https://shed.app.whombat.com', reachable: false }]);
  const [first, second] = within(await section()).getAllByRole('listitem') as [HTMLElement, HTMLElement];
  expect(within(first).getByText(HOME_TEXT.online)).toBeTruthy();
  expect(within(second).getByText(HOME_TEXT.homeRow.away)).toBeTruthy();
  const open = within(first).getByRole('link', { name: HOME_TEXT.openName('Workshop') });
  expect(open.getAttribute('href')).toBe(workshop.address);
  expect(open.getAttribute('target')).toBeNull();
  // Nothing of a box's: no settings, no rename, nothing to remove.
  expect(within(first).queryByRole('button')).toBeNull();
  const kitchen = await screen.findByText('Kitchen');
  expect(kitchen.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('says nothing of what control doesn’t know: no line and no dot', async () => {
  show(async () => [{ name: 'Workshop', address: workshop.address }]);
  const row = within(await section()).getByRole('listitem');
  expect(row.textContent).toBe(`WWorkshop${HOME_TEXT.open}`);
  expect(row.querySelector('[data-health]')).toBeNull();
});

it('shows with no box yet too, below adding the first', async () => {
  show(async () => [workshop], { boxes: [] });
  await section();
  expect(screen.getByRole('heading', { name: HOME_TEXT.emptyTitle })).toBeTruthy();
});

it('is no section without pages, without an answer or with an older control, and the boxes stay', async () => {
  for (const pages of [async () => [], () => Promise.reject(new Error('away')), undefined]) {
    show(pages);
    await screen.findByText('Kitchen');
    expect(screen.queryByTestId('own-pages')).toBeNull();
    cleanup();
  }
});

it('isn’t asked for on Whombat Home’s own list', async () => {
  const pages = vi.fn(async () => [workshop]);
  show(pages, { home: true });
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeTruthy());
  expect(pages).not.toHaveBeenCalled();
});

describe('while it stands there', () => {
  const inView = (state: 'visible' | 'hidden') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const text = () => screen.queryByTestId('own-pages')?.textContent ?? null;
  const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks again when the tab comes back and every minute in view, and a page taken away goes', async () => {
    vi.useFakeTimers();
    const pages = vi.fn(async (): Promise<OwnPage[]> => [workshop]);
    show(pages);
    await after(0);
    expect(text()).toContain(HOME_TEXT.online);

    pages.mockResolvedValue([{ ...workshop, reachable: false }]);
    await after(OWN_PAGES_POLL_MS);
    expect(text()).toContain(HOME_TEXT.homeRow.away);

    act(() => inView('hidden'));
    await after(5 * OWN_PAGES_POLL_MS);
    expect(pages).toHaveBeenCalledTimes(2);
    pages.mockResolvedValue([]);
    act(() => inView('visible'));
    await after(0);
    expect(text()).toBeNull();

    // With none there is nothing to be wrong about: only the tab's return asks, so nearly nobody's page polls.
    await after(5 * OWN_PAGES_POLL_MS);
    expect(pages).toHaveBeenCalledTimes(3);
    pages.mockResolvedValue([workshop]);
    act(() => inView('visible'));
    await after(0);
    expect(text()).toContain('Workshop');

    cleanup();
    await after(5 * OWN_PAGES_POLL_MS);
    expect(pages).toHaveBeenCalledTimes(4);
  });

  it('no longer says Online when control can’t be asked, and shows nothing once signed out', async () => {
    vi.useFakeTimers();
    const pages = vi.fn(async (): Promise<OwnPage[]> => [workshop]);
    show(pages);
    await after(0);
    pages.mockRejectedValue(new ControlError('unavailable', 'Away.'));
    await after(OWN_PAGES_POLL_MS);
    expect(text()).toContain('Workshop');
    expect(text()).not.toContain(HOME_TEXT.online);
    pages.mockRejectedValue(new ControlError('signed_out', 'Sign in again.'));
    await after(OWN_PAGES_POLL_MS);
    expect(text()).toBeNull();
  });

  it('a slow answer never undoes a newer one', async () => {
    vi.useFakeTimers();
    let slow = (_: OwnPage[]) => {};
    const pages = vi.fn(() => new Promise<OwnPage[]>((r) => (slow = r)));
    show(pages);
    await after(0);
    const first = slow;
    act(() => inView('visible'));
    slow([]);
    first([workshop]);
    await after(0);
    expect(text()).toBeNull();
  });
});
