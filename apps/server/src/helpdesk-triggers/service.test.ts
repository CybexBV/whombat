/**
 * The help desk poller against a fake Freshdesk and Freshservice (docs/decisions/freshworks.md): the baseline, new
 * tickets, customers' answers (never an agent's reply or a note), the boundary second, forgetting when nothing listens,
 * a 429 and the back-off, the cap per cycle and the request budget. The store is kept in memory, deduplicating on the
 * item's key as the database does.
 */
import type { HelpdeskProduct, HelpdeskTrigger } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { FAKE_AGENT as AGENT, FakeDesk, FAKE_REQUESTER as REQUESTER, seconds } from '../test/fake-helpdesk';
import { deskTime } from './client';
import type { HelpdeskNewItem } from './commands';
import { HelpdeskTriggers } from './service';
import type { HelpdeskCursor, HelpdeskStore, Listened } from './store';

const CON = 'con_desk01';
const START = Date.parse('2026-12-01T09:00:00.000Z');
const created: HelpdeskTrigger = { kind: 'helpdesk', connectionId: CON, event: 'ticket_created' };
const replied: HelpdeskTrigger = { kind: 'helpdesk', connectionId: CON, event: 'requester_replied' };

/** The store as the database keeps it: cursors by connection, items once per key. */
function memoryStore(clock: () => Date) {
  const cursors = new Map<string, HelpdeskCursor>();
  const keys = new Set<string>();
  const signed: HelpdeskNewItem[] = [];
  const state = { listening: new Map<string, Listened>() };
  const store: HelpdeskStore = {
    listened: async () => state.listening,
    forgetOthers: async (keep) => {
      for (const id of cursors.keys()) if (!keep.includes(id)) cursors.delete(id);
    },
    cursor: async (id) => cursors.get(id) ?? null,
    saveCursor: async (row, cursor) => {
      cursors.set(row.id, {
        ...cursor,
        connectionId: row.id,
        burrowId: row.burrowId as string,
        updatedAt: clock(),
      });
    },
    record: async (row, items) => {
      let n = 0;
      for (const item of items) {
        const key = `${row.id}:${item.key}`;
        if (keys.has(key)) continue;
        keys.add(key);
        signed.push(item);
        n++;
      }
      return n;
    },
    prune: async () => {},
  };
  return { store, cursors, signed, state };
}

function setup(product: HelpdeskProduct = 'freshdesk', triggers: HelpdeskTrigger[] = [created, replied]) {
  let now = START;
  const clock = () => new Date(now);
  const desk = new FakeDesk(product, clock);
  const memory = memoryStore(clock);
  const row = {
    id: CON,
    burrowId: 'bur_hq',
    catalogId: product,
    status: 'active',
    baseUrl: `https://acme.${product}.com`,
  } as unknown as CatalogConnectionRow;
  memory.state.listening = new Map([[CON, { row, triggers }]]);
  const maintenance = { paused: false };
  const services = {
    clock,
    maintenance,
    schemaAccess: 'read-write',
    newerAutomations: { helpdeskReady: async () => true },
    log: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    housekeeping: { add: vi.fn(() => () => {}) },
  } as unknown as Services;
  const poller = () => {
    const p = new HelpdeskTriggers(services);
    p.store = memory.store;
    p.fetchFor = () => desk.fetch;
    return p;
  };
  let current = poller();
  return {
    desk,
    memory,
    row,
    maintenance,
    at: (offsetMs: number) => new Date(now + offsetMs),
    advance(ms: number) {
      now += ms;
    },
    /** One pass, waiting for the reads it started. */
    async pass() {
      await current.tick();
      await current.idle();
    },
    /** A restart: a new poller on the same store. */
    restart() {
      current = poller();
    },
    keys: () => memory.signed.map((i) => i.key),
  };
}

describe('the help desk poller', () => {
  it('takes a baseline first, by the help desk’s clock: nothing from before it fires', async () => {
    const s = setup();
    const old = s.desk.open(1, s.at(-10 * 60_000));
    await s.pass();
    expect(s.desk.requests).toHaveLength(1);
    expect(s.memory.cursors.get(CON)?.baselineAt.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    expect(s.memory.signed).toEqual([]);

    // A minute on, the old ticket gets an agent's reply and a new one comes in: only the new one fires.
    s.advance(60_000);
    s.desk.answer(old.id, s.at(-5_000), AGENT, 'We are on it.');
    s.desk.open(2, s.at(-3_000));
    await s.pass();
    expect(s.keys()).toEqual(['created:2']);
  });

  it('signs a new ticket once, with what the customer wrote, also after a restart', async () => {
    const s = setup();
    await s.pass();
    s.advance(60_000);
    s.desk.open(10, s.at(-5_000), { subject: 'Invoice is wrong', priority: 4, groupId: 7 });
    await s.pass();
    expect(s.memory.signed).toEqual([
      {
        key: 'created:10',
        event: 'ticket_created',
        ticketId: '10',
        subject: 'Invoice is wrong',
        requester: 'Noor Jansen',
        priority: 4,
        status: 2,
        ticketType: null,
        groupId: '7',
        groupName: 'Billing',
        excerpt: 'Please help with 10.',
        url: 'https://acme.freshdesk.com/a/tickets/10',
        happenedAt: '2026-12-01T09:00:55.000Z',
      },
    ]);
    // The list carried the text: no read of the ticket itself.
    const list = s.desk.calls('/api/v2/tickets').at(-1);
    expect(list?.searchParams.get('include')).toBe('requester,description,stats');
    expect(list?.searchParams.get('order_by')).toBe('updated_at');
    expect(s.desk.calls('/api/v2/tickets/10')).toEqual([]);

    s.advance(60_000);
    await s.pass();
    s.restart();
    s.advance(60_000);
    await s.pass();
    expect(s.keys()).toEqual(['created:10']);
  });

  it('reads the ticket itself when the list doesn’t carry its text', async () => {
    const s = setup();
    s.desk.listsDescriptions = false;
    await s.pass();
    s.advance(60_000);
    s.desk.open(11, s.at(-5_000));
    await s.pass();
    expect(s.memory.signed[0]).toMatchObject({ key: 'created:11', excerpt: 'Please help with 11.' });
    expect(s.desk.calls('/api/v2/tickets/11')).toHaveLength(1);
  });

  for (const product of ['freshdesk', 'freshservice'] as const)
    it(`fires on a customer’s answer, never on an agent’s reply, a note or the ticket being made (${product})`, async () => {
      const s = setup(product, [replied]);
      s.desk.open(20, s.at(-60 * 60_000));
      await s.pass();
      s.advance(60_000);
      s.desk.answer(20, s.at(-40_000), AGENT, 'Have you tried turning it off?');
      s.desk.answer(20, s.at(-30_000), AGENT, 'Customer seems upset.', true);
      // A private note filed under the customer's name (forwarded by an agent) isn't their answer either.
      s.desk.answer(20, s.at(-25_000), REQUESTER, 'Forwarded: my order number is 123.', true);
      s.desk.answer(20, s.at(-20_000), REQUESTER, 'Yes, still broken.');
      // A new ticket isn't an answer.
      s.desk.open(21, s.at(-10_000));
      await s.pass();
      expect(s.memory.signed).toHaveLength(1);
      expect(s.memory.signed[0]).toMatchObject({
        event: 'requester_replied',
        ticketId: '20',
        excerpt: 'Yes, still broken.',
        happenedAt: '2026-12-01T09:00:40.000Z',
      });
      expect(s.memory.signed[0]?.key).toMatch(/^reply:[0-9]+$/);
      // Only Freshservice, whose stats don't say who answered, reads a new ticket's conversations.
      expect(s.desk.calls('/api/v2/tickets/21/conversations')).toHaveLength(0);
      if (product === 'freshservice') {
        const list = s.desk.calls('/api/v2/tickets').at(-1);
        expect(list?.searchParams.get('order_by')).toBeNull();
        expect(list?.searchParams.get('include')).toBe('requester,stats');
        expect(list?.searchParams.get('workspace_id')).toBe('0');
      }

      // The agent answers again: nothing new from the customer.
      s.advance(60_000);
      s.desk.answer(20, s.at(-5_000), AGENT, 'Sending a new one.');
      await s.pass();
      expect(s.memory.signed).toHaveLength(1);
      // And the customer once more: that fires, once.
      s.advance(60_000);
      s.desk.answer(20, s.at(-5_000), REQUESTER, 'Thanks, it works.');
      await s.pass();
      s.advance(60_000);
      await s.pass();
      expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Yes, still broken.', 'Thanks, it works.']);
    });

  it('reads every Freshservice workspace, and a ticket’s own group and type when a trigger filters on them', async () => {
    const s = setup('freshservice', [{ ...created, groupName: 'HR', ticketType: 'service_request' }]);
    await s.pass();
    s.advance(60_000);
    // A request in another workspace's HR group, and an incident and a Billing request in the main one.
    s.desk.open(60, s.at(-30_000), { workspaceId: 3, groupId: 8, type: 'Service Request' });
    s.desk.open(61, s.at(-20_000), { groupId: 7, type: 'Service Request' });
    s.desk.open(62, s.at(-10_000), { workspaceId: 3, groupId: 8, type: 'Incident' });
    await s.pass();
    expect(s.memory.signed).toMatchObject([
      { key: 'created:60', groupId: '8', groupName: 'HR', ticketType: 'Service Request' },
    ]);
    const list = s.desk.calls('/api/v2/tickets').at(-1);
    expect(list?.searchParams.get('workspace_id')).toBe('0');
    // Each workspace's groups by name, and the tickets' own reads for what the list of every workspace leaves out.
    expect(
      s.desk
        .calls('/api/v2/groups')
        .map((u) => u.searchParams.get('workspace_id'))
        .sort(),
    ).toEqual(['2', '3']);
    for (const id of [60, 61, 62]) expect(s.desk.calls(`/api/v2/tickets/${id}`)).toHaveLength(1);
  });

  it('doesn’t read a ticket’s own group and type when no trigger filters on them', async () => {
    const s = setup('freshservice', [created]);
    await s.pass();
    s.advance(60_000);
    s.desk.open(63, s.at(-10_000), { workspaceId: 3 });
    await s.pass();
    expect(s.keys()).toEqual(['created:63']);
    expect(s.desk.calls('/api/v2/tickets/63')).toEqual([]);
  });

  it('doesn’t read the conversations when Freshdesk’s stats say the customer didn’t answer', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(22, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    s.desk.answer(22, s.at(-5_000), AGENT, 'Done.');
    await s.pass();
    expect(s.desk.calls('/api/v2/tickets/22/conversations')).toEqual([]);
    expect(s.memory.signed).toEqual([]);
  });

  it('signs a ticket the help desk shows late in the same second once, and the ones already signed never again', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    const second = s.at(-1_000);
    s.desk.open(30, second);
    await s.pass();
    expect(s.keys()).toEqual(['created:30']);
    expect(s.memory.cursors.get(CON)?.since.toISOString()).toBe(seconds(second).toISOString());

    // The help desk shows a ticket of that same second only now.
    s.desk.open(31, second);
    s.advance(60_000);
    await s.pass();
    const list = s.desk.calls('/api/v2/tickets').at(-1);
    expect(list?.searchParams.get('updated_since')).toBe(
      deskTime(new Date(seconds(second).getTime() - 2 * 60_000)),
    );
    expect(s.keys()).toEqual(['created:30', 'created:31']);

    s.restart();
    s.advance(60_000);
    await s.pass();
    expect(s.keys()).toEqual(['created:30', 'created:31']);
  });

  it('forgets the cursor when nothing listens, and starts again from a new baseline', async () => {
    const s = setup();
    await s.pass();
    expect(s.memory.cursors.has(CON)).toBe(true);
    const listening = s.memory.state.listening;
    s.memory.state.listening = new Map();
    s.advance(60_000);
    await s.pass();
    expect(s.memory.cursors.has(CON)).toBe(false);

    // A ticket made while nothing listened never fires.
    s.desk.open(40, s.at(-1_000));
    s.advance(30_000);
    s.memory.state.listening = listening;
    const before = s.desk.requests.length;
    await s.pass();
    expect(s.desk.requests.length).toBe(before + 1);
    expect(s.memory.cursors.get(CON)?.baselineAt.getTime()).toBe(s.at(0).getTime());
    s.advance(60_000);
    await s.pass();
    expect(s.memory.signed).toEqual([]);
  });

  it('waits as long as a 429 asks, then backs off from a minute, doubling', async () => {
    const s = setup();
    await s.pass();
    const reads = () => s.desk.requests.length;

    s.advance(60_000);
    s.desk.failures.push({ status: 429, headers: { 'retry-after': '300' } });
    await s.pass();
    expect(s.memory.cursors.get(CON)).toMatchObject({ problemCode: 'rate_limited' });
    const after429 = reads();

    s.advance(60_000);
    await s.pass();
    s.advance(180_000);
    await s.pass();
    expect(reads()).toBe(after429);

    // Five minutes after the 429: read again, and the help desk is down.
    s.advance(60_000);
    s.desk.failures.push({ status: 503 });
    await s.pass();
    expect(reads()).toBe(after429 + 1);
    expect(s.memory.cursors.get(CON)).toMatchObject({ problemCode: 'unreachable' });

    // Backed off twice as long as before: not after one minute, after two.
    s.advance(60_000);
    await s.pass();
    expect(reads()).toBe(after429 + 1);
    s.advance(60_000);
    s.desk.open(50, s.at(-1_000));
    await s.pass();
    expect(reads()).toBe(after429 + 2);
    expect(s.memory.cursors.get(CON)).toMatchObject({ problemCode: null, problem: null });
    expect(s.keys()).toEqual(['created:50']);

    // Healthy again: a read a minute.
    s.advance(60_000);
    await s.pass();
    expect(reads()).toBe(after429 + 3);
  });

  it('signs at most 20 a cycle, oldest first, and the rest the next minute', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    for (let i = 0; i < 25; i++) s.desk.open(100 + i, s.at(-59_000 + i * 1_000));
    await s.pass();
    expect(s.keys()).toEqual(Array.from({ length: 20 }, (_, i) => `created:${100 + i}`));
    s.advance(60_000);
    await s.pass();
    expect(s.keys()).toEqual(Array.from({ length: 25 }, (_, i) => `created:${100 + i}`));
  });

  it('costs one request a quiet minute, keeps to two a minute when busy, and reads nothing while paused', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    for (let i = 0; i < 5; i++) {
      s.advance(60_000);
      await s.pass();
    }
    expect(s.desk.requests).toHaveLength(6);

    // Ten new tickets whose text needs a read each: six requests saved up, then two a minute, always getting on.
    s.desk.listsDescriptions = false;
    s.advance(60_000);
    for (let i = 0; i < 10; i++) s.desk.open(200 + i, s.at(-50_000 + i * 1_000));
    const before = s.desk.requests.length;
    const signed: number[] = [];
    for (let minute = 0; minute < 4; minute++) {
      await s.pass();
      signed.push(s.memory.signed.length);
      s.advance(60_000);
    }
    expect(s.desk.requests.length - before).toBeLessThanOrEqual(6 + 3 * 2);
    expect(signed[0]).toBeGreaterThan(0);
    for (let i = 1; i < signed.length; i++) expect(signed[i]).toBeGreaterThan(signed[i - 1] ?? 0);

    s.maintenance.paused = true;
    const paused = s.desk.requests.length;
    s.advance(60_000);
    await s.pass();
    expect(s.desk.requests.length).toBe(paused);
  });
});
