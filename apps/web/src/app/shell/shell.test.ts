import { describe, expect, it } from 'vitest';
import { type KeyInput, resolveKeyAction, stepConversation } from './keyboard';
import { parseShellLocation } from './location';
import { paneFor } from './shellState';

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});
const closed = { modalOpen: false, dialogInDom: false, paneOpen: false, searchOpen: false };

describe('parseShellLocation', () => {
  it.each([
    ['/pr/abc', { kind: 'other' }],
    ['/chat/a', { kind: 'other' }],
    ['/chat', { kind: 'room', room: 'chat' }],
    ['/agents/banjo', { kind: 'other' }],
    ['/channels', { kind: 'channel', id: null }],
    ['/channels/cnv_ch-general', { kind: 'channel', id: 'cnv_ch-general' }],
  ])('%s', (path, expected) => {
    expect(parseShellLocation(path)).toEqual(expected);
  });
});

describe('panes and modals from the URL', () => {
  it('opens the thread pane on conversations only', () => {
    expect(paneFor(parseShellLocation('/pr/12'), { thread: 'm1' })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: false,
    });
    // Focus mode (ui-improvements.md AP-304).
    expect(paneFor(parseShellLocation('/pr/12'), { thread: 'm1', focus: 1 })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: true,
    });
    expect(paneFor(parseShellLocation('/log'), { thread: 'm1' })).toBeNull();
    // A feedback chat's report threads open beside the chat (feedback-chat.md AP-1833).
    expect(paneFor(parseShellLocation('/chats/cnv_chat-feedback'), { thread: 'm1' })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: false,
    });
    expect(paneFor(parseShellLocation('/settings'), { thread: 'm1' })).toBeNull();
  });

  it('opens a channel’s thread over the channel, and its Settled beside it', () => {
    const channel = parseShellLocation('/channels/cnv_ch-general');
    expect(paneFor(channel, { thread: 'm1' })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: true,
      channel: 'cnv_ch-general',
    });
    expect(paneFor(channel, { settled: 1 })).toEqual({ kind: 'channelSettled', channel: 'cnv_ch-general' });
    expect(paneFor(parseShellLocation('/channels'), { thread: 'm1' })).toBeNull();
  });

  it('opens a plan beside a room’s thread, and in place of a task chat’s', () => {
    expect(paneFor(parseShellLocation('/chat'), { thread: 'm1', plan: 'pln_1', step: 'stp_2' })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: true,
      room: 'chat',
      plan: { planId: 'pln_1', stepId: 'stp_2' },
    });
    expect(paneFor(parseShellLocation('/channels/cnv_ch-general'), { thread: 'm1', plan: 'pln_1' })).toEqual({
      kind: 'thread',
      threadId: 'm1',
      focus: true,
      channel: 'cnv_ch-general',
      plan: { planId: 'pln_1' },
    });
    expect(paneFor(parseShellLocation('/pr/12'), { thread: 'm1', plan: 'pln_1' })).toEqual({
      kind: 'plan',
      planId: 'pln_1',
    });
  });
});

describe('keyboard', () => {
  it('steps through conversations with Alt+↑/↓', () => {
    expect(resolveKeyAction(key('ArrowDown', { altKey: true }), closed)).toBe('nextConversation');
    expect(resolveKeyAction(key('ArrowUp', { altKey: true }), closed)).toBe('previousConversation');
    expect(resolveKeyAction(key('ArrowUp'), closed)).toBeNull();
    const paths = ['/c/a', '/c/b', '/dm/x'];
    expect(stepConversation(paths, '/c/a', 1)).toBe('/c/b');
    expect(stepConversation(paths, '/dm/x', 1)).toBe('/c/a');
    expect(stepConversation(paths, '/c/a', -1)).toBe('/dm/x');
    expect(stepConversation(paths, '/log', 1)).toBe('/c/a');
    expect(stepConversation(paths, '/log', -1)).toBe('/dm/x');
    expect(stepConversation([], '/log', 1)).toBeNull();
  });
});
