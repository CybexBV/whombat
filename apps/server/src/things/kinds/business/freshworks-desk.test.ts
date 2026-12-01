/**
 * Freshdesk's page from documented answers: what Whombat asks, the open tickets that need someone with Take it on
 * those nobody is on, the tickets by state, the week's new tickets, a line per late or unattended ticket, and the
 * words a refused or busy answer gets.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ThingPageButton, ThingPageKpi, ThingPageNotice, ThingPagePanel } from '@whombat/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KindActionCtx } from '../registry';
import { slotProblems } from '../slots';
import { type ButtonSpec, optional } from './common';
import {
  budgetedGet,
  canTake,
  countedOf,
  creditsOf,
  type FreshReader,
  freshProblem,
  freshUrl,
  LIST_OVERLAP,
  listBlock,
  listPages,
  markTaken,
  mergeTickets,
  nextPageOf,
  OverBudget,
  quotedQuery,
  READ_CREDITS,
  ReadBudget,
  recentOf,
  recentSince,
  searchPages,
  takeAction,
  takenOf,
  takeTarget,
  ticketIn,
  watchBusy,
  withNextPage,
} from './freshworks';
import {
  customStatuses,
  type DeskAnswers,
  type DeskInput,
  type DeskSnapshot,
  deskAnswers,
  deskFigures,
  deskInventory,
  deskLive,
  deskNotices,
  deskOffer,
  deskQueries,
  deskSeen,
  deskSkipped,
  deskSnapshot,
  deskVerdict,
  deskView,
  FRESHDESK_CHECKS,
  FRESHDESK_KIND,
  recentQuery,
  recentUnreadBefore,
} from './freshworks-desk';

// Take it reads the ticket and gives it through these; the page's own tests never reach them.
const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../../../connections/http', () => ({ signedConnectionFetch: net.fetch }));
vi.mock('../../../commit/scope', () => ({ externalEffect: (_name: string, run: () => unknown) => run() }));
beforeEach(() => net.fetch.mockReset());

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'freshdesk', name), 'utf8'));

const TZ = 'Europe/Amsterdam';
// Tuesday 1 December 2026, 10:00 in Amsterdam.
const now = new Date('2026-12-01T09:00:00Z');
const BASE = 'https://example.freshdesk.com';

const answers = (over: Partial<DeskAnswers> = {}): DeskAnswers => ({
  me: fixture('me.json'),
  statuses: fixture('statuses.json'),
  open: fixture('search-open.json'),
  pending: fixture('search-pending.json'),
  other: fixture('search-other.json'),
  unassigned: [fixture('search-unassigned.json')],
  due: [fixture('search-due.json')],
  recent: [fixture('recent.json')],
  firstLate: { total: 0, results: [] },
  firstLateStats: [],
  ...over,
});
const snapshot = (over: Partial<DeskAnswers> = {}): DeskSnapshot =>
  deskSnapshot(answers(over), `${BASE}/`, now, TZ);

const allowAll = (spec: ButtonSpec): ThingPageButton => ({ ...spec, allowed: true });
const input = (s: DeskSnapshot, over: Partial<DeskInput> = {}): DeskInput => ({
  snapshot: s,
  now,
  timeZone: TZ,
  button: allowAll,
  ...over,
});

const liveOf = (i: DeskInput) => {
  const live = deskLive(i);
  if (live.kind !== 'list') throw new Error('no live list');
  return live;
};

describe('What Whombat asks Freshdesk', () => {
  it('searches by state and asks for the open tickets that may be late, quoted and encoded as the API shows', () => {
    const q = deskQueries(now);
    expect(q.unassigned).toBe('status:2 AND agent_id:null');
    expect(q.due).toBe("status:2 AND (priority:>3 OR due_by:<'2026-12-01')");
    expect(q.other([6, 7])).toBe('status:6 OR status:7');
    expect(freshUrl(`${BASE}/`, '/api/v2/search/tickets', { query: quotedQuery(q.unassigned) })).toBe(
      `${BASE}/api/v2/search/tickets?query=%22status%3A2%20AND%20agent_id%3Anull%22`,
    );
  });

  it('lists two weeks of changed tickets, newest made first, with who asked and the first reply', () => {
    const since = recentSince(now, TZ);
    expect(since.toISOString()).toBe('2026-11-17T23:00:00.000Z');
    expect(recentQuery(since, 2)).toEqual({
      updated_since: '2026-11-17T23:00:00Z',
      order_by: 'created_at',
      order_type: 'desc',
      per_page: '100',
      include: 'requester,stats',
      page: '2',
    });
  });

  it('finds the account’s own statuses in the status field', () => {
    expect(customStatuses(fixture('statuses.json'))).toEqual([
      { id: 6, name: 'Waiting on Customer' },
      { id: 7, name: 'Waiting on Third Party' },
    ]);
    expect(customStatuses([])).toEqual([]);
  });
});

describe('Freshdesk’s page', () => {
  it('follows the slots: Needs someone, Tickets and the week', () => {
    const view = deskView(input(snapshot()));
    expect(slotProblems(view)).toEqual([]);
    expect(view.kpis).toEqual([]);
    expect(view.panels.map((p) => p.id)).toEqual(['needs', 'tickets', 'week']);
    for (const p of view.panels) expect(ThingPagePanel.safeParse(p).success).toBe(true);
    expect(view.open).toEqual({ label: 'Open Freshdesk', url: BASE });
    expect(view.facts.map((f) => f.map((p) => p.text).join(''))).toEqual(['12 open tickets', '1 overdue']);
  });

  it('puts urgent first, then late, then high, then nobody on it, longest waiting first', () => {
    const live = liveOf(input(snapshot()));
    expect(live.items.map((i) => i.id)).toEqual([
      'ticket-1041',
      'ticket-1030',
      'ticket-1046',
      'ticket-1044',
      'ticket-1038',
    ]);
    expect(live.meta).toBe('5 tickets · 1 overdue · 2 with nobody on it');
    const [urgent, overdue] = live.items;
    expect(urgent).toMatchObject({
      title: 'Webshop checkout fails',
      detail: 'Sara Mulder · Urgent · First reply 2 h late · Nobody on it',
      tone: 'warn',
      url: `${BASE}/a/tickets/1041`,
    });
    expect(overdue?.detail).toBe('Jan Smit · Overdue by 18 h');
    expect(ThingPagePanel.safeParse(live).success).toBe(true);
  });

  it('offers Take it only on the tickets nobody is on', () => {
    const live = liveOf(input(snapshot()));
    expect(live.items.flatMap((i) => (i.actions ?? []).map((a) => [a.action, a.target, a.label]))).toEqual([
      ['take', '1041', 'Take it'],
      ['take', '1038', 'Take it'],
    ]);
  });

  it('offers no Take it to a service account, a collaborator or the card', () => {
    const as = (type: string) => snapshot({ me: { ...(fixture('me.json') as object), type } });
    for (const type of ['service_account', 'collaborator', 'field_agent'])
      expect(JSON.stringify(deskLive(input(as(type))))).not.toContain('"action"');
    expect(JSON.stringify(deskView(input(snapshot(), { button: undefined })))).not.toContain('"action"');
    expect(canTake(null)).toBe(false);
    expect(canTake({ id: 1, type: 'support_agent', active: false })).toBe(false);
  });

  it('counts tickets by state, nobody on them, overdue, and the week’s new and resolved', () => {
    const inv = deskInventory(input(snapshot()));
    if (inv.kind !== 'list') throw new Error('no inventory');
    expect(inv.items.map((i) => [i.id, i.title, i.right])).toEqual([
      ['open', 'Open', '12'],
      ['pending', 'Pending', '4'],
      ['other', 'Your own statuses', '3'],
      ['unassigned', 'Nobody on it', '2'],
      ['overdue', 'Overdue', '1'],
      ['new', 'New', '6'],
      ['resolved', 'Resolved', '2'],
    ]);
    expect(inv.items.find((i) => i.id === 'other')?.detail).toBe(
      'Waiting on Customer, Waiting on Third Party',
    );
    expect(inv.items.find((i) => i.id === 'new')?.figure?.note).toBe('+2 today');
  });

  it('draws new tickets per day this week with the change on the week before', () => {
    const view = deskView(input(snapshot()));
    const week = view.panels.find((p) => p.id === 'week');
    if (week?.kind !== 'chart') throw new Error('no trend');
    expect(week.series[0]?.values).toEqual([0, 1, 1, 0, 1, 1, 2]);
    expect(week.figure).toEqual({ value: '6', rest: 'new tickets this week' });
    expect(week.stats?.[0]?.[0]?.text).toBe('+100 %');
  });

  it('leaves days before the oldest ticket read without a bar and gives no change when the list was cut short', () => {
    const full = fixture('recent.json') as Record<string, unknown>[];
    // A list of 100 that stops at 27 November: the days before it weren't all read.
    const filler = Array.from({ length: 100 - 4 }, (_, i) => ({
      ...full[0],
      id: 2000 + i,
      created_at: '2026-11-30T20:00:00Z',
    }));
    const cut = [...full.slice(0, 4), ...filler];
    const view = deskView(input(snapshot({ recent: [cut] })));
    const week = view.panels.find((p) => p.id === 'week');
    if (week?.kind !== 'chart') throw new Error('no trend');
    expect(week.series[0]?.values.slice(0, 3)).toEqual([null, null, null]);
    expect(week.stats).toBeUndefined();
    // The late first replies it didn't carry are then searched among those made before the oldest one it read.
    const since = recentSince(now, TZ);
    const before = recentUnreadBefore(recentOf([cut], since), now);
    expect(deskQueries(now).firstLate(since, before)).toContain("created_at:<'2026-11-27'");
  });

  it('gives each late or unattended ticket its own line with an Ignore until it is back to normal', () => {
    const notices = deskNotices(input(snapshot()));
    expect(notices.map((n) => [n.id, n.check, n.subject?.id, n.ignore?.words])).toEqual([
      ['overdue-1030', FRESHDESK_CHECKS.overdue, 'ticket:1030', 'Until it’s resolved.'],
      ['first_reply-1041', FRESHDESK_CHECKS.firstReply, 'ticket:1041', 'Until it’s answered.'],
      ['first_reply-1046', FRESHDESK_CHECKS.firstReply, 'ticket:1046', 'Until it’s answered.'],
      ['urgent_nobody-1041', FRESHDESK_CHECKS.urgentNobody, 'ticket:1041', 'Until someone takes it.'],
    ]);
    expect(notices[0]?.title).toBe('“Refund for a broken kettle” is 18 h overdue');
    expect(notices[0]?.detail).toBe('From Jan Smit.');
    for (const n of notices) {
      expect(n.nature).toBe('you');
      expect(n.ignore?.lifts).toBe('fixed');
      expect(n.link?.kind).toBe('url');
      expect(ThingPageNotice.safeParse(n).success).toBe(true);
    }
  });

  it('shares one line among the tickets after the second', () => {
    const late = Array.from({ length: 5 }, (_, i) => ({
      id: 3000 + i,
      subject: `Order ${i} is late`,
      status: 2,
      priority: 2,
      responder_id: 77,
      created_at: '2026-11-20T09:00:00Z',
      due_by: `2026-11-2${i}T09:00:00Z`,
    }));
    const notices = deskNotices(
      input(snapshot({ due: [{ total: 5, results: late }], recent: null, unassigned: null })),
    );
    const overdue = notices.filter((n) => n.check === FRESHDESK_CHECKS.overdue);
    expect(overdue).toHaveLength(3);
    expect(overdue[2]).toMatchObject({ subject: { id: '+more' }, ignore: { lifts: 'newer' } });
    expect(overdue[2]?.title).toBe('3 more tickets overdue');
  });

  it('starts every check off', () => {
    expect(FRESHDESK_KIND.checks?.map((c) => [c.check, c.startsOn, c.perItem])).toEqual([
      [FRESHDESK_CHECKS.overdue, false, true],
      [FRESHDESK_CHECKS.firstReply, false, true],
      [FRESHDESK_CHECKS.urgentNobody, false, true],
    ]);
    expect(FRESHDESK_KIND.asksFirst).toBe('replies to customers, merges and deletes ask first');
  });

  it('skips a check whose tickets weren’t all read', () => {
    expect(deskSkipped(snapshot())).toEqual([]);
    expect(deskSkipped(snapshot({ due: null }))).toEqual([FRESHDESK_CHECKS.overdue]);
    const capped = { ...(fixture('search-due.json') as object), total: 75 };
    expect(deskSkipped(snapshot({ due: [capped], unassigned: null }))).toEqual([
      FRESHDESK_CHECKS.overdue,
      FRESHDESK_CHECKS.urgentNobody,
    ]);
    expect(deskSkipped(snapshot({ recent: null }))).toEqual([FRESHDESK_CHECKS.firstReply]);
  });

  it('says how many are overdue with “+” when more were due than were read', () => {
    const capped = { ...(fixture('search-due.json') as object), total: 75 };
    const figures = deskFigures(input(snapshot({ due: [capped] })));
    expect(figures.find((k) => k.key === 'overdue')?.value).toBe('1+');
  });

  it('keeps four figures for the card and shows open and overdue', () => {
    const figures = deskFigures(input(snapshot()));
    expect(figures.map((k) => [k.key, k.value])).toEqual([
      ['open', '12'],
      ['overdue', '1'],
      ['unassigned', '2'],
      ['new', '6'],
    ]);
    for (const k of figures) expect(ThingPageKpi.safeParse(k).success).toBe(true);
    const seen = deskSeen(input(snapshot(), { button: undefined }));
    expect(seen.glance.facts?.map((f) => f.label)).toEqual(['Open tickets', 'Overdue']);
    expect(seen.skipped).toBeUndefined();
  });

  it('says in one sentence how the desk is doing', () => {
    expect(deskVerdict(input(snapshot()))).toBe(
      '12 tickets are open in Freshdesk: 1 overdue and 2 with nobody on them.',
    );
    const calm = snapshot({
      open: { total: 3, results: [] },
      unassigned: [{ total: 0, results: [] }],
      due: [{ total: 0, results: [] }],
      recent: null,
    });
    expect(deskVerdict(input(calm))).toBe('Freshdesk is calm: 3 tickets open, none overdue.');
    expect(deskVerdict(input(snapshot({ open: { total: 0, results: [] } })))).toBe(
      'Freshdesk is calm: no tickets are open.',
    );
  });
});

describe('Take it', () => {
  it('gives only a ticket Live offers with the button, to an agent who takes tickets', () => {
    const offer = deskOffer({ snapshot: snapshot(), now });
    expect(takeTarget(offer, '1041')?.subject).toBe('Webshop checkout fails');
    expect(takeTarget(offer, '1030')).toBeNull();
    expect(takeTarget(offer, '9999')).toBeNull();
    expect(takeTarget(offer, 1041)).toBeNull();
    const service = snapshot({ me: { ...(fixture('me.json') as object), type: 'service_account' } });
    expect(takeTarget(deskOffer({ snapshot: service, now }), '1041')).toBeNull();
  });

  it('shows a ticket taken here as taken until the search catches up', () => {
    const at = now.getTime();
    markTaken('con_fd_test', '1041', at);
    const taken = takenOf('con_fd_test', at + 60_000);
    expect([...taken]).toEqual(['1041']);
    const live = liveOf(input(snapshot(), { taken }));
    expect(live.items.find((i) => i.id === 'ticket-1041')?.actions).toBeUndefined();
    expect(deskInventory(input(snapshot(), { taken })).items.find((i) => i.id === 'unassigned')?.right).toBe(
      '1',
    );
    expect(takenOf('con_fd_test', at + 16 * 60_000).size).toBe(0);
  });

  it('refuses a ticket that isn’t on the page any more without asking Freshdesk', async () => {
    const take = takeAction('freshdesk', async () => deskOffer({ snapshot: snapshot(), now }));
    const ctx = { now, timeZone: TZ, row: { id: 'con_fd_stale' } } as unknown as KindActionCtx;
    await expect(take(ctx, { target: '1030' })).rejects.toThrow(/isn’t on Freshdesk’s page any more/);
    expect(net.fetch).not.toHaveBeenCalled();
  });
});

describe('Take it asks Freshdesk first', () => {
  const answer = (status: number, body: unknown) => ({
    status,
    headers: {},
    body: Buffer.from(JSON.stringify(body)),
  });
  const ctx = (id: string) =>
    ({ services: {}, row: { id, baseUrl: BASE }, now, timeZone: TZ }) as unknown as KindActionCtx;
  // The page was read before anyone took 1041 in Freshdesk.
  const take = takeAction('freshdesk', async () => deskOffer({ snapshot: snapshot(), now }));
  const ticket = (over: object) => ({ id: 1041, subject: 'Webshop checkout fails', status: 2, ...over });
  const methods = () => net.fetch.mock.calls.map((c) => [c[2].method, c[2].url]);

  it('leaves a ticket to the agent who took it after the page was read', async () => {
    net.fetch.mockResolvedValueOnce(answer(200, ticket({ responder_id: 88 })));
    await expect(take(ctx('con_fd_taken'), { target: '1041' })).rejects.toThrow(/Someone else took it/);
    expect(methods()).toEqual([['GET', `${BASE}/api/v2/tickets/1041`]]);
    // Not marked as taken here: the page shows the agent who has it once it reads again.
    expect(takenOf('con_fd_taken', now.getTime()).size).toBe(0);
  });

  it('gives it to the key’s agent while nobody is on it still', async () => {
    net.fetch
      .mockResolvedValueOnce(answer(200, ticket({ responder_id: null })))
      .mockResolvedValueOnce(answer(200, ticket({ responder_id: 432 })));
    await expect(take(ctx('con_fd_free'), { target: '1041' })).resolves.toMatchObject({
      everyday: true,
      message: 'It’s yours now in Freshdesk.',
    });
    expect(methods()).toEqual([
      ['GET', `${BASE}/api/v2/tickets/1041`],
      ['PUT', `${BASE}/api/v2/tickets/1041`],
    ]);
    expect(JSON.parse(net.fetch.mock.calls[1]?.[2].body)).toEqual({ responder_id: 432 });
  });

  it('changes nothing when it is the key’s agent’s already', async () => {
    net.fetch.mockResolvedValueOnce(answer(200, ticket({ responder_id: 432 })));
    await expect(take(ctx('con_fd_mine'), { target: '1041' })).resolves.toMatchObject({ unchanged: true });
    expect(methods()).toHaveLength(1);
  });

  it('refuses one deleted or no longer open since, and one it couldn’t check', async () => {
    net.fetch.mockResolvedValueOnce(answer(404, { code: 'not_found' }));
    await expect(take(ctx('con_fd_gone'), { target: '1041' })).rejects.toThrow(/isn’t on Freshdesk’s page/);
    net.fetch.mockResolvedValueOnce(answer(200, ticket({ status: 4, responder_id: null })));
    await expect(take(ctx('con_fd_done'), { target: '1041' })).rejects.toThrow(/isn’t on Freshdesk’s page/);
    net.fetch.mockResolvedValueOnce(answer(429, {}));
    await expect(take(ctx('con_fd_busy'), { target: '1041' })).rejects.toThrow(/didn’t take it/);
    expect(methods().every(([method]) => method === 'GET')).toBe(true);
  });

  it('reads a ticket as either product answers it', () => {
    expect(ticketIn({ id: 7, responder_id: 3 })?.responderId).toBe('3');
    expect(ticketIn({ ticket: { id: 7, responder_id: null } })?.responderId).toBeNull();
  });
});

/** A read through a budget, answering from `route`, with what it asked. */
function reading(route: (path: string, query: Record<string, string>) => unknown, cap?: number) {
  const budget = new ReadBudget(cap);
  const asked: { path: string; query: Record<string, string> }[] = [];
  const get = budgetedGet(budget, async (path, query = {}) => {
    asked.push({ path, query });
    return route(path, query);
  });
  const reader: FreshReader = { get, rarely: (_key, path, query) => optional(get(path, query)) };
  return { budget, asked, reader };
}

/** A busy help desk: every search matches more than a page, the recent list is full both pages. */
function busyDesk(path: string): unknown {
  if (path === '/api/v2/agents/me') return fixture('me.json');
  if (path === '/api/v2/ticket_fields') return fixture('statuses.json');
  if (path === '/api/v2/search/tickets') return { total: 75, results: [] };
  if (path === '/api/v2/tickets')
    return Array.from({ length: 100 }, (_, i) => ({
      id: 5000 + i,
      status: 2,
      created_at: '2026-12-01T08:00:00Z',
    }));
  throw new Error(`not asked for: ${path}`);
}

describe('What one read costs Freshdesk', () => {
  it('counts a credit a request and two more for each embed on a list', () => {
    expect(creditsOf('/api/v2/search/tickets')).toBe(1);
    expect(creditsOf('/api/v2/tickets', recentQuery(now))).toBe(5);
    expect(creditsOf('/api/v2/tickets/990', { include: 'stats' })).toBe(2);
    const budget = new ReadBudget(5);
    budget.take(4);
    expect(() => budget.take(2)).toThrow(OverBudget);
    expect(budget.spent).toBe(4);
  });

  it('stays within its credits on a busy desk', async () => {
    const { budget, asked, reader } = reading(busyDesk);
    await deskAnswers(reader, now, TZ);
    expect(budget.spent).toBe(19);
    expect(budget.spent).toBeLessThanOrEqual(READ_CREDITS);
    expect(asked).toHaveLength(11);
  });

  it('leaves out a later page the budget can’t pay for, and says the list isn’t whole', async () => {
    const { budget, asked, reader } = reading(busyDesk, 13);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    expect(budget.spent).toBeLessThanOrEqual(13);
    expect(asked.filter((r) => r.path === '/api/v2/tickets')).toHaveLength(1);
    expect(s.recent?.whole).toBe(false);
    expect(deskSkipped(s)).toContain(FRESHDESK_CHECKS.firstReply);
  });

  it('keeps the pages read when a later one is refused', async () => {
    const budget = new ReadBudget(1);
    const get = budgetedGet(budget, async () => ({ total: 75, results: [{ id: 1, status: 2 }] }));
    const pages = await searchPages((page) => get('/api/v2/search/tickets', { page: String(page) }), 2);
    expect(pages).toHaveLength(1);
  });
});

describe('Freshdesk’s errors in words', () => {
  it('says busy, refused key, plan without the API and a suspended account plainly', () => {
    const busy = freshProblem('Freshdesk', 429, '');
    expect(busy.message).toBe('Freshdesk is busy right now. Whombat tries again shortly.');
    expect([busy.refused, busy.httpStatus]).toEqual([false, 429]);
    expect(freshProblem('Freshdesk', 401, '{"code":"invalid_credentials"}').refused).toBe(true);
    expect(freshProblem('Freshdesk', 403, '{"code":"require_feature"}').message).toBe(
      'Your Freshdesk plan doesn’t include the API.',
    );
    expect(freshProblem('Freshdesk', 403, '{"code":"account_suspended"}').message).toMatch(/suspended/);
    expect(freshProblem('Freshdesk', 403, '{"code":"access_denied"}').message).toMatch(/may not see tickets/);
  });

  it('says it was busy when a later part of a read got a 429, and keeps what it read', async () => {
    const answers = new Map<string, () => unknown>([
      ['/api/v2/agents/me', () => ({ id: 1 })],
      ['/api/v2/groups', () => Promise.reject(freshProblem('Freshdesk', 404, ''))],
      ['/api/v2/tickets', () => Promise.reject(freshProblem('Freshdesk', 429, ''))],
    ]);
    const { get, busy } = watchBusy(async (path) => (answers.get(path) as () => unknown)());
    expect(await get('/api/v2/agents/me')).toEqual({ id: 1 });
    await expect(get('/api/v2/groups')).rejects.toThrow();
    expect(busy()).toBe(false);
    await expect(get('/api/v2/tickets')).rejects.toThrow(/busy/);
    expect(busy()).toBe(true);
    const view = deskView(input({ ...snapshot(), busy: true }));
    expect(view.problem).toMatch(/^Freshdesk was busy/);
    expect(view.panels.length).toBeGreaterThan(0);
    expect(deskView(input(snapshot())).problem).toBeUndefined();
  });
});

/** Assigned, low, three weeks old and untouched since: its first reply never went out. */
const forgotten = {
  id: 990,
  subject: 'Invoice address is wrong',
  status: 2,
  priority: 1,
  responder_id: 77,
  created_at: '2026-11-07T09:00:00Z',
  updated_at: '2026-11-09T10:00:00Z',
  due_by: '2026-12-08T09:00:00Z',
  fr_due_by: '2026-11-08T09:00:00Z',
};
/** As old, but answered long ago. */
const answered = {
  ...forgotten,
  id: 985,
  subject: 'Where is my order?',
  updated_at: '2026-11-12T10:00:00Z',
  fr_due_by: '2026-11-11T09:00:00Z',
};
const withStats = (t: object, first: string | null) => ({ ...t, stats: { first_responded_at: first } });

/** A list's page as Freshdesk pages `rows` as they are now, by `page` and `per_page`. */
const pageOf = (rows: readonly unknown[], query: Record<string, string>) => {
  const per = Number(query.per_page ?? 100);
  const page = Number(query.page ?? 1);
  return rows.slice((page - 1) * per, page * per);
};
const lateSearch = { total: 2, results: [forgotten, answered] };

describe('First replies on tickets older than the recent list', () => {
  it('asks for open tickets past their first reply’s time that the recent list didn’t carry', () => {
    const since = recentSince(now, TZ);
    expect(deskQueries(now).firstLate(since, null)).toBe(
      "status:2 AND fr_due_by:<'2026-12-01' AND updated_at:<'2026-11-17'",
    );
    expect(deskQueries(now).firstLate(since, new Date('2026-11-28T10:00:00Z'))).toBe(
      "status:2 AND fr_due_by:<'2026-12-01' AND (updated_at:<'2026-11-17' OR created_at:<'2026-11-28')",
    );
  });

  it('gives a forgotten ticket its line, and is sure once each one’s first reply is known', () => {
    const s = snapshot({
      firstLate: lateSearch,
      firstLateStats: [withStats(forgotten, null), withStats(answered, '2026-11-11T08:00:00Z')],
    });
    const late = deskNotices(input(s)).filter((n) => n.check === FRESHDESK_CHECKS.firstReply);
    expect(late.map((n) => n.subject?.id)).toContain('ticket:990');
    expect(late.map((n) => n.subject?.id)).not.toContain('ticket:985');
    expect(liveOf(input(s)).items.map((i) => i.id)).toContain('ticket-990');
    expect(deskSkipped(s)).toEqual([]);
  });

  it('says it couldn’t see them all while one wasn’t read, more matched than a page, or the search failed', () => {
    const partly = snapshot({ firstLate: lateSearch, firstLateStats: [withStats(forgotten, null)] });
    const many = snapshot({
      firstLate: { ...lateSearch, total: 40 },
      firstLateStats: [withStats(forgotten, null), withStats(answered, '2026-11-11T08:00:00Z')],
    });
    for (const s of [partly, many, snapshot({ firstLate: null })])
      expect(deskSkipped(s)).toEqual([FRESHDESK_CHECKS.firstReply]);
  });

  it('reads their stats longest late first, as far as the budget pays', async () => {
    const route = (path: string, query: Record<string, string>) => {
      if (path === '/api/v2/search/tickets')
        return query.query?.includes('fr_due_by') ? lateSearch : { total: 3, results: [] };
      if (path === '/api/v2/tickets') return fixture('recent.json');
      if (path === '/api/v2/tickets/990') return withStats(forgotten, null);
      if (path === '/api/v2/tickets/985') return withStats(answered, '2026-11-11T08:00:00Z');
      return busyDesk(path);
    };
    const all = reading(route);
    const whole = deskSnapshot(await deskAnswers(all.reader, now, TZ), BASE, now, TZ);
    expect(all.asked.filter((r) => r.query.include === 'stats').map((r) => r.path)).toEqual([
      '/api/v2/tickets/990',
      '/api/v2/tickets/985',
    ]);
    expect(deskSkipped(whole)).not.toContain(FRESHDESK_CHECKS.firstReply);
    // Two credits short of the second: the longest late one is read, the other waits for a later read.
    const short = reading(route, all.budget.spent - 2);
    const part = deskSnapshot(await deskAnswers(short.reader, now, TZ), BASE, now, TZ);
    expect(short.asked.filter((r) => r.query.include === 'stats').map((r) => r.path)).toEqual([
      '/api/v2/tickets/990',
    ]);
    expect(deskSkipped(part)).toContain(FRESHDESK_CHECKS.firstReply);
  });

  it('reads none on a busy desk whose budget is spent, and says so', async () => {
    const route = (path: string, query: Record<string, string>) =>
      path === '/api/v2/search/tickets' && query.query?.includes('fr_due_by') ? lateSearch : busyDesk(path);
    const { budget, asked, reader } = reading(route);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    expect(budget.spent).toBeLessThanOrEqual(READ_CREDITS);
    expect(asked.some((r) => r.query.include === 'stats')).toBe(false);
    expect(deskSkipped(s)).toContain(FRESHDESK_CHECKS.firstReply);
  });
});

describe('Tickets read twice in one read', () => {
  const base = { id: 7, subject: 'Printer', status: 2, priority: 2, responder_id: null };
  const one = (raw: object) => {
    const t = ticketIn(raw);
    if (!t) throw new Error('no ticket');
    return t;
  };
  const older = one({
    ...base,
    updated_at: '2026-12-01T08:00:00Z',
    stats: { first_responded_at: null },
  });
  const newer = one({ ...base, responder_id: 77, updated_at: '2026-12-01T08:30:00Z' });

  it('keep the version that changed last, whichever read came first', () => {
    for (const merged of [mergeTickets([older], [newer]), mergeTickets([newer], [older])])
      expect(merged.map((t) => t.responderId)).toEqual(['77']);
  });

  it('keep a first reply that went out, but not an older “no reply yet”', () => {
    expect(mergeTickets([older], [newer])[0]?.firstReplyAt).toBeUndefined();
    const replied = one({
      ...base,
      updated_at: '2026-12-01T08:00:00Z',
      stats: { first_responded_at: '2026-12-01T07:00:00Z' },
    });
    expect(mergeTickets([replied], [newer])[0]?.firstReplyAt).toEqual(new Date('2026-12-01T07:00:00Z'));
    const same = one({ ...base, updated_at: '2026-12-01T08:00:00Z' });
    expect(mergeTickets([same], [older])[0]?.firstReplyAt).toBeNull();
  });
});

describe('First replies past where the recent list stopped', () => {
  // Made a month ago, changed yesterday, never answered: it sits past the two pages of the recent list.
  const hidden = {
    id: 950,
    subject: 'Contract renewal question',
    status: 2,
    priority: 1,
    responder_id: 77,
    created_at: '2026-11-01T09:00:00Z',
    updated_at: '2026-11-30T09:00:00Z',
    fr_due_by: '2026-11-02T09:00:00Z',
  };
  /** More than two pages, newest made first, the second reaching tickets made before the list starts. */
  const listed = Array.from({ length: 250 }, (_, i) => ({
    id: 4000 + i,
    status: 4,
    created_at: new Date(
      Date.parse(i >= 185 ? '2026-11-10T09:00:00Z' : '2026-11-29T09:00:00Z') - i * 60_000,
    ).toISOString(),
    updated_at: '2026-11-30T09:00:00Z',
    stats: { first_responded_at: '2026-11-29T10:00:00Z' },
  }));
  const day = (q: string, field: string) => q.match(new RegExp(`${field}:<'([\\d-]+)'`))?.[1] ?? null;
  /** Freshdesk's search, for the two dates the first-reply search compares. */
  const searchLate = (q: string) => {
    const updated = day(q, 'updated_at');
    const created = day(q, 'created_at');
    const hit =
      (updated !== null && hidden.updated_at.slice(0, 10) <= updated) ||
      (created !== null && hidden.created_at.slice(0, 10) <= created);
    return { total: hit ? 1 : 0, results: hit ? [hidden] : [] };
  };
  const route = (path: string, query: Record<string, string>) => {
    if (path === '/api/v2/search/tickets' && query.query?.includes('fr_due_by'))
      return searchLate(query.query);
    if (path === '/api/v2/tickets') return pageOf(listed, query);
    if (path === '/api/v2/tickets/950') return withStats(hidden, null);
    return busyDesk(path);
  };

  it('finds an older ticket changed lately, and isn’t sure until its first reply is known', async () => {
    const { asked, reader } = reading(route);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    expect(s.recent?.whole).toBe(true);
    expect(s.recent?.ended).toBe(false);
    expect(asked.find((r) => r.query.query?.includes('fr_due_by'))?.query.query).toContain(
      "created_at:<'2026-11-10'",
    );
    // A busy read leaves no credits for its stats: the check says it couldn't see them all.
    expect(deskSkipped(s)).toContain(FRESHDESK_CHECKS.firstReply);
  });

  it('gives it its line once the budget pays for its stats', async () => {
    const { reader } = reading(route, 40);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    const late = deskNotices(input(s)).filter((n) => n.check === FRESHDESK_CHECKS.firstReply);
    expect(late.map((n) => n.subject?.id)).toContain('ticket:950');
    expect(deskSkipped(s)).not.toContain(FRESHDESK_CHECKS.firstReply);
  });
});

describe('The recent list’s pages, one after another', () => {
  // Made a few days ago and never answered: the 101st of the list, the first row of its second page.
  const hidden = {
    id: 3100,
    subject: 'Invoice address wrong',
    status: 2,
    priority: 1,
    responder_id: 77,
    created_at: '2026-11-26T05:00:00Z',
    updated_at: '2026-11-30T09:00:00Z',
    fr_due_by: '2026-11-27T09:00:00Z',
    stats: { first_responded_at: null },
  };
  /** 150 tickets changed lately, newest made first, an hour apart; the 101st is `hidden`. */
  const listed = () =>
    Array.from({ length: 150 }, (_, i) =>
      i === 100
        ? hidden
        : {
            id: 3000 + i,
            status: 4,
            created_at: new Date(Date.UTC(2026, 10, 30, 9) - i * 3_600_000).toISOString(),
            updated_at: '2026-11-30T09:00:00Z',
            stats: { first_responded_at: '2026-11-30T08:00:00Z' },
          },
    );
  const day = (q: string, field: string) => q.match(new RegExp(`${field}:<'([\\d-]+)'`))?.[1] ?? null;
  /** A help desk where `deleted` tickets of the first page go just after it was read. */
  const desk = (deleted: number) => {
    let rows: unknown[] = listed();
    let reads = 0;
    return (path: string, query: Record<string, string>) => {
      if (path === '/api/v2/tickets') {
        const page = pageOf(rows, query);
        if (++reads === 1) rows = rows.slice(deleted);
        return page;
      }
      if (path === '/api/v2/search/tickets' && query.query?.includes('fr_due_by')) {
        const created = day(query.query, 'created_at');
        const hit = created !== null && hidden.created_at.slice(0, 10) <= created;
        return { total: hit ? 1 : 0, results: hit ? [hidden] : [] };
      }
      if (path === `/api/v2/tickets/${hidden.id}`) return hidden;
      return busyDesk(path);
    };
  };
  const lateIds = (s: DeskSnapshot) =>
    deskNotices(input(s))
      .filter((n) => n.check === FRESHDESK_CHECKS.firstReply)
      .map((n) => n.subject?.id);

  it('reads the second page over the first one’s last few rows', () => {
    expect(listBlock(0)).toEqual({ page: 1, perPage: 100, start: 0 });
    const next = listBlock(100);
    expect(next.start).toBeLessThanOrEqual(100 - LIST_OVERLAP);
    expect(next.start + next.perPage).toBeGreaterThan(100);
    expect(next.start).toBe((next.page - 1) * next.perPage);
  });

  it('doesn’t take a ticket made in the same second as the first page’s last as proof the pages join', async () => {
    // 101 tickets made in one second, the second read listing them in another order: its 6 rows are all on the first
    // page, and the 101st is on neither.
    const made = '2026-12-01T08:00:00Z';
    const rows = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, status: 2, created_at: made }));
    const get = async (page: number, perPage: number) => {
      const order = page === 1 ? rows : [...rows].reverse();
      return order.slice((page - 1) * perPage, page * perPage);
    };
    const since = new Date('2026-11-25T00:00:00Z');
    const pages = await listPages(get, 2, since);
    expect(pages).toHaveLength(1);
    expect(recentOf(pages, since).ended).toBe(false);
    // Made a second apart, a row shown again does prove it.
    const apart = rows.map((r, i) => ({
      ...r,
      created_at: new Date(Date.parse(made) - i * 1000).toISOString(),
    }));
    const kept = await listPages(
      async (page, perPage) => apart.slice((page - 1) * perPage, page * perPage),
      2,
      since,
    );
    expect(kept).toHaveLength(2);
    expect(recentOf(kept, since).ended).toBe(true);
  });

  it('takes a page that names no next one as the list’s end, even one that is full', async () => {
    // Exactly 100 tickets made in one second: the first page holds them all, and its `Link` header names no next page.
    const made = '2026-12-01T08:00:00Z';
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, status: 2, created_at: made }));
    const asked: number[] = [];
    const get = async (page: number, perPage: number) => {
      asked.push(page);
      const link =
        page === 1 ? {} : { link: '<https://example.freshdesk.com/api/v2/tickets?page=3>; rel="next"' };
      return withNextPage(rows.slice((page - 1) * perPage, page * perPage), link);
    };
    const since = new Date('2026-11-25T00:00:00Z');
    const pages = await listPages(get, 2, since);
    expect(asked).toEqual([1]);
    expect(nextPageOf(pages[0])).toBe(false);
    expect(recentOf(pages, since).ended).toBe(true);
    expect(
      nextPageOf(withNextPage([], { link: '<https://example.freshdesk.com/x?page=2>; rel="next"' })),
    ).toBe(true);
  });

  it('doesn’t pass by a ticket when one before it goes between the two pages', async () => {
    const { asked, reader } = reading(desk(1), 40);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    expect(asked.filter((r) => r.path === '/api/v2/tickets')).toHaveLength(2);
    expect(s.recent?.ended).toBe(true);
    expect(lateIds(s)).toContain('ticket:3100');
    expect(deskSkipped(s)).not.toContain(FRESHDESK_CHECKS.firstReply);
  });

  it('counts the list as stopped after the first page when the second shows none of its rows', async () => {
    const { asked, reader } = reading(desk(LIST_OVERLAP + 1), 40);
    const s = deskSnapshot(await deskAnswers(reader, now, TZ), BASE, now, TZ);
    expect(asked.filter((r) => r.path === '/api/v2/tickets')).toHaveLength(2);
    expect(s.recent?.ended).toBe(false);
    expect(s.recent?.tickets).toHaveLength(100);
    // The search then reaches back from the first page's oldest ticket, and finds it there.
    expect(asked.find((r) => r.query.query?.includes('fr_due_by'))?.query.query).toContain(
      "created_at:<'2026-11-26'",
    );
    expect(lateIds(s)).toContain('ticket:3100');
  });

  it('doesn’t count a search as whole when its pages disagree or repeat a ticket', () => {
    const rows = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: from + i, status: 2 }));
    expect(
      countedOf([
        { total: 31, results: rows(1, 30) },
        { total: 31, results: rows(31, 1) },
      ]).capped,
    ).toBe(false);
    // A ticket came between the reads: the second page counts one more.
    expect(
      countedOf([
        { total: 31, results: rows(1, 30) },
        { total: 32, results: rows(31, 2) },
      ]).capped,
    ).toBe(true);
    // One went: the second page shows the first one's last again, and the 31st is past both.
    expect(
      countedOf([
        { total: 32, results: rows(1, 30) },
        { total: 32, results: rows(30, 2) },
      ]).capped,
    ).toBe(true);
  });
});
