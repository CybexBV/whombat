import { describe, expect, it } from 'vitest';
import { DelegationCard } from './delegation.js';

const cardTask = (n: number) => ({
  id: `dlt_task${n}`,
  n,
  title: n === 13 ? 'Check everything together' : `Task ${n}`,
  why: null,
  picked: true,
  after: null,
  state: 'queued',
  pending: null,
  step: null,
  program: null,
  since: null,
  endedAt: null,
  url: null,
  branch: null,
  pr: null,
  note: null,
});

describe('a full checklist card', () => {
  // A checklist took twelve tasks and the final check: old messages' cards still carry up to thirteen.
  it('carries thirteen tasks, the last its final check, and no more', () => {
    const onCard = Array.from({ length: 13 }, (_, i) => cardTask(i + 1));
    expect(DelegationCard.shape.tasks.safeParse(onCard).success).toBe(true);
    expect(DelegationCard.shape.tasks.safeParse([...onCard, cardTask(14)]).success).toBe(false);
  });
});
