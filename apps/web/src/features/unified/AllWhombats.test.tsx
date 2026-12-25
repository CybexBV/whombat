import { defaultParseSearch } from '@tanstack/react-router';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { queryKeys } from '@whombat/client/query';
import { scopeFromInfo } from '@whombat/client/session';
import {
  channelGroupWords,
  listedWhombat,
  unifiedWords,
  type WhombatPoolSnapshot,
} from '@whombat/client/unified';
import { sha256Hex } from '@whombat/core/audit';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppServices } from '../../app/services';
import {
  browserStorageScope,
  clearBoxBrowserCache,
  watchBrowserCacheWipe,
  wipeAllBrowserCache,
} from '../../managed/browserCacheWipe';
import { bindPlaceScope, NEW_CHAT_KEY } from '../../managed/placeStorage';
import { nextChat } from './AllChat';
import { AllWhombats } from './AllWhombats';
import {
  type AllBox,
  allChatHref,
  chatDestination,
  chatSource,
  privateChatHref,
  type ReadyBox,
} from './allContext';

function whombat(device: string, channels: 'owner' | 'member' = 'owner') {
  const services = createAppServices({ fixtures: { channels } });
  const storage = browserStorageScope('org', `peer-${device}`, 'browser-key');
  bindPlaceScope(services.queryClient, storage, () => {
    const state = services.session.state();
    return state.status === 'open' ? scopeFromInfo('org', state.info) : null;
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
  const requests = vi.spyOn(services.client, 'request');
  const decisions = vi.spyOn(services.client.approvals, 'decide');
  const sends = vi.spyOn(services.client.messages, 'send');
  const threads = () => requests.mock.calls.filter(([ep]) => ep.id === 'messages.thread');
  const settlements = () => requests.mock.calls.filter(([ep]) => ep.id === 'chats.settle');
  return { box, storage, decisions, sends, threads, settlements };
}

function setup(href: string, role: 'owner' | 'member' = 'owner', officeRole: 'owner' | 'member' = 'owner') {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState({}, '', href);
  const office = whombat('Office', officeRole);
  const studio = whombat('Studio', role);
  const snapshots: readonly WhombatPoolSnapshot[] = [];
  const unified = { open: vi.fn(), openAll: vi.fn(), subscribe: () => () => {}, snapshots: () => snapshots };
  const page = (box: AllBox | null) => (
    <AllWhombats boxes={box ? [office.box, box] : [office.box]} unified={unified} lastUsed="Office" />
  );
  const view = render(page(studio.box));
  return { office, studio, unified, update: (box: AllBox | null) => view.rerender(page(box)) };
}

const w = unifiedWords('en').switcher;
const general = 'cnv_ch-general';
const approval = 'msg_ch-search';
const thread = allChatHref('Studio', general, approval);
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const newChatStatus = () => find('[data-new-chat] [role="status"]')?.textContent;
const composer = (device: string) =>
  document.querySelector<HTMLTextAreaElement>(`[data-new-chat] [data-box="${device}"] textarea`);
const choiceKeys = () => Object.keys(localStorage).filter((key) => key.startsWith('whombat:channel-groups:'));
const starFor = (device: string) => find(`[data-channel-group="${device}"] [data-favourite="${general}"]`);
const heading = (device: string) => find(`[data-channel-group="${device}"] > button`);
const shortcut = (device: string) => find(`[data-favourites] [data-box="${device}"]`);
const privateRow = (device: string) => find(`[data-channel-group="${device}"] [data-channel="private"]`);
const privateStar = (device: string) => find(`[data-channel-group="${device}"] [data-favourite="private"]`);
const aggregate = () => find('[data-channel="all-private"]');
const splitPane = () =>
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: media === '(min-width: 1240px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

async function wipeFromAnotherTab(storageScope?: string) {
  const other = new BroadcastChannel('whombat:browser-cache');
  try {
    await new Promise<void>((resolve) => {
      const stop = watchBrowserCacheWipe(() => {
        stop();
        resolve();
      });
      other.postMessage(storageScope ? { type: 'clear_box', storageScope } : { type: 'wipe_all' });
    });
  } finally {
    other.close();
  }
}

describe('the destination in All Whombats', () => {
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['removed', 'shared'])(
    'keeps drafts separate when the selected Whombat becomes %s',
    async (change) => {
      localStorage.setItem(NEW_CHAT_KEY, 'Studio');
      const { office, studio, update } = setup('/all?new=1');
      await waitFor(() => expect(composer('Studio')).toBeTruthy());
      fireEvent.change(composer('Studio') as HTMLElement, { target: { value: 'Studio question' } });

      if (change === 'removed') {
        localStorage.removeItem(NEW_CHAT_KEY);
        update(null);
      } else {
        const member = await whombat('Studio', 'member').box.services.client.me.get({});
        act(() => studio.box.services.queryClient.setQueryData(queryKeys.me.get(), member));
      }
      await waitFor(() => expect(composer('Office')?.value).toBe(''));
      expect(find('[data-new-chat] [data-whombat-tag]')?.textContent).toContain('Office');
      expect(composer('Studio')).toBeNull();
      expect(localStorage.getItem(NEW_CHAT_KEY)).toBe(change === 'removed' ? null : 'Studio');
      expect(office.sends).not.toHaveBeenCalled();
      expect(studio.sends).not.toHaveBeenCalled();
    },
  );

  it('keeps the chosen owner and draft through a slow reconnect even when channels fail', async () => {
    const { office, studio, update } = setup('/all?new=1');
    await waitFor(() => expect(find('[data-who-answers]')).toBeTruthy());
    fireEvent.click(find('[data-who-answers]') as HTMLElement);
    fireEvent.click(find('[data-who="Studio"]') as HTMLElement);
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBe('Studio');
    fireEvent.change(composer('Studio') as HTMLElement, { target: { value: 'Studio question' } });
    update({ ...studio.box, status: 'offline', services: null });
    expect(newChatStatus()).toBe(w.unreachable(['Studio']));
    expect(find('[data-new-chat] textarea')).toBeNull();
    expect(find('[data-who-answers]')).toBeTruthy();

    const reconnect = whombat('Studio');
    const session = reconnect.box.services.session;
    const call = session.call.bind(session);
    let showRole!: () => void;
    let showRooms!: () => void;
    const role = new Promise<void>((resolve) => {
      showRole = resolve;
    });
    const rooms = new Promise<void>((resolve) => {
      showRooms = resolve;
    });
    const calls = vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === 'me.get') await role;
      if (ep.id === 'channels.list') throw new Error('Channels unavailable');
      if (ep.id === 'chats.list') await rooms;
      return call(ep, input, options);
    });
    const asked = (op: string) => calls.mock.calls.some(([ep]) => ep.id === op);
    update(reconnect.box);
    await waitFor(() => expect(asked('me.get')).toBe(true));
    const channelList = queryKeys.channels.list({ params: { burrow: burrow.slug }, query: {} });
    await waitFor(() =>
      expect(reconnect.box.services.queryClient.getQueryState(channelList)?.status).toBe('error'),
    );
    expect(newChatStatus()).toBe(w.connecting);
    expect(find('[data-new-chat] textarea')).toBeNull();
    expect(asked('chats.list')).toBe(false);
    showRole();
    await waitFor(() => expect(asked('chats.list')).toBe(true));
    expect(newChatStatus()).toBe(w.connecting);
    expect(find('[data-new-chat] textarea')).toBeNull();
    showRooms();
    await waitFor(() => expect(composer('Studio')?.value).toBe('Studio question'));
    expect(office.sends).not.toHaveBeenCalled();
  });

  it('shows an initial pool failure before the chosen Whombat can load its rooms', async () => {
    localStorage.setItem(NEW_CHAT_KEY, 'Studio');
    const { studio, unified, update } = setup('/all?new=1');
    const starting = { ...studio.box, burrow: null };
    update(starting);
    await waitFor(() => expect(newChatStatus()).toBe(w.connecting));
    const failed = { ...listedWhombat(starting), error: 'Membership unavailable' };
    const snapshots = [failed];
    unified.snapshots = () => snapshots;
    update(starting);
    await waitFor(() => expect(newChatStatus()).toBe(w.unreachable(['Studio'])));
    expect(find('[data-new-chat] textarea')).toBeNull();
    expect(find('[data-who-answers]')).toBeTruthy();
    update(studio.box);
    await waitFor(() => expect(composer('Studio')).toBeTruthy());
  });

  it('names the chosen Whombat when its membership read fails and offers the other owner', async () => {
    localStorage.setItem(NEW_CHAT_KEY, 'Studio');
    const { update } = setup('/all?new=1');
    await waitFor(() => expect(find('[data-who-answers]')).toBeTruthy());
    fireEvent.change(composer('Studio') as HTMLElement, { target: { value: 'Studio question' } });

    const { box } = whombat('Studio');
    const { session, queryClient } = box.services;
    queryClient.setQueryDefaults(queryKeys.me.get(), { retry: false });
    const call = session.call.bind(session);
    const calls = vi.spyOn(session, 'call').mockImplementation(async (ep, input, options) => {
      if (ep.id === 'me.get') throw new Error('Membership unavailable');
      return call(ep, input, options);
    });
    update(box);
    await waitFor(() => expect(newChatStatus()).toBe(w.unreachable(['Studio'])));
    expect(find('[data-new-chat] textarea')).toBeNull();
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBe('Studio');
    expect(calls.mock.calls.some(([ep]) => ep.id === 'chats.list')).toBe(false);
    fireEvent.click(find('[data-who-answers]') as HTMLElement);
    expect(find('[data-who="Studio"]')).toBeNull();
    fireEvent.click(find('[data-who="Office"]') as HTMLElement);
    expect(composer('Office')?.value).toBe('');
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBe('Office');

    calls.mockRestore();
    await act(() => queryClient.invalidateQueries({ queryKey: queryKeys.me.get() }));
    await waitFor(() => expect(find('[data-who-answers]')?.textContent).toContain('Office'));
    fireEvent.click(find('[data-who-answers]') as HTMLElement);
    fireEvent.click(find('[data-who="Studio"]') as HTMLElement);
    expect(composer('Studio')?.value).toBe('Studio question');
  });

  it('reads and answers a channel approval only on the named Whombat', async () => {
    const { office, studio } = setup(thread);
    await waitFor(() => expect(find('[data-pane="thread"] [data-answer="now"]')).toBeTruthy());
    expect(find('[data-thread-scroll] [data-whombat-tag]')?.textContent).toContain('Studio');
    expect(studio.threads()).toHaveLength(1);
    expect(office.threads()).toHaveLength(0);
    fireEvent.click(find('[data-pane="thread"] [data-answer="now"]') as HTMLElement);
    await waitFor(() => expect(studio.decisions).toHaveBeenCalledOnce());
    expect(office.decisions).not.toHaveBeenCalled();
  });

  it('starts a new thread and sends its reply on the selected Whombat', async () => {
    const { office, studio } = setup(allChatHref('Studio', general));
    const send = async (container: string, value: string) => {
      await waitFor(() =>
        expect(find(`${container} textarea`)?.getAttribute('aria-label')).toContain('Studio'),
      );
      fireEvent.change(find(`${container} textarea`) as HTMLElement, { target: { value } });
      fireEvent.click(find(`${container} button[data-ready]`) as HTMLElement);
    };
    await send('[data-screen="channel"]', 'Can you check this?');
    await waitFor(() => expect(studio.sends).toHaveBeenCalledOnce());
    expect(studio.sends.mock.calls[0]?.[0].params.conversationId).toBe(general);
    await send('[data-pane="thread"]', 'It’s working again.');
    const rootId = new URLSearchParams(location.search).get('thread');
    expect(rootId).toBeTruthy();
    await waitFor(() => expect(studio.sends).toHaveBeenCalledTimes(2));
    expect(studio.sends.mock.calls[1]?.[0]).toMatchObject({
      params: { conversationId: general },
      body: { threadRootId: rootId },
    });
    expect(office.sends).not.toHaveBeenCalled();
  });

  it('loses the shortcut and reply form when a session closes and checks the next viewer afresh', async () => {
    const { studio, update } = setup(thread);
    await waitFor(() => expect(find('[data-pane="thread"] textarea')).toBeTruthy());
    fireEvent.click(starFor('Studio') as HTMLElement);
    expect(shortcut('Studio')).toBeTruthy();
    const [ownerKey] = choiceKeys();
    expect(ownerKey).toBeTruthy();
    update({ ...studio.box, status: 'offline' });
    expect(find('[data-favourites]')).toBeNull();
    expect(find('[data-pane="thread"]')).toBeNull();
    const offline = find('[data-channel-group="Studio"] > h3');
    expect(offline?.textContent).toContain('Studio');
    expect(offline?.getAttribute('aria-label')).toContain('Offline');
    expect(offline?.hasAttribute('aria-expanded')).toBe(false);
    expect(offline?.hasAttribute('aria-controls')).toBe(false);
    expect(heading('Studio')).toBeNull();
    expect(find('[data-channel-group="Studio"] [data-channel]')).toBeNull();
    update(whombat('Studio', 'member').box);
    await waitFor(() => expect(find('[data-approval-waiting]')).toBeTruthy());
    expect(find('[data-answer="now"]')).toBeNull();
    expect(find('[data-favourites]')).toBeNull();
    expect(starFor('Studio')?.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(starFor('Studio') as HTMLElement);
    expect(choiceKeys()).toHaveLength(2);
    expect(choiceKeys()).toContain(ownerKey);
    expect(shortcut('Studio')).toBeTruthy();
    expect(find('[data-channel-group="Studio"] [data-channel="cnv_ch-money"]')).toBeNull();
    expect(find('[data-channel-group="Office"] [data-channel="cnv_ch-money"]')).toBeTruthy();
  });

  it('keeps the active channel visible once when its group is folded', async () => {
    setup(thread);
    await waitFor(() => expect(starFor('Studio')).toBeTruthy());
    fireEvent.click(heading('Studio') as HTMLElement);
    const selected = '[data-channel][aria-current="page"][data-box="Studio"]';
    expect(heading('Studio')?.getAttribute('aria-expanded')).toBe('false');
    expect(find(`[data-channel-group="Studio"] ${selected}`)?.dataset.channel).toBe(general);
    expect(find('[data-channel-group="Studio"] [data-channel="cnv_ch-launch"]')).toBeNull();
    fireEvent.click(starFor('Studio') as HTMLElement);
    expect(find(`[data-favourites] ${selected}`)?.dataset.channel).toBe(general);
    expect(find(`[data-channel-group="Studio"] ${selected}`)).toBeNull();
    expect(heading('Studio')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('counts Chat alone in Private and combines it with each shared channel once, including the selected one', async () => {
    const { office, studio } = setup(allChatHref('Studio', general));
    await waitFor(() => expect(find('[data-screen="channel"][data-box="Studio"] textarea')).toBeTruthy());
    await waitFor(() => expect(privateRow('Office')).toBeTruthy());
    const params = { burrow: burrow.slug };
    const chats = queryKeys.chats.list({ params });
    const channels = queryKeys.channels.list({ params });
    const { queryClient: qc } = studio.box.services;
    await waitFor(() => expect(qc.getQueryData(chats)?.chats.length).toBeGreaterThan(0));
    act(() => {
      for (const { box } of [office, studio]) {
        const chat = {
          id: 'cnv_main',
          title: 'Chat',
          default: true,
          lastAt: null,
          unread: box === office.box ? 3 : 7,
        };
        box.services.queryClient.setQueryData(chats, {
          chats: [chat, { ...chat, id: 'cnv_feedback', room: 'feedback', default: false, unread: 11 }],
        });
      }
      office.box.services.queryClient.setQueryData(channels, { channels: [] });
      qc.setQueryData(
        channels,
        (old) =>
          old && {
            channels: old.channels.map((c) => ({ ...c, unread: c.id === general ? 5 : 0 })),
          },
      );
    });
    await waitFor(() => expect(aggregate()?.getAttribute('aria-label')).toContain('10 unread'));
    expect(privateRow('Office')?.getAttribute('aria-label')).toContain('3 unread');
    expect(privateRow('Studio')?.getAttribute('aria-label')).toContain('7 unread');
    expect(find('[data-channel-group="Office"] [data-channel^="cnv_"]')).toBeNull();
    expect(find('[data-channel-group="Studio"] [data-channel]')?.dataset.channel).toBe('private');
    fireEvent.click(privateStar('Studio') as HTMLElement);
    fireEvent.click(starFor('Studio') as HTMLElement);
    fireEvent.click(heading('Studio') as HTMLElement);
    expect(heading('Studio')?.getAttribute('aria-label')).toContain('12 unread');
    expect(aggregate()?.getAttribute('aria-label')).toContain('10 unread');
    expect(find('[data-chat-total]')).toBeNull();
  });

  it('keeps a private shortcut bound to the same viewer and mark through rename, folding and forget', async () => {
    const { studio, update } = setup(privateChatHref('Studio'));
    await waitFor(() => expect(privateStar('Studio') && starFor('Studio')).toBeTruthy());
    fireEvent.click(heading('Studio') as HTMLElement);
    expect(privateRow('Studio')?.getAttribute('aria-current')).toBe('page');
    fireEvent.click(privateStar('Studio') as HTMLElement);
    expect(privateRow('Studio')).toBeNull();
    expect(shortcut('Studio')?.getAttribute('aria-current')).toBe('page');
    expect(shortcut('Studio')?.getAttribute('aria-label')).toContain(
      channelGroupWords('en').privateOn('Studio'),
    );
    expect(shortcut('Studio')?.querySelector('[data-whombat-icon]')?.textContent).toBe('S');
    expect(privateStar('Office')?.getAttribute('aria-pressed')).toBe('false');
    const key = choiceKeys()[0] as string;
    expect(JSON.parse(localStorage.getItem(key) as string)).toEqual({
      collapsed: true,
      favouriteIds: [sha256Hex(`${key}:private`)],
    });
    update({ ...whombat('Studio').box, device: 'reconciled', name: 'Lab' });
    await waitFor(() => expect(shortcut('reconciled')?.textContent).toContain('Lab'));
    expect(shortcut('reconciled')?.getAttribute('href')).toBe('/all?private=reconciled');
    expect(shortcut('reconciled')?.querySelector('[data-whombat-icon]')?.textContent).toBe('L');
    expect(heading('reconciled')?.getAttribute('aria-expanded')).toBe('false');
    await act(() => clearBoxBrowserCache(studio.storage));
    expect(shortcut('reconciled')).toBeNull();
    expect(heading('reconciled')?.getAttribute('aria-expanded')).toBe('true');
    expect(choiceKeys()).toHaveLength(0);
  });

  it('ignores a stale click after the authenticated scope is gone, even while the channel is visible', async () => {
    const { studio, update } = setup('/all');
    await waitFor(() => expect(starFor('Studio')).toBeTruthy());
    bindPlaceScope(studio.box.services.queryClient, studio.storage, () => null);
    fireEvent.click(starFor('Studio') as HTMLElement);
    expect(choiceKeys()).toHaveLength(0);
    update({ ...studio.box });
    expect(starFor('Studio')).toBeNull();
    expect(shortcut('Studio')).toBeNull();
  });

  it('keeps choices on rename and forgets only the named box in a tab with saved and new choices', async () => {
    const { office, studio, update } = setup('/all');
    await waitFor(() => expect(starFor('Studio') && starFor('Office')).toBeTruthy());
    fireEvent.click(starFor('Studio') as HTMLElement);
    fireEvent.click(heading('Studio') as HTMLElement);
    fireEvent.click(starFor('Office') as HTMLElement);
    expect(choiceKeys()).toHaveLength(2);
    for (const key of choiceKeys()) {
      expect(key).toMatch(/^whombat:channel-groups:[a-f0-9]{64}:[a-f0-9]{64}$/);
      expect(localStorage.getItem(key)).not.toContain(general);
    }

    // A fresh session with a different directory entry still has the same pinned peer and viewer.
    update({ ...whombat('Studio').box, device: 'new-entry', name: 'Lab' });
    await waitFor(() => expect(shortcut('new-entry')?.textContent).toContain('Lab'));
    expect(heading('new-entry')?.getAttribute('aria-expanded')).toBe('false');
    await act(() => wipeFromAnotherTab(studio.storage));
    expect(shortcut('new-entry')).toBeNull();
    expect(heading('new-entry')?.getAttribute('aria-expanded')).toBe('true');
    expect(shortcut(office.box.device)).toBeTruthy();
    expect(choiceKeys()).toHaveLength(1);
    await act(() => wipeFromAnotherTab());
    expect(find('[data-favourites]')).toBeNull();
    expect(choiceKeys()).toHaveLength(0);
  });

  it('clears in-memory choices on forget and sign-out even when the browser blocks storage', async () => {
    const get = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
      if (key.startsWith('whombat:channel-groups:')) throw new DOMException('Blocked', 'SecurityError');
      return get.call(this, key);
    });
    const { studio } = setup('/all');
    await waitFor(() => expect(starFor('Studio') && starFor('Office')).toBeTruthy());
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    fireEvent.click(starFor('Office') as HTMLElement);
    fireEvent.click(starFor('Studio') as HTMLElement);
    fireEvent.click(heading('Studio') as HTMLElement);
    expect(shortcut('Studio')).toBeTruthy();
    expect(heading('Studio')?.getAttribute('aria-expanded')).toBe('false');
    expect(choiceKeys()).toHaveLength(0);
    await act(() => clearBoxBrowserCache(studio.storage));
    expect(shortcut('Studio')).toBeNull();
    expect(heading('Studio')?.getAttribute('aria-expanded')).toBe('true');
    expect(shortcut('Office')).toBeTruthy();
    await act(() => wipeAllBrowserCache());
    expect(find('[data-favourites]')).toBeNull();
  });

  it('keeps a channel thread out of a different channel even on the right device', async () => {
    const { studio } = setup(allChatHref('Studio', 'cnv_ch-launch', approval));
    await waitFor(() => expect(studio.threads()).toHaveLength(1));
    await waitFor(() => expect(find('[data-pane="thread"]')?.textContent).toContain('gone'));
    expect(find('[data-pane="thread"] textarea')).toBeNull();
    expect(find('[data-ask]')).toBeNull();
  });

  it('offers only channels when neither session belongs to an owner', async () => {
    setup('/all', 'member', 'member');
    await waitFor(() => expect(find('main [data-channel-group="Studio"]')).toBeTruthy());
    expect(find('[data-channel="private"]')).toBeNull();
    expect(find('[data-new-chat-button]')).toBeNull();
    expect(find('[data-channel="cnv_ch-money"]')).toBeNull();
    fireEvent.click(
      find('main [data-channel-group="Studio"] [data-channel="cnv_ch-general"]') as HTMLElement,
    );
    await waitFor(() => expect(find('[data-screen="channel"][data-box="Studio"] textarea')).toBeTruthy());
  });

  it('keeps a private link to a member’s Whombat off the owner’s session', async () => {
    const { office, studio } = setup(allChatHref('Studio', undefined, 'msg_same'), 'member');
    await waitFor(() => expect(find('[data-screen="chat"] h1')?.textContent).toBe('Studio'));
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(office.threads()).toHaveLength(0);
    expect(studio.threads()).toHaveLength(0);
  });

  it('pins the split composer to the chosen Private without changing the saved aggregate assistant or either draft', async () => {
    splitPane();
    localStorage.setItem(NEW_CHAT_KEY, 'Office');
    const { office, studio } = setup('/all');
    await waitFor(() => expect(find('[data-who-answers]')).toBeTruthy());
    fireEvent.change(composer('Office') as HTMLElement, { target: { value: 'Office draft' } });
    fireEvent.click(privateRow('Studio') as HTMLElement);
    await waitFor(() => expect(composer('Studio')?.value).toBe(''));
    expect(find('[data-who-answers]')).toBeNull();
    expect(find('[data-new-chat] [data-whombat-tag]')?.textContent).toContain('Studio');
    expect(find('li[data-box="Office"][data-root-id]')).toBeNull();
    expect(find('li[data-box="Studio"][data-root-id]')).toBeTruthy();
    expect(privateRow('Studio')?.getAttribute('aria-current')).toBe('page');
    expect(aggregate()?.getAttribute('aria-current')).toBeNull();
    fireEvent.change(composer('Studio') as HTMLElement, { target: { value: 'Studio draft' } });
    fireEvent.click(aggregate() as HTMLElement);
    await waitFor(() => expect(composer('Office')?.value).toBe('Office draft'));
    expect(find('[data-who-answers]')?.textContent).toContain('Office');
    fireEvent.click(privateRow('Studio') as HTMLElement);
    await waitFor(() => expect(composer('Studio')?.value).toBe('Studio draft'));
    fireEvent.click(find('[data-new-chat] button[data-ready]') as HTMLElement);
    await waitFor(() => expect(find('[data-pane="thread"]')?.dataset.box).toBe('Studio'));
    expect(new URLSearchParams(location.search).get('private')).toBe('Studio');
    expect(studio.sends).toHaveBeenCalledOnce();
    expect(office.sends).not.toHaveBeenCalled();
    expect(localStorage.getItem(NEW_CHAT_KEY)).toBe('Office');
  });

  it('keeps the scoped thread, filter and New chat in the narrow Places drawer and on Back', async () => {
    const { office, studio } = setup('/all');
    await waitFor(() => expect(privateRow('Studio')).toBeTruthy());
    const places = find('main [aria-haspopup="dialog"]') as HTMLElement;
    fireEvent.click(places);
    expect(find('[role="dialog"] [data-channel-group="Studio"]')).toBeTruthy();
    fireEvent.click(privateRow('Studio') as HTMLElement);
    await waitFor(() => expect(find('[data-screen="chat"]')?.dataset.box).toBe('Studio'));
    expect(places.getAttribute('aria-expanded')).toBe('false');
    const first = 'li[data-box="Studio"][data-root-id] [data-inbox-row]';
    await waitFor(() => expect(find(first)).toBeTruthy());
    const item = find(first) as HTMLElement;
    const href = new URL(item.getAttribute('href') as string, location.href);
    expect(href.searchParams.get('private')).toBe('Studio');
    expect(href.searchParams.get('source')).toBe('Studio');
    fireEvent.click(item);
    await waitFor(() => expect(find('[data-thread-back]')?.getAttribute('href')).toBe('/all?private=Studio'));
    expect(studio.threads()).toHaveLength(1);
    expect(office.threads()).toHaveLength(0);
    fireEvent.click(find('[data-thread-back]') as HTMLElement);
    await waitFor(() => expect(location.search).toBe('?private=Studio'));
    fireEvent.click(find('[data-filter="working"]') as HTMLElement);
    await waitFor(() => expect(find('[data-filter="working"]')?.getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(find('[data-new-chat-button]') as HTMLElement);
    await waitFor(() => expect(composer('Studio')).toBeTruthy());
    expect(find('[data-who-answers]')).toBeNull();
    expect(find('[data-new-chat-back]')?.getAttribute('href')).toBe('/all?private=Studio&filter=working');
    fireEvent.click(find('[data-new-chat-back]') as HTMLElement);
    await waitFor(() => expect(find('[data-new-chat]')).toBeNull());
    expect(find('[data-filter="working"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(privateRow('Studio')?.getAttribute('aria-current')).toBe('page');
  });

  it('settles only within the selected Whombat and leaves an aggregate thread unscoped', async () => {
    splitPane();
    const { studio, office } = setup('/all?private=Studio');
    const selected = 'li[data-box="Studio"] [data-row-settle]';
    await waitFor(() => expect(find(selected)).toBeTruthy());
    const row = find(selected)?.closest('li') as HTMLElement;
    const id = row.dataset.rootId;
    fireEvent.click(row.querySelector('[data-inbox-row]') as HTMLElement);
    await waitFor(() => expect(find('[data-thread-settle]')).toBeTruthy());
    fireEvent.click(find('[data-thread-settle]') as HTMLElement);
    await waitFor(() => expect(new URLSearchParams(location.search).get('thread')).not.toBe(id));
    expect(find('[data-pane="thread"]')?.dataset.box).toBe('Studio');
    expect(new URLSearchParams(location.search).get('private')).toBe('Studio');
    expect(office.threads()).toHaveLength(0);
    expect(studio.settlements()).toHaveLength(1);
    fireEvent.click(aggregate() as HTMLElement);
    const twin = `li[data-box="Office"][data-root-id="${id}"] [data-inbox-row]`;
    await waitFor(() => expect(find(twin)).toBeTruthy());
    fireEvent.click(find(twin) as HTMLElement);
    await waitFor(() => expect(find('[data-pane="thread"]')?.dataset.box).toBe('Office'));
    expect(aggregate()?.getAttribute('aria-current')).toBe('page');
    expect(new URLSearchParams(location.search).has('private')).toBe(false);
    expect(find('li[data-box="Studio"][data-root-id]')).toBeTruthy();
  });

  it('restores the scoped filter and reading position on browser Back', async () => {
    setup('/all?private=Studio&filter=working');
    const list = () => find('[data-inbox-scroll]');
    await waitFor(() => expect(list()).toBeTruthy());
    const first = list() as HTMLElement;
    first.scrollTop = 317;
    fireEvent.click(aggregate() as HTMLElement);
    await waitFor(() => expect(aggregate()?.getAttribute('aria-current')).toBe('page'));
    expect(list()?.scrollTop).toBe(0);
    expect(find('[data-filter="working"]')?.getAttribute('aria-pressed')).toBe('true');
    window.history.back();
    await waitFor(() => expect(privateRow('Studio')?.getAttribute('aria-current')).toBe('page'));
    expect(find('[data-filter="working"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(list()?.scrollTop).toBe(317);
  });

  it('keeps the entered address and its draft through a disconnect and never offers another composer', async () => {
    const { studio, office, update } = setup('/all?private=Studio&new=1');
    await waitFor(() => expect(composer('Studio')).toBeTruthy());
    fireEvent.change(composer('Studio') as HTMLElement, { target: { value: 'This is for Studio' } });
    update({ ...studio.box, status: 'offline', services: null });
    expect(find('[data-new-chat]')).toBeNull();
    expect(find('main')?.textContent).toContain('Studio');
    update(whombat('Studio').box);
    await waitFor(() => expect(composer('Studio')?.value).toBe('This is for Studio'));
    update(whombat('Studio', 'member').box);
    await waitFor(() => expect(starFor('Studio')).toBeTruthy());
    expect(privateRow('Studio')).toBeNull();
    expect(find('[data-new-chat]')).toBeNull();
    expect(find('main textarea')).toBeNull();
    update(null);
    expect(find('main textarea')).toBeNull();
    expect(location.search).toBe('?private=Studio&new=1');
    expect(office.sends).not.toHaveBeenCalled();
  });

  it('rejects invalid chat addresses before choosing a destination', () => {
    for (const search of [
      'private=Studio&channel=cnv_ch-general&source=Studio',
      'private=Studio&box=Office',
      'private=Studio&thread=msg_same',
      'private=Studio&source=Studio&thread=not-a-message',
      'source=Studio&channel=not-a-channel',
      'source=Studio&channel=cnv_ch-general&settled=2',
      'source=Studio&channel=cnv_ch-general&settled=1&thread=msg_same',
      'settled=1',
    ])
      expect(chatDestination(defaultParseSearch(search)), search).toBeNull();
  });

  it.each([
    'private=Studio&source=Office&thread=msg_same',
    'private=Studio&source=Studio&new=1&thread=msg_same',
    'private=Studio&private=Office&new=1',
    'private=&new=1',
    'private=Unknown',
    'source=Unknown&new=1',
    'source=Office&source=Studio&thread=msg_same',
  ])('keeps an invalid chat address off both composers and thread readers (%s)', async (search) => {
    splitPane();
    const { office, studio } = setup(`/all?${search}`);
    await waitFor(() => expect(privateRow('Studio') && privateRow('Office')).toBeTruthy());
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(find('textarea')).toBeNull();
    expect(find('[data-new-chat]')).toBeNull();
    expect(aggregate()?.getAttribute('aria-current')).toBeNull();
    expect(office.threads()).toHaveLength(0);
    expect(studio.threads()).toHaveLength(0);
  });

  it('keeps the combined list selected without reading a thread from an unknown source', async () => {
    splitPane();
    const { office, studio } = setup('/all?source=Unknown&thread=msg_same');
    await waitFor(() => expect(privateRow('Studio') && privateRow('Office')).toBeTruthy());
    expect(aggregate()?.getAttribute('aria-current')).toBe('page');
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(find('textarea')).toBeNull();
    expect(find('[data-new-chat]')).toBeNull();
    expect(office.threads()).toHaveLength(0);
    expect(studio.threads()).toHaveLength(0);
  });

  it('does not open a private thread by id alone', async () => {
    const { office, studio } = setup('/all?thread=msg_same');
    await waitFor(() => expect(find('[data-channel-group="Studio"]')).toBeTruthy());
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(office.threads()).toHaveLength(0);
    expect(studio.threads()).toHaveLength(0);
    expect(chatSource({ source: 'Office', box: 'Studio' })).toBeNull();
    expect(chatSource({ source: ['Office', 'Studio'] })).toBeNull();
  });

  it('opens the second of two matching chat threads and refuses to switch when its session drops', async () => {
    const { office, studio, update } = setup('/all');
    const selector = 'li[data-box="Office"][data-root-id]';
    await waitFor(() => expect(find(selector)).toBeTruthy());
    const twin = `li[data-box="Studio"][data-root-id="${find(selector)?.dataset.rootId}"] [data-inbox-row]`;
    await waitFor(() => expect(find(twin)).toBeTruthy());
    fireEvent.click(find(twin) as HTMLElement);
    await waitFor(() => expect(find('[data-pane="thread"][data-box="Studio"] textarea')).toBeTruthy());
    expect(studio.threads()).toHaveLength(1);
    update({ ...studio.box, status: 'offline' });
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(find('[data-screen="chat"] h1')?.textContent).toBe('Studio');
    expect(office.threads()).toHaveLength(0);
  });

  it('settles a private thread onto its twin on the next Whombat and reads that copy there', async () => {
    splitPane();
    const { office, studio } = setup('/all');
    const selector = 'li[data-box="Office"] [data-row-settle]';
    await waitFor(() => expect(find(selector)).toBeTruthy());
    const row = find(selector)?.closest('li') as HTMLElement;
    const id = row.dataset.rootId;
    const twin = `li[data-box="Studio"][data-root-id="${id}"] [data-inbox-row]`;
    await waitFor(() => expect(find(twin)).toBeTruthy());
    fireEvent.click(row.querySelector('[data-inbox-row]') as HTMLElement);
    await waitFor(() =>
      expect(find('[data-pane="thread"][data-box="Office"] [data-thread-settle]')).toBeTruthy(),
    );
    fireEvent.click(find('[data-thread-settle]') as HTMLElement);
    await waitFor(() => expect(find(twin)?.getAttribute('data-selected')).toBe('true'));
    await waitFor(() => expect(find('[data-pane="thread"][data-box="Studio"] textarea')).toBeTruthy());
    expect(office.settlements()).toHaveLength(1);
    expect(studio.settlements()).toHaveLength(0);
    expect(studio.threads()).toHaveLength(1);
  });

  it('settles forward or back using both parts of the address in the visible order', () => {
    const rows = ['Office', 'Studio', 'Garden'].map((device) => ({ device, row: { rootId: 'msg_same' } }));
    const at = (device: string) => ({ device, rootId: 'msg_same' });
    expect(nextChat(rows, at('Office'))).toEqual(at('Studio'));
    expect(nextChat(rows, at('Studio'))).toEqual(at('Garden'));
    expect(nextChat(rows, at('Garden'))).toEqual(at('Studio'));
    expect(nextChat(rows, at('Shed'))).toBeNull();
  });
});
