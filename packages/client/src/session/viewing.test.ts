import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplianceSession, ConnectionState } from './types';
import { ViewingReporter } from './viewing';

/** A session that answers every call at once and lets the test open and drop it. */
function stubSession(minor = 27) {
  let state: ConnectionState = { status: 'idle' };
  const listeners = new Set<(s: ConnectionState) => void>();
  const sent: unknown[] = [];
  const session = {
    state: () => state,
    onState: (l: (s: ConnectionState) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    invoke: vi.fn(async (op: string, input: unknown) => {
      sent.push({ op, input });
      return { status: 200, body: { ok: true }, requestId: 'r' };
    }),
  } as unknown as ApplianceSession;
  const set = (next: ConnectionState) => {
    state = next;
    for (const l of listeners) l(next);
  };
  return {
    session,
    sent,
    open: () =>
      set({
        status: 'open',
        info: {
          protocol: { major: 5, minor },
          capabilities: [],
          appliance: { id: 'a', name: null },
        } as never,
      }),
    drop: () => set({ status: 'reconnecting', attempt: 1, reason: 'network' as never, retryAt: 0 }),
  };
}

const view = (conversationId: string, threadRootId: string | null = null) => ({
  conversationId,
  threadRootId,
});
const settle = () => vi.advanceTimersByTimeAsync(200);

describe('ViewingReporter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends only changes, only while open, and tells a new connection again', async () => {
    const s = stubSession();
    const r = new ViewingReporter(s.session);
    r.set(view('cnv_a'));
    await settle();
    // Never dials for it.
    expect(s.sent).toEqual([]);
    s.open();
    await settle();
    expect(s.sent).toEqual([{ op: 'viewing.set', input: { conversationId: 'cnv_a', threadRootId: null } }]);
    r.set(view('cnv_a'));
    await settle();
    expect(s.sent).toHaveLength(1);
    r.set(view('cnv_a', 'msg_root'));
    r.set(null);
    await settle();
    // Changes close together go as one.
    expect(s.sent.at(-1)).toEqual({ op: 'viewing.set', input: { conversationId: null, threadRootId: null } });
    expect(s.sent).toHaveLength(2);
    r.set(view('cnv_b'));
    await settle();
    s.drop();
    s.open();
    await settle();
    expect(s.sent.slice(-2)).toEqual([
      { op: 'viewing.set', input: { conversationId: 'cnv_b', threadRootId: null } },
      { op: 'viewing.set', input: { conversationId: 'cnv_b', threadRootId: null } },
    ]);
    r.close();
  });

  it('says nothing to a box before minor 27', async () => {
    const s = stubSession(26);
    const r = new ViewingReporter(s.session);
    s.open();
    r.set(view('cnv_a'));
    await settle();
    expect(s.sent).toEqual([]);
    r.close();
  });
});
