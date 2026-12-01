/**
 * The help desk poller against a fake Freshdesk and Freshservice (docs/decisions/freshworks.md): the baseline from when
 * the automation began listening, new tickets, customers' answers (never an agent's reply or a note, on every page of
 * a thread, also right after the ticket was made, also a second one in the same second), a list that stays put until
 * every page is read and passes by nothing when a ticket is deleted meanwhile, the boundary second, group names past
 * the first page and of the whole account, forgetting when nothing listens, a 429 and the back-off (also across a
 * restart, also on the very first read), the cap per cycle (also on one busy ticket), the budget in API credits, items
 * timed by the box's clock (and none while it can't be told closely), a thread, ticket or group the help desk won't
 * show, copies older than one any read showed (also in an earlier cycle), tickets sharing one time listed in another
 * order, Freshdesk's last page, and what the connection says for a day. The store is kept in memory, deduplicating on
 * the item's key as the database does.
 */
import type { HelpdeskProduct, HelpdeskTrigger } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import {
  FAKE_AGENT as AGENT,
  FakeDesk,
  type FakeTicket,
  FAKE_REQUESTER as REQUESTER,
  SOURCE,
  seconds,
} from '../test/fake-helpdesk';
import { BORROW_MAX, CREDITS_BURST, CREDITS_PER_MINUTE } from './budget';
import { deskTime } from './client';
import type { HelpdeskNewItem } from './commands';
import { nextBlock } from './paging';
import { HelpdeskTriggers } from './service';
import type { HelpdeskCursor, HelpdeskStore, Listened } from './store';
import { helpdeskPollerView } from './views';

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
    known: async (id, wanted) => new Set(wanted.filter((k) => keys.has(`${id}:${k}`))),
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

interface SetupOptions {
  /** When the automation began listening, from the start (default: the start itself). */
  listeningMs?: number;
  /** How far the help desk's clock is behind the box's. */
  deskBehindMs?: number;
}

function setup(
  product: HelpdeskProduct = 'freshdesk',
  triggers: HelpdeskTrigger[] = [created, replied],
  options: SetupOptions = {},
) {
  let now = START;
  const clock = () => new Date(now);
  const desk = new FakeDesk(product, () => new Date(now - (options.deskBehindMs ?? 0)));
  const memory = memoryStore(clock);
  const row = {
    id: CON,
    burrowId: 'bur_hq',
    catalogId: product,
    status: 'active',
    baseUrl: `https://acme.${product}.com`,
  } as unknown as CatalogConnectionRow;
  const listen = (since: Date) => {
    memory.state.listening = new Map([[CON, { row, triggers, since }]]);
  };
  listen(new Date(START + (options.listeningMs ?? 0)));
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
    listen,
    at: (offsetMs: number) => new Date(now + offsetMs),
    /** The help desk's own time, `offsetMs` from now. */
    deskAt: (offsetMs: number) => new Date(now - (options.deskBehindMs ?? 0) + offsetMs),
    advance(ms: number) {
      now += ms;
    },
    /** One pass, waiting for the reads it started. */
    async pass() {
      await current.tick();
      await current.idle();
    },
    /** Passes a minute apart until nothing is left to read, at most `max`. */
    async passes(max: number) {
      for (let i = 0; i < max; i++) {
        now += 60_000;
        await current.tick();
        await current.idle();
      }
    },
    /** A restart: a new poller on the same store. */
    restart() {
      current = poller();
    },
    cursor: () => memory.cursors.get(CON),
    keys: () => memory.signed.map((i) => i.key),
    /** What the poller logged as a warning. */
    warnings: () => (services.log.warn as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[1])),
  };
}

const hasLoneSurrogate = (text: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

describe('the help desk poller', () => {
  it('takes a baseline first, by the help desk’s clock: nothing from before it fires', async () => {
    const s = setup();
    const old = s.desk.open(1, s.at(-10 * 60_000));
    await s.pass();
    expect(s.desk.requests).toHaveLength(1);
    expect(s.cursor()?.baselineAt?.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    expect(s.memory.signed).toEqual([]);

    // A minute on, the old ticket gets an agent's reply and a new one comes in: only the new one fires.
    s.advance(60_000);
    s.desk.answer(old.id, s.at(-5_000), AGENT, 'We are on it.');
    s.desk.open(2, s.at(-3_000));
    await s.pass();
    expect(s.keys()).toEqual(['created:2']);
  });

  it('counts from when the automation began listening, also when the first read fails', async () => {
    const s = setup('freshdesk', [created]);
    // The help desk is down when the automation starts listening; tickets keep coming in.
    s.desk.failures.push({ status: 503 });
    await s.pass();
    expect(s.cursor()).toMatchObject({ baselineAt: null, problemCode: 'unreachable' });
    s.desk.open(1, s.at(-1_000));
    s.desk.open(2, s.at(30_000));
    s.advance(60_000);
    await s.pass();
    expect(s.cursor()?.baselineAt?.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    s.advance(60_000);
    await s.pass();
    // The one from before the listening doesn't fire; the one made while the help desk was down does.
    expect(s.keys()).toEqual(['created:2']);
  });

  it('counts a ticket made in the same second the listening began', async () => {
    const s = setup('freshdesk', [created], { listeningMs: 400 });
    s.advance(400);
    s.desk.open(1, s.at(-1_000));
    // Made 300 ms after the listening began: the help desk says 09:00:00, the same second.
    s.desk.open(2, s.at(300));
    await s.pass();
    expect(s.cursor()?.baselineAt?.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    await s.passes(1);
    expect(s.keys()).toEqual(['created:2']);
  });

  it('measures the help desk’s clock against the box’s for the baseline', async () => {
    const s = setup('freshdesk', [created], { deskBehindMs: 30_000 });
    // Before the listening by the help desk's own clock, which is half a minute behind, and after it.
    s.desk.open(1, s.deskAt(-5_000));
    s.desk.open(2, s.deskAt(2_000));
    await s.pass();
    expect(s.cursor()?.baselineAt?.toISOString()).toBe('2026-12-01T08:59:30.000Z');
    await s.passes(1);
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
        // Made at 09:00:55 by the help desk's clock, which is the box's: never later, at most a second or two early.
        happenedAt: '2026-12-01T09:00:54.000Z',
      },
    ]);
    // The list carried the text: no read of the ticket itself.
    const list = s.desk.calls('/api/v2/tickets').at(-1);
    expect(list?.searchParams.get('include')).toBe('requester,description,stats');
    expect(list?.searchParams.get('order_by')).toBe('updated_at');
    expect(list?.searchParams.get('order_type')).toBe('asc');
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
        happenedAt: '2026-12-01T09:00:39.000Z',
      });
      expect(s.memory.signed[0]?.key).toMatch(/^reply:[0-9]+$/);
      // Freshdesk's stats say nobody answered on the new ticket; Freshservice's don't say, so its conversations do.
      expect(s.desk.calls('/api/v2/tickets/21/conversations')).toHaveLength(product === 'freshdesk' ? 0 : 1);
      if (product === 'freshservice') {
        const list = s.desk.calls('/api/v2/tickets').at(-1);
        expect(list?.searchParams.get('order_by')).toBeNull();
        expect(list?.searchParams.get('order_type')).toBe('asc');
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

  it('counts the requester’s email, portal and social answers, never their note, survey or a forwarded email', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(25, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    const answer = (at: number, body: string, source: number, incoming: boolean) =>
      s.desk.answer(25, s.at(at), REQUESTER, body, { source, incoming });
    answer(-50_000, 'public note', SOURCE.note, false);
    answer(-45_000, 'note from outside', SOURCE.note, true);
    answer(-40_000, 'survey comment', SOURCE.survey, true);
    answer(-35_000, 'forwarded mail', SOURCE.forwarded, true);
    answer(-30_000, 'by email', SOURCE.reply, true);
    answer(-25_000, 'in the portal', SOURCE.portal, false);
    answer(-20_000, 'on Facebook', 7, true);
    await s.pass();
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['by email', 'in the portal', 'on Facebook']);
  });

  it('fires on an answer in the same second the ticket was made (freshservice)', async () => {
    const s = setup('freshservice', [replied]);
    await s.pass();
    s.advance(60_000);
    s.desk.open(26, s.at(-10_000));
    s.desk.answer(26, s.at(-10_000), REQUESTER, 'Forgot to say: it’s urgent.');
    await s.pass();
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Forgot to say: it’s urgent.']);
  });

  for (const product of ['freshdesk', 'freshservice'] as const)
    it(`reads every page of a long thread for the answers on its last (${product})`, async () => {
      const s = setup(product, [replied]);
      s.desk.open(27, s.at(-60 * 60_000));
      for (let i = 0; i < 250; i++) s.desk.answer(27, s.at(-50 * 60_000 + i * 1000), AGENT, `Update ${i}`);
      await s.pass();
      s.advance(60_000);
      s.desk.answer(27, s.at(-5_000), REQUESTER, 'Any news?');
      await s.pass();
      expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Any news?']);
      expect(s.desk.calls('/api/v2/tickets/27/conversations').map((u) => u.searchParams.get('page'))).toEqual(
        ['1', '2', '3'],
      );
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

  it('finds a group by name past the first page of groups, by its id', async () => {
    const s = setup('freshdesk', [{ ...created, groupName: 'Escalations' }]);
    s.desk.groups[2] = Array.from({ length: 150 }, (_, i) => ({ id: 100 + i, name: `Team ${i}` }));
    s.desk.groups[2].push({ id: 300, name: 'Escalations' });
    await s.pass();
    s.advance(60_000);
    s.desk.open(64, s.at(-10_000), { groupId: 300 });
    s.desk.open(65, s.at(-5_000), { groupId: 101 });
    await s.pass();
    expect(s.memory.signed).toMatchObject([{ key: 'created:64', groupName: 'Escalations' }]);
    expect(s.desk.calls('/api/v2/groups').map((u) => u.searchParams.get('page'))).toEqual(['1']);
    expect(s.desk.calls('/api/v2/groups/300')).toHaveLength(1);
    expect(s.desk.calls('/api/v2/groups/101')).toEqual([]);
  });

  it('finds a Freshservice group of the whole account by its id, as no workspace lists it', async () => {
    const s = setup('freshservice', [{ ...created, groupName: 'Service Desk' }]);
    s.desk.accountGroups.push({ id: 40, name: 'Service Desk' });
    await s.pass();
    s.advance(60_000);
    s.desk.open(67, s.at(-10_000), { groupId: 40 });
    await s.pass();
    expect(s.memory.signed).toMatchObject([{ key: 'created:67', groupId: '40', groupName: 'Service Desk' }]);
    expect(s.desk.calls('/api/v2/groups').map((u) => u.searchParams.get('workspace_id'))).toEqual(['2']);
    expect(s.desk.calls('/api/v2/groups/40')).toHaveLength(1);
  });

  it('waits for a group’s name when one listener names the group, also beside one that listens to every group', async () => {
    const s = setup('freshdesk', [created, { ...created, groupName: 'Billing' }]);
    await s.pass();
    s.advance(60_000);
    // A ticket in no group, then one in Billing; the list's embeds cost more than the minute's share.
    s.desk.open(68, s.at(-20_000));
    s.desk.open(69, s.at(-10_000), { groupId: 7 });
    s.desk.charge = (u) =>
      u.pathname === '/api/v2/tickets' && u.searchParams.has('include') ? 35 : undefined;
    await s.pass();
    s.desk.charge = null;
    // The first fires; the second waits for its group's name rather than going without it, so Billing's listener
    // doesn't miss it.
    expect(s.keys()).toEqual(['created:68']);
    expect(s.cursor()?.seen['69']).toBeUndefined();
    await s.passes(3);
    expect(s.memory.signed).toMatchObject([
      { key: 'created:68', groupName: null },
      { key: 'created:69', groupName: 'Billing' },
    ]);
  });

  it('keeps a ticket waiting while its group’s name can’t be read, and fires it once it can', async () => {
    const s = setup('freshdesk', [{ ...created, groupName: 'billing' }]);
    await s.pass();
    s.advance(60_000);
    s.desk.open(66, s.at(-10_000), { groupId: 7 });
    s.desk.failures.push({ status: 503, path: '/api/v2/groups' });
    await s.pass();
    expect(s.memory.signed).toEqual([]);
    expect(s.cursor()).toMatchObject({ problemCode: 'unreachable' });
    expect(s.cursor()?.seen['66']).toBeUndefined();
    await s.passes(2);
    expect(s.keys()).toEqual(['created:66']);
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
    // The next list starts at the help desk's clock when this one was read.
    expect(s.cursor()?.since.toISOString()).toBe(s.at(0).toISOString());

    // The help desk shows a ticket of that same second only now.
    s.desk.open(31, second);
    s.advance(60_000);
    await s.pass();
    const list = s.desk.calls('/api/v2/tickets').at(-1);
    expect(list?.searchParams.get('updated_since')).toBe(
      deskTime(new Date(s.at(-60_000).getTime() - 2 * 60_000)),
    );
    expect(s.keys()).toEqual(['created:30', 'created:31']);

    s.restart();
    s.advance(60_000);
    await s.pass();
    expect(s.keys()).toEqual(['created:30', 'created:31']);
  });

  for (const product of ['freshdesk', 'freshservice'] as const)
    it(`keeps its list until every page is read, so nothing on a later page is passed by (${product})`, async () => {
      const s = setup(product, [created, replied]);
      await s.pass();
      s.advance(60_000);
      // More new tickets than a page holds and a cycle signs: several cycles' work.
      for (let i = 0; i < 130; i++) s.desk.open(1000 + i, s.at(-50_000 + i * 100));
      const since = s.cursor()?.since.toISOString();
      await s.pass();
      expect(s.memory.signed).toHaveLength(20);
      expect(s.cursor()).toMatchObject({ position: 0 });
      expect(s.cursor()?.since.toISOString()).toBe(since);

      // While the poller is busy: the customer answers on a ticket of the second page, then much later on one of the
      // first page already looked at, and an agent changes one of the first.
      s.advance(60_000);
      s.desk.answer(1120, s.at(0), REQUESTER, 'On page two.');
      await s.pass();
      s.advance(5 * 60_000);
      s.desk.touch(1001, s.at(0));
      s.desk.answer(1005, s.at(0), REQUESTER, 'On page one, later.');
      await s.passes(40);

      const made = s.keys().filter((k) => k.startsWith('created:'));
      expect(made).toHaveLength(130);
      expect(new Set(made).size).toBe(130);
      const answers = s.memory.signed.filter((i) => i.event === 'requester_replied').map((i) => i.excerpt);
      expect(answers.sort()).toEqual(['On page one, later.', 'On page two.']);
      // Done: a list of one page again, past the busy minutes.
      expect(s.cursor()).toMatchObject({ position: 0, nextSince: null });
      expect(s.cursor()?.since.getTime()).toBeGreaterThan(s.at(-2 * 60_000).getTime());
    });

  it('forgets the cursor when nothing listens, and starts again from a new baseline', async () => {
    const s = setup();
    await s.pass();
    expect(s.memory.cursors.has(CON)).toBe(true);
    s.memory.state.listening = new Map();
    s.advance(60_000);
    await s.pass();
    expect(s.memory.cursors.has(CON)).toBe(false);

    // A ticket made while nothing listened never fires.
    s.desk.open(40, s.at(-1_000));
    s.advance(30_000);
    s.listen(s.at(0));
    const before = s.desk.requests.length;
    await s.pass();
    expect(s.desk.requests.length).toBe(before + 1);
    expect(s.cursor()?.baselineAt?.getTime()).toBe(s.at(0).getTime());
    s.advance(60_000);
    await s.pass();
    expect(s.memory.signed).toEqual([]);
  });

  it('waits as long as a 429 asks, also after a restart, then backs off from a minute, doubling', async () => {
    const s = setup();
    await s.pass();
    const reads = () => s.desk.requests.length;
    /** A pass, answering whether it read the help desk. */
    const read = async (ms: number) => {
      s.advance(ms);
      const before = reads();
      await s.pass();
      return reads() > before;
    };

    s.desk.failures.push({ status: 429, headers: { 'retry-after': '300' } });
    expect(await read(60_000)).toBe(true);
    expect(s.cursor()).toMatchObject({ problemCode: 'rate_limited' });
    expect(s.cursor()?.waitUntil?.toISOString()).toBe(s.at(300_000).toISOString());

    // A restart doesn't forget the wait.
    s.restart();
    expect(await read(60_000)).toBe(false);
    expect(await read(180_000)).toBe(false);

    // Five minutes after the 429: read again, and the help desk is down, twice.
    s.desk.failures.push({ status: 503 }, { status: 503 });
    expect(await read(60_000)).toBe(true);
    expect(s.cursor()).toMatchObject({ problemCode: 'unreachable' });
    expect(await read(60_000)).toBe(true);

    // Backed off twice as long as before: not after one minute, after two.
    expect(await read(60_000)).toBe(false);
    s.desk.open(50, s.at(59_000));
    expect(await read(60_000)).toBe(true);
    expect(s.cursor()).toMatchObject({ problemCode: null, problem: null, waitUntil: null });
    expect(s.keys()).toEqual(['created:50']);

    // Healthy again: a read a minute.
    expect(await read(60_000)).toBe(true);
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

  it('costs one credit a quiet minute, counts what embeds cost, keeps to the budget when busy, and reads nothing while paused', async () => {
    const s = setup('freshdesk', [created, replied]);
    await s.pass();
    for (let i = 0; i < 5; i++) {
      s.advance(60_000);
      await s.pass();
    }
    expect(s.desk.requests).toHaveLength(6);
    expect(s.desk.credits).toBe(6);

    // Sixty new tickets whose text needs a read each, a few with an answer: thirty credits saved up, then six a minute,
    // always getting on.
    s.desk.listsDescriptions = false;
    s.advance(60_000);
    for (let i = 0; i < 60; i++) s.desk.open(200 + i, s.at(-50_000 + i * 500));
    for (const id of [205, 230, 255]) s.desk.answer(id, s.at(-10_000), REQUESTER, `More about ${id}.`);
    const before = s.desk.credits;
    const signed: number[] = [];
    const minutes = 8;
    for (let minute = 0; minute < minutes; minute++) {
      await s.pass();
      signed.push(s.memory.signed.length);
      s.advance(60_000);
    }
    // At most the saved credits and a minute's share each minute, and what the last cycle borrowed.
    expect(s.desk.credits - before).toBeLessThanOrEqual(
      CREDITS_BURST + minutes * CREDITS_PER_MINUTE + BORROW_MAX,
    );
    expect(signed[0]).toBeGreaterThan(0);
    for (let i = 1; i < signed.length; i++)
      if ((signed[i - 1] ?? 0) < 63) expect(signed[i]).toBeGreaterThan(signed[i - 1] ?? 0);

    s.maintenance.paused = true;
    const paused = s.desk.requests.length;
    s.advance(60_000);
    await s.pass();
    expect(s.desk.requests.length).toBe(paused);
  });

  for (const product of ['freshdesk', 'freshservice'] as const)
    for (const deleted of [1, 51])
      it(`passes by no ticket when ${deleted} before it are deleted between two reads (${product})`, async () => {
        const s = setup(product, [created]);
        await s.pass();
        // The next read comes late (a few minutes, longer than the lists overlap), so a ticket a list passes by now
        // isn't in the next one either. A hundred old tickets changed since fill the first page; two new ones follow.
        s.advance(5 * 60_000);
        for (let i = 0; i < 100; i++) {
          s.desk.open(300 + i, s.at(-2 * 60 * 60_000));
          s.desk.touch(300 + i, s.at(-4 * 60_000 + i * 50));
        }
        s.desk.open(500, s.at(-3 * 60_000));
        s.desk.open(501, s.at(-3 * 60_000 + 1_000));
        // Old ones are deleted after the first page was read, before the next read of the list.
        let reads = 0;
        s.desk.beforeAnswer = (u) => {
          const bare = u.pathname === '/api/v2/tickets' && u.searchParams.has('updated_since');
          if (bare && !u.searchParams.has('include') && ++reads === 2)
            for (let i = 0; i < deleted; i++) s.desk.tickets.delete(300 + i);
        };
        await s.pass();
        await s.passes(2);
        expect(reads).toBeGreaterThanOrEqual(2);
        expect(s.keys().sort()).toEqual(['created:500', 'created:501']);
        if (product === 'freshdesk') {
          // Freshdesk goes on from the first page's last update, never to a second page.
          const lists = s.desk.calls('/api/v2/tickets').filter((u) => u.searchParams.has('updated_since'));
          expect(lists.every((u) => u.searchParams.get('page') === '1')).toBe(true);
        }
      });

  it('passes by no ticket in a run of more than a page changed in one second when one of them is deleted', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    // 102 new tickets, all made (and so last changed) in the same second, a few minutes before the next read.
    s.advance(5 * 60_000);
    for (let i = 0; i < 102; i++) s.desk.open(800 + i, s.at(-4 * 60_000));
    // The first of them is deleted once the list goes on past its first page by position.
    let deletedAt = 0;
    s.desk.beforeAnswer = (u) => {
      if (u.pathname !== '/api/v2/tickets' || u.searchParams.get('page') === '1' || deletedAt) return;
      deletedAt = s.desk.requests.length;
      s.desk.tickets.delete(800);
    };
    await s.pass();
    await s.passes(10);
    expect(deletedAt).toBeGreaterThan(0);
    expect(new Set(s.keys()).size).toBe(102);
    // Each read past the first page overlapped the one before it.
    for (const u of s.desk.calls('/api/v2/tickets')) {
      const page = Number(u.searchParams.get('page'));
      if (page > 1) expect((page - 1) * Number(u.searchParams.get('per_page'))).toBeLessThan(100);
    }
  });

  it('looks at a ticket again when it was read in the second it changed, so a second answer in it fires', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(80, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_100);
    s.desk.answer(80, s.at(0), REQUESTER, 'First.');
    // Read a tenth of a second later, then the customer writes again in that same second.
    s.advance(100);
    await s.pass();
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['First.']);
    s.advance(500);
    s.desk.answer(80, s.at(0), REQUESTER, 'Second, same second.');
    await s.passes(3);
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['First.', 'Second, same second.']);
    // Looked at once more, not every time.
    expect(s.desk.calls('/api/v2/tickets/80/conversations')).toHaveLength(2);
  });

  it('reads a ticket it looks at once more afresh, not from what the list showed earlier in the same pass', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(79, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // In one second: an agent answers, 25 tickets come in, the list is read (the cap leaves the pass unfinished), and
    // then the customer answers.
    s.desk.answer(79, s.at(100), AGENT, 'Looking into it.');
    for (let i = 0; i < 25; i++) s.desk.open(600 + i, s.at(200 + i * 20));
    s.advance(900);
    await s.pass();
    expect(s.keys()).toHaveLength(20);
    s.advance(50);
    s.desk.answer(79, s.at(0), REQUESTER, 'Still broken.');
    await s.passes(2);
    expect(s.keys().filter((k) => k.startsWith('created:'))).toHaveLength(25);
    expect(s.memory.signed.filter((i) => i.event === 'requester_replied').map((i) => i.excerpt)).toEqual([
      'Still broken.',
    ]);
  });

  it('reads again a ticket kept from a read in the second it changed, when the cap left it for later', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(78, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // Twenty new tickets fill the cycle's cap; then, in one second, an agent answers on an older ticket, the list is
    // read (that ticket kept with its stats, but left for the next cycle), and the customer answers too.
    for (let i = 0; i < 20; i++) s.desk.open(700 + i, s.at(-22_000 + i * 1_000));
    s.desk.answer(78, s.at(100), AGENT, 'Looking into it.');
    s.advance(500);
    await s.pass();
    expect(s.keys()).toHaveLength(20);
    s.advance(300);
    s.desk.answer(78, s.at(0), REQUESTER, 'Still broken.');
    await s.passes(2);
    expect(s.memory.signed.filter((i) => i.event === 'requester_replied').map((i) => i.excerpt)).toEqual([
      'Still broken.',
    ]);
  });

  it('reads a thread past its hundredth page, to the last one the help desk shows', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(77, s.at(-6 * 60 * 60_000));
    for (let i = 0; i < 10_050; i++)
      s.desk.answer(77, s.at(-5 * 60 * 60_000 + i * 1000), AGENT, `Update ${i}`);
    await s.pass();
    s.advance(60_000);
    s.desk.answer(77, s.at(-5_000), REQUESTER, 'Any news?');
    for (let minute = 0; minute < 40 && !s.keys().length; minute++) await s.passes(1);
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Any news?']);
    const pages = s.desk
      .calls('/api/v2/tickets/77/conversations')
      .map((u) => Number(u.searchParams.get('page')));
    expect(Math.max(...pages)).toBe(101);
  });

  it('signs a busy ticket’s answers 20 a cycle, each once, going on where it stopped', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(81, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // 45 of the customer's answers between 60 of the agent's: more than a page of the thread, and two cycles' cap.
    for (let i = 0; i < 105; i++)
      s.desk.answer(81, s.at(-58_000 + i * 500), i % 7 < 3 ? REQUESTER : AGENT, `Message ${i}`);
    const counts: number[] = [];
    for (let cycle = 0; cycle < 4; cycle++) {
      await s.pass();
      counts.push(s.memory.signed.length);
      s.advance(60_000);
    }
    expect(counts).toEqual([20, 40, 45, 45]);
    expect(new Set(s.keys()).size).toBe(45);
    expect(s.desk.calls('/api/v2/tickets/81/conversations').map((u) => u.searchParams.get('page'))).toEqual([
      '1',
      '1',
      '1',
      '2',
    ]);
  });

  it('reads a very long thread over several cycles from where it stopped, within the credits', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(82, s.at(-3 * 60 * 60_000));
    for (let i = 0; i < 5000; i++) s.desk.answer(82, s.at(-2 * 60 * 60_000 + i * 1000), AGENT, `Update ${i}`);
    await s.pass();
    s.advance(60_000);
    s.desk.answer(82, s.at(-5_000), REQUESTER, 'Any news?');
    const before = s.desk.credits;
    let minutes = 0;
    while (!s.keys().length && minutes < 30) {
      await s.pass();
      s.advance(60_000);
      minutes++;
    }
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Any news?']);
    // Over more than one cycle, never from the first page again, and within the saved credits, a minute's share each
    // minute and what one cycle may borrow.
    expect(minutes).toBeGreaterThan(1);
    const pages = s.desk
      .calls('/api/v2/tickets/82/conversations')
      .map((u) => Number(u.searchParams.get('page')));
    expect(pages.filter((p) => p === 1)).toHaveLength(1);
    expect(new Set(pages).size).toBe(51);
    expect(pages.length).toBeLessThanOrEqual(51 + minutes);
    expect(s.desk.credits - before).toBeLessThanOrEqual(
      CREDITS_BURST + minutes * CREDITS_PER_MINUTE + BORROW_MAX,
    );
  });

  it('gives each item’s time by the box’s clock when the help desk’s runs behind', async () => {
    const s = setup('freshdesk', [created, replied], { deskBehindMs: 3 * 60_000 });
    s.desk.open(83, s.deskAt(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    s.desk.open(84, s.deskAt(-5_000));
    s.desk.answer(83, s.deskAt(-4_000), REQUESTER, 'Hello?');
    await s.pass();
    // By the box's clock: never later than it was, at most two seconds early.
    const [made, reply] = s.memory.signed.map((i) => Date.parse(i.happenedAt));
    expect(s.keys()[0]).toBe('created:84');
    expect(made).toBeLessThanOrEqual(s.at(-5_000).getTime());
    expect(made).toBeGreaterThanOrEqual(s.at(-7_000).getTime());
    expect(reply).toBeLessThanOrEqual(s.at(-4_000).getTime());
    expect(reply).toBeGreaterThanOrEqual(s.at(-6_000).getTime());
  });

  it('never times an item later than it was when an answer is slow, and keeps the last good measure', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // The answers to reads of the list arrive eight seconds after the help desk wrote them.
    const made85 = s.at(-10_000).getTime();
    s.desk.open(85, new Date(made85));
    s.desk.afterAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets') s.advance(8_000);
    };
    await s.pass();
    s.desk.afterAnswer = null;
    // Then they take eight seconds to reach the help desk.
    s.advance(60_000);
    const made86 = s.at(-10_000).getTime();
    s.desk.open(86, new Date(made86));
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets') s.advance(8_000);
    };
    await s.pass();
    s.desk.beforeAnswer = null;
    // Never later than they were made, at most two seconds early.
    const times = Object.fromEntries(s.memory.signed.map((i) => [i.key, Date.parse(i.happenedAt)]));
    expect(times['created:85']).toBeLessThanOrEqual(made85);
    expect(times['created:85']).toBeGreaterThanOrEqual(made85 - 2_000);
    expect(times['created:86']).toBeLessThanOrEqual(made86);
    expect(times['created:86']).toBeGreaterThanOrEqual(made86 - 2_000);
  });

  it('keeps a 429’s wait from the very first read, also across a restart, and still counts from the listening', async () => {
    const s = setup('freshdesk', [created]);
    s.desk.failures.push({ status: 429, headers: { 'retry-after': '600' } });
    await s.pass();
    expect(s.cursor()).toMatchObject({ baselineAt: null, problemCode: 'rate_limited' });
    expect(s.cursor()?.waitUntil?.toISOString()).toBe(s.at(600_000).toISOString());
    // A ticket comes in while the poller waits; a restart doesn't forget the wait.
    s.desk.open(89, s.at(60_000));
    s.restart();
    const reads = s.desk.requests.length;
    await s.passes(9);
    expect(s.desk.requests.length).toBe(reads);
    await s.passes(1);
    expect(s.cursor()?.baselineAt?.toISOString()).toBe('2026-12-01T09:00:00.000Z');
    await s.passes(1);
    expect(s.keys()).toEqual(['created:89']);
  });

  it('goes on past a thread whose later page the help desk refuses, and signs its answer once it shows', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(90, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // A hundred of the agent's answers, then the customer's on the thread's second page, which the help desk refuses
    // for a while.
    for (let i = 0; i < 100; i++) s.desk.answer(90, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(90, s.at(-5_000), REQUESTER, 'Page two.');
    let refusing = true;
    s.desk.refuse = (u) =>
      refusing && u.pathname === '/api/v2/tickets/90/conversations' && u.searchParams.get('page') === '2'
        ? 400
        : undefined;
    await s.pass();
    // A new ticket the next minute still fires: the list didn't stop at the thread.
    s.advance(60_000);
    s.desk.open(91, s.at(-5_000));
    await s.pass();
    expect(s.keys()).toEqual(['created:91']);
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '90', page: 2 }]);
    // Once the help desk shows the page again, the thread is tried again apart, and its answer signed once.
    refusing = false;
    await s.passes(6);
    expect(s.memory.signed.filter((i) => i.event === 'requester_replied').map((i) => i.excerpt)).toEqual([
      'Page two.',
    ]);
    expect(s.cursor()?.retries).toEqual([]);
  });

  it('gives a thread the help desk keeps refusing up after five tries, backing off, and says so', async () => {
    const s = setup('freshdesk', [replied]);
    s.desk.open(92, s.at(-60 * 60_000));
    s.desk.open(93, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    for (let i = 0; i < 100; i++) s.desk.answer(92, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(92, s.at(-5_000), REQUESTER, 'Page two.');
    s.desk.refuse = (u) =>
      u.pathname === '/api/v2/tickets/92/conversations' && u.searchParams.get('page') === '2'
        ? 404
        : undefined;
    await s.passes(10);
    // Meanwhile the list goes on: another customer's answer fires.
    s.desk.answer(93, s.at(-5_000), REQUESTER, 'Another question.');
    await s.passes(80);
    const tries = s.desk
      .calls('/api/v2/tickets/92/conversations')
      .filter((u) => u.searchParams.get('page') === '2');
    expect(tries).toHaveLength(5);
    expect(s.cursor()?.retries).toEqual([]);
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Another question.']);
    expect(s.warnings().some((w) => w.includes('ticket 92'))).toBe(true);
  });

  it('reads no page past one the help desk shows no next page for, also when that page is full', async () => {
    const s = setup('freshdesk', [replied]);
    for (let i = 0; i < 100; i++) s.desk.open(1200 + i, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // Exactly a hundred tickets change, one of them with a thread of exactly a hundred, the customer's answer last.
    for (let i = 1; i < 100; i++) s.desk.touch(1200 + i, s.at(-30_000 + i * 100));
    for (let i = 0; i < 99; i++) s.desk.answer(1200, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(1200, s.at(-40_000), REQUESTER, 'The last one.');
    const bare = () =>
      s.desk
        .calls('/api/v2/tickets')
        .filter((u) => u.searchParams.has('updated_since') && !u.searchParams.has('include')).length;
    const before = bare();
    await s.pass();
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['The last one.']);
    expect(bare() - before).toBe(1);
    expect(s.desk.calls('/api/v2/tickets/1200/conversations').map((u) => u.searchParams.get('page'))).toEqual(
      ['1'],
    );
  });

  it('gets on through a Freshservice read of tickets older than the two thousand it remembers', async () => {
    const s = setup('freshservice', [replied]);
    for (let i = 0; i < 60; i++) s.desk.open(1300 + i, s.at(-60 * 60_000 + i * 1000));
    await s.pass();
    s.advance(60_000);
    // Sixty old tickets change, each needing a read of its conversations (Freshservice's stats don't say who answered),
    // and two thousand others the poller remembers changed after them.
    for (let i = 0; i < 60; i++) s.desk.touch(1300 + i, s.at(-50_000 + i * 100));
    const cursor = s.cursor();
    if (!cursor) throw new Error('no cursor');
    const later = s.at(-1_000).toISOString();
    cursor.seen = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [String(90_000 + i), later]));
    // The list is read to its end, each of them looked at once: none forgotten before the list went past it.
    let minutes = 0;
    do {
      await s.passes(1);
      minutes++;
    } while (s.cursor()?.nextSince && minutes < 30);
    expect(s.cursor()).toMatchObject({ position: 0, nextSince: null });
    for (let i = 0; i < 60; i++)
      expect(s.desk.calls(`/api/v2/tickets/${1300 + i}/conversations`)).toHaveLength(1);
  });

  it('signs nothing while it can’t tell the help desk’s clock closely, then times the item right', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // After a restart, the reads of the list take eight seconds to reach the help desk.
    s.restart();
    const made = s.at(-10_000).getTime();
    s.desk.open(95, new Date(made));
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets') s.advance(8_000);
    };
    await s.pass();
    expect(s.keys()).toEqual([]);
    expect(s.cursor()?.problemCode).toBe('clock');
    s.desk.beforeAnswer = null;
    await s.passes(1);
    expect(s.keys()).toEqual(['created:95']);
    const at = Date.parse(s.memory.signed[0]?.happenedAt ?? '');
    expect(at).toBeLessThanOrEqual(made);
    expect(at).toBeGreaterThanOrEqual(made - 2_000);
  });

  for (const product of ['freshdesk', 'freshservice'] as const)
    it(`passes by no ticket of a run sharing one time when the help desk lists them in another order (${product})`, async () => {
      const s = setup(product, [created]);
      await s.pass();
      s.advance(5 * 60_000);
      // 101 new tickets made (and so last changed) in the same second, a few minutes before the read.
      for (let i = 0; i < 101; i++) s.desk.open(1001 + i, s.at(-4 * 60_000));
      // Once the list goes on past its first page by position, the help desk lists them the other way round.
      s.desk.beforeAnswer = (u) => {
        if (u.pathname === '/api/v2/tickets' && u.searchParams.get('page') !== '1')
          s.desk.tieOrder = (a, b) => b.id - a.id;
      };
      await s.passes(10);
      expect(new Set(s.keys()).size).toBe(101);
    });

  it('reads again from the first of a read’s last tickets that share one time, as their order may change', async () => {
    const s = setup('freshservice', [created]);
    await s.pass();
    s.advance(5 * 60_000);
    // Eighty tickets made a second apart, then forty in one second: a run across the end of the first read.
    for (let i = 0; i < 80; i++) s.desk.open(2001 + i, s.at(-4 * 60_000 + i * 1000));
    for (let i = 0; i < 40; i++) s.desk.open(2101 + i, s.at(-2 * 60_000));
    // After the first page, the help desk lists that run the other way round.
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets' && u.searchParams.get('page') !== '1')
        s.desk.tieOrder = (a, b) => b.id - a.id;
    };
    await s.passes(10);
    expect(new Set(s.keys()).size).toBe(120);
  });

  it('chooses reads within the last page Freshdesk shows', () => {
    const block = nextBlock(26_362, 300);
    expect(block?.page).toBeLessThanOrEqual(300);
    expect(block?.start).toBeLessThanOrEqual(26_352);
    expect((block?.start ?? 0) + (block?.perPage ?? 0)).toBeGreaterThan(26_362);
    expect(nextBlock(30_000, 300)).toBeNull();
  });

  it('goes on from the next second when a run is longer than Freshdesk shows, and says some were passed by', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // The poller is at the end of the 30,000 tickets Freshdesk shows of a run that all changed in one second.
    const run = new Date(Math.floor(s.at(-90_000).getTime() / 1000) * 1000);
    const cursor = s.cursor();
    if (!cursor) throw new Error('no cursor');
    Object.assign(cursor, { nextSince: s.at(-60_000), listSince: run, position: 30_000, anchors: {} });
    s.desk.open(96, s.at(-5_000));
    await s.pass();
    expect(s.keys()).toEqual(['created:96']);
    expect(s.cursor()).toMatchObject({ noticeCode: 'incomplete', problemCode: null });
    const pages = s.desk.calls('/api/v2/tickets').map((u) => Number(u.searchParams.get('page') ?? 1));
    expect(Math.max(...pages)).toBeLessThanOrEqual(300);
  });

  it('goes on without the proof when every page lists tickets of one time in another order, and says so', async () => {
    const s = setup('freshservice', [created]);
    for (let i = 0; i < 300; i++) s.desk.open(3001 + i, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // Three hundred old tickets made in the same second all change, then a new one comes in; the first page lists the
    // three hundred one way, every later page the other, so no read shows a ticket of the one before it.
    for (let i = 0; i < 300; i++) s.desk.touch(3001 + i, s.at(-50_000));
    s.desk.open(3400, s.at(-5_000));
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets')
        s.desk.tieOrder = u.searchParams.get('page') === '1' ? (a, b) => a.id - b.id : (a, b) => b.id - a.id;
    };
    await s.passes(20);
    expect(s.keys()).toEqual(['created:3400']);
    expect(s.cursor()).toMatchObject({ position: 0, nextSince: null, restarts: 0 });
    expect(s.warnings().length).toBeGreaterThan(0);
  });

  it('reads within Freshdesk’s last page as far as any reads that overlap can reach', () => {
    let position = 0;
    for (let block = nextBlock(0, 300); block; block = nextBlock(position, 300)) {
      expect(block.page).toBeLessThanOrEqual(300);
      if (position > 0) expect(block.start).toBeLessThanOrEqual(position - 10);
      position = block.start + block.perPage;
    }
    // Page 300 starts at the 29,900th ticket: from anywhere up to here, no read that overlaps goes further.
    expect(position).toBe(29_008);
    for (let p = 1; p <= position; p++) {
      const block = nextBlock(p, 300);
      expect((block?.start ?? 0) + (block?.perPage ?? 0)).toBeLessThanOrEqual(position);
    }
  });

  it('keeps a ticket apart when the key is refused it, and goes on with the rest', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(98, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    s.desk.answer(98, s.at(-5_000), REQUESTER, 'Can you see this?');
    // The ticket moved to a group the key's agent can't see.
    s.desk.refuse = (u) => (u.pathname.startsWith('/api/v2/tickets/98') ? 403 : undefined);
    await s.pass();
    expect(s.cursor()).toMatchObject({ problemCode: null, retries: [{ ticketId: '98', tries: 1 }] });
    // The next minute a new ticket still fires, and the connection isn't backed off.
    s.advance(60_000);
    s.desk.open(99, s.at(-5_000));
    await s.pass();
    expect(s.keys()).toEqual(['created:99']);
    expect(s.cursor()?.succeededAt?.getTime()).toBe(s.at(0).getTime());
    // Tried again apart, backing off, and given up after five tries in all.
    await s.passes(90);
    const tries = s.desk.requests.filter((u) => u.pathname.startsWith('/api/v2/tickets/98'));
    expect(tries).toHaveLength(5);
    expect(s.cursor()?.retries).toEqual([]);
    expect(s.warnings().some((w) => w.includes('ticket 98'))).toBe(true);
  });

  it('gives a ticket kept apart its turn first, also while new tickets fill every cycle', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(90, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    for (let i = 0; i < 100; i++) s.desk.answer(90, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(90, s.at(-5_000), REQUESTER, 'Page two.');
    let refusing = true;
    s.desk.refuse = (u) =>
      refusing && u.pathname === '/api/v2/tickets/90/conversations' && u.searchParams.get('page') === '2'
        ? 400
        : undefined;
    await s.pass();
    expect(s.cursor()?.retries).toHaveLength(1);
    refusing = false;
    // From now on more new tickets come in each minute than a cycle signs.
    let next = 5000;
    for (let minute = 0; minute < 10; minute++) {
      s.advance(60_000);
      for (let i = 0; i < 25; i++) s.desk.open(next++, s.at(-30_000 + i * 100));
      await s.pass();
    }
    expect(s.memory.signed.filter((i) => i.event === 'requester_replied').map((i) => i.excerpt)).toEqual([
      'Page two.',
    ]);
  });

  it('takes no baseline until it can tell the help desk’s clock, then counts from when the listening began', async () => {
    const s = setup('freshdesk', [created], { deskBehindMs: 60_000 });
    // The first small read comes back without its time.
    let undated = 1;
    s.desk.undated = (u) => u.searchParams.get('per_page') === '1' && undated-- > 0;
    await s.pass();
    expect(s.cursor()).toMatchObject({ baselineAt: null, problemCode: 'clock' });
    // Half a minute after the listening began, by the box's clock, a ticket comes in.
    s.advance(30_000);
    s.desk.open(97, s.deskAt(0));
    await s.passes(2);
    expect(s.cursor()?.baselineAt?.toISOString()).toBe(new Date(START - 60_000).toISOString());
    expect(s.keys()).toEqual(['created:97']);
  });

  it('counts the day without a read that worked by the box’s clock, not the help desk’s', async () => {
    const s = setup('freshdesk', [created], { deskBehindMs: 90_000 });
    await s.pass();
    expect(s.cursor()?.baselineAt?.toISOString()).toBe(new Date(START - 90_000).toISOString());
    // From the start every read of the list fails, and a ticket comes in meanwhile.
    let failing = true;
    s.desk.refuse = (u) => (failing && u.searchParams.has('updated_since') ? 500 : undefined);
    await s.passes(10);
    s.desk.open(79, s.deskAt(-5_000));
    await s.passes(50);
    expect(s.cursor()).toMatchObject({ problemCode: 'unreachable', succeededAt: null });
    // A minute short of a day after the baseline, by the box's clock, the list can be read again: the ticket fires.
    failing = false;
    s.advance(START + 24 * 60 * 60_000 - 2 * 60_000 - s.at(0).getTime());
    await s.passes(1);
    expect(s.keys()).toEqual(['created:79']);
  });

  it('reads a ticket on its own when the read with embeds lists others of the same time in its place', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(5 * 60_000);
    // 101 new tickets made in the same second; the reads with embeds list them the other way round, so their first page
    // never shows the first ticket of the bare read's.
    for (let i = 0; i < 101; i++) s.desk.open(4001 + i, s.at(-4 * 60_000));
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets')
        s.desk.tieOrder = u.searchParams.has('include') ? (a, b) => b.id - a.id : (a, b) => a.id - b.id;
    };
    await s.passes(15);
    expect(new Set(s.keys()).size).toBe(101);
    expect(s.desk.calls('/api/v2/tickets/4001')).toHaveLength(1);
    expect(s.cursor()).toMatchObject({ position: 0, nextSince: null });
  });

  it('reads the list once more when a pass that checks tickets of one time goes on without proof', async () => {
    const s = setup('freshservice', [created]);
    await s.pass();
    s.advance(5 * 60_000);
    // Three hundred new tickets made in the same second. Until the list was read to its end twice, its first page lists
    // them one way and every later page the other; from then on every page the same way.
    for (let i = 0; i < 300; i++) s.desk.open(3001 + i, s.at(-4 * 60_000));
    let ends = 0;
    s.desk.beforeAnswer = (u) => {
      if (
        u.pathname !== '/api/v2/tickets' ||
        u.searchParams.has('include') ||
        !u.searchParams.has('updated_since')
      )
        return;
      const page = Number(u.searchParams.get('page'));
      s.desk.tieOrder = page === 1 && ends < 2 ? (a, b) => a.id - b.id : (a, b) => b.id - a.id;
      if (page * Number(u.searchParams.get('per_page')) >= 300) ends++;
    };
    await s.passes(40);
    expect(new Set(s.keys()).size).toBe(300);
    expect(s.cursor()).toMatchObject({ position: 0, nextSince: null });
  });

  it('tells the help desk’s clock by its smallest read when the list is slow, and counts no cycle that can’t sign as worked', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    await s.pass();
    const worked = s.cursor()?.succeededAt?.getTime();
    // After a restart every read takes eight seconds to reach the help desk: nothing can be signed.
    s.restart();
    let slow = (_: URL) => true;
    s.desk.beforeAnswer = (u) => {
      if (u.pathname === '/api/v2/tickets' && slow(u)) s.advance(8_000);
    };
    await s.passes(3);
    expect(s.cursor()?.problemCode).toBe('clock');
    expect(s.cursor()?.succeededAt?.getTime()).toBe(worked);
    // Then only the reads of the list are slow: the smallest read tells the clock, and the new ticket is timed right.
    slow = (u) => u.searchParams.has('updated_since');
    const made = s.at(50_000).getTime();
    s.desk.open(95, new Date(made));
    await s.passes(1);
    expect(s.keys()).toEqual(['created:95']);
    const at = Date.parse(s.memory.signed[0]?.happenedAt ?? '');
    expect(at).toBeLessThanOrEqual(made);
    expect(at).toBeGreaterThanOrEqual(made - 2_000);
    expect(s.cursor()).toMatchObject({ problemCode: null });
    expect(s.cursor()?.succeededAt?.getTime()).toBeGreaterThan(worked ?? 0);
  });

  it('keeps saying for a day that tickets may have been passed by, also through a failed read', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // At the end of the 30,000 tickets Freshdesk shows of a run that all changed in one second.
    const runEnd = () => {
      const cursor = s.cursor();
      if (!cursor) throw new Error('no cursor');
      const run = new Date(Math.floor(s.at(-90_000).getTime() / 1000) * 1000);
      Object.assign(cursor, { nextSince: s.at(-60_000), listSince: run, position: 30_000, anchors: {} });
    };
    runEnd();
    await s.pass();
    const said = s.cursor()?.notice;
    expect(s.cursor()?.noticeCode).toBe('incomplete');
    for (const ms of [60_000, 12 * 60 * 60_000]) {
      s.advance(ms);
      await s.pass();
      expect(s.cursor()).toMatchObject({ noticeCode: 'incomplete', notice: said, problemCode: null });
    }
    s.advance(12 * 60 * 60_000);
    await s.pass();
    expect(s.cursor()).toMatchObject({ noticeCode: null, notice: null, problemCode: null });
    // Said again; a failed read meanwhile is the current problem, and the notice is still there after it.
    s.advance(60_000);
    runEnd();
    await s.pass();
    expect(s.cursor()?.noticeCode).toBe('incomplete');
    s.desk.failures.push({ status: 500 });
    await s.passes(1);
    expect(s.cursor()).toMatchObject({ problemCode: 'unreachable', noticeCode: 'incomplete' });
    await s.passes(2);
    expect(s.cursor()).toMatchObject({ problemCode: null, noticeCode: 'incomplete' });
  });

  it('keeps saying for a day that tickets may have been passed by, also through a clock it can’t tell', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // At the end of the 30,000 tickets Freshdesk shows of a run that all changed in one second.
    const cursor = s.cursor();
    if (!cursor) throw new Error('no cursor');
    const run = new Date(Math.floor(s.at(-90_000).getTime() / 1000) * 1000);
    Object.assign(cursor, { nextSince: s.at(-60_000), listSince: run, position: 30_000, anchors: {} });
    await s.pass();
    const shown = () => helpdeskPollerView(s.cursor() as HelpdeskCursor, 'active', s.at(0)).code;
    expect(shown()).toBe('incomplete');
    // After a restart every read is slow for a while, so the help desk's clock can't be told; then it can again.
    s.restart();
    let slow = true;
    s.desk.beforeAnswer = (u) => {
      if (slow && u.pathname === '/api/v2/tickets') s.advance(8_000);
    };
    await s.passes(3);
    expect(shown()).toBe('clock');
    slow = false;
    await s.passes(2);
    expect(s.cursor()?.problemCode).toBeNull();
    expect(shown()).toBe('incomplete');
  });

  it('takes a refused key as the connection’s problem, also when it was refused one ticket’s answers', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(98, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    s.desk.answer(98, s.at(-5_000), REQUESTER, 'Can you see this?');
    s.desk.refuse = (u) => (u.pathname === '/api/v2/tickets/98/conversations' ? 401 : undefined);
    await s.pass();
    expect(s.cursor()).toMatchObject({ problemCode: 'refused', retries: [] });
    expect(s.cursor()?.waitUntil?.getTime()).toBeGreaterThan(s.at(0).getTime());
    // Once the key works again, the answer fires.
    s.desk.refuse = null;
    await s.passes(3);
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Can you see this?']);
  });

  it('says the key may not be allowed to read tickets when the help desk refuses it several', async () => {
    const s = setup('freshdesk', [replied]);
    for (const id of [81, 82, 83]) s.desk.open(id, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    for (const id of [81, 82, 83]) s.desk.answer(id, s.at(-5_000), REQUESTER, `Question ${id}`);
    s.desk.refuse = (u) => (/^\/api\/v2\/tickets\/8[123]\/conversations$/.test(u.pathname) ? 403 : undefined);
    await s.pass();
    expect(s.cursor()).toMatchObject({
      noticeCode: 'access',
      noticeCount: 3,
      problemCode: null,
      waitUntil: null,
    });
    expect(s.cursor()?.retries).toHaveLength(3);
  });

  it('leaves the list room in a cycle when a ticket kept apart has many answers waiting', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(90, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // Sixty of the customer's answers on the thread's second page, which the help desk refuses for a while.
    for (let i = 0; i < 100; i++) s.desk.answer(90, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    for (let i = 0; i < 60; i++) s.desk.answer(90, s.at(-30_000 + i * 100), REQUESTER, `Answer ${i}`);
    let refusing = true;
    s.desk.refuse = (u) =>
      refusing && u.pathname === '/api/v2/tickets/90/conversations' && u.searchParams.get('page') === '2'
        ? 400
        : undefined;
    await s.pass();
    expect(s.cursor()?.retries).toHaveLength(1);
    refusing = false;
    // When the thread is tried again, a new ticket fires in the same cycle as its first answers.
    s.advance(5 * 60_000);
    s.desk.open(91, s.at(-5_000));
    await s.pass();
    expect(s.keys()).toContain('created:91');
    expect(s.keys().some((k) => k.startsWith('reply:'))).toBe(true);
    await s.passes(10);
    expect(new Set(s.keys().filter((k) => k.startsWith('reply:'))).size).toBe(60);
    expect(s.cursor()?.retries).toEqual([]);
  });

  /** For a while the help desk's reads with embeds (lists, a ticket's own) show these older copies of its tickets. */
  const lagging = (desk: FakeDesk, older: FakeTicket[], when: (u: URL) => boolean) => {
    const current = new Map<number, FakeTicket>();
    desk.beforeAnswer = (u) => {
      if (!when(u)) return;
      for (const copy of older) {
        current.set(copy.id, desk.tickets.get(copy.id) as FakeTicket);
        desk.tickets.set(copy.id, copy);
      }
    };
    desk.afterAnswer = () => {
      for (const [id, t] of current) desk.tickets.set(id, t);
      current.clear();
    };
  };

  it('decides on the newest copy of a ticket, never on an older one the help desk still shows', async () => {
    const s = setup('freshdesk', [{ ...created, priorities: ['urgent'] }]);
    await s.pass();
    s.advance(60_000);
    // Two new tickets: one taken down from urgent to low, the other up from low to urgent.
    const down = s.desk.open(60, s.at(-30_000), { priority: 4 });
    const up = s.desk.open(62, s.at(-30_000), { priority: 1 });
    const older = [{ ...down }, { ...up }];
    down.priority = 1;
    up.priority = 4;
    s.desk.touch(60, s.at(-10_000));
    s.desk.touch(62, s.at(-10_000));
    // For a while the reads with embeds, the list's and a ticket's own, still show the older copies.
    let behind = true;
    lagging(s.desk, older, (u) => behind && u.searchParams.has('include'));
    await s.pass();
    expect(s.keys()).toEqual([]);
    behind = false;
    await s.passes(6);
    expect(s.keys()).toEqual(['created:62']);
  });

  it('decides a ticket kept apart on no older copy than the list just showed', async () => {
    const s = setup('freshdesk', [{ ...replied, priorities: ['urgent'] }]);
    s.desk.open(76, s.at(-60 * 60_000), { priority: 4 });
    await s.pass();
    s.advance(60_000);
    // The customer answers on an urgent ticket whose answers the key's agent is refused for a while: kept apart.
    s.desk.answer(76, s.at(-10_000), REQUESTER, 'Still broken.');
    let refusing = true;
    s.desk.refuse = (u) => (refusing && u.pathname === '/api/v2/tickets/76/conversations' ? 403 : undefined);
    await s.pass();
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '76' }]);
    refusing = false;
    // Before it is due again an agent takes it down to low; the list shows that, the ticket's own read still the
    // urgent copy for a while.
    s.advance(4 * 60_000);
    const ticket = s.desk.tickets.get(76) as FakeTicket;
    const older = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(76, s.at(-5_000));
    let behind = true;
    lagging(s.desk, [older], (u) => behind && u.pathname === '/api/v2/tickets/76');
    await s.passes(1);
    expect(s.keys()).toEqual([]);
    behind = false;
    await s.passes(30);
    expect(s.keys()).toEqual([]);
    expect(s.cursor()?.retries).toEqual([]);
  });

  it('never decides on a copy older than one an earlier cycle looked at', async () => {
    const s = setup('freshdesk', [{ ...created, priorities: ['urgent'] }]);
    await s.pass();
    s.advance(60_000);
    // A new urgent ticket, taken down to low before the poller first sees it.
    const ticket = s.desk.open(78, s.at(-30_000), { priority: 4 });
    const older = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(78, s.at(-10_000));
    await s.pass();
    expect(s.keys()).toEqual([]);
    // The next minute the help desk's lists show the urgent copy again.
    s.advance(60_000);
    let behind = true;
    lagging(s.desk, [older], (u) => behind && u.pathname === '/api/v2/tickets');
    await s.pass();
    behind = false;
    await s.passes(3);
    expect(s.keys()).toEqual([]);
  });

  it('keeps a ticket apart whose own read stays older than the list, so the list goes on', async () => {
    const s = setup('freshdesk', [created]);
    // Lists without the tickets' text, so a new ticket is read on its own.
    s.desk.listsDescriptions = false;
    await s.pass();
    s.advance(60_000);
    // A new ticket whose own read keeps showing a copy older than the list's, then another one.
    const ticket = s.desk.open(74, s.at(-30_000));
    const older = { ...ticket };
    s.desk.touch(74, s.at(-20_000));
    s.desk.open(75, s.at(-10_000));
    lagging(s.desk, [older], (u) => u.pathname === '/api/v2/tickets/74');
    await s.pass();
    expect(s.keys()).toEqual(['created:75']);
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '74', reason: 'lagging' }]);
    // Tried again apart, backing off, then given up, and the connection says so for a day.
    await s.passes(80);
    expect(s.keys()).toEqual(['created:75']);
    expect(s.cursor()).toMatchObject({ retries: [], problemCode: null, noticeCode: 'incomplete' });
    expect(s.cursor()?.notice).toContain('74');
  });

  it('decides nothing on the list older than a copy a ticket kept apart showed first', async () => {
    const s = setup('freshdesk', [{ ...replied, priorities: ['urgent'] }]);
    s.desk.open(86, s.at(-60 * 60_000), { priority: 4 });
    await s.pass();
    s.advance(60_000);
    // The customer answers on an urgent ticket whose answers the key's agent is refused for a while: kept apart.
    s.desk.answer(86, s.at(-10_000), REQUESTER, 'First.');
    let refusing = true;
    s.desk.refuse = (u) => (refusing && u.pathname === '/api/v2/tickets/86/conversations' ? 403 : undefined);
    await s.pass();
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '86' }]);
    refusing = false;
    // Before it is due again the customer answers once more, then an agent takes it down to low. Its own read shows
    // that; the lists still show the urgent copy for a while.
    s.advance(4 * 60_000);
    s.desk.answer(86, s.at(-20_000), REQUESTER, 'Second.');
    const ticket = s.desk.tickets.get(86) as FakeTicket;
    const urgent = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(86, s.at(-5_000));
    let behind = true;
    lagging(s.desk, [urgent], (u) => behind && u.pathname === '/api/v2/tickets');
    await s.passes(1);
    behind = false;
    await s.passes(30);
    expect(s.keys()).toEqual([]);
  });

  it('decides nothing on the list older than a copy seen while the ticket was kept apart', async () => {
    const s = setup('freshdesk', [created, { ...replied, groupName: 'Billing' }]);
    s.desk.open(87, s.at(-60 * 60_000), { groupId: 7 });
    await s.pass();
    s.advance(60_000);
    // The customer answers in Billing; the key's agent is refused the answers for a while: kept apart.
    s.desk.answer(87, s.at(-10_000), REQUESTER, 'First.');
    let refusing = true;
    s.desk.refuse = (u) => (refusing && u.pathname === '/api/v2/tickets/87/conversations' ? 403 : undefined);
    await s.pass();
    refusing = false;
    // Before it is due again the customer answers once more in Billing, then an agent moves it to HR.
    s.advance(4 * 60_000);
    s.desk.answer(87, s.at(-50_000), REQUESTER, 'Second.');
    const ticket = s.desk.tickets.get(87) as FakeTicket;
    const billing = { ...ticket };
    ticket.groupId = 8;
    s.desk.touch(87, s.at(-5_000));
    // Twenty new tickets fill the cycle it is due in, and its own read still shows it in Billing.
    for (let i = 0; i < 20; i++) s.desk.open(5000 + i, s.at(-55_000 + i * 100));
    let lag = (u: URL) => u.pathname === '/api/v2/tickets/87';
    lagging(s.desk, [billing], (u) => lag(u));
    await s.passes(1);
    expect(s.keys()).toHaveLength(20);
    // The next minute the lists show it in Billing again, and its own read as it is now.
    lag = (u) => u.pathname === '/api/v2/tickets';
    await s.passes(1);
    lag = () => false;
    await s.passes(30);
    expect(s.keys().filter((k) => k.startsWith('reply:'))).toEqual([]);
    expect(s.cursor()?.retries).toEqual([]);
  });

  it('remembers the copy a ticket was decided on, also when its own read was newer than the list’s', async () => {
    const s = setup('freshdesk', [{ ...created, priorities: ['urgent'] }]);
    // Lists without the tickets' text, so a new ticket is read on its own.
    s.desk.listsDescriptions = false;
    await s.pass();
    s.advance(60_000);
    // A new urgent ticket changes twice, the second time to low. The lists show its first copy, then its second; its
    // own read shows it as it is now.
    const ticket = s.desk.open(88, s.at(-40_000), { priority: 4 });
    const first = { ...ticket };
    s.desk.touch(88, s.at(-30_000));
    const second = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(88, s.at(-20_000));
    lagging(s.desk, [first], (u) => u.pathname === '/api/v2/tickets');
    await s.pass();
    expect(s.keys()).toEqual([]);
    // The next minute the lists bring the text, and show the second copy.
    s.desk.listsDescriptions = true;
    let behind = true;
    lagging(s.desk, [second], (u) => behind && u.pathname === '/api/v2/tickets');
    await s.passes(1);
    behind = false;
    await s.passes(3);
    expect(s.keys()).toEqual([]);
  });

  it('decides a ticket on the newer copy the read with embeds showed, also when the bare read’s wouldn’t fire', async () => {
    const s = setup('freshdesk', [{ ...created, priorities: ['urgent'] }]);
    await s.pass();
    s.advance(60_000);
    // A new ticket raised from low to urgent, and another urgent one. For a while the bare reads show the first as low.
    const raised = s.desk.open(84, s.at(-30_000), { priority: 1 });
    const low = { ...raised };
    raised.priority = 4;
    s.desk.touch(84, s.at(-10_000));
    s.desk.open(85, s.at(-20_000), { priority: 4 });
    let behind = true;
    lagging(
      s.desk,
      [low],
      (u) => behind && u.pathname === '/api/v2/tickets' && !u.searchParams.has('include'),
    );
    await s.pass();
    expect(s.keys()).toEqual(['created:84', 'created:85']);
    await s.passes(5);
    behind = false;
    await s.passes(3);
    expect(s.keys()).toEqual(['created:84', 'created:85']);
  });

  it('looks at a ticket only the read with embeds shows, so the list doesn’t move past it', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    await s.pass();
    // The help desk is down for a few minutes, and a ticket comes in meanwhile.
    let down = true;
    s.desk.refuse = (u) => (down && u.searchParams.has('updated_since') ? 503 : undefined);
    const missing = s.desk.open(91, s.at(30_000));
    await s.passes(5);
    // Once it is back its bare reads leave that ticket out for a while; a new ticket makes the poller read with embeds,
    // and that read shows it.
    down = false;
    s.desk.open(92, s.at(0));
    let hidden = true;
    s.desk.beforeAnswer = (u) => {
      if (hidden && u.pathname === '/api/v2/tickets' && !u.searchParams.has('include'))
        s.desk.tickets.delete(91);
    };
    s.desk.afterAnswer = () => {
      s.desk.tickets.set(91, missing);
    };
    await s.passes(10);
    hidden = false;
    await s.passes(3);
    expect(s.keys()).toEqual(['created:91', 'created:92']);
  });

  it('looks again at a ticket whose two reads of one update say different things', async () => {
    const s = setup('freshdesk', [{ ...created, priorities: ['urgent'] }]);
    await s.pass();
    s.advance(60_000);
    // A new ticket made low and raised to urgent within one second, so both copies have the same time: the bare read
    // shows the low one, the read with embeds (which another new ticket asks for) the urgent one.
    const raised = s.desk.open(93, s.at(-30_000), { priority: 4 });
    const low = { ...raised, priority: 1 };
    s.desk.open(94, s.at(-20_000), { priority: 4 });
    let behind = true;
    lagging(
      s.desk,
      [low],
      (u) => behind && u.pathname === '/api/v2/tickets' && !u.searchParams.has('include'),
    );
    await s.pass();
    expect(s.keys()).toEqual(['created:94']);
    // Looked at again the next minute, when both reads show it urgent.
    behind = false;
    await s.passes(3);
    expect(s.keys()).toEqual(['created:94', 'created:93']);
  });

  it('decides on the ticket’s own read which events may fire, when that read is newer than the list’s', async () => {
    const s = setup('freshdesk', [
      { ...created, priorities: ['urgent'] },
      { ...replied, priorities: ['low'] },
    ]);
    // Lists without the tickets' text, so a new ticket is read on its own.
    s.desk.listsDescriptions = false;
    await s.pass();
    s.advance(60_000);
    // A new urgent ticket; the customer writes again and an agent takes it down to low. The lists still show the first
    // copy, its own read the ticket as it is now.
    const ticket = s.desk.open(95, s.at(-40_000), { priority: 4 });
    const first = { ...ticket, conversations: [...ticket.conversations] };
    s.desk.answer(95, s.at(-30_000), REQUESTER, 'Any news?');
    ticket.priority = 1;
    s.desk.touch(95, s.at(-20_000));
    let behind = true;
    lagging(s.desk, [first], (u) => behind && u.pathname === '/api/v2/tickets');
    await s.pass();
    behind = false;
    await s.passes(3);
    expect(s.memory.signed.map((i) => i.excerpt)).toEqual(['Any news?']);
  });

  it('weighs the copies of the list’s first read before a ticket kept apart on it is decided', async () => {
    const s = setup('freshdesk', [{ ...replied, priorities: ['urgent'] }]);
    s.desk.open(96, s.at(-60 * 60_000), { priority: 4 });
    await s.pass();
    s.advance(60_000);
    // The customer answers on an urgent ticket whose answers the key's agent is refused for a while: kept apart.
    s.desk.answer(96, s.at(-10_000), REQUESTER, 'First.');
    let refusing = true;
    s.desk.refuse = (u) => (refusing && u.pathname === '/api/v2/tickets/96/conversations' ? 403 : undefined);
    await s.pass();
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '96' }]);
    refusing = false;
    // Before it is due again the customer answers once more, then an agent takes it down to low. The read with embeds
    // shows that; the bare read and the ticket's own read still show it urgent.
    s.advance(4 * 60_000);
    s.desk.answer(96, s.at(-20_000), REQUESTER, 'Second.');
    const ticket = s.desk.tickets.get(96) as FakeTicket;
    const urgent = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(96, s.at(-5_000));
    let behind = true;
    lagging(
      s.desk,
      [urgent],
      (u) =>
        behind &&
        (u.pathname === '/api/v2/tickets/96' ||
          (u.pathname === '/api/v2/tickets' && !u.searchParams.has('include'))),
    );
    await s.passes(1);
    behind = false;
    await s.passes(30);
    expect(s.keys()).toEqual([]);
  });

  it('keeps the newest copy of a ticket on a read the cycle didn’t finish, whatever the cap', async () => {
    const urgent = { priorities: ['urgent' as const] };
    const s = setup('freshservice', [
      { ...created, ...urgent },
      { ...replied, ...urgent },
    ]);
    await s.pass();
    s.advance(60_000);
    // Two thousand older tickets, listed first, changed lately and low.
    for (let i = 0; i < 2000; i++)
      s.desk.open(10_000 + i, s.at(-3 * 60 * 60_000 + i * 1000), {
        priority: 1,
        updatedAt: seconds(s.at(-5_000)),
      });
    // Then a new urgent ticket with more answers than a cycle signs, and another new one, taken down to low. The bare
    // reads show that one urgent for a while; then the reads with embeds too.
    s.desk.open(98, s.at(-30_000), { priority: 4 });
    for (let i = 0; i < 25; i++) s.desk.answer(98, s.at(-29_000 + i * 100), REQUESTER, `Answer ${i}`);
    const ticket = s.desk.open(99, s.at(-20_000), { priority: 4 });
    const first = { ...ticket };
    ticket.priority = 1;
    s.desk.touch(99, s.at(-10_000));
    let both = false;
    lagging(
      s.desk,
      [first],
      (u) => u.pathname === '/api/v2/tickets' && (both || !u.searchParams.has('include')),
    );
    for (let i = 0; i < 30 && s.keys().length < 20; i++) await s.passes(1);
    expect(s.keys()).toHaveLength(20);
    both = true;
    await s.passes(5);
    expect(s.keys()).not.toContain('created:99');
  });

  it('decides on the newest copy of a ticket’s group when the list of every workspace leaves it out', async () => {
    const s = setup('freshservice', [{ ...created, groupId: '7' }]);
    await s.pass();
    s.advance(60_000);
    // A new ticket moved from Billing to HR; for a while its own read still shows it in Billing.
    const moved = s.desk.open(66, s.at(-30_000), { groupId: 7 });
    const older = [{ ...moved }];
    moved.groupId = 8;
    s.desk.touch(66, s.at(-10_000));
    let behind = true;
    lagging(s.desk, older, (u) => behind && u.pathname === '/api/v2/tickets/66');
    await s.pass();
    behind = false;
    await s.passes(2);
    expect(s.keys()).toEqual([]);
    expect(s.cursor()).toMatchObject({ position: 0, nextSince: null });
  });

  it('takes a refused key on a group’s read as the connection’s problem, and fires once it can tell the group', async () => {
    const s = setup('freshdesk', [{ ...created, groupName: 'Billing' }]);
    await s.pass();
    s.advance(60_000);
    s.desk.open(64, s.at(-5_000), { groupId: 7 });
    let refusing = true;
    s.desk.refuse = (u) => (refusing && u.pathname.startsWith('/api/v2/groups') ? 401 : undefined);
    await s.pass();
    expect(s.cursor()).toMatchObject({ problemCode: 'refused' });
    expect(s.keys()).toEqual([]);
    refusing = false;
    await s.passes(3);
    expect(s.keys()).toEqual(['created:64']);
  });

  it('keeps a ticket apart whose group the key isn’t let see, and goes on; without a trigger for a group, it goes on', async () => {
    const s = setup('freshdesk', [{ ...created, groupName: 'Billing' }, created]);
    await s.pass();
    s.advance(60_000);
    // A ticket in a group the key's agent isn't let see, then one in no group.
    s.desk.open(65, s.at(-10_000), { groupId: 7 });
    s.desk.open(66, s.at(-5_000));
    let forbidding = true;
    s.desk.refuse = (u) => (forbidding && u.pathname.startsWith('/api/v2/groups') ? 403 : undefined);
    await s.pass();
    expect(s.keys()).toEqual(['created:66']);
    expect(s.cursor()).toMatchObject({ problemCode: null, noticeCode: 'group', noticeCount: 1 });
    expect(s.cursor()?.retries).toMatchObject([{ ticketId: '65', reason: 'group' }]);
    // Once the key may see it, the ticket kept apart fires.
    forbidding = false;
    await s.passes(10);
    expect(s.keys()).toEqual(['created:66', 'created:65']);
    expect(s.cursor()?.retries).toEqual([]);
    // Where no trigger names a group, the item goes without the group's name.
    const t = setup('freshdesk', [created]);
    await t.pass();
    t.advance(60_000);
    t.desk.open(67, t.at(-5_000), { groupId: 7 });
    t.desk.refuse = (u) => (u.pathname.startsWith('/api/v2/groups') ? 403 : undefined);
    await t.pass();
    expect(t.memory.signed).toMatchObject([{ key: 'created:67', groupId: '7', groupName: null }]);
    expect(t.cursor()?.problemCode).toBeNull();
  });

  it('tells a key the help desk refuses from one it doesn’t let see the tickets', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    let status = 403;
    s.desk.refuse = (u) => (u.searchParams.has('updated_since') ? status : undefined);
    await s.pass();
    expect(s.cursor()).toMatchObject({ problemCode: 'forbidden' });
    expect(s.cursor()?.waitUntil?.getTime()).toBeGreaterThan(s.at(0).getTime());
    status = 401;
    await s.passes(2);
    expect(s.cursor()).toMatchObject({ problemCode: 'refused' });
  });

  it('starts again from a new baseline after a long break only once the list can be read', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    await s.pass();
    // For more than a day every read of the list fails, while the clock's small read works.
    let failing = true;
    s.desk.refuse = (u) => (failing && u.searchParams.has('updated_since') ? 500 : undefined);
    s.advance(25 * 60 * 60_000);
    await s.pass();
    const worked = s.cursor()?.succeededAt?.getTime();
    // Six hours on, still failing, a ticket comes in; six hours later the list can be read again.
    s.advance(6 * 60 * 60_000);
    await s.pass();
    s.desk.open(77, s.at(0));
    s.advance(6 * 60 * 60_000);
    await s.pass();
    expect(s.cursor()?.succeededAt?.getTime()).toBe(worked);
    failing = false;
    s.advance(60 * 60_000);
    await s.pass();
    s.advance(60_000);
    s.desk.open(78, s.at(-5_000));
    await s.passes(2);
    expect(s.keys()).toEqual(['created:78']);
  });

  it('lends the cycle’s borrowing to the list before a ticket kept apart, as a later page may have work', async () => {
    const urgent = { priorities: ['urgent' as const] };
    const s = setup('freshservice', [
      { ...created, ...urgent },
      { ...replied, ...urgent },
    ]);
    s.desk.open(90, s.at(-60 * 60_000), { priority: 4 });
    await s.pass();
    s.advance(60_000);
    // The customer answers on the second page of a thread the help desk refuses for a while: kept apart.
    for (let i = 0; i < 100; i++) s.desk.answer(90, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(90, s.at(-5_000), REQUESTER, 'Page two.');
    let refusing = true;
    s.desk.refuse = (u) =>
      refusing && u.pathname === '/api/v2/tickets/90/conversations' && u.searchParams.get('page') === '2'
        ? 400
        : undefined;
    await s.pass();
    expect(s.cursor()?.retries).toHaveLength(1);
    refusing = false;
    // Four minutes on, one read costs more than the credits saved up.
    s.advance(4 * 60_000);
    s.desk.charge = (u) => (u.searchParams.has('updated_since') ? 34 : undefined);
    await s.pass();
    s.desk.charge = null;
    // A minute later, when the thread is due again, a page of a hundred new low-priority tickets comes first and an
    // urgent one after it.
    for (let i = 0; i < 100; i++) s.desk.open(3001 + i, s.at(-30_000 + i * 10), { priority: 1 });
    s.desk.open(3501, s.at(-5_000), { priority: 4 });
    s.advance(60_000);
    await s.pass();
    expect(s.keys()).toContain('created:3501');
    await s.passes(5);
    expect(s.memory.signed.map((i) => i.excerpt)).toContain('Page two.');
  });

  it('lets a ticket kept apart borrow a little once it is long overdue, so steady new tickets don’t starve it', async () => {
    const s = setup('freshdesk', [created, replied]);
    s.desk.open(90, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // The customer answers on the second page of a thread the help desk refuses for a while: kept apart.
    for (let i = 0; i < 100; i++) s.desk.answer(90, s.at(-50_000 + i * 100), AGENT, `Update ${i}`);
    s.desk.answer(90, s.at(-5_000), REQUESTER, 'Page two.');
    let refusing = true;
    s.desk.refuse = (u) =>
      refusing && u.pathname === '/api/v2/tickets/90/conversations' && u.searchParams.get('page') === '2'
        ? 400
        : undefined;
    await s.pass();
    expect(s.cursor()?.retries).toHaveLength(1);
    refusing = false;
    // The credits saved up are spent; from then on a new ticket each minute takes the minute's share.
    s.advance(60_000);
    s.desk.charge = (u) => (u.searchParams.has('updated_since') ? 34 : undefined);
    await s.pass();
    s.desk.charge = (u) =>
      u.pathname === '/api/v2/tickets' && u.searchParams.has('include') ? 5 : undefined;
    for (let i = 0; i < 60; i++) {
      s.desk.open(4000 + i, s.at(30_000));
      await s.passes(1);
    }
    expect(s.memory.signed.map((i) => i.excerpt)).toContain('Page two.');
    expect(s.keys().filter((k) => k.startsWith('created:'))).toHaveLength(60);
  });

  it('says tickets were passed by before that the key may not read some, also while either lasts', async () => {
    const s = setup('freshdesk', [replied]);
    for (let i = 0; i < 21; i++) s.desk.open(1400 + i, s.at(-60 * 60_000));
    await s.pass();
    s.advance(60_000);
    // Twenty-one customers answer on tickets the key's agent isn't let see: one more than are kept apart at most.
    for (let i = 0; i < 21; i++) s.desk.answer(1400 + i, s.at(-30_000 + i * 100), REQUESTER, `Question ${i}`);
    s.desk.refuse = (u) => (/^\/api\/v2\/tickets\/14\d\d\/conversations$/.test(u.pathname) ? 403 : undefined);
    await s.pass();
    expect(s.cursor()?.retries).toHaveLength(20);
    expect(s.cursor()).toMatchObject({ noticeCode: 'incomplete' });
    expect(s.cursor()?.notice).toContain('1400');
    await s.passes(1);
    expect(s.cursor()).toMatchObject({ noticeCode: 'incomplete' });
  });

  it('keeps no half characters from the help desk, also where a long subject is cut', async () => {
    const s = setup('freshdesk', [created]);
    await s.pass();
    s.advance(60_000);
    // An emoji across the 500th unit, and a lone half of one in the requester's name.
    s.desk.open(70, s.at(-5_000), {
      subject: `${'a'.repeat(498)}😀😀 and more`,
      requesterName: 'Noor \uD83D',
    });
    await s.pass();
    const [item] = s.memory.signed;
    expect(item?.subject.length).toBeLessThanOrEqual(500);
    expect(item?.subject.endsWith('…')).toBe(true);
    expect(hasLoneSurrogate(item?.subject ?? '')).toBe(false);
    expect(item?.requester).toBe('Noor');
  });
});
