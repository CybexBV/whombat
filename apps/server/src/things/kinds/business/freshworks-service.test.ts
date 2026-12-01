/**
 * Freshservice's page from documented answers: what Whombat asks, major incidents first in Live with the approvals
 * waiting for the key's agent and Take it on the tickets nobody is on, the service desk's counts, the coming changes,
 * and a major incident's line, which starts on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ThingPageButton, ThingPageKpi, ThingPageNotice, ThingPagePanel } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { slotProblems } from '../slots';
import type { ButtonSpec } from './common';
import { freshProblem, takeTarget } from './freshworks';
import {
  approvalsIn,
  changesPanel,
  comingChanges,
  FRESHSERVICE_CHECKS,
  FRESHSERVICE_KIND,
  type ServiceAnswers,
  type ServiceInput,
  type ServiceSnapshot,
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
  recent: [fixture('recent.json')],
  ticketApprovals: fixture('approvals-ticket.json'),
  changeApprovals: fixture('approvals-change.json'),
  changes: fixture('changes.json'),
  problems: fixture('problems.json'),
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
