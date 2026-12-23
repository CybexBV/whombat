// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { Message } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryHomeAgentLinkStore } from './agentLink';
import type { ConnectorQuestionStart } from './connectorQuestion';
import { createFakeHomeApp } from './fake';
import { OFFICE, whombat } from './fakeAgentWhombats';
import { HOME_REVIEW_MS } from './homeQuestion';
import { useHomeAsk, useHomeConnectorCard } from './homeQuestionReact';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the shared connector form and card', () => {
  it('previews the selected family in Dutch, requires a tap to add names, and never offers to send a code', async () => {
    const app = createFakeHomeApp({ health: 'fine' });
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const call = office.session.call.bind(office.session) as (ep: { id: string }) => Promise<unknown>;
    vi.spyOn(office.session, 'call').mockImplementation((async (ep: { id: string }) => {
      const result = await call(ep);
      if (ep.id === 'chats.list') {
        const { body } = result as { body: { chats: { homeConnectors?: true }[] } };
        for (const chat of body.chats) chat.homeConnectors = true;
      }
      return result;
    }) as never);
    const start: ConnectorQuestionStart = {
      kind: 'connector',
      intent: 'place',
      read: async () => ({
        familyId: 'hue',
        family: 'Philips Hue',
        evidence: 'family',
        allowed: true,
        devices: [{ id: 'one', name: 'Lamp boven' }],
        rooms: [{ id: 'two', name: 'Zolder' }],
      }),
    };
    const local = memoryHomeAgentLinkStore();
    const hook = renderHook(() =>
      useHomeAsk({
        start,
        connection: app.connection,
        homeName: 'Thuis',
        sources: [office.source],
        locale: 'nl',
        sent: vi.fn(),
        busy: false,
        working: vi.fn(),
        agent: { local, resolved: { kind: 'manual', skipped: false } },
      }),
    );
    await waitFor(() => expect(hook.result.current.canSend).toBe(true));
    expect(hook.result.current.preview).toContain('Philips Hue');
    expect(hook.result.current.preview).not.toContain('Zolder');
    expect(hook.result.current.preview).toContain('Kamers');
    act(() => hook.result.current.include(true));
    expect(hook.result.current.preview).toContain('1. Zolder');
    act(() => hook.result.current.write('123 456'));
    expect(hook.result.current.preview).toBeNull();
    expect(hook.result.current.canSend).toBe(false);
    expect(office.calls).not.toContain('chats.start');
    hook.unmount();
  });

  /** An ordinary Chat reply with a card, written `ahead` ms after this app's own time. */
  const card = (ahead = 0, id = 'msg_reply') => {
    const root = Message.parse({
      id: 'msg_root',
      conversationId: 'cnv_chat',
      authorId: 'prn_mara',
      createdAt: new Date(Date.now() + ahead).toISOString(),
      editedAt: null,
      text: 'Help me connect Hue.',
      mentions: [],
      card: null,
      attachments: [],
      reactions: [],
      threadRootId: null,
      replyCount: 1,
      lastReplyAt: null,
      threadParticipantIds: [],
      clientId: null,
    });
    const reply = Message.parse({
      ...root,
      id,
      threadRootId: root.id,
      authorId: 'prn_dusty',
      card: {
        kind: 'pill',
        tone: 'neutral',
        text: 'Whombat Home',
        homeConnector: { intent: 'start', query: 'Hue' },
      },
    });
    return { root, conversationId: root.conversationId, replies: [reply] };
  };

  const rollbacks = [0, 10, HOME_REVIEW_MS + 1, 2 ** 31];
  it.each(rollbacks)('checks the review window after a clock rollback of %i ms', (early) => {
    vi.useFakeTimers();
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const thread = card();
    const hook = renderHook(
      ({ connected }) => useHomeConnectorCard(thread, connected ? office.session : undefined, 'en'),
      {
        initialProps: { connected: false },
      },
    );
    expect(hook.result.current?.offer).toBeNull();
    hook.rerender({ connected: true });
    expect(hook.result.current?.offer?.intent).toBe('start');
    vi.setSystemTime(Date.now() - early);
    act(() => vi.advanceTimersByTime(HOME_REVIEW_MS));
    if (early > 0 && early <= HOME_REVIEW_MS) {
      expect(hook.result.current?.offer?.intent).toBe('start');
      act(() => vi.advanceTimersByTime(early));
    }
    expect(hook.result.current?.offer).toBeNull();
    expect(office.calls).toEqual([]);
    hook.unmount();
  });

  it.each([2_000, 3 * HOME_REVIEW_MS])('takes a card of a Whombat whose clock is %i ms ahead', (ahead) => {
    vi.useFakeTimers();
    const office = whombat({ device: 'dev_office', peer: OFFICE });
    const thread = card(ahead, `msg_ahead_${ahead}`);
    const hook = renderHook(() => useHomeConnectorCard(thread, office.session, 'en'));
    expect(hook.result.current?.offer?.intent).toBe('start');
    // From here it holds as long as any other, by this app's own clock, and not until the other one's.
    act(() => vi.advanceTimersByTime(HOME_REVIEW_MS - 1));
    hook.rerender();
    expect(hook.result.current?.offer?.intent).toBe('start');
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current?.offer).toBeNull();
    act(() => vi.advanceTimersByTime(4 * HOME_REVIEW_MS));
    hook.rerender();
    expect(hook.result.current?.offer).toBeNull();
    hook.unmount();
  });
});
