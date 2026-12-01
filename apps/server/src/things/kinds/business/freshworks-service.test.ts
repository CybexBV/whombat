/**
 * Freshservice's page from documented answers: what Whombat asks, major incidents first in Live with the approvals
 * waiting for the key's agent and Take it on the tickets nobody is on, the service desk's counts, the coming changes,
 * and a major incident's line, which starts on.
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
  type FreshReader,
  type FreshTicket,
  freshProblem,
  mergeTickets,
  READ_CREDITS,
  ReadBudget,
  takeAction,
  takeTarget,
  ticketIn,
} from './freshworks';
import {
  approvalsFor,
  approvalsIn,
  changesPanel,
  comingChanges,
  FRESHSERVICE_CHECKS,
  FRESHSERVICE_KIND,
  majorsKnown,
  type ServiceAnswers,
  type ServiceInput,
  type ServiceSnapshot,
  serviceAnswers,
  serviceCounts,
  serviceFigures,
  serviceInventory,
  serviceLive,
  serviceNotices,
  serviceOffer,
  serviceQueries,
  serviceRecentQuery,
  serviceSeen,
  serviceSkipped,
  serviceSnapshot,
  serviceVerdict,
  serviceView,
} from './freshworks-service';
import { learnMajorsList, majorsListTrusted, majorsQuery } from './freshworks-service-majors';

// Take it reads the ticket and gives it through these; the page's own tests never reach them.
const net = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../../../connections/http', () => ({ signedConnectionFetch: net.fetch }));
vi.mock('../../../commit/scope', () => ({ externalEffect: (_name: string, run: () => unknown) => run() }));
beforeEach(() => net.fetch.mockReset());

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'freshservice', name), 'utf8'));

const TZ = 'Europe/Amsterdam';
// Tuesday 1 December 2026, 10:00 in Amsterdam.
const now = new Date('2026-12-01T09:00:00Z');
const BASE = 'https://example.freshservice.com';

const answers = (over: Partial<ServiceAnswers> = {}): ServiceAnswers => ({
  me: fixture('me.json'),
  unresolved: [fixture('filter-unresolved.json')],
  needs: null,
  majors: null,
  majorsTrusted: false,
  stale: null,
  recent: [fixture('recent.json')],
  ticketApprovals: fixture('approvals-ticket.json'),
  changeApprovals: fixture('approvals-change.json'),
  changes: fixture('changes.json'),
  problems: fixture('problems.json'),
  typed: [],
  ...over,
});
const snapshot = (over: Partial<ServiceAnswers> = {}): ServiceSnapshot =>
  serviceSnapshot(answers(over), BASE, now, TZ);

const allowAll = (spec: ButtonSpec): ThingPageButton => ({ ...spec, allowed: true });
const input = (s: ServiceSnapshot, over: Partial<ServiceInput> = {}): ServiceInput => ({
  snapshot: s,
  now,
  timeZone: TZ,
  button: allowAll,
  ...over,
});

const liveOf = (i: ServiceInput) => {
  const live = serviceLive(i);
  if (live.kind !== 'list') throw new Error('no live list');
  return live;
};

/** The unresolved filter matched more than the two pages read. */
const capped = (): ServiceAnswers['unresolved'] => [
  { ...(fixture('filter-unresolved.json') as object), total: 80 },
];

describe('What Whombat asks Freshservice', () => {
  it('filters unresolved tickets, the open ones that may need someone, and changes not yet carried out', () => {
    const q = serviceQueries(now);
    expect(q.unresolved).toBe('status:2 OR status:3');
    expect(q.needs).toBe("status:2 AND (agent_id:null OR priority:>3 OR due_by:<'2026-12-01')");
    expect(q.changes).toBe('status:<4');
    expect(serviceRecentQuery(new Date('2026-11-17T23:00:00Z'))).toEqual({
      updated_since: '2026-11-17T23:00:00Z',
      order_type: 'desc',
      per_page: '100',
      include: 'requester',
      workspace_id: '0',
    });
  });

  it('keeps only approvals still waiting', () => {
    const answer = {
      approvals: [
        { id: 1, parent_id: 10, approval_status: { id: 0, name: 'requested' } },
        { id: 2, parent_id: 11, approval_status: { id: 1, name: 'approved' } },
      ],
    };
    expect(approvalsIn(answer, 'ticket').map((a) => a.id)).toEqual(['1']);
  });
});

describe('Freshservice’s page', () => {
  it('follows the slots: Needs someone, the service desk, the week, then coming changes', () => {
    const view = serviceView(input(snapshot()));
    expect(slotProblems(view)).toEqual([]);
    expect(view.kpis).toEqual([]);
    expect(view.panels.map((p) => p.id)).toEqual(['needs', 'desk', 'week', 'changes']);
    for (const p of view.panels) expect(ThingPagePanel.safeParse(p).success).toBe(true);
    expect(view.facts.map((f) => f.map((p) => p.text).join(''))).toEqual([
      '3 open incidents',
      '1 major incident',
    ]);
  });

  it('puts the major incident first, then your approvals, then what needs someone', () => {
    const live = liveOf(input(snapshot()));
    expect(live.items.map((i) => i.id)).toEqual([
      'ticket-501',
      'approval-31',
      'approval-44',
      'ticket-498',
      'ticket-495',
      'ticket-490',
    ]);
    expect(live.meta).toBe('1 major incident · 2 approvals for you · 1 overdue · 3 need someone');
    const [major, ticketApproval, changeApproval, overdue] = live.items;
    expect(major).toMatchObject({ tone: 'bad', url: `${BASE}/a/tickets/501` });
    expect(major?.detail).toBe('Lotte Bakker · Major incident · Urgent · Open 2 h');
    expect(ticketApproval).toMatchObject({
      title: 'New monitor for Noor',
      detail: 'Waits for your approval · asked 44 h ago',
      url: `${BASE}/a/tickets/490`,
    });
    expect(ticketApproval?.actions).toBeUndefined();
    expect(changeApproval).toMatchObject({
      title: 'Move the mail server to the new rack',
      url: `${BASE}/a/changes/12`,
    });
    expect(overdue?.detail).toBe('Pieter de Wit · Incident · Overdue by 1 h · Nobody on it');
  });

  it('offers Take it only on the tickets nobody is on', () => {
    const live = liveOf(input(snapshot()));
    expect(live.items.flatMap((i) => (i.actions ?? []).map((a) => [a.action, a.target]))).toEqual([
      ['take', '498'],
      ['take', '490'],
    ]);
    expect(JSON.stringify(serviceView(input(snapshot(), { button: undefined })))).not.toContain('"action"');
    const offer = serviceOffer({ snapshot: snapshot(), now });
    expect(takeTarget(offer, '498')?.subject).toBe('Laptop won’t start');
    expect(takeTarget(offer, '501')).toBeNull();
    expect(takeTarget(offer, '31')).toBeNull();
    const inactive = snapshot({ me: { agent: { id: 9001, active: false } } });
    expect(takeTarget(serviceOffer({ snapshot: inactive, now }), '498')).toBeNull();
  });

  it('counts open incidents and requests, your approvals, this week’s changes and open problems', () => {
    const inv = serviceInventory(input(snapshot()));
    expect(inv.items.map((i) => [i.id, i.right])).toEqual([
      ['incidents', '3'],
      ['requests', '2'],
      ['approvals', '2'],
      ['changes', '2'],
      ['problems', '2'],
    ]);
    expect(inv.items[0]).toMatchObject({ tone: 'bad', detail: '1 major incident among them' });
    expect(serviceCounts(snapshot({ unresolved: capped() })).atLeast).toBe(true);
    expect(serviceInventory(input(snapshot({ unresolved: capped() }))).items[0]?.right).toBe('3+');
  });

  it('counts each ticket the filter read as the newest read of it says it is', () => {
    const t = { id: 70, status: 2, priority: 2, responder_id: 5, created_at: '2026-12-01T07:00:00Z' };
    const s = snapshot({
      unresolved: [{ total: 1, tickets: [{ ...t, type: 'Incident', updated_at: '2026-12-01T08:00:00Z' }] }],
      recent: [{ tickets: [{ ...t, type: 'Service Request', updated_at: '2026-12-01T08:30:00Z' }] }],
    });
    expect(serviceCounts(s)).toMatchObject({ incidents: 0, requests: 1, atLeast: false });
    const resolved = snapshot({
      unresolved: [{ total: 1, tickets: [{ ...t, type: 'Incident', updated_at: '2026-12-01T08:00:00Z' }] }],
      recent: [{ tickets: [{ ...t, status: 4, type: 'Incident', updated_at: '2026-12-01T08:30:00Z' }] }],
    });
    expect(serviceCounts(resolved)).toMatchObject({ incidents: 0, requests: 0 });
  });

  it('shows the approvals someone handed the key’s agent, each once', () => {
    const own = fixture('approvals-ticket.json') as { approvals: { id: number }[] };
    const first = own.approvals[0] as object;
    const handed = { approvals: [first, { ...first, id: 77, parent_id: 491 }], total: 2 };
    const both = approvalsFor(own, handed);
    expect(approvalsIn(both, 'ticket').map((a) => a.id)).toEqual(['31', '77']);
    expect(both).toMatchObject({ total: 2 });
    expect(both).not.toHaveProperty('incomplete');
    expect(approvalsFor(null, null)).toBeNull();
    expect(approvalsFor(own, null)).toMatchObject({ incomplete: true });
    const s = snapshot({ ticketApprovals: both });
    expect(s.approvals?.items.map((a) => a.id)).toContain('77');
    expect(s.approvals?.capped).toBe(false);
    // A part not read leaves the approvals not seen whole.
    expect(serviceSkipped(snapshot({ ticketApprovals: approvalsFor(own, null) }))).toContain(
      FRESHSERVICE_CHECKS.approval,
    );
  });

  it('says it was busy when a part of the read got a 429', () => {
    const view = serviceView(input({ ...snapshot(), busy: true }));
    expect(view.problem).toMatch(/^Freshservice was busy/);
    expect(serviceView(input(snapshot())).problem).toBeUndefined();
  });

  it('lists the changes starting in the next 7 days, soonest first, with a high risk marked', () => {
    expect(comingChanges(input(snapshot())).map((c) => c.id)).toEqual(['13', '12']);
    const panel = changesPanel(input(snapshot()));
    if (panel?.kind !== 'list') throw new Error('no changes');
    expect(panel.items.map((i) => [i.title, i.detail, i.tone])).toEqual([
      ['Update the office Wi-Fi', 'Starts tomorrow 07:00 · Pending release', undefined],
      [
        'Move the mail server to the new rack',
        'Starts Thursday 19:00 · Awaiting approval · High risk',
        'warn',
      ],
    ]);
  });

  it('draws new tickets per day this week', () => {
    const week = serviceView(input(snapshot())).panels.find((p) => p.id === 'week');
    if (week?.kind !== 'chart') throw new Error('no trend');
    expect(week.series[0]?.values).toEqual([1, 1, 0, 1, 1, 1, 1]);
  });

  it('gives the major incident a red line and late incidents and approvals their own', () => {
    const notices = serviceNotices(input(snapshot()));
    expect(notices.map((n) => [n.id, n.tone, n.check, n.subject?.id])).toEqual([
      ['major_incident-501', 'bad', FRESHSERVICE_CHECKS.major, 'ticket:501'],
      ['overdue-498', 'warn', FRESHSERVICE_CHECKS.overdue, 'ticket:498'],
      ['approval-31', 'warn', FRESHSERVICE_CHECKS.approval, 'approval:31'],
      ['approval-44', 'warn', FRESHSERVICE_CHECKS.approval, 'approval:44'],
    ]);
    expect(notices[0]?.title).toBe('Major incident: “Email is down for the whole office”');
    expect(notices[0]?.detail).toBe('Open for 2 h, reported by Lotte Bakker.');
    expect(notices[1]?.detail).toBe('Reported by Pieter de Wit. Nobody is on it.');
    expect(notices[2]?.title).toBe('“New monitor for Noor” waits for your approval');
    for (const n of notices) {
      expect(n.nature).toBe('you');
      expect(n.ignore?.lifts).toBe('fixed');
      expect(ThingPageNotice.safeParse(n).success).toBe(true);
    }
    const view = serviceView(input(snapshot()));
    expect(view.status).toEqual({ status: 'bad', badge: 'A major incident is open' });
    expect(view.verdict).toBe('A major incident is open in Freshservice.');
  });

  it('starts only the major incident’s check on', () => {
    expect(FRESHSERVICE_KIND.checks?.map((c) => [c.check, c.startsOn, c.perItem])).toEqual([
      [FRESHSERVICE_CHECKS.major, true, true],
      [FRESHSERVICE_CHECKS.overdue, false, true],
      [FRESHSERVICE_CHECKS.approval, false, true],
    ]);
    expect(FRESHSERVICE_KIND.asksFirst).toBe('replies, requests, announcements and deletes ask first');
  });

  it('skips a check whose tickets or approvals weren’t all read', () => {
    expect(serviceSkipped(snapshot())).toEqual([]);
    expect(serviceSkipped(snapshot({ unresolved: capped() }))).toEqual([
      FRESHSERVICE_CHECKS.major,
      FRESHSERVICE_CHECKS.overdue,
    ]);
    const needs = [{ total: 0, tickets: [] }];
    expect(serviceSkipped(snapshot({ unresolved: capped(), needs }))).toEqual([FRESHSERVICE_CHECKS.major]);
    expect(serviceSkipped(snapshot({ changeApprovals: null }))).toEqual([FRESHSERVICE_CHECKS.approval]);
  });

  it('reads no approvals while it doesn’t know who the key is', () => {
    const s = snapshot({ me: null, ticketApprovals: null, changeApprovals: null });
    expect(s.approvals).toBeNull();
    expect(serviceSkipped(s)).toEqual([FRESHSERVICE_CHECKS.approval]);
    expect(serviceInventory(input(s)).items.map((i) => i.id)).not.toContain('approvals');
    expect(JSON.stringify(liveOf(input(s)))).not.toContain('"action"');
  });

  it('keeps four figures for the card and shows open and overdue incidents', () => {
    const figures = serviceFigures(input(snapshot()));
    expect(figures.map((k) => [k.key, k.value])).toEqual([
      ['incidents', '3'],
      ['overdue', '1'],
      ['approvals', '2'],
      ['majors', '1'],
    ]);
    for (const k of figures) expect(ThingPageKpi.safeParse(k).success).toBe(true);
    const seen = serviceSeen(input(snapshot(), { button: undefined }));
    expect(seen.glance.facts?.map((f) => f.label)).toEqual(['Open incidents', 'Overdue incidents']);
  });

  it('says calm when nothing is late or waits for you', () => {
    const calm = snapshot({
      unresolved: [
        { total: 1, tickets: [{ id: 7, status: 2, priority: 2, type: 'Incident', responder_id: 5 }] },
      ],
      recent: null,
      ticketApprovals: { approvals: [], total: 0 },
      changeApprovals: { approvals: [], total: 0 },
    });
    expect(serviceVerdict(input(calm))).toBe('Freshservice is calm: 1 incident open, none overdue.');
    expect(serviceNotices(input(calm))).toEqual([]);
    expect(serviceView(input(calm)).status?.status).toBe('ok');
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

/** A busy service desk: 80 unresolved, a full recent list, the major incidents on their own list. */
function busyDesk(path: string, query: Record<string, string>): unknown {
  if (path === '/api/v2/agents/me') return fixture('me.json');
  if (path === '/api/v2/tickets/filter' && query.query?.includes('updated_at'))
    return { total: 0, tickets: [] };
  if (path === '/api/v2/tickets/filter')
    return query.query?.includes('OR status:3')
      ? { ...(fixture('filter-unresolved.json') as object), total: 80 }
      : { total: 2, tickets: [] };
  if (path === '/api/v2/tickets' && query.type) return fixture('list-majors.json');
  if (path === '/api/v2/tickets')
    return Array.from({ length: 100 }, (_, i) => ({ id: 6000 + i, created_at: '2026-12-01T08:00:00Z' }));
  if (path === '/api/v2/approvals')
    return fixture(query.parent === 'change' ? 'approvals-change.json' : 'approvals-ticket.json');
  if (path === '/api/v2/changes') return fixture('changes.json');
  if (path === '/api/v2/problems') return fixture('problems.json');
  throw new Error(`not asked for: ${path}`);
}

describe('Major incidents past the pages read', () => {
  const read = (majors: unknown) =>
    snapshot({ unresolved: capped(), majors, stale: [{ total: 0, tickets: [] }] });

  it('asks for the major incidents of every workspace on a list of their own', () => {
    const q = majorsQuery(now);
    expect(q).toMatchObject({ type: 'Major Incident', workspace_id: '0', per_page: '100' });
    expect(new Date(q.updated_since as string).getTime()).toBeLessThan(now.getTime() - 150 * 86_400_000);
  });

  it('shows an older pending major incident someone is on, and is sure there are no others', () => {
    const s = read(fixture('list-majors.json'));
    expect(majorsKnown(s)).toBe(true);
    expect(serviceSkipped(s)).not.toContain(FRESHSERVICE_CHECKS.major);
    const live = liveOf(input(s));
    expect(live.items.slice(0, 2).map((i) => [i.id, i.tone])).toEqual([
      ['ticket-462', 'bad'],
      ['ticket-501', 'bad'],
    ]);
    // A resolved major incident is no line.
    const majors = serviceNotices(input(s)).filter((n) => n.check === FRESHSERVICE_CHECKS.major);
    expect(majors.map((n) => n.subject?.id)).toEqual(['ticket:462', 'ticket:501']);
    expect(serviceCounts(s).majors).toBe(2);
  });

  it('says it couldn’t tell, never calm, when that list wasn’t read or held too many', () => {
    const full = {
      tickets: Array.from({ length: 100 }, (_, i) => ({ id: 7000 + i, type: 'Major Incident', status: 5 })),
    };
    const calm = (majors: unknown, majorsTrusted = false) =>
      snapshot({
        unresolved: [
          { total: 80, tickets: [{ id: 7, status: 2, priority: 2, type: 'Incident', responder_id: 5 }] },
        ],
        needs: [{ total: 0, tickets: [] }],
        majors,
        majorsTrusted,
        stale: [{ total: 0, tickets: [] }],
        recent: null,
        ticketApprovals: { approvals: [], total: 0 },
        changeApprovals: { approvals: [], total: 0 },
      });
    // An empty answer proves nothing until this connection's list was seen to work.
    for (const s of [calm(null), calm(full), calm({ tickets: [] })]) {
      expect(majorsKnown(s)).toBe(false);
      expect(serviceSkipped(s)).toEqual([FRESHSERVICE_CHECKS.major]);
      expect(serviceVerdict(input(s))).not.toMatch(/calm/);
      expect(serviceVerdict(input(s))).toMatch(/couldn’t tell/);
      expect(serviceFigures(input(s)).find((k) => k.key === 'majors')?.value).toBe('0+');
    }
    expect(serviceVerdict(input(calm({ tickets: [] }, true)))).toMatch(/calm/);
  });

  it('finds a pending major incident nobody changed in half a year, and isn’t sure without that read', () => {
    const old = {
      id: 300,
      subject: 'Badge readers down in the warehouse',
      status: 3,
      priority: 3,
      type: 'Major Incident',
      responder_id: 9002,
      created_at: '2026-03-01T09:00:00Z',
      updated_at: '2026-04-01T09:00:00Z',
    };
    expect(serviceQueries(now).stale).toMatch(/^\(status:2 OR status:3\) AND updated_at:<'2026-06-0\d'$/);
    const s = snapshot({
      unresolved: capped(),
      majors: fixture('list-majors.json'),
      stale: [{ total: 1, tickets: [old] }],
    });
    expect(majorsKnown(s)).toBe(true);
    const lines = serviceNotices(input(s)).filter((n) => n.check === FRESHSERVICE_CHECKS.major);
    expect(lines.map((n) => n.subject?.id)).toContain('ticket:300');
    for (const stale of [null, [{ total: 40, tickets: [old] }]])
      expect(
        majorsKnown(snapshot({ unresolved: capped(), majors: fixture('list-majors.json'), stale })),
      ).toBe(false);
  });

  it('trusts the list once it answered with major incidents only, until it answers with another type', () => {
    const key = 'con_fs_trust:https://example.freshservice.com';
    const shows = (majors: unknown) => read(majors).majors?.shows ?? null;
    learnMajorsList(key, shows({ tickets: [] }));
    expect(majorsListTrusted(key)).toBe(false);
    learnMajorsList(key, shows(fixture('list-majors.json')));
    expect(majorsListTrusted(key)).toBe(true);
    learnMajorsList(key, shows({ tickets: [] }));
    learnMajorsList(key, null);
    // A row without its type tells nothing either way.
    learnMajorsList(key, shows({ tickets: [{ id: 1, status: 2 }] }));
    expect(majorsListTrusted(key)).toBe(true);
    learnMajorsList(key, shows({ tickets: [{ id: 1, type: 'Incident', status: 2 }] }));
    expect(majorsListTrusted(key)).toBe(false);
  });
});

describe('The major incidents’ own list, checked', () => {
  const majorsAnswer = fixture('list-majors.json') as { tickets: Record<string, unknown>[] };
  const read = (majors: unknown) =>
    snapshot({ unresolved: capped(), majors, stale: [{ total: 0, tickets: [] }] });

  it('counts a ticket promoted between two reads as a major incident', () => {
    // The recent list read 498 as an incident; the major incidents' list, read after, has it promoted.
    const promoted = {
      tickets: [
        ...majorsAnswer.tickets,
        {
          id: 498,
          subject: 'Laptop won’t start',
          status: 2,
          priority: 4,
          type: 'Major Incident',
          updated_at: '2026-12-01T08:50:00Z',
        },
      ],
    };
    const s = read(promoted);
    expect(majorsKnown(s)).toBe(true);
    expect(serviceCounts(s).majors).toBe(3);
    const majors = serviceNotices(input(s)).filter((n) => n.check === FRESHSERVICE_CHECKS.major);
    expect(majors.map((n) => n.subject?.id)).toContain('ticket:498');
  });

  it('isn’t sure of an answer that ignored the type or left out a major incident seen elsewhere', () => {
    const unfiltered = { tickets: [...majorsAnswer.tickets, { id: 3001, type: 'Incident', status: 2 }] };
    const without501 = { tickets: majorsAnswer.tickets.filter((t) => t.id !== 501) };
    for (const s of [read(unfiltered), read(without501)]) {
      expect(majorsKnown(s)).toBe(false);
      expect(serviceSkipped(s)).toContain(FRESHSERVICE_CHECKS.major);
    }
    // Only the major ones count from it.
    expect(read(unfiltered).majors?.tickets.map((t) => t.id)).not.toContain('3001');
  });

  it('says it couldn’t tell when Freshservice refuses the list', async () => {
    const refused = (path: string, query: Record<string, string>) => {
      if (query.type) throw freshProblem('Freshservice', 400, '{"code":"invalid_value"}');
      return busyDesk(path, query);
    };
    const { reader } = reading(refused);
    const s = serviceSnapshot(await serviceAnswers(reader, now, TZ), BASE, now, TZ);
    expect(s.majors).toBeNull();
    expect(serviceSkipped(s)).toContain(FRESHSERVICE_CHECKS.major);
    expect(serviceFigures(input(s)).find((k) => k.key === 'majors')?.value).toBe('1+');
  });
});

describe('Major incidents across the two reads that cover them', () => {
  // Pending since spring, and nobody changed it in half a year: until someone edits it during the read.
  const old = {
    id: 300,
    subject: 'Badge readers down in the warehouse',
    status: 3,
    priority: 3,
    type: 'Major Incident',
    responder_id: 9002,
    created_at: '2026-03-01T09:00:00Z',
    updated_at: '2026-04-01T09:00:00Z',
  };
  const day = (q: string) => q.match(/updated_at:<'([\d-]+)'/)?.[1] ?? '';

  it('starts the major incidents’ list a day or more before the day the filter reads up to', () => {
    const upTo = Date.parse(day(serviceQueries(now).stale));
    expect(Date.parse(majorsQuery(now).updated_since as string)).toBeLessThanOrEqual(upTo - 86_400_000);
  });

  it('finds a major incident someone edits between the two reads', async () => {
    let edited: typeof old | null = null;
    const route = (path: string, query: Record<string, string>) => {
      const ticket = edited ?? old;
      const stale = path === '/api/v2/tickets/filter' && query.query?.includes('updated_at');
      const list = path === '/api/v2/tickets' && query.type;
      if (!stale && !list) return busyDesk(path, query);
      // Whichever of the two is read first sees it untouched; the other sees it edited just now.
      edited = { ...old, updated_at: '2026-12-01T08:59:00Z' };
      if (stale) {
        const hit = ticket.updated_at.slice(0, 10) <= day(query.query ?? '');
        return { total: hit ? 1 : 0, tickets: hit ? [ticket] : [] };
      }
      const majors = fixture('list-majors.json') as { tickets: unknown[] };
      const since = query.updated_since ?? '';
      return { tickets: ticket.updated_at >= since ? [...majors.tickets, ticket] : majors.tickets };
    };
    const { reader } = reading(route);
    const s = serviceSnapshot(await serviceAnswers(reader, now, TZ, true), BASE, now, TZ);
    const lines = serviceNotices(input(s)).filter((n) => n.check === FRESHSERVICE_CHECKS.major);
    expect(lines.map((n) => n.subject?.id)).toContain('ticket:300');
    expect(majorsKnown(s)).toBe(true);
  });
});

describe('Tickets read without their type', () => {
  // A read of every workspace returns only the global fields: this one came without its type.
  const untyped = {
    id: 700,
    subject: 'Payroll system down',
    status: 2,
    priority: 4,
    responder_id: 9002,
    created_at: '2026-12-01T07:00:00Z',
    updated_at: '2026-12-01T07:30:00Z',
  };
  const typed = { ticket: { ...untyped, type: 'Major Incident' } };
  const few = {
    total: 2,
    tickets: [{ id: 7, status: 2, priority: 2, type: 'Incident', responder_id: 5 }, untyped],
  };
  const quiet = (path: string, query: Record<string, string>) =>
    path === '/api/v2/tickets/filter'
      ? few
      : path === '/api/v2/tickets'
        ? { tickets: [] }
        : path === '/api/v2/tickets/700'
          ? typed
          : busyDesk(path, query);

  it('isn’t sure there is no major incident while an unresolved ticket’s type is unknown', () => {
    const s = snapshot({ unresolved: [few], recent: null });
    expect(majorsKnown(s)).toBe(false);
    expect(serviceSkipped(s)).toContain(FRESHSERVICE_CHECKS.major);
    expect(serviceVerdict(input(s))).toMatch(/couldn’t tell/);
    // Late and open, it may be an incident: the overdue count isn't sure either.
    const late = snapshot({
      unresolved: [{ ...few, tickets: [{ ...untyped, due_by: '2026-11-30T09:00:00Z' }] }],
    });
    expect(serviceSkipped(late)).toContain(FRESHSERVICE_CHECKS.overdue);
  });

  it('reads such a ticket on its own and counts it once its type is known', async () => {
    const { asked, reader } = reading(quiet);
    const s = serviceSnapshot(await serviceAnswers(reader, now, TZ), BASE, now, TZ);
    expect(asked.some((r) => r.path === '/api/v2/tickets/700')).toBe(true);
    expect(majorsKnown(s)).toBe(true);
    expect(serviceCounts(s).majors).toBe(1);
    const lines = serviceNotices(input(s)).filter((n) => n.check === FRESHSERVICE_CHECKS.major);
    expect(lines.map((n) => n.subject?.id)).toEqual(['ticket:700']);
  });

  it('reaches the rows past those whose type it already knows', async () => {
    // 120 open tickets without their type; the first 100's types are kept from earlier reads.
    const rows = Array.from({ length: 120 }, (_, i) => ({
      ...untyped,
      id: 800 + i,
      created_at: new Date(Date.parse(untyped.created_at) - i * 60_000).toISOString(),
    }));
    const route = (path: string, query: Record<string, string>) =>
      path === '/api/v2/tickets/filter'
        ? { total: 1, tickets: [few.tickets[0]] }
        : path === '/api/v2/tickets' && !query.type
          ? rows.slice(
              (Number(query.page ?? 1) - 1) * Number(query.per_page),
              Number(query.page ?? 1) * Number(query.per_page),
            )
          : path.startsWith('/api/v2/tickets/')
            ? { ticket: { ...rows.find((r) => path.endsWith(`/${r.id}`)), type: 'Incident' } }
            : busyDesk(path, query);
    const { asked, reader } = reading(route);
    const kept = new Map(
      rows
        .slice(0, 100)
        .map((r) => [`type-${r.id}-${Date.parse(r.updated_at)}`, { ticket: { ...r, type: 'Incident' } }]),
    );
    const caching: FreshReader = {
      get: reader.get,
      rarely: async (key, path, query) => (kept.has(key) ? kept.get(key) : reader.rarely(key, path, query)),
    };
    await serviceAnswers(caching, now, TZ);
    expect(asked.some((r) => r.path === '/api/v2/tickets/900')).toBe(true);
  });

  it('stays unsure when the budget can’t pay for that read', async () => {
    const { reader } = reading(quiet, 9);
    const s = serviceSnapshot(await serviceAnswers(reader, now, TZ), BASE, now, TZ);
    expect(majorsKnown(s)).toBe(false);
    // Neither an incident nor a request until its type is known: both counts say “at least”.
    expect(serviceCounts(s)).toMatchObject({ incidents: 1, requests: 0, atLeast: true });
  });

  it('isn’t sure of a busy desk while a row of the major incidents’ reads comes without its type', () => {
    const majors = fixture('list-majors.json') as { tickets: unknown[] };
    const busy = (over: Partial<ServiceAnswers>) =>
      snapshot({
        unresolved: capped(),
        majors,
        majorsTrusted: true,
        stale: [{ total: 0, tickets: [] }],
        ...over,
      });
    for (const s of [
      busy({ majors: { tickets: [...majors.tickets, untyped] } }),
      busy({ stale: [{ total: 1, tickets: [untyped] }] }),
    ]) {
      expect(majorsKnown(s)).toBe(false);
      expect(serviceSkipped(s)).toContain(FRESHSERVICE_CHECKS.major);
    }
    // Its own read tells: one more major incident, and sure again.
    const told = busy({ stale: [{ total: 1, tickets: [untyped] }], typed: [typed] });
    expect(majorsKnown(told)).toBe(true);
    expect(serviceCounts(told).majors).toBe(3);
  });

  it('takes a type only from a read as new as the ticket listed', () => {
    const at = (t: object, updated: string) => ticketIn({ ...t, updated_at: updated }) as FreshTicket;
    const listed = at(untyped, '2026-12-01T07:30:00Z');
    expect(mergeTickets([listed], [at(typed.ticket, '2026-12-01T07:30:00Z')])[0]?.type).toBe(
      'Major Incident',
    );
    expect(mergeTickets([listed], [at(typed.ticket, '2026-11-30T07:30:00Z')])[0]?.type).toBeNull();
  });
});

describe('What one read costs Freshservice', () => {
  it('stays within its credits on a busy desk, the major incidents included', async () => {
    const { budget, asked, reader } = reading(busyDesk);
    const a = await serviceAnswers(reader, now, TZ);
    expect(budget.spent).toBe(18);
    expect(budget.spent).toBeLessThanOrEqual(READ_CREDITS);
    expect(asked).toHaveLength(14);
    expect(asked.filter((r) => r.query.delegatee_id === '9001').map((r) => r.query.parent)).toEqual([
      'ticket',
      'change',
    ]);
    expect(asked.filter((r) => r.query.type === 'Major Incident')).toHaveLength(1);
    expect(majorsKnown(serviceSnapshot(a, BASE, now, TZ))).toBe(true);
  });

  it('reads no major incidents list when every unresolved ticket was read', async () => {
    const quiet = (path: string, query: Record<string, string>) =>
      path === '/api/v2/tickets/filter'
        ? fixture('filter-unresolved.json')
        : path === '/api/v2/tickets'
          ? fixture('recent.json')
          : busyDesk(path, query);
    const { budget, asked, reader } = reading(quiet);
    const a = await serviceAnswers(reader, now, TZ);
    expect(asked.some((r) => r.query.type)).toBe(false);
    expect(budget.spent).toBe(11);
    expect(serviceSkipped(serviceSnapshot(a, BASE, now, TZ))).toEqual([]);
  });

  it('leaves out what the budget can’t pay for, the major incidents asked first', async () => {
    const { budget, asked, reader } = reading(busyDesk, 15);
    const s = serviceSnapshot(await serviceAnswers(reader, now, TZ), BASE, now, TZ);
    expect(budget.spent).toBe(15);
    expect(majorsKnown(s)).toBe(true);
    expect(asked.some((r) => r.query.type === 'Major Incident')).toBe(true);
    expect(s.needs).toBeNull();
    // The approvals handed to the key's agent come after the major incidents, so they aren't read either.
    expect(serviceSkipped(s)).toEqual([FRESHSERVICE_CHECKS.overdue, FRESHSERVICE_CHECKS.approval]);
  });
});

describe('Take it on Freshservice', () => {
  const answer = (status: number, body: unknown) => ({
    status,
    headers: {},
    body: Buffer.from(JSON.stringify(body)),
  });
  const ctx = (id: string) =>
    ({ services: {}, row: { id, baseUrl: BASE }, now, timeZone: TZ }) as unknown as KindActionCtx;
  const take = takeAction('freshservice', async () => serviceOffer({ snapshot: snapshot(), now }));
  const ticket = (over: object) => ({
    ticket: { id: 498, subject: 'Laptop won’t start', status: 2, ...over },
  });

  it('reads the ticket first and leaves it to whoever took it meanwhile', async () => {
    net.fetch.mockResolvedValueOnce(answer(200, ticket({ responder_id: 9002 })));
    await expect(take(ctx('con_fs_taken'), { target: '498' })).rejects.toThrow(/Someone else took it/);
    expect(net.fetch).toHaveBeenCalledTimes(1);
    expect(net.fetch.mock.calls[0]?.[2]).toMatchObject({ method: 'GET', url: `${BASE}/api/v2/tickets/498` });
  });

  it('gives it to the key’s agent while nobody is on it still', async () => {
    net.fetch
      .mockResolvedValueOnce(answer(200, ticket({ responder_id: null })))
      .mockResolvedValueOnce(answer(200, ticket({ responder_id: 9001 })));
    await expect(take(ctx('con_fs_free'), { target: '498' })).resolves.toMatchObject({ everyday: true });
    const put = net.fetch.mock.calls[1]?.[2];
    expect(put).toMatchObject({ method: 'PUT', url: `${BASE}/api/v2/tickets/498` });
    expect(JSON.parse(put.body)).toEqual({ responder_id: 9001 });
  });
});

describe('Freshservice’s errors in words', () => {
  it('says busy and a refused key plainly', () => {
    expect(freshProblem('Freshservice', 429, '').message).toBe(
      'Freshservice is busy right now. Whombat tries again shortly.',
    );
    expect(freshProblem('Freshservice', 401, '').message).toBe(
      'Freshservice didn’t accept the API key. Connect it again with a new key.',
    );
  });
});
