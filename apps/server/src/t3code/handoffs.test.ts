/**
 * A conversation's hand-overs, sent with an empty list of projects: an app from before takes a project's card off the
 * thread only when it hears there are none.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Services } from '../services';
import { conversationWork, publishHandoffs } from './handoffs';

/** A box whose database has no hand-overs, and whose bus keeps what is published. */
function box() {
  const chain = (): unknown =>
    new Proxy(() => {}, {
      get: (_, key) =>
        key === 'then'
          ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve([]).then(ok, no)
          : () => chain(),
    });
  const frames: Record<string, unknown>[] = [];
  const services = {
    db: { select: () => ({ from: () => chain() }) },
    clock: () => new Date('2026-12-08T08:00:00Z'),
    log: { warn: vi.fn() },
    bus: { publish: (f: { event: Record<string, unknown> }) => frames.push(f.event) },
  } as unknown as Services;
  return { services, frames };
}

describe('the hand-overs', () => {
  it('go out with no projects, read and sent alike', async () => {
    const { services, frames } = box();
    await publishHandoffs(services, 'burrow-hq', 'cnv_1');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: 'conversation.handoffs', handoffs: [], projects: [] });
    expect(await conversationWork(services, 'burrow-hq', 'cnv_1')).toMatchObject({ projects: [] });
  });
});
