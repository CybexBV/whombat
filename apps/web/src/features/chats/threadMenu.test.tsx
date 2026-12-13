/**
 * A thread row's menu in Chat (Whombat thread-titles.md), against the fixture world's Chat: a right-click or the row's
 * ⋯ opens it, with Rename and Refresh title on a Whombat that gives titles and without them on an older one. Rename
 * turns the row's title into a name field: Enter saves the name, Esc leaves it as it was.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { THREAD_TITLE_WORDS } from '@whombat/client';
import { burrow } from '@whombat/fixtures';
import { THREAD_TITLES_MINOR } from '@whombat/protocol/session';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingWorld } from '../../test/recordingWorld';
import { mockedServices, renderApp } from '../../test/renderApp';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
beforeEach(() => localStorage.clear());

const W = THREAD_TITLE_WORDS;
const BACKUPS = 'msg_chat-backups';
const TITLE_PATH = `/burrows/${burrow.slug}/chats/threads/${BACKUPS}/title`;
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-root-id="${id}"]`);
const linkOf = (id: string) => rowOf(id)?.querySelector<HTMLElement>('[data-inbox-row]') ?? null;

async function openChat(protocolMinor?: number) {
  const user = userEvent.setup();
  const { fetch, calls } = recordingWorld();
  renderApp('/chat', mockedServices(fetch, protocolMinor === undefined ? {} : { protocolMinor }));
  await screen.findByRole('region', { name: 'Chat' });
  await waitFor(() => expect(linkOf(BACKUPS)).toBeTruthy());
  return { user, calls, link: linkOf(BACKUPS) as HTMLElement };
}

const itemNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

describe('a thread row’s menu', () => {
  it('offers Rename and Refresh title, on a right-click and under ⋯', async () => {
    const { user, link } = await openChat();
    await user.pointer({ keys: '[MouseRight]', target: link });
    const menu = await screen.findByRole('menu');
    expect(itemNames(menu)).toEqual(
      expect.arrayContaining([W.rename, W.refresh, W.openInNewTab, W.copyLink]),
    );
    expect(itemNames(menu).indexOf(W.rename)).toBe(0);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(link);

    await user.click(within(rowOf(BACKUPS) as HTMLElement).getByRole('button', { name: W.more }));
    expect(itemNames(await screen.findByRole('menu'))).toContain(W.rename);
  });

  it('leaves Rename and Refresh title out on a Whombat without titles', async () => {
    const { user, link } = await openChat(THREAD_TITLES_MINOR - 1);
    await user.pointer({ keys: '[MouseRight]', target: link });
    const names = itemNames(await screen.findByRole('menu'));
    expect(names).toContain(W.copyLink);
    expect(names).not.toContain(W.rename);
    expect(names).not.toContain(W.refresh);
  });

  it('renames the thread in place: Enter saves the name', async () => {
    const { user, link, calls } = await openChat();
    await user.pointer({ keys: '[MouseRight]', target: link });
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: W.rename }));
    const field = await screen.findByRole('textbox', { name: W.renameLabel });
    expect(field.getAttribute('maxlength')).toBe('60');
    await user.clear(field);
    await user.type(field, 'Nightly backups{Enter}');

    await waitFor(() =>
      expect(calls).toContainEqual({ method: 'PUT', path: TITLE_PATH, body: { title: 'Nightly backups' } }),
    );
    await waitFor(() => expect(screen.queryByRole('textbox', { name: W.renameLabel })).toBeNull());
    await waitFor(() =>
      expect(rowOf(BACKUPS)?.querySelector('[data-row-title]')?.textContent).toBe('Nightly backups'),
    );
  });

  it('puts the name back on Esc, without saving', async () => {
    const { user, link, calls } = await openChat();
    link.focus();
    await user.keyboard('{F2}');
    const field = await screen.findByRole('textbox', { name: W.renameLabel });
    await user.clear(field);
    await user.type(field, 'Something else');
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('textbox', { name: W.renameLabel })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(linkOf(BACKUPS)));
    expect(calls.some((c) => c.path === TITLE_PATH)).toBe(false);
  });
});
