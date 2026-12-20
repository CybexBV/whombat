import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { endpointScope, queryKeys } from '@whombat/client/query';
import { listedWhombat, unifiedWords } from '@whombat/client/unified';
import { burrow } from '@whombat/fixtures';
import { adminSessionOp, memberSessionOp } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { createAppServices } from '../../app/services';
import { NEW_CHAT_KEY } from '../../managed/placeStorage';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import { AllWhombats } from './AllWhombats';
import type { AllBox, ReadyBox } from './allContext';

const w = unifiedWords('en').switcher;

function session(
  device: string,
  channels: 'owner' | 'member' | 'admin',
  homeBoxes: HomeBoxHub | null = null,
) {
  const services = createAppServices({
    fixtures: { channels, automations: true, resourceful: true },
    homeBoxes,
  });
  const box: ReadyBox = {
    device,
    name: device,
    accent: null,
    assistant: 'Neo',
    look: null,
    burrow: burrow.slug,
    status: 'open',
    services,
  };
  const calls = vi.spyOn(services.session, 'call');
  const ops = () => calls.mock.calls.map(([endpoint]) => endpoint.id);
  const allowed = channels === 'admin' ? adminSessionOp : memberSessionOp;
  return { box, ops, forbidden: () => ops().filter((id) => !allowed(id)) };
}

function setup(href: string, boxes: AllBox[], members: string[] = []) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState({}, '', href);
  // The pool can still name the last viewer as the owner after a new session opens.
  const snapshots = boxes.map((box) => ({
    ...listedWhombat(box),
    viewerRole: members.includes(box.device) ? ('member' as const) : ('owner' as const),
  }));
  const unified = { open: vi.fn(), openAll: vi.fn(), subscribe: () => () => {}, snapshots: () => snapshots };
  const page = (boxes: AllBox[]) => (
    <AllWhombats boxes={boxes} unified={unified} lastUsed={boxes[0]?.device ?? null} />
  );
  const view = render(page(boxes));
  return (...next: AllBox[]) => view.rerender(page(next));
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector);

describe('owner access in All Whombats', () => {
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts a new chat on an owned Whombat after visiting a shared one', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: media === '(min-width: 1240px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const shared = session('Shared', 'member');
    const team = session('Team', 'admin');
    const work = session('Work', 'owner');
    setup('/all', [shared.box, team.box, work.box]);
    await waitFor(() => expect(find('[data-new-chat] [data-box="Work"] textarea')).toBeTruthy());
    await waitFor(() => expect(find('[data-new-chat-greeting]')).toBeTruthy());
    expect(find('[data-new-chat] [data-whombat-tag]')?.textContent).toContain('Work');
    expect(find('[data-who-answers]')).toBeNull();
    fireEvent.change(find('[data-new-chat] textarea') as HTMLElement, {
      target: { value: 'Check the backup' },
    });
    fireEvent.click(find('[data-new-chat] button[data-ready]') as HTMLElement);
    await waitFor(() => expect(work.ops()).toContain('messages.send'));
    await waitFor(() => expect(find('[data-pane="thread"]')?.dataset.box).toBe('Work'));
    expect(shared.forbidden()).toEqual([]);
    expect(team.forbidden()).toEqual([]);
  });

  it('keeps the first available chat when an earlier owner in the list connects later', async () => {
    const shared = session('Shared', 'member');
    const lab = session('Lab', 'owner');
    const work = session('Work', 'owner');
    const update = setup('/all?new=1', [
      shared.box,
      { ...lab.box, status: 'connecting', services: null },
      work.box,
    ]);
    await waitFor(() => expect(find('[data-new-chat] [data-box="Work"] textarea')).toBeTruthy());
    update(shared.box, lab.box, work.box);
    await waitFor(() => expect(find('[data-who-answers]')?.textContent).toContain('Work'));
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBeNull();
    expect(shared.forbidden()).toEqual([]);
  });

  it('searches and asks only an owner session even when the lead is a member', async () => {
    const shared = session('Shared', 'member');
    const team = session('Team', 'admin');
    const work = session('Work', 'owner');
    setup('/all/search?q=backup', [shared.box, team.box, work.box]);
    await waitFor(() => expect(work.ops()).toContain('search.query'));
    await waitFor(() => expect(find('[data-channel-group="Shared"]')).toBeTruthy());
    await waitFor(() => expect(find('[data-channel-group="Team"]')).toBeTruthy());
    fireEvent.click(await screen.findByRole('button', { name: /^Ask .* on Work$/ }));
    await waitFor(() => expect(work.ops()).toContain('search.ask'));
    expect(screen.queryByRole('combobox')).toBeNull();
    for (const name of ['Shared', 'Team']) {
      expect(screen.queryByRole('button', { name: w.searchWhombat(name) })).toBeNull();
    }
    await waitFor(() => expect(find('[data-me]')).toBeTruthy());
    fireEvent.click(find('[data-me]') as HTMLElement);
    expect(find('[data-account-reports]')).toBeNull();
    expect(shared.forbidden()).toEqual([]);
    expect(team.forbidden()).toEqual([]);
  });

  it.each([
    ['/all/inbox', 'inbox', ['home.overview']],
    ['/all/automations', 'all-automations', ['automations.list', 'schedules.list']],
    ['/all/search?q=backup', 'all-search', ['home.overview', 'search.query']],
  ] as const)(
    'drops private reads, rows and banners on %s when only members remain',
    async (path, id, ops) => {
      const shared = session('Shared', 'member');
      const work = session('Work', 'owner');
      const offline = {
        ...shared.box,
        name: 'Away',
        device: 'Away',
        services: null,
        status: 'offline',
      } as const;
      const studio = { ...offline, device: 'Studio', name: 'Studio' };
      const update = setup(path, [shared.box, work.box, offline, studio], ['Away']);
      await waitFor(() => expect(work.ops()).toEqual(expect.arrayContaining([...ops])));
      const page = find(`[data-screen="${id}"]`) as HTMLElement;
      await waitFor(() => expect(page.textContent).toContain('Work'));
      expect(page.textContent).toContain(w.unreachable(['Studio']));
      expect(page.textContent).not.toMatch(/Shared|Away/);
      const admin = session('Work', 'admin');
      update(shared.box, admin.box, offline, studio);
      await waitFor(() =>
        expect(find('[data-channel-group="Work"] [data-channel="cnv_ch-money"]')).toBeTruthy(),
      );
      expect(find('[data-channel="private"]')).toBeNull();
      expect(find('[data-all-search-ask]')).toBeNull();
      expect(shared.forbidden()).toEqual([]);
      expect(page.textContent).not.toMatch(/Shared|Work|Away/);
      expect(admin.forbidden()).toEqual([]);
    },
  );

  it('keeps the person’s own Home alongside Whombats they only joined', async () => {
    const home = fixtureHomeBoxHub({
      as: 'owner',
      whombatName: 'Office',
      open: vi.fn(),
      openWhombat: vi.fn(),
      health: 'attention',
    });
    const shared = session('Shared', 'member', home);
    const team = session('Team', 'admin');
    setup('/all/inbox', [shared.box, team.box], ['Shared', 'Team']);
    await waitFor(() => expect(find('[data-home-inbox-row="joins"]')).toBeTruthy());
    fireEvent.click(find('[data-nav="search"]') as HTMLElement);
    const field = await screen.findByRole('textbox');
    fireEvent.change(field, { target: { value: 'rooms' } });
    fireEvent.submit(field);
    await waitFor(() => expect(find(`[href="/homebox/${home.app.box}/rooms"]`)).toBeTruthy());
    expect(find('[data-all-search-ask]')).toBeNull();
    expect(shared.forbidden()).toEqual([]);
    expect(team.forbidden()).toEqual([]);
  });

  it('removes a selected source when membership changes without sending the query elsewhere', async () => {
    const work = session('Work', 'owner');
    const lab = session('Lab', 'owner');
    setup('/all/search?source=whombat%3ALab&q=backup', [work.box, lab.box]);
    await screen.findByRole('button', { name: /^Ask .* on Lab$/ });
    const member = await session('Lab', 'member').box.services.client.me.get({});
    act(() => lab.box.services.queryClient.setQueryData(queryKeys.me.get(), member));
    await screen.findByText(w.searchUnavailable);
    expect(screen.queryByRole('button', { name: w.searchWhombat('Lab') })).toBeNull();
    expect(find('[data-all-search-ask]')).toBeNull();
    await act(() =>
      lab.box.services.queryClient.invalidateQueries({ queryKey: endpointScope('search.query') }),
    );
    expect(lab.ops().filter((id) => id === 'search.query')).toHaveLength(1);
    expect(work.ops()).not.toContain('search.query');
  });
});
