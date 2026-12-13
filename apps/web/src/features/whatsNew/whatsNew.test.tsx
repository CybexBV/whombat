/**
 * What's new: the page built from the plain-language changelog, the window that shows it over any page, its row in Help
 * and about's VERSION, and the one-time “Whombat updated · See what’s new” notice after an update.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WHATS_NEW_PATH, WHATS_NEW_TEXT, whatsNewSeenKey } from '@whombat/client/managed';
import { type ReactNode, Suspense, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';

const BOX = 'wb-test-0001';

/** The box's session: open, and able to drop and come back (as when the box installs an update). */
const session = vi.hoisted(() => {
  let status = 'open';
  const listeners = new Set<(s: { status: string }) => void>();
  return {
    state: () => ({ status }),
    onState: (cb: (s: { status: string }) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    move(next: string) {
      status = next;
      for (const cb of [...listeners]) cb({ status });
    },
  };
});

const services = vi.hoisted(() => ({
  value: {
    session: null as unknown,
    managed: {
      applianceId: 'wb-test-0001',
      applianceFingerprint: 'ab12',
      control: { releaseSummary: async () => null },
    },
  },
}));
vi.mock('../../app/providers', () => ({ useAppServices: () => ({ ...services.value, session }) }));

const ops = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock('@whombat/client/session', async (original) => {
  const real = await original<typeof import('@whombat/client/session')>();
  return { ...real, sessionOps: { ...real.sessionOps, applianceStatus: ops.status } };
});
vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  readUpdatesChannel: async () => null,
}));
vi.mock('@whombat/client/react', async (original) => ({
  ...(await original<typeof import('@whombat/client/react')>()),
  useSessionProtocol: () => null,
}));
vi.mock('../settings/AgentUpdatesSwitch', () => ({
  AgentUpdatesSwitch: () => null,
  AgentUpdatesSection: () => null,
}));

const { whatsNewMarkdown, WHATS_NEW_MARKDOWN } = await import('./changelog');
const { whatsNewReadsFresh } = await import('./freshPage');
const { ModalHost } = await import('../../app/shell/hosts');
const { modalFor } = await import('../../app/shell/shellState');
const { WhatsNewScreen } = await import('./WhatsNewScreen');
const { WhatsNewNotice, claimRelease, forgetWhatsNewNotices } = await import('../../managed/WhatsNewNotice');
const { WhatsNewRow } = await import('../settings/ManagedTabs');

/** Help and about's VERSION, with its What’s new row. */
const version = (
  <section aria-label="VERSION">
    <WhatsNewRow />
  </section>
);
const { APPLIANCE_STATUS_KEY } = await import('../settings/version');

/** A managed Whombat's status whose last update installed `release` (none: no update yet). */
/** When a release was installed: its day from its name (`whombat-20261127.2` on 27 November), then its number. */
function installedAt(release: string): string {
  const day = release.replace(/^whombat-(\d{4})(\d{2})(\d{2})\.(\d+)$/, '$1-$2-$3T08:0$4:00Z');
  return day === release ? '2026-11-27T08:00:00Z' : day;
}

function status(release: string | null) {
  return {
    backup: { state: 'protected' },
    update: {
      state: 'Healthy',
      current: release ?? 'whombat-20261120.1',
      candidate: null,
      lastCheckedAt: '2026-11-27T09:00:00Z',
      deferredReason: null,
      failure: null,
      ...(release && { lastUpdate: { release, from: 'whombat-20261120.1', at: installedAt(release) } }),
    },
  };
}

/** The shell's modals, as the address asks for them (`?whatsNew=1`). */
function Modals() {
  const search = useRouterState({ select: (s) => s.location.search });
  return (
    <Suspense fallback={null}>
      <ModalHost burrow="test" modal={modalFor(search as Record<string, unknown>)} />
    </Suspense>
  );
}

/** `ui` at `path` in a router that also has the What's new page and the shell's modals, under a fresh query cache. */
function renderAt(ui: ReactNode, path = '/') {
  const root = createRootRoute({
    component: () => (
      <>
        {ui}
        <Outlet />
        <Modals />
      </>
    ),
  });
  const home = createRoute({ getParentRoute: () => root, path: '/', component: () => <p>Home</p> });
  const page = createRoute({ getParentRoute: () => root, path: WHATS_NEW_PATH, component: WhatsNewScreen });
  const router = createRouter({
    routeTree: root.addChildren([home, page]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  /** Until the box's status (with `release` as its last update, when given) has arrived and the screen drew it. */
  const statusRead = async (release?: string) => {
    await vi.waitFor(() => {
      const data = client.getQueryData<ReturnType<typeof status>>([...APPLIANCE_STATUS_KEY]);
      expect(data).toBeTruthy();
      if (release) expect(data?.update.lastUpdate?.release).toBe(release);
    });
    await act(async () => {});
  };
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router as never} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { ...view, statusRead, router };
}

const seenEntry = whatsNewSeenKey(BOX);
const notice = () => screen.queryByTestId('whats-new-notice');

/** The release this browser keeps as seen (it keeps when the release was installed beside it). */
function seenRelease(): string | null {
  const raw = window.localStorage.getItem(seenEntry);
  if (raw === null) return null;
  try {
    return (JSON.parse(raw) as { release: string }).release;
  } catch {
    return raw;
  }
}

beforeEach(() => {
  forgetWhatsNewNotices();
  window.localStorage.clear();
  ops.status.mockReset();
});
afterEach(() => window.localStorage.clear());

describe('What’s new page', () => {
  it('is the changelog without the note for those who keep it', () => {
    const text =
      '# What’s new\n\n## 1 May\n\n- A thing.\n\n---\n\n**Keeping this page up to date.** Add a line.\n';
    expect(whatsNewMarkdown(text)).toBe('# What’s new\n\n## 1 May\n\n- A thing.\n');
    expect(WHATS_NEW_MARKDOWN).toMatch(/^# What's new in Whombat/);
    expect(WHATS_NEW_MARKDOWN).not.toContain('Keeping this page up to date');
  });

  it('renders the changelog: its title, its days and their lines', async () => {
    renderAt(null, WHATS_NEW_PATH);
    expect(await screen.findByRole('heading', { level: 1, name: 'What’s new in Whombat' })).toBeTruthy();
    const days = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(days.length).toBeGreaterThan(0);
    for (const day of days) expect(day).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Keeping this page up to date/)).toBeNull();
  });
});

/** A served file's answer, as `fetch` gives it. */
const served = (body: string, type: string) =>
  vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': type } }));

describe('Help and about', () => {
  it('VERSION has What’s new, which opens over the page and closes back to it', async () => {
    const user = userEvent.setup();
    const { router } = renderAt(version);
    const updates = await screen.findByRole('region', { name: 'VERSION' });
    expect(within(updates).getByText(WHATS_NEW_TEXT.link)).toBeTruthy();
    await user.click(within(updates).getByRole('button', { name: WHATS_NEW_TEXT.open }));
    const dialog = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
    expect(router.state.location.pathname).toBe('/');
    expect(router.state.location.search).toEqual({ whatsNew: 1 });
    // The changelog's days, under the window's own heading instead of the page's title.
    expect(within(dialog).getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0);
    expect(within(dialog).queryByRole('heading', { level: 1 })).toBeNull();
    // The page stays under it (hidden from assistive technology while the window is open).
    expect(document.querySelector('section[aria-label="VERSION"]')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.search).toEqual({});
  });

  it('on the box’s own page, What’s new shows the notes the box serves now', async () => {
    // A page open across an update still has the version from before it built in: the box serves the new notes.
    expect(whatsNewReadsFresh()).toBe(false);
    vi.stubEnv('VITE_WHOMBAT_TARGET', 'box');
    expect(whatsNewReadsFresh()).toBe(true);
    const fetch = served(
      '# What’s new in Whombat\n\n## 13 December 2026\n\n- A line from the new version.\n',
      'text/plain; charset=utf-8',
    );
    vi.stubGlobal('fetch', fetch);
    try {
      renderAt(null, '/?whatsNew=1');
      const dialog = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
      expect(await within(dialog).findByText('A line from the new version.')).toBeTruthy();
      expect(fetch).toHaveBeenCalledWith('/whats-new.txt', { cache: 'no-cache' });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('shows the notes it was built with where the served ones can’t be read, and on the hosted app', async () => {
    // A page's address answers with the app itself (HTML): that isn't the notes.
    const fetch = served('<!doctype html><p>A line from the app page.</p>', 'text/html');
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('VITE_WHOMBAT_TARGET', 'box');
    try {
      const first = renderAt(null, '/?whatsNew=1');
      const dialog = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      await act(async () => {});
      expect(within(dialog).getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0);
      expect(within(dialog).queryByText(/A line from the app page/)).toBeNull();
      first.unmount();
      fetch.mockClear();
      vi.stubEnv('VITE_WHOMBAT_TARGET', 'hosted');
      expect(whatsNewReadsFresh()).toBe(false);
      renderAt(null, '/?whatsNew=1');
      const hosted = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
      expect(within(hosted).getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('the notice after an update', () => {
  it('says nothing on the first look and remembers the release', async () => {
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    renderAt(<WhatsNewNotice onWhatsNew={false} />);
    await vi.waitFor(() => expect(seenRelease()).toBe('whombat-20261127.2'));
    expect(notice()).toBeNull();
  });

  it('says nothing while the release is the one seen', async () => {
    window.localStorage.setItem(seenEntry, 'whombat-20261127.2');
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
    expect(notice()).toBeNull();
    expect(seenRelease()).toBe('whombat-20261127.2');
  });

  it('shows once after an update and stays dismissed', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    const first = renderAt(<WhatsNewNotice onWhatsNew={false} />);
    const shown = await screen.findByTestId('whats-new-notice');
    expect(within(shown).getByText(WHATS_NEW_TEXT.notice)).toBeTruthy();
    expect(within(shown).getByRole('button', { name: WHATS_NEW_TEXT.see })).toBeTruthy();
    // Shown once: kept as seen as soon as it shows.
    expect(seenRelease()).toBe('whombat-20261127.2');

    await user.click(within(shown).getByRole('button', { name: WHATS_NEW_TEXT.dismiss }));
    expect(notice()).toBeNull();
    expect(seenRelease()).toBe('whombat-20261127.2');

    // Opened again: the same release says nothing.
    first.unmount();
    await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
    expect(ops.status).toHaveBeenCalledTimes(2);
    expect(notice()).toBeNull();
  });

  it('an open page hears of an update once the box is back', async () => {
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    ops.status.mockResolvedValue(status('whombat-20261126.5'));
    await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
    expect(notice()).toBeNull();
    // The box installs an update: its session drops and comes back, the page stays open.
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    act(() => session.move('connecting'));
    act(() => session.move('open'));
    expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
  });

  it('an open page back while the box still checks the update hears of it once the check is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
      ops.status.mockResolvedValue(status('whombat-20261126.5'));
      const view = renderAt(<WhatsNewNotice onWhatsNew={false} />);
      await view.statusRead();
      // Back while the box still checks the update: the last update is the old one until it is done.
      const checking = status('whombat-20261126.5');
      ops.status.mockResolvedValue({
        ...checking,
        update: { ...checking.update, state: 'Verifying', candidate: 'whombat-20261127.2' },
      });
      act(() => session.move('connecting'));
      act(() => session.move('open'));
      await vi.waitFor(() => expect(ops.status).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(notice()).toBeNull();
      // The check is done: the page asks again by itself while an update moves.
      ops.status.mockResolvedValue(status('whombat-20261127.2'));
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second page open at the same time says nothing for an update the first one told about', async () => {
    ops.status.mockResolvedValue(status('whombat-20261126.5'));
    const view = renderAt(<WhatsNewNotice onWhatsNew={false} />);
    await vi.waitFor(() => expect(seenRelease()).toBe('whombat-20261126.5'));
    // Another page of this browser showed the notice for the update and kept it.
    window.localStorage.setItem(seenEntry, 'whombat-20261127.2');
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    act(() => session.move('connecting'));
    act(() => session.move('open'));
    await view.statusRead('whombat-20261127.2');
    expect(notice()).toBeNull();
  });

  it('two pages that hear of the same update at the same moment: only one tells', async () => {
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    const answer = status('whombat-20261127.2') as never;
    const told = await Promise.all([
      claimRelease(seenEntry, answer, true),
      claimRelease(seenEntry, answer, true),
    ]);
    expect(told.filter(Boolean)).toHaveLength(1);
    expect(seenRelease()).toBe('whombat-20261127.2');
  });

  it('a page still holding an older answer neither tells nor goes back to it', async () => {
    window.localStorage.setItem(
      seenEntry,
      JSON.stringify({ release: 'whombat-20261127.2', at: installedAt('whombat-20261127.2') }),
    );
    ops.status.mockResolvedValue(status('whombat-20261126.5'));
    await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
    expect(notice()).toBeNull();
    expect(seenRelease()).toBe('whombat-20261127.2');
  });

  it('a notice won while the shell is drawn afresh still shows (the hosted app does as the session opens)', async () => {
    const queued: (() => void)[] = [];
    const locks = {
      request: (_name: string, take: () => unknown) =>
        new Promise((resolve) => queued.push(() => resolve(take()))),
    };
    vi.stubGlobal('navigator', { ...navigator, locks });
    try {
      window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
      ops.status.mockResolvedValue(status('whombat-20261127.2'));
      const first = renderAt(<WhatsNewNotice onWhatsNew={false} />);
      await vi.waitFor(() => expect(queued).toHaveLength(1));
      first.unmount();
      renderAt(<WhatsNewNotice onWhatsNew={false} />);
      await vi.waitFor(() => expect(queued).toHaveLength(2));
      await act(async () => queued.shift()?.());
      await act(async () => queued.shift()?.());
      expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
      expect(screen.getAllByTestId('whats-new-notice')).toHaveLength(1);
      expect(seenRelease()).toBe('whombat-20261127.2');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a page that finds an older update kept by another page when its turn comes tells of the new one', async () => {
    const queued: (() => void)[] = [];
    const locks = {
      request: (_name: string, take: () => unknown) =>
        new Promise((resolve) => queued.push(() => resolve(take()))),
    };
    vi.stubGlobal('navigator', { ...navigator, locks });
    try {
      // A first look here: nothing kept yet, so this page would only remember.
      ops.status.mockResolvedValue(status('whombat-20261127.2'));
      renderAt(<WhatsNewNotice onWhatsNew={false} />);
      await vi.waitFor(() => expect(queued).toHaveLength(1));
      // Before its turn, another page's first look kept the release from before the update.
      window.localStorage.setItem(
        seenEntry,
        JSON.stringify({ release: 'whombat-20261126.5', at: installedAt('whombat-20261126.5') }),
      );
      await act(async () => queued.shift()?.());
      expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
      expect(seenRelease()).toBe('whombat-20261127.2');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a page that redraws while the browser hands it its turn still tells', async () => {
    const queued: (() => void)[] = [];
    let redraw = () => {};
    const locks = {
      request: (_name: string, take: () => unknown) =>
        new Promise((resolve) =>
          queued.push(() => {
            const mine = take();
            // Something else on the page changes (a query, a realtime frame) before the claim's answer arrives.
            act(() => redraw());
            resolve(mine);
          }),
        ),
    };
    function Redrawing() {
      const [, set] = useState(0);
      redraw = () => set((n) => n + 1);
      return <WhatsNewNotice onWhatsNew={false} />;
    }
    vi.stubGlobal('navigator', { ...navigator, locks });
    try {
      window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
      ops.status.mockResolvedValue(status('whombat-20261127.2'));
      renderAt(<Redrawing />);
      await vi.waitFor(() => expect(queued).toHaveLength(1));
      queued.shift()?.();
      await act(async () => {});
      expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
      expect(seenRelease()).toBe('whombat-20261127.2');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('See what’s new opens it over the page and counts as seen', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    const { router } = renderAt(<WhatsNewNotice onWhatsNew={false} />);
    await user.click(await screen.findByRole('button', { name: WHATS_NEW_TEXT.see }));
    expect(await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(notice()).toBeNull();
    expect(seenRelease()).toBe('whombat-20261127.2');
  });

  it('on What’s new itself it counts as seen without showing', async () => {
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    renderAt(<WhatsNewNotice onWhatsNew />, WHATS_NEW_PATH);
    await vi.waitFor(() => expect(seenRelease()).toBe('whombat-20261127.2'));
    expect(notice()).toBeNull();
  });

  // While the box is just back (or the page just opened), an answer that can't tell yet is asked again shortly.
  it.each([
    { when: 'opened', first: 'a failed read' },
    { when: 'opened', first: 'no update facts' },
    { when: 'back', first: 'a failed read' },
    { when: 'back', first: 'no update facts' },
  ] as const)('a page $when that gets $first asks again until the box says', async ({ when, first }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
      const unclear = () =>
        first === 'a failed read'
          ? ops.status.mockRejectedValueOnce(new Error('not yet'))
          : ops.status.mockResolvedValueOnce({ ...status(null), update: null });
      let calls = 1;
      if (when === 'back') {
        ops.status.mockResolvedValue(status('whombat-20261126.5'));
        await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
        unclear();
        ops.status.mockResolvedValue(status('whombat-20261127.2'));
        act(() => session.move('connecting'));
        act(() => session.move('open'));
        calls = 2;
      } else {
        unclear();
        ops.status.mockResolvedValue(status('whombat-20261127.2'));
        renderAt(<WhatsNewNotice onWhatsNew={false} />);
      }
      await vi.waitFor(() => expect(ops.status).toHaveBeenCalledTimes(calls));
      await act(async () => {});
      expect(notice()).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('two pages that claim the same update through the browser’s lock in turn: only one tells', async () => {
    // One holder at a time, as the browser's lock does; each claim waits for the one before it.
    let last: Promise<unknown> = Promise.resolve();
    let claims = 0;
    const locks = {
      request: (_name: string, take: () => unknown) => {
        claims += 1;
        const turn = last.then(() => take());
        last = turn;
        return turn;
      },
    };
    vi.stubGlobal('navigator', { ...navigator, locks });
    try {
      window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
      const answer = status('whombat-20261127.2') as never;
      const both = Promise.all([
        claimRelease(seenEntry, answer, true),
        claimRelease(seenEntry, answer, true),
      ]);
      await vi.waitFor(() => expect(claims).toBe(2));
      expect((await both).filter(Boolean)).toHaveLength(1);
      expect(seenRelease()).toBe('whombat-20261127.2');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a browser that can’t keep the update says nothing, so the notice doesn’t come back at every start', async () => {
    window.localStorage.setItem(seenEntry, 'whombat-20261126.5');
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      ops.status.mockResolvedValue(status('whombat-20261127.2'));
      await renderAt(<WhatsNewNotice onWhatsNew={false} />).statusRead();
      await act(async () => {});
      expect(setItem).toHaveBeenCalled();
      expect(notice()).toBeNull();
      expect(seenRelease()).toBe('whombat-20261126.5');
    } finally {
      setItem.mockRestore();
    }
  });

  it('the first update after the first look gets the notice', async () => {
    ops.status.mockResolvedValue(status(null));
    const first = renderAt(<WhatsNewNotice onWhatsNew={false} />);
    await vi.waitFor(() => expect(seenRelease()).toBe('none'));
    first.unmount();
    ops.status.mockResolvedValue(status('whombat-20261127.2'));
    renderAt(<WhatsNewNotice onWhatsNew={false} />);
    expect(await screen.findByTestId('whats-new-notice')).toBeTruthy();
  });
});
