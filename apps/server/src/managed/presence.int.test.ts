/**
 * Presence over a managed session (docs/decisions/essentials-conversations.md EC-27; one-person.md OP-S14): following a
 * burrow counts as the person's connection there, and the session closing takes it away.
 */
import { beforeAll, describe, expect, it } from 'vitest';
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

  it('counts a member following their own topic, so a push waits while they use the app', async () => {
    const noor = await addTestMember(m.t, 'Noor', 'ask', IDS.mara);
    const session = await m.client(await m.enroll(noor));
    // A member may not follow the burrow: their own topic is what their apps follow.
    session.send({ t: 'subscribe', sub: 'mine', topics: [`me:${noor}`] });
    await session.waitFor((x) => x.t === 'subscribed');
    const tracker = presenceFor(m.t.services);
    for (let i = 0; i < 100 && tracker.stateOf(noor) !== 'active'; i++)
      await new Promise((r) => setTimeout(r, 20));
    expect(tracker.activeWithin(noor, PUSH_HOLD_ACTIVE_MS)).toBe(true);
    session.close();
  });
});
