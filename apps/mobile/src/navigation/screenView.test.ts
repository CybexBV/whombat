import { describe, expect, it, vi } from 'vitest';
import { createShownStore, type Shown, screenViewOf } from './screenView';

const shownBy =
  (byKey: Record<string, Shown>) =>
  (key: string): Shown | undefined =>
    byKey[key];

const PRIVATE: Shown = { conversationId: 'cnv_chat', kind: 'room' };
const GENERAL: Shown = { conversationId: 'cnv_ch_general', kind: 'channel' };

describe('what is on screen, for the Whombat', () => {
  it('a room open in Chat is that room with no thread: Private, a channel and Feedback alike', () => {
    const route = { name: 'ChatRoom', key: 'chat-1' };
    expect(screenViewOf(route, shownBy({ 'chat-1': PRIVATE }), true)).toEqual({
      conversationId: 'cnv_chat',
      threadRootId: null,
    });
    expect(screenViewOf(route, shownBy({ 'chat-1': GENERAL }), true)).toEqual({
      conversationId: 'cnv_ch_general',
      threadRootId: null,
    });
    // The Feedback room is the person’s own room too.
    expect(
      screenViewOf(
        { name: 'Feedback', key: 'fb' },
        shownBy({ fb: { conversationId: 'cnv_fb', kind: 'room' } }),
        true,
      ),
    ).toEqual({ conversationId: 'cnv_fb', threadRootId: null });
  });

  it('Chat’s list of rooms, where no room is open, is nothing', () => {
    expect(screenViewOf({ name: 'ChatRoom', key: 'chat-1' }, shownBy({}), true)).toBeNull();
  });

  it('a thread is its conversation and its root, in a channel or the own room', () => {
    const route = { name: 'Thread', key: 'thr-1', params: { messageId: 'msg_root', back: '# general' } };
    expect(screenViewOf(route, shownBy({ 'thr-1': GENERAL }), true)).toEqual({
      conversationId: 'cnv_ch_general',
      threadRootId: 'msg_root',
    });
    expect(screenViewOf(route, shownBy({ 'thr-1': PRIVATE }), true)?.threadRootId).toBe('msg_root');
  });

  it('a thread whose conversation isn’t known yet, or isn’t a room or channel, is nothing', () => {
    const route = { name: 'Thread', key: 'thr-1', params: { messageId: 'msg_root' } };
    expect(screenViewOf(route, shownBy({}), true)).toBeNull();
    expect(
      screenViewOf(route, shownBy({ 'thr-1': { conversationId: 'cnv_branch', kind: 'other' } }), true),
    ).toBeNull();
  });

  it('only the screen in front of an app in front counts: another tab or page is nothing, also with a room kept under it', () => {
    const kept = shownBy({ 'chat-1': PRIVATE, inbox: PRIVATE });
    expect(screenViewOf({ name: 'NeedsYou', key: 'inbox' }, kept, true)).toBeNull();
    expect(screenViewOf({ name: 'NewChat', key: 'new' }, kept, true)).toBeNull();
    expect(screenViewOf({ name: 'Run', key: 'run', params: { number: 1 } }, kept, true)).toBeNull();
    expect(screenViewOf(undefined, kept, true)).toBeNull();
    // The app away from the front is nothing.
    expect(
      screenViewOf({ name: 'ChatRoom', key: 'chat-1' }, shownBy({ 'chat-1': PRIVATE }), false),
    ).toBeNull();
  });
});

describe('what the screens say they show', () => {
  it('keeps one per route, tells only changes, and forgets a screen that goes', () => {
    const store = createShownStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set('thr-1', GENERAL);
    store.set('thr-1', { ...GENERAL });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get('thr-1')).toEqual(GENERAL);
    store.set('thr-1', null);
    store.set('thr-1', null);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get('thr-1')).toBeUndefined();
  });
});
