/**
 * Presence over a managed session (docs/decisions/essentials-conversations.md EC-27; one-person.md OP-S14): following a
 * burrow counts as the person's connection there, and the session closing takes it away.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { addTestMember } from '../channels/testing';
import { PUSH_HOLD_ACTIVE_MS } from '../domain/notify';
import { presenceFor } from '../realtime/presence-tracker';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
});

const state = () => presenceFor(m.t.services).stateOf(IDS.mara);
const until = async (want: string) => {
  for (let i = 0; i < 100 && state() !== want; i++) await new Promise((r) => setTimeout(r, 20));
  return state();
};

describe('a managed session’s presence', () => {
  it('is active while it follows the burrow, offline once it closes', async () => {
    expect(state()).toBe('offline');
    const session = await m.client(mara);
    session.send({ t: 'subscribe', sub: 'b', topics: [`burrow:${TEST_BURROW_ID}`, `me:${IDS.mara}`] });
    await session.waitFor((x) => x.t === 'subscribed');
    expect(await until('active')).toBe('active');
    session.close();
    expect(await until('offline')).toBe('offline');
  });

  it('counts a member following their own topic as at a screen; an app that says what it shows isn’t held by the minute', async () => {
    const noor = await addTestMember(m.t, 'Noor', 'ask', IDS.mara);
    const session = await m.client(await m.enroll(noor));
    // A member may not follow the burrow: their own topic is what their apps follow.
    session.send({ t: 'subscribe', sub: 'mine', topics: [`me:${noor}`] });
    await session.waitFor((x) => x.t === 'subscribed');
    const tracker = presenceFor(m.t.services);
    for (let i = 0; i < 100 && tracker.stateOf(noor) !== 'active'; i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(tracker.stateOf(noor)).toBe('active');
    // This app speaks the current minor and says what it has on screen (`viewing.set`): only that holds a push.
    expect(tracker.activeWithin(noor, PUSH_HOLD_ACTIVE_MS)).toBe(false);
    session.close();
  });

  describe('a view too large to send', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('subscribing again after it isn’t the person coming back, so their pushes aren’t held', async () => {
      const connect = vi.spyOn(presenceFor(m.t.services), 'connect');
      const session = await m.client(mara);
      const topics = [`burrow:${TEST_BURROW_ID}`, `me:${IDS.mara}`, `conv:${IDS.general}`];
      const calls = async (n: number) => {
        for (let i = 0; i < 100 && connect.mock.calls.length < n; i++)
          await new Promise((r) => setTimeout(r, 20));
        return connect.mock.calls.length;
      };
      session.send({ t: 'subscribe', sub: 'all', topics });
      expect(await calls(1)).toBe(1);
      // A job's list of hand-overs grew past what one session message holds: the box drops the subscription.
      m.t.services.bus.publish({
        topic: `conv:${IDS.general}`,
        event: { type: 'pr.updated', pr: { id: 'pr_big', body: 'x'.repeat(100_000) } } as never,
        eventId: null,
        at: new Date().toISOString(),
        outboxId: null,
      });
      const snap = (await session.waitFor((x) => x.t === 'snapshot_required')) as { cursor: string };
      const before = session.received.length;
      session.send({ t: 'subscribe', sub: 'all', topics, after: snap.cursor });
      await session.waitFor((x) => session.received.indexOf(x) >= before && x.t === 'subscribed');
      // The person opening another view still counts, and only that: the subscribe before it didn't.
      session.send({ t: 'subscribe', sub: 'all', topics: [...topics, `conv:${IDS.incidents}`] });
      expect(await calls(2)).toBe(2);
      session.send({ t: 'ping', n: 1 });
      await session.waitFor((x) => x.t === 'pong');
      expect(connect).toHaveBeenCalledTimes(2);
      session.close();
      expect(await until('offline')).toBe('offline');
    });
  });
});
