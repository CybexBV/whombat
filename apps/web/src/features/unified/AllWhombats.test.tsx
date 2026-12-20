import { fireEvent, render, waitFor } from '@testing-library/react';
import { channelPrefsKey } from '@whombat/client/unified';
import { burrow } from '@whombat/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppServices } from '../../app/services';
import { nextChat } from './AllChat';
import { AllWhombats } from './AllWhombats';
import { allChatHref, chatSource, type ReadyBox } from './allContext';

function whombat(device: string, channels: 'owner' | 'member' = 'owner') {
  const services = createAppServices({ fixtures: { channels } });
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
  return { box, decisions, sends, threads, settlements };
}

function setup(href: string, role: 'owner' | 'member' = 'owner', officeRole: 'owner' | 'member' = 'owner') {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.history.replaceState({}, '', href);
  const office = whombat('Office', officeRole);
  const studio = whombat('Studio', role);
  const snapshots = [] as const;
  const unified = { open: vi.fn(), openAll: vi.fn(), subscribe: () => () => {}, snapshots: () => snapshots };
  const page = (box: ReadyBox) => (
    <AllWhombats boxes={[office.box, box]} unified={unified} lastUsed="Office" />
  );
  const view = render(page(studio.box));
  return { office, studio, unified, update: (box: ReadyBox) => view.rerender(page(box)) };
}

const general = 'cnv_ch-general';
const approval = 'msg_ch-search';
const thread = allChatHref('Studio', general, approval);
const find = (selector: string) => document.querySelector<HTMLElement>(selector);

describe('the destination in All Whombats', () => {
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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
    const star = '[data-channel-group="Studio"] [data-favourite="cnv_ch-general"]';
    await waitFor(() => expect(find('[data-pane="thread"] textarea')).toBeTruthy());
    fireEvent.click(find(star) as HTMLElement);
    expect(localStorage.getItem(channelPrefsKey('Studio', 'acc_mara') as string)).toContain(general);
    update({ ...studio.box, status: 'offline' });
    expect(find('[data-favourites]')).toBeNull();
    expect(find('[data-pane="thread"]')).toBeNull();
    expect(find('[data-channel-group="Studio"]')).toBeNull();
    update(whombat('Studio', 'member').box);
    await waitFor(() => expect(find('[data-approval-waiting]')).toBeTruthy());
    expect(find('[data-answer="now"]')).toBeNull();
    expect(find('[data-favourites]')).toBeNull();
    expect(find(star)?.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(find(star) as HTMLElement);
    expect(localStorage.getItem(channelPrefsKey('Studio', 'acc_sam-rivera') as string)).toContain(general);
    expect(find('[data-channel-group="Studio"] [data-channel="cnv_ch-money"]')).toBeNull();
    expect(find('[data-channel-group="Office"] [data-channel="cnv_ch-money"]')).toBeTruthy();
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
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: media === '(min-width: 1240px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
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
