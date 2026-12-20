import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { replyOnPlaceholder } from '@whombat/client/unified';
import { api } from '@whombat/core/contracts';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HA_LOOK_THREAD } from '../../app/lookFixtures';
import { HEAT_CHAT_ID, RESTART_APPROVAL } from '../../app/oneFixtures';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { AllAutomationsScreen } from './AllAutomations';
import { AllInboxScreen } from './AllInbox';
import {
  ALL_AUTOMATIONS_PATH,
  ALL_INBOX_PATH,
  AllWhombatsContext,
  OwnerBoxesContext,
  type ReadyBox,
} from './allContext';
import { useBoxReads } from './useBoxReads';
import { whombatIdentities } from './whombatIdentity';

function source(device: string, name: string) {
  const services = createAppServices({
    fixtures: {
      automations: true,
      looks: true,
      resourceful: true,
      looksAheadInbox: [
        {
          id: 'ahead:ahc_1',
          ref: { kind: 'ahead', id: 'ahc_1' },
          kind: 'ahead',
          severity: 'info',
          title: 'Earlier train',
          body: 'It leaves at 10:15.',
          at: '2026-10-30T08:00:00.000Z',
          group: 'you',
          actions: [],
          ahead: { checkId: 'ahc_1', source: 'calendar', kind: 'time', sources: [] },
        },
      ],
    },
  });
  const box: ReadyBox = {
    device,
    name,
    services,
    burrow: burrow.slug,
    status: 'open',
    accent: 'blue',
    assistant: 'Neo',
    look: null,
  };
  const decide = vi.spyOn(services.client.approvals, 'decide');
  const requests = vi.spyOn(services.client, 'request');
  const called = (id: string) => requests.mock.calls.some(([ep]) => ep.id === id);
  return { box, decide, called };
}

function setup(path: string) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const work = source('work', 'Work');
  const lab = source('lab', 'Lab');
  whombatIdentities.set('lab', { icon: 'server', accent: 'teal' });
  const open = vi.fn();
  const all = {
    lead: work.box,
    boxes: [work.box, lab.box],
    active: { current: 'work' },
    unified: { open, openAll: vi.fn(), subscribe: () => () => {}, snapshots: () => [] },
    newChatBox: 'work',
    setNewChatBox: vi.fn(),
  };
  const history = createMemoryHistory({ initialEntries: [path] });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path,
    component: path === ALL_INBOX_PATH ? AllInboxScreen : AllAutomationsScreen,
  });
  const router = createRouter({ history, routeTree: root.addChildren([route]) });
  render(
    <Providers services={work.box.services}>
      <AllWhombatsContext.Provider value={all}>
        <OwnerBoxesContext.Provider value={{ ready: all.boxes, offline: [] }}>
          <RouterProvider router={router} />
        </OwnerBoxesContext.Provider>
      </AllWhombatsContext.Provider>
    </Providers>,
  );
  return { work, lab, open };
}

const mark = '[data-whombat-tag] [data-whombat-icon="server"][data-whombat-accent="teal"]';

describe('Inbox and Automations across Whombats with the same local ids', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    whombatIdentities.set('lab', { icon: 'letter', accent: null });
  });
  it('does not lend an earlier session’s rows to a new session on the same Whombat', () => {
    const first = source('lab', 'Lab').box;
    const second = source('lab', 'Lab').box;
    const { result, rerender } = renderHook((box) => useBoxReads<string>([box]), { initialProps: first });
    let leaveFirst: () => void;
    act(() => {
      leaveFirst = result.current.onRead(first, 'first');
    });
    expect(result.current.reads.get('lab')).toBe('first');
    rerender(second);
    expect(result.current.reads.has('lab')).toBe(false);
    act(() => {
      result.current.onRead(second, 'second');
      leaveFirst();
    });
    expect(result.current.reads.get('lab')).toBe('second');
  });

  it('names the source inside the approval card and answers on that Whombat', async () => {
    const { work, lab, open } = setup(ALL_INBOX_PATH);
    const article = await screen.findByRole('article', { name: /Restart arnica.*Lab/ });
    expect(article.querySelector(`section ${mark}`)).toBeTruthy();
    expect(article.querySelector(mark)?.closest('[data-whombat-tag]')?.textContent).toBe('Lab');
    fireEvent.click(within(article).getByRole('button', { name: 'Open approval' }));
    expect(open).toHaveBeenCalledWith('lab', `/inbox?approval=${RESTART_APPROVAL}`);
    fireEvent.click(within(article).getByRole('button', { name: 'No' }));
    await waitFor(() => expect(lab.decide).toHaveBeenCalledOnce());
    expect(work.decide).not.toHaveBeenCalled();
  });

  it('opens the destination on the row’s Whombat even when another has focus', async () => {
    const { open } = setup(ALL_INBOX_PATH);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose, Lab' }));
    expect(open).toHaveBeenCalledWith('lab', `/chats/${HEAT_CHAT_ID}`);
  });

  it('opens the thread for a fix on the Whombat that ran it', async () => {
    const { work, lab, open } = setup(ALL_INBOX_PATH);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart Zigbee, Lab' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('lab', `/chat?thread=${HA_LOOK_THREAD}`));
    expect(lab.called(api.looks.fix.id)).toBe(true);
    expect(work.called(api.looks.fix.id)).toBe(false);
  });

  it('sends an inline reply and opens its thread on the source even with another Whombat active', async () => {
    const { work, lab, open } = setup(ALL_INBOX_PATH);
    const input = await screen.findByRole('textbox', { name: replyOnPlaceholder('Neo', 'Lab') });
    const row = input.closest('article') as HTMLElement;
    expect(row.querySelector(mark)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Update my calendar' } });
    fireEvent.click(within(row).getByRole('button', { name: /Send.*Lab/ }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('lab', expect.stringMatching(/^\/chat\?thread=/)));
    expect(lab.called(api.looksAhead.promote.id)).toBe(true);
    expect(work.called(api.looksAhead.promote.id)).toBe(false);
  });

  it('binds automation links, schedule switches and removal prompts to their source', async () => {
    const { work, lab, open } = setup(ALL_AUTOMATIONS_PATH);
    const link = await screen.findByRole('link', { name: /Answer messages.*Lab/ });
    expect(link.querySelector(mark)).toBeTruthy();
    const href = link.getAttribute('href') ?? '';
    expect(href).toMatch(/^\/appliances\/lab\/automations\//);
    fireEvent.click(link);
    expect(open).toHaveBeenCalledWith('lab', href.replace('/appliances/lab', ''));
    const [toggle] = await screen.findAllByRole('switch', { name: /Lab$/, checked: true });
    const row = toggle?.closest('[data-schedule-row]') as HTMLElement;
    expect(row.querySelector(mark)).toBeTruthy();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(within(row).getByRole('button', { name: /Remove.*Lab/ }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Lab'));
    fireEvent.click(within(row).getByRole('switch'));
    await waitFor(() => expect(lab.called(api.schedules.pause.id)).toBe(true));
    expect(work.called(api.schedules.pause.id)).toBe(false);
  });
});
