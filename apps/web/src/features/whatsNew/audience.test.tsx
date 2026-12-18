/**
 * What's new for each app: Whombat's page, window and public page show Whombat's lines and the shared ones; with
 * `?app=home`, and in a home's Settings, Whombat Home's and the shared ones, under Home's own heading. Tags never show.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WHATS_NEW_PATH, WHATS_NEW_TEXT, whatsNewAppText } from '@whombat/client/managed';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WHATS_NEW_MARKDOWN, WHATS_NEW_SOURCE, whatsNewMarkdownFor } from './changelog';
import { WhatsNewDialog } from './WhatsNewDialog';
import { WhatsNewPublicPage } from './WhatsNewPublicPage';
import { WhatsNewScreen } from './WhatsNewScreen';

const { HomeWhatsNewRow } = await import('../homeBoxApp/HomeWhatsNewRow');

/** The notes a box serves, with a line for each audience. */
const NOTES = `# What’s new in Whombat

New things and fixes you can notice, newest first.

## 18 December 2026

- [Home] Scenes can dim the lights slowly.
- [Whombat and Home] Your passkey opens both apps.
- Chats load faster.
`;

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderPage(path: string) {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({ getParentRoute: () => root, path: WHATS_NEW_PATH, component: WhatsNewScreen });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const withQueries = (ui: ReactNode) =>
  render(<QueryClientProvider client={client()}>{ui}</QueryClientProvider>);

/** The box's own page, serving `NOTES` as its What's new. */
function servingNotes() {
  vi.stubEnv('VITE_WHOMBAT_TARGET', 'box');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(NOTES, { status: 200, headers: { 'content-type': 'text/plain' } })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('one changelog, read by each app', () => {
  it('keeps every line without a tag in Whombat’s, as before', () => {
    const untagged = WHATS_NEW_SOURCE.split('\n').filter((l) => /^- (?!\[)/.test(l));
    expect(untagged.length).toBeGreaterThan(0);
    for (const line of untagged) expect(WHATS_NEW_MARKDOWN).toContain(line);
    expect(whatsNewMarkdownFor('whombat')).toBe(WHATS_NEW_MARKDOWN);
    expect(whatsNewMarkdownFor('home').split('\n')[0]).toContain('Whombat Home');
  });

  it('Whombat’s window shows its lines and the shared ones, without tags', async () => {
    servingNotes();
    withQueries(<WhatsNewDialog open onOpenChange={() => {}} />);
    const dialog = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
    expect(await within(dialog).findByText('Chats load faster.')).toBeTruthy();
    expect(within(dialog).getByText('Your passkey opens both apps.')).toBeTruthy();
    expect(within(dialog).queryByText(/Scenes can dim/)).toBeNull();
    expect(within(dialog).queryByText(/\[/)).toBeNull();
  });

  it('Home’s window shows Home’s lines and the shared ones, never Whombat’s alone', async () => {
    servingNotes();
    withQueries(<WhatsNewDialog open onOpenChange={() => {}} app="home" />);
    const dialog = await screen.findByRole('dialog', { name: WHATS_NEW_TEXT.link });
    expect(await within(dialog).findByText('Scenes can dim the lights slowly.')).toBeTruthy();
    expect(within(dialog).getByText('Your passkey opens both apps.')).toBeTruthy();
    expect(within(dialog).queryByText('Chats load faster.')).toBeNull();
    expect(within(dialog).queryByText(/\[/)).toBeNull();
    // Home's own opening line, under the window's heading instead of a page title.
    expect(within(dialog).getByText(/fixes in Whombat Home/)).toBeTruthy();
    expect(within(dialog).queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('the page is Whombat’s, and Home’s with ?app=home', async () => {
    const whombat = renderPage(WHATS_NEW_PATH);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).not.toContain('Home');
    whombat.unmount();
    renderPage(`${WHATS_NEW_PATH}?app=home`);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toContain('Whombat Home');
    expect(document.querySelector('[data-whats-new-app="home"]')).toBeTruthy();
  });

  it('the public page follows ?app=home as it opens, and is Whombat’s without it', () => {
    window.history.replaceState(null, '', `${WHATS_NEW_PATH}?app=home`);
    const home = render(<WhatsNewPublicPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Whombat Home');
    home.unmount();
    window.history.replaceState(null, '', WHATS_NEW_PATH);
    render(<WhatsNewPublicPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toContain('Home');
  });
});

describe('a home’s Settings', () => {
  it('has What’s new in Whombat Home, which opens over the page and gives the focus back to Read', async () => {
    const user = userEvent.setup();
    const words = whatsNewAppText('home');
    withQueries(
      <dl>
        <HomeWhatsNewRow />
      </dl>,
    );
    expect(screen.getByText(words.linkMeta)).toBeTruthy();
    const read = screen.getByRole('button', { name: words.readLabel });
    expect(read.textContent).toBe(words.open);
    await user.click(read);
    const dialog = await screen.findByRole('dialog', { name: words.link });
    expect(dialog.querySelector('[data-whats-new-app="home"]')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(read);
  });
});
