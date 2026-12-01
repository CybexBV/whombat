import { describe, expect, it } from 'vitest';
import { parseShellLocation } from './location';
import { IDLE_AFTER_MS, pageInFront, reportedView, screenViewOf } from './screenView';

const rooms = { chat: 'cnv_chat01', feedback: 'cnv_feedback01' };

function viewAt(href: string, r: { chat?: string | null; feedback?: string | null } = rooms) {
  const url = new URL(href, 'http://box.local');
  const search = Object.fromEntries(url.searchParams);
  return screenViewOf({ location: parseShellLocation(url.pathname, search), search, rooms: r });
}

describe('screenViewOf', () => {
  it('names Chat and Feedback by their conversation, the list as no thread', () => {
    expect(viewAt('/chat')).toEqual({ conversationId: 'cnv_chat01', threadRootId: null });
    expect(viewAt('/feedback')).toEqual({ conversationId: 'cnv_feedback01', threadRootId: null });
  });

  it('names the open thread by its root', () => {
    expect(viewAt('/chat?thread=msg_root1')).toEqual({
      conversationId: 'cnv_chat01',
      threadRootId: 'msg_root1',
    });
    expect(viewAt('/chat?thread=msg_root1&focus=1')?.threadRootId).toBe('msg_root1');
    expect(viewAt('/channels/cnv_general?thread=msg_t2')).toEqual({
      conversationId: 'cnv_general',
      threadRootId: 'msg_t2',
    });
  });

  it('names a channel with its list of threads', () => {
    expect(viewAt('/channels/cnv_general')).toEqual({ conversationId: 'cnv_general', threadRootId: null });
    expect(viewAt('/channels/cnv_general?settled=1')?.threadRootId).toBeNull();
  });

  it('keeps the conversation but no thread when a plan or the pins win over it, or the root is no message', () => {
    expect(viewAt('/chat?thread=msg_root1&pins=1')).toEqual({
      conversationId: 'cnv_chat01',
      threadRootId: null,
    });
    expect(viewAt('/chat?thread=nonsense')?.threadRootId).toBeNull();
  });

  it('is null on every other page, and while the room isn’t known', () => {
    for (const href of ['/channels', '/inbox', '/settings', '/servers', '/chats/cnv_x', '/things/srv_1', '/'])
      expect(viewAt(href)).toBeNull();
    expect(viewAt('/chat', {})).toBeNull();
    expect(viewAt('/channels/general')).toBeNull();
  });
});

describe('pageInFront', () => {
  const now = 1_000_000;
  it('counts only a visible, focused page used within two minutes', () => {
    expect(pageInFront({ visible: true, focused: true, lastActive: now - 1000, now })).toBe(true);
    expect(pageInFront({ visible: false, focused: true, lastActive: now, now })).toBe(false);
    expect(pageInFront({ visible: true, focused: false, lastActive: now, now })).toBe(false);
    expect(pageInFront({ visible: true, focused: true, lastActive: now - IDLE_AFTER_MS, now })).toBe(false);
    expect(IDLE_AFTER_MS).toBe(120_000);
  });

  it('reports the view only while in front', () => {
    const view = { conversationId: 'cnv_chat01', threadRootId: null };
    expect(reportedView(view, true)).toBe(view);
    expect(reportedView(view, false)).toBeNull();
  });
});
