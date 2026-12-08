/**
 * A conversation's hand-overs and its projects' cards, sent together: a card read that fails never goes out as an empty
 * list, which would take the cards off the thread until the next change.
 */
import { describe, expect, it, vi } from 'vitest';
import { conversationProjects } from '../projects/card';
import type { Services } from '../services';
import { conversationWork, publishHandoffs } from './handoffs';

vi.mock('../projects/card', () => ({ conversationProjects: vi.fn() }));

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

describe('the cards beside the hand-overs', () => {
  it('sends the hand-overs without the cards when these can’t be read, and says they weren’t sent', async () => {
    vi.mocked(conversationProjects).mockRejectedValue(new Error('read failed'));
    const { services, frames } = box();
    await expect(publishHandoffs(services, 'burrow-hq', 'cnv_1')).resolves.toBe(false);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: 'conversation.handoffs', handoffs: [] });
    expect(frames[0]).not.toHaveProperty('projects');
    expect(await conversationWork(services, 'burrow-hq', 'cnv_1')).not.toHaveProperty('projects');
  });

  it('sends the cards it read, an empty list too', async () => {
    vi.mocked(conversationProjects).mockResolvedValue([]);
    const { services, frames } = box();
    await expect(publishHandoffs(services, 'burrow-hq', 'cnv_1')).resolves.toBe(true);
    expect(frames[0]).toMatchObject({ projects: [] });
  });
});
