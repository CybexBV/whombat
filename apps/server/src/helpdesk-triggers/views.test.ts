/** What a help desk connection's page says of its poller (docs/decisions/freshworks.md): which problems show, and how long. */
import { describe, expect, it } from 'vitest';
import { helpdeskPollerView } from './views';

const now = new Date('2026-12-01T12:00:00Z');
const cursor = {
  checkedAt: new Date('2026-12-01T11:59:00Z'),
  succeededAt: new Date('2026-12-01T11:59:00Z'),
  problem: null as string | null,
  problemCode: null as string | null,
  noticeUntil: null as Date | null,
};

describe('a help desk poller on the connection page', () => {
  it('shows a problem with its code, and nothing when there is none', () => {
    expect(helpdeskPollerView(cursor, 'active', now)).toMatchObject({ problem: null, code: null });
    const slow = { ...cursor, problem: 'Freshdesk answered too slowly.', problemCode: 'clock' };
    expect(helpdeskPollerView(slow, 'active', now)).toMatchObject({ problem: slow.problem, code: 'clock' });
  });

  it('keeps what a cycle passed by for a day, then no longer shows it', () => {
    const missed = {
      ...cursor,
      problem: 'Freshdesk didn’t show ticket 7 in full.',
      problemCode: 'incomplete',
      noticeUntil: new Date('2026-12-02T10:00:00Z'),
    };
    expect(helpdeskPollerView(missed, 'active', now).code).toBe('incomplete');
    expect(helpdeskPollerView(missed, 'active', new Date('2026-12-02T10:00:00Z')).code).toBeNull();
    expect(
      helpdeskPollerView({ ...missed, problemCode: 'access', noticeUntil: null }, 'active', now).code,
    ).toBeNull();
  });

  it('says a refused key while the connection still looks fine, and leaves it to the connection once it asks', () => {
    const refused = { ...cursor, problem: 'Freshdesk refused the API key.', problemCode: 'refused' };
    expect(helpdeskPollerView(refused, 'active', now).code).toBe('refused');
    expect(helpdeskPollerView(refused, 'needs_reauth', now).code).toBeNull();
    const forbidden = { ...refused, problemCode: 'forbidden' };
    expect(helpdeskPollerView(forbidden, 'needs_reauth', now).code).toBe('forbidden');
  });
});
