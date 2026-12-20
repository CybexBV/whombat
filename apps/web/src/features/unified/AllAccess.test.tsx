import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OutcomeUnknownError } from '@whombat/client';
import { endpointScope, queryKeys } from '@whombat/client/query';
import { listedWhombat, unifiedWords, whombatNames } from '@whombat/client/unified';
import { burrow } from '@whombat/fixtures';
import { adminSessionOp, memberSessionOp } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { createAppServices } from '../../app/services';
import { NEW_CHAT_KEY } from '../../managed/placeStorage';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import { AllWhombats } from './AllWhombats';
import type { AllBox, ReadyBox } from './allContext';
import { distinguishWhombats, WhombatNames, whombatIdentities } from './whombatIdentity';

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
  const call = services.session.call.bind(services.session);
  const calls = vi.spyOn(services.session, 'call');
  const ops = () => calls.mock.calls.map(([endpoint]) => endpoint.id);
  const allowed = channels === 'admin' ? adminSessionOp : memberSessionOp;
  return { box, ops, calls, call, forbidden: () => ops().filter((id) => !allowed(id)) };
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
  const page = (boxes: AllBox[]) => {
    const names = whombatNames(boxes.map(({ device, name }) => ({ device, name, peerId: `peer-${device}` })));
    return (
      <WhombatNames.Provider value={names}>
        <AllWhombats
          boxes={distinguishWhombats(boxes, names)}
          unified={unified}
          lastUsed={boxes[0]?.device ?? null}
        />
      </WhombatNames.Provider>
    );
  };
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

  it('keeps known headings in order even when no session can supply a row', () => {
    const away = { ...session('Studio', 'owner').box, services: null, status: 'offline' } as const;
    whombatIdentities.set('peer-Home', { icon: 'house', accent: 'teal' });
    setup('/all?private=Studio&new=1', [away, { ...away, device: 'Home', name: 'Home' }]);
    const groups = document.querySelectorAll<HTMLElement>('[data-channel-group]');
    expect(Array.from(groups, (group) => group.dataset.channelGroup)).toEqual(['Studio', 'Home']);
    expect(find('[data-channel]')).toBeNull();
    expect(find('[data-new-chat]')).toBeNull();
    expect(find('[data-channel-group="Home"] [data-whombat-icon="house"]')).toBeTruthy();
  });

  it('distinguishes Private favourites with identical names by their own code and mark', async () => {
    const boxes = ['First', 'Second'].map((device) => ({ ...session(device, 'owner').box, name: 'Studio' }));
    whombatIdentities.set('peer-Second', { icon: 'camera', accent: 'blue' });
    setup('/all', boxes);
    for (const { device } of boxes) {
      const star = `[data-channel-group="${device}"] [data-favourite="private"]`;
      await waitFor(() => expect(find(star)).toBeTruthy());
      fireEvent.click(find(star) as HTMLElement);
    }
    const link = (device: string) => find(`[data-favourites] [data-box="${device}"][data-channel="private"]`);
    expect(link('First')?.querySelector('[data-whombat-icon="letter"]')?.textContent).toBe('S');
    expect(link('Second')?.querySelector('[data-whombat-icon="camera"]')).toBeTruthy();
    expect(link('First')?.getAttribute('aria-label')).toContain('First · Studio');
    expect(link('Second')?.getAttribute('aria-label')).toContain('Second · Studio');
    fireEvent.click(link('Second') as HTMLElement);
    await waitFor(() => expect(find('[data-screen="chat"]')?.dataset.box).toBe('Second'));
  });

  it('only pages through the chosen Whombat’s private threads', async () => {
    const lab = session('Lab', 'owner');
    const work = session('Work', 'owner');
    const { threads } = await work.box.services.client.chats.threads({
      params: { burrow: burrow.slug },
      query: { room: 'chat', state: 'open' },
    });
    const [first, ...rest] = threads;
    if (!first || !rest.length) throw new Error('Expected at least two open chats');
    work.calls.mockImplementation(async (endpoint, input, options) => {
      if (endpoint.id !== 'chats.threads') return work.call(endpoint, input, options);
      const body =
        input.query.before === first.lastAt
          ? { threads: rest, next: null }
          : { threads: [first], next: first.lastAt };
      return { status: 200, requestId: 'page', body };
    });
    setup('/all?private=Work', [lab.box, work.box]);
    const rows = () => document.querySelectorAll('li[data-box="Work"][data-root-id]');
    await waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.scroll(find('[data-inbox-scroll]') as HTMLElement);
    await waitFor(() => expect(rows()).toHaveLength(threads.length));
    expect(lab.ops()).not.toContain('chats.threads');
  });

  it.each(['', 'private=Work&'])(
    'restores a refused new question on its original list (%s)',
    async (scope) => {
      const work = session('Work', 'owner');
      const { services } = work.box;
      services.managed = { applianceId: 'Work', applianceName: 'Work' } as NonNullable<
        typeof services.managed
      >;
      work.calls.mockImplementation(async (endpoint, input, options) => {
        if (endpoint.id !== 'messages.send') return work.call(endpoint, input, options);
        throw new OutcomeUnknownError(endpoint.id, options?.requestId ?? '', { acknowledged: false });
      });
      setup(`/all?${scope}new=1`, [work.box, session('Lab', 'owner').box]);
      const field = () =>
        document.querySelector<HTMLTextAreaElement>('[data-new-chat] [data-box="Work"] textarea');
      await waitFor(() => expect(field()).toBeTruthy());
      fireEvent.change(field() as HTMLElement, { target: { value: 'My draft' } });
      fireEvent.click(find('[data-new-chat] button[data-ready]') as HTMLElement);
      const check = await screen.findByRole('button', { name: 'Check again' });
      expect(new URLSearchParams(location.search).get('source')).toBe('Work');
      vi.spyOn(services.session, 'status').mockResolvedValue({
        state: 'rejected',
        response: {
          status: 400,
          body: {},
          requestId: work.calls.mock.calls.find(([e]) => e.id === 'messages.send')?.[2]?.requestId ?? '',
        },
      });
      fireEvent.click(check);
      await waitFor(() => expect(field()?.value).toBe('My draft'));
      expect(location.search).toBe(`?${scope}new=1`);
      expect(work.ops().filter((id) => id === 'messages.send')).toHaveLength(1);
    },
  );

  it('shows an unavailable destination when a modern session cannot confirm the owner', async () => {
    const lab = session('Lab', 'owner');
    const me = await lab.box.services.client.me.get({});
    const memberships = me.memberships.map(({ role: _, ...m }) => m);
    lab.calls.mockImplementation(async (endpoint, input, options) => {
      if (endpoint.id !== 'me.get') return lab.call(endpoint, input, options);
      return { status: 200, requestId: 'viewer', body: { ...me, memberships } };
    });
    setup('/all?private=Lab&new=1', [lab.box, session('Work', 'owner').box]);
    await waitFor(() => expect(find('main h1')?.textContent).toBe('Lab'));
    expect(find('[data-channel-group="Lab"] [data-channel]')).toBeNull();
    expect(find('main textarea')).toBeNull();
    expect(lab.ops()).not.toContain('chats.list');
  });

  it('retries a failed chat room on the requested Private without offering a different assistant', async () => {
    const work = session('Work', 'owner');
    const lab = session('Lab', 'owner');
    let failed = true;
    lab.calls.mockImplementation(async (endpoint, input, options) => {
      if (failed && endpoint.id === 'chats.list') throw new Error('Chat unavailable');
      return lab.call(endpoint, input, options);
    });
    setup('/all?private=Lab&new=1', [work.box, lab.box]);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(find('main textarea')).toBeNull();
    failed = false;
    fireEvent.click(retry);
    await waitFor(() => expect(find('[data-new-chat] [data-box="Lab"] textarea')).toBeTruthy());
    expect(work.ops()).not.toContain('chats.threads');
    expect(find('[data-who-answers]')).toBeNull();
  });

  it('waits for live membership before exposing Private or making owner reads on an invited admin’s session', async () => {
    const team = session('Team', 'admin');
    const work = session('Work', 'owner');
    const me = await team.box.services.client.me.get({});
    const saved = {
      ...me,
      memberships: me.memberships.map(({ burrowId, burrowName, burrowSlug, principalId }) => ({
        burrowId,
        burrowName,
        burrowSlug,
        principalId,
        role: 'owner' as const,
      })),
    };
    team.box.services.queryClient.setQueryData(queryKeys.me.get(), saved);
    let showMembership!: () => void;
    const membership = new Promise<void>((resolve) => {
      showMembership = resolve;
    });
    team.calls.mockImplementation(async (endpoint, input, options) => {
      if (endpoint.id === 'me.get') await membership;
      return team.call(endpoint, input, options);
    });
    setup('/all?private=Team&new=1', [team.box, work.box]);
    await waitFor(() => expect(find('[data-channel-group="Work"] [data-channel="private"]')).toBeTruthy());
    // A snapshot can finish hydrating after the network request has started.
    await act(async () => {
      team.box.services.queryClient.setQueryData(queryKeys.me.get(), saved, { updatedAt: 1 });
    });
    expect(find('[data-channel-group="Team"] [data-channel]')).toBeNull();
    expect(find('[data-new-chat]')).toBeNull();
    expect(team.forbidden()).toEqual([]);
    showMembership();
    await waitFor(() =>
      expect(find('[data-channel-group="Team"] [data-channel="cnv_ch-money"]')).toBeTruthy(),
    );
    expect(find('[data-channel-group="Team"] [data-channel="private"]')).toBeNull();
    expect(find('main textarea')).toBeNull();
    expect(team.forbidden()).toEqual([]);
    expect(work.ops()).not.toContain('chats.threads');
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
