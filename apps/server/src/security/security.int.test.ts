/**
 * Known security problems (docs/decisions/security-watch.md), end to end against the fake hosts service: an old
 * Proxmox package matches the public record; the assistant's quiet turn is told what it is and where, may only judge,
 * and what can't wait becomes one message with one update plan and one push; Go ahead wakes the turn that carries it
 * out; once the fixed version runs, the finding and its plan go. What doesn't affect the person is told nobody; a
 * server that doesn't answer keeps its findings; Ignore holds until a new serious problem; without an AI Whombat tells
 * only what is critical. Postgres because every step is a signed commit, a queued turn and a read of the page.
 */
import type { SecurityDispatchContext } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueDispatchToken } from '../auth/agent-tokens';
import { trackConnection } from '../changes/connections';
import {
  catalogConnections,
  dispatches,
  events,
  lookResearches,
  messages,
  notifications,
  securityFindings,
  securityPasses,
} from '../db/schema/index';
import { startHosts } from '../hosts/index';
import { hostsFor } from '../hosts/service';
import { FakeHostsService } from '../hosts/testing/fake';
import { rootAnswer } from '../managed/root-socket';
import { loadMessages } from '../read/messages';
import { buildDispatchContext } from '../runtime/context';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { addPersonalAgent } from '../test/personal';
import { sessionFor } from '../test/tokens';
import { CHECKING_MAX_MS } from './commands';
import { coveredByPress } from './pressed';
import { readCveRecord } from './records';
import { SECURITY_WATCH_MS, type SecurityWatcher, useSecurityWatcherForTests } from './watch';

const fake = new FakeHostsService();
const t = useTestServer({
  seed: true,
  listen: true,
  env: { WHOMBAT_HOSTS_SOCKET: fake.socket, WHOMBAT_HOSTS_TOKEN_FILE: fake.tokenFile },
});
let cookie = '';
let ready = true;
let now = new Date('2026-12-22T08:00:00Z');
let day = 0;
let realClock: () => Date;
let watcher: SecurityWatcher;

/** A Proxmox server of the fixture world. */
const PVE = 'shale';

const record = (id: string, pkg: string, fixed: string, score: number, text: string) => ({
  cveMetadata: { cveId: id, state: 'PUBLISHED', datePublished: '2026-12-22T14:07:03.513Z' },
  containers: {
    cna: {
      title: `Proxmox VE ${pkg} before ${fixed}`,
      descriptions: [{ lang: 'en', value: text }],
      affected: [
        {
          vendor: 'Proxmox Server Solutions GmbH',
          product: pkg,
          packageURL: `pkg:deb/proxmox/${pkg}`,
          versions: [{ version: '0', status: 'affected', lessThan: fixed }],
        },
      ],
      metrics: [{ cvssV4_0: { baseScore: score, vectorString: 'CVSS:4.0/AV:N/AC:L/PR:L' } }],
    },
  },
});

function publish(...records: object[]): void {
  for (const r of records) {
    const read = readCveRecord(r);
    if (read) watcher.store.put(read, now);
  }
}

const installed = (name: string, version: string) => ({ name, version, vendor: 'proxmox.com' });

/** The next pass an hour later, so it compares again. */
async function pass(later = 60 * 60_000): Promise<void> {
  now = new Date(now.getTime() + later);
  hostsFor(t.services).forget('fleet');
  await watcher.pass();
}

/** The findings still there, without the fixture servers' own waiting updates (`updates:<server>`). */
const live = async () =>
  (
    await t.services.db
      .select()
      .from(securityFindings)
      .where(and(eq(securityFindings.burrowId, TEST_BURROW_ID), isNull(securityFindings.goneAt)))
  ).filter((f) => !f.key.startsWith('updates:'));
const checks = () =>
  t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.burrowId, TEST_BURROW_ID), eq(dispatches.trigger, 'security')));
/** A page's findings without the fixture servers' own waiting updates. */
const ours = (view: { findings: Record<string, unknown>[]; places: Record<string, unknown>[] }) => ({
  ...view,
  findings: view.findings.filter((f) => (f.advisories as unknown[]).length > 0),
});
const fixesOf = () => t.services.db.select().from(dispatches).where(eq(dispatches.trigger, 'look_fix'));
/** A message's card as the apps read it. */
const cardOf = async (id: string | undefined) => {
  const rows = await t.services.db
    .select()
    .from(messages)
    .where(eq(messages.id, id ?? ''));
  return (await loadMessages(t.services.db, rows, IDS.mara))[0]?.card;
};
const page = async () => {
  const res = await t.api.inject({
    method: 'GET',
    url: `/api/v1/burrows/burrow-hq/security`,
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return ours(res.json());
};

/** What each check's turn was told, by its id. */
const told: Record<string, SecurityDispatchContext | null> = {};

/** The newest check's tools. */
async function inCheck<T>(
  work: (mcp: Awaited<ReturnType<typeof mcpClient>>, id: string) => Promise<T>,
): Promise<T> {
  const turn = (await checks()).filter((d) => d.state === 'queued').at(-1);
  if (!turn) throw new Error('no check is queued');
  told[turn.id] = (await buildDispatchContext(t.services, turn)).security ?? null;
  const token = await issueDispatchToken(t.services, turn.id);
  const mcp = await mcpClient(t.baseUrl, token.token);
  try {
    return await work(mcp, turn.id);
  } finally {
    await mcp.close();
    await t.services.db.update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, turn.id));
  }
}

beforeAll(async () => {
  realClock = t.services.clock;
  t.services.clock = () => now;
  await fake.start();
  startHosts(t.services);
  cookie = (await sessionFor(t.services, IDS.mara)).cookie;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);
});

afterAll(async () => {
  t.services.clock = realClock;
  await fake.stop();
});

beforeEach(async () => {
  await t.services.db.delete(securityFindings);
  await t.services.db.delete(securityPasses);
  await t.services.db.delete(dispatches).where(inArray(dispatches.trigger, ['security', 'look_fix']));
  await t.services.db.delete(lookResearches);
  await t.services.db.delete(notifications).where(eq(notifications.kind, 'needs_you'));
  ready = true;
  // Every test begins in the morning, days after the last: nothing is judged at night.
  day += 3;
  now = new Date(Date.parse('2026-12-22T08:00:00Z') + day * 86_400_000);
  watcher = useSecurityWatcherForTests(t.services, { ready: async () => ready, offline: true });
  fake.packages.installed.set(PVE, [installed('spiceterm', '3.4.2'), installed('vncterm', '1.9.2')]);
  publish(
    record(
      'CVE-2026-157312',
      'spiceterm',
      '3.4.3',
      9.4,
      'Users with VM.Console permission run commands as root.',
    ),
  );
});

const REPORT = {
  items: [
    {
      ref: 's1',
      verdict: 'affects',
      urgent: true,
      why: 'Someone who may open a console could take over the whole server.',
    },
  ],
  title: 'Shale can be taken over through a console',
  summary: 'Someone with console access to one machine could take over the server. The update closes it.',
};

describe('a known security problem', () => {
  it('is judged in a quiet turn that only judges, told once with its update, and goes once fixed', async () => {
    await pass();
    expect(await live()).toMatchObject([
      { key: 'proxmox:spiceterm', severity: 'critical', state: 'checking', fixed: '3.4.3', ref: 's1' },
    ]);
    // The next pass doesn't ask twice.
    await pass(SECURITY_WATCH_MS);
    expect(await checks()).toHaveLength(1);

    await inCheck(async (mcp, id) => {
      expect(told[id]?.items).toMatchObject([
        {
          ref: 's1',
          software: 'spiceterm',
          fixed: '3.4.3',
          advisories: [{ id: 'CVE-2026-157312', score: 9.4 }],
          targets: [{ installed: '3.4.2' }],
        },
      ]);
      expect((await mcp.client.listTools()).tools.map((x) => x.name)).toEqual(['security_report']);
      expect((await mcp.call('security_check', {})).isError).toBe(true);
      // Every item needs its verdict, and something urgent its message.
      expect(
        (await mcp.call('security_report', { items: [{ ...REPORT.items[0], ref: 's2' }] })).isError,
      ).toBe(true);
      expect((await mcp.call('security_report', { items: REPORT.items })).isError).toBe(true);
      expect(await mcp.call('security_report', REPORT)).toMatchObject({
        isError: false,
        body: { told: true },
      });
      expect((await mcp.call('security_report', REPORT)).isError).toBe(true);
    });

    const [finding] = await live();
    expect(finding).toMatchObject({ state: 'judged', verdict: 'affects', urgent: true });
    const [plan] = await t.services.db.select().from(lookResearches);
    expect(plan).toMatchObject({ state: 'found', title: REPORT.title, id: finding?.researchId });
    expect(plan?.plan).toHaveLength(1);
    expect(plan?.plan?.[0]?.text).toContain('spiceterm');
    const [message] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, plan?.threadRootId ?? ''));
    expect(message?.card).toMatchObject({
      kind: 'security',
      title: REPORT.title,
      items: [{ findingId: finding?.id, name: 'spiceterm' }],
    });
    expect(message?.text).toContain('Extra high');
    expect(message?.text).toContain('3.4.2');
    expect(message?.text).toContain('3.4.3');
    expect(message?.text).toContain('console access');
    expect(message?.text).toContain('https://www.cve.org/CVERecord?id=CVE-2026-157312');
    const pushes = await t.services.db
      .select()
      .from(notifications)
      .where(eq(notifications.kind, 'needs_you'));
    expect(pushes).toHaveLength(1);
    const shown = await page();
    expect(shown.findings).toMatchObject([
      {
        group: 'now',
        title: 'spiceterm',
        words: REPORT.items[0]?.why,
        thread: { threadRootId: message?.id },
      },
    ]);
    // The signed log says that something matched, not what runs where.
    const signed = await t.services.db.select().from(events).where(eq(events.type, 'security.compared'));
    expect(JSON.stringify(signed.map((e) => e.payload))).not.toMatch(/spiceterm|shale/i);

    // Go ahead: the person's yes to exactly that plan.
    const go = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/looks/fix`,
      headers: { cookie },
      payload: { key: plan?.lookKey },
    });
    expect(go.statusCode).toBe(200);
    expect(await fixesOf()).toHaveLength(1);

    // It ran: the next comparison finds nothing, and the plan is over.
    fake.packages.installed.set(PVE, [installed('spiceterm', '3.4.3')]);
    await t.services.db
      .update(lookResearches)
      .set({ state: 'found' })
      .where(eq(lookResearches.id, plan?.id ?? ''));
    await pass();
    expect(await live()).toEqual([]);
    const [after] = await t.services.db.select().from(lookResearches);
    expect(after?.goneAt).not.toBeNull();
    expect((await page()).findings).toEqual([]);
    expect(await cardOf(message?.id)).toMatchObject({ items: [{ state: 'fixed' }] });
  });

  it('tells it as a card that stays true, and Update on it runs once', async () => {
    await pass();
    await inCheck((mcp) => mcp.call('security_report', REPORT));
    const [finding] = await live();
    const root = finding?.threadRootId ?? '';
    expect(await cardOf(root)).toMatchObject({
      kind: 'security',
      items: [
        {
          name: 'spiceterm',
          state: 'open',
          importance: 'extra high',
          fixed: '3.4.3',
          places: [{ installed: '3.4.2', canUpdate: true }],
          counts: { critical: 1, high: 0, exploited: 0, more: false },
        },
      ],
      plan: { state: 'waiting' },
    });
    expect((await page()).findings).toMatchObject([{ update: 'ready' }]);

    const update = () =>
      t.api.inject({
        method: 'POST',
        url: `/api/v1/burrows/burrow-hq/security/update`,
        headers: { cookie },
        payload: { findingIds: [finding?.id] },
      });
    const pressed = await update();
    expect(pressed.statusCode).toBe(200);
    expect(pressed.json()).toMatchObject({ threadRootId: root });
    // The plan that waited is the one that runs; a second press joins it.
    expect((await update()).json()).toMatchObject({ threadRootId: root });
    expect(await fixesOf()).toHaveLength(1);
    expect(await t.services.db.select().from(lookResearches)).toMatchObject([{ state: 'fixing' }]);
    expect(await cardOf(root)).toMatchObject({ plan: { state: 'doing' } });
    expect((await page()).findings).toMatchObject([{ update: 'doing' }]);

    // It ended and the old version still runs: the next press makes a plan of its own on the same card.
    await t.services.db.update(lookResearches).set({ state: 'failed' });
    expect((await update()).json()).toMatchObject({ threadRootId: root });
    expect(await fixesOf()).toHaveLength(2);
    expect(await cardOf(root)).toMatchObject({ plan: { state: 'doing' } });

    const ignored = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/security/${finding?.id}/ignore`,
      headers: { cookie },
      payload: { ignored: true },
    });
    expect(ignored.statusCode).toBe(200);
    expect(await cardOf(root)).toMatchObject({ items: [{ state: 'ignored' }] });
  });

  it('says it once there is something to update to, when its maker had nothing newer before', async () => {
    await pass();
    await inCheck((mcp) => mcp.call('security_report', REPORT));
    const [finding] = await live();
    const root = finding?.threadRootId ?? '';
    await t.services.db
      .update(securityFindings)
      .set({ targets: (finding?.targets ?? []).map(({ canUpdate: _, ...x }) => ({ ...x, waits: true })) });
    expect(await cardOf(root)).toMatchObject({ items: [{ places: [{ canUpdate: false, waiting: true }] }] });
    expect((await page()).findings[0]).not.toHaveProperty('update');
    const said = () => t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    const before = (await said()).length;
    await pass();
    await pass();
    const after = await said();
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)?.text).toContain('spiceterm');
    expect(await cardOf(root)).toMatchObject({ items: [{ places: [{ canUpdate: true }] }] });
    expect(
      await t.services.db.select().from(notifications).where(eq(notifications.kind, 'needs_you')),
    ).toHaveLength(2);
  });

  it('has an Unraid server look for newer images once a day while a fix waits for one', async () => {
    const guest = fake.guest('blackbox', 'docker:sonarr') as Record<string, unknown>;
    const image = guest.image;
    // Its app says the version; the tag follows the newest.
    guest.image = 'grafana/grafana:latest';
    guest.app = { service: 'grafana', version: '12.4.1', blocked: null };
    publish({
      cveMetadata: {
        cveId: 'CVE-2026-157399',
        state: 'PUBLISHED',
        datePublished: '2026-12-22T14:07:03.513Z',
      },
      containers: {
        cna: {
          title: 'Grafana',
          descriptions: [{ lang: 'en', value: 'Anyone can read every dashboard.' }],
          affected: [
            {
              vendor: 'Grafana',
              product: 'Grafana OSS',
              versions: [{ version: '12.0.0', status: 'affected', lessThan: '12.4.14' }],
            },
          ],
          metrics: [{ cvssV4_0: { baseScore: 8.1, vectorString: 'CVSS:4.0/AV:N/AC:L/PR:L' } }],
        },
      },
    });
    try {
      const looks = () => fake.requests.filter((r) => r.path.endsWith('/unraid/containers/check')).length;
      const before = looks();
      await pass();
      expect((await live()).find((f) => f.name === 'Grafana')?.targets).toMatchObject([
        { thing: 'server:blackbox', waits: true },
      ]);
      await pass();
      expect(looks()).toBe(before + 1);
      await pass(24 * 60 * 60_000);
      expect(looks()).toBe(before + 2);
    } finally {
      guest.image = image;
      delete guest.app;
    }
  });

  it('counts the press on Update as the yes for that update, and no other', async () => {
    await pass();
    await inCheck((mcp) => mcp.call('security_report', REPORT));
    const [finding] = await live();
    const call = (packages: string[]) => ({
      tool: 'server_update',
      args: { action: 'install', packages },
      server: { id: PVE },
    });
    const covered = async (packages: string[]) => {
      const [turn] = await fixesOf();
      if (!turn) throw new Error('no update turn');
      return runInDispatchScope(dispatchScopeOf(turn), () =>
        coveredByPress(t.services.db, TEST_BURROW_ID, call(packages)),
      );
    };
    const pressed = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/security/update`,
      headers: { cookie },
      payload: { findingIds: [finding?.id] },
    });
    expect(pressed.statusCode).toBe(200);
    expect(await covered(['spiceterm'])).toBe(true);
    expect(await covered(['spiceterm', 'vncterm'])).toBe(false);
    // Outside the turn their press woke it covers nothing, nor once that update is over.
    expect(await coveredByPress(t.services.db, TEST_BURROW_ID, call(['spiceterm']))).toBe(false);
    await t.services.db.update(lookResearches).set({ state: 'fixed' });
    expect(await covered(['spiceterm'])).toBe(false);
  });

  it('gives a message from before there was a card its card, and says what it can’t update', async () => {
    await pass();
    await inCheck((mcp) => mcp.call('security_report', REPORT));
    const [finding] = await live();
    const root = finding?.threadRootId ?? '';
    await t.services.db.update(messages).set({ card: null }).where(eq(messages.id, root));
    await pass();
    expect(await cardOf(root)).toMatchObject({ title: REPORT.title, items: [{ findingId: finding?.id }] });

    await t.services.db
      .update(securityFindings)
      .set({ targets: (finding?.targets ?? []).map((x) => ({ ...x, canUpdate: false })) });
    const res = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/security/update`,
      headers: { cookie },
      payload: { findingIds: [finding?.id] },
    });
    expect(res.statusCode).toBe(409);
    expect(await fixesOf()).toHaveLength(0);
    expect(await cardOf(root)).toMatchObject({
      items: [{ name: 'spiceterm', places: [{ canUpdate: false }] }],
    });
  });

  it('is told nobody when it doesn’t affect them', async () => {
    await pass();
    await inCheck((mcp) =>
      mcp.call('security_report', {
        items: [
          { ref: 's1', verdict: 'not_affected', urgent: false, why: 'Only you can open a console there.' },
        ],
      }),
    );
    expect((await page()).findings).toMatchObject([{ group: 'fine' }]);
    expect(await t.services.db.select().from(lookResearches)).toEqual([]);
    expect(
      await t.services.db.select().from(notifications).where(eq(notifications.kind, 'needs_you')),
    ).toEqual([]);
    // Judged stays judged, until a new serious problem in it.
    await pass();
    expect((await checks()).filter((d) => d.state === 'queued')).toEqual([]);
    publish(record('CVE-2026-157313', 'spiceterm', '3.4.4', 8.8, 'Another one.'));
    await pass();
    expect((await checks()).filter((d) => d.state === 'queued')).toHaveLength(1);
    expect(await live()).toMatchObject([{ state: 'checking', fixed: '3.4.4' }]);
  });

  it('reopens an ignored verdict when attackers start using the same CVE and tells it once', async () => {
    await pass();
    await inCheck((mcp) =>
      mcp.call('security_report', {
        items: [{ ref: 's1', verdict: 'unsure', urgent: false, why: 'Who has console access?' }],
      }),
    );
    const [before] = await live();
    const ignore = await t.api.inject({
      method: 'POST',
      url: `/api/v1/burrows/burrow-hq/security/${before?.id}/ignore`,
      headers: { cookie },
      payload: { ignored: true },
    });
    expect(ignore.statusCode).toBe(200);
    await watcher.store.setText(
      'exploited',
      JSON.stringify({ vulnerabilities: [{ cveID: 'CVE-2026-157312' }] }),
    );
    await pass();
    expect(await live()).toMatchObject([
      { state: 'checking', ignoredAt: null, verdict: null, why: null, exploited: true },
    ]);
    await inCheck((mcp) => mcp.call('security_report', REPORT));
    await pass();
    expect(await checks()).toHaveLength(2);
    const [row] = await live();
    const [message] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, row?.threadRootId ?? ''));
    expect(message?.text).toContain('Attackers');
    expect(message?.text).toContain('CVE-2026-157312');
    expect(
      await t.services.db.select().from(notifications).where(eq(notifications.kind, 'needs_you')),
    ).toHaveLength(1);
  });

  it('support reads the page and asks for a comparison now', async () => {
    const compared = await rootAnswer(t.services, 'POST', '/security', { compare: true });
    expect(compared).toMatchObject({ status: 200 });
    const { body } = await rootAnswer(t.services, 'GET', '/security', null);
    expect((body as { findings: object[] }).findings).toContainEqual(
      expect.objectContaining({ key: 'proxmox:spiceterm', state: 'checking' }),
    );
    expect(await rootAnswer(t.services, 'POST', '/security', {})).toMatchObject({ status: 400 });
    expect(await rootAnswer(t.services, 'GET', '/security/cve/nonsense', null)).toMatchObject({
      status: 400,
    });
  });

  it('stays known while its server can’t be read, and an older helper is said to be updating', async () => {
    await pass();
    fake.packages.installed.delete(PVE);
    await pass();
    expect(await live()).toMatchObject([{ key: 'proxmox:spiceterm' }]);
    const { places } = await page();
    expect(places.find((p) => p.thing === `server:${PVE}`)).toMatchObject({ state: 'partly' });
  });

  it('can be ignored until a new serious one, and only by the person', async () => {
    await pass();
    await inCheck((mcp) =>
      mcp.call('security_report', {
        items: [
          { ref: 's1', verdict: 'unsure', urgent: false, why: 'It depends on who may open a console.' },
        ],
      }),
    );
    const [finding] = await live();
    const ignore = (ignored: boolean) =>
      t.api.inject({
        method: 'POST',
        url: `/api/v1/burrows/burrow-hq/security/${finding?.id}/ignore`,
        headers: { cookie },
        payload: { ignored },
      });
    expect(ours((await ignore(true)).json())).toMatchObject({ findings: [{ group: 'ignored' }] });
    await pass();
    expect((await page()).findings).toMatchObject([{ group: 'ignored' }]);
    expect(ours((await ignore(false)).json())).toMatchObject({ findings: [{ group: 'later' }] });
    await ignore(true);
    publish(record('CVE-2026-157314', 'spiceterm', '3.4.5', 9.1, 'Worse.'));
    await pass();
    expect(await live()).toMatchObject([{ ignoredAt: null, state: 'checking' }]);
  });

  it('without an AI, only what is critical is told, after a day, in Whombat’s own words', async () => {
    ready = false;
    publish(record('CVE-2026-157310', 'vncterm', '1.9.3', 7.5, 'A smaller one.'));
    await pass();
    expect(await live()).toHaveLength(2);
    expect(await checks()).toEqual([]);
    await pass(25 * 60 * 60_000);
    const rows = await live();
    expect(rows.find((r) => r.name === 'spiceterm')).toMatchObject({
      state: 'judged',
      urgent: true,
      why: null,
    });
    expect(rows.find((r) => r.name === 'vncterm')).toMatchObject({ state: 'open', toldAt: null });
    expect(await t.services.db.select().from(lookResearches)).toHaveLength(1);
    const [message] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, rows.find((r) => r.urgent)?.threadRootId ?? ''));
    expect(message?.text).toContain('Extra high');
    expect(message?.text).toContain('Waiting');
    expect(message?.text).toContain('CVE-2026-157312');
  });

  it('tries a check that ended without a verdict once more', async () => {
    await pass();
    await t.services.db.update(dispatches).set({ state: 'failed' }).where(eq(dispatches.trigger, 'security'));
    await pass(SECURITY_WATCH_MS);
    expect(await live()).toMatchObject([{ state: 'open', tries: 1 }]);
    await pass(SECURITY_WATCH_MS);
    expect(await checks()).toHaveLength(2);
    // No runner took this one: Whombat stops waiting and says it itself.
    await pass(CHECKING_MAX_MS);
    expect(await live()).toMatchObject([{ state: 'judged', urgent: true }]);
    expect((await checks()).map((d) => d.state).sort()).toEqual(['cancelled', 'failed']);
  });
});

it('uses a container’s own release, keeps an unread finding and verifies the library after an image change', async () => {
  const guest = fake.guest('basalt', 'docker:prometheus');
  if (!guest) throw new Error('Missing fixture');
  const before = guest.image_id;
  const key = 'basalt|docker:prometheus';
  const image = 'sha256:' + '1'.repeat(64);
  try {
    fake.packages.installed.set('basalt', []);
    fake.packages.installed.set(PVE, []);
    guest.image_id = image;
    const data = {
      kind: 'container-packages',
      as_of: now.toISOString(),
      truncated: false,
      guest: 'docker:prometheus',
      image_id: image,
      container_id: 'a'.repeat(64),
      os_id: 'alpine',
      os_name: 'Alpine Linux',
      os_version: '3.22.1',
      items: [{ name: 'libssl3', source: 'openssl', version: '3.5.4-r0' }],
    };
    fake.packages.containers.set(key, data);
    const release = 'alpine:3.22';
    const id = 'CVE-2021-5555';
    await watcher.store.saveDistribution(
      release,
      JSON.stringify({
        at: now.getTime(),
        list: { release, cursor: {}, fixes: [{ release, source: 'openssl', fixed: '3.5.4-r1', cves: [id] }] },
      }),
    );
    publish({
      cveMetadata: { cveId: id, state: 'PUBLISHED' },
      containers: {
        cna: {
          descriptions: [{ lang: 'en', value: 'A visitor could read data.' }],
          metrics: [{ cvssV3_1: { baseScore: 8, vectorString: 'CVSS:3.1/AV:N' } }],
        },
      },
    });
    await pass();
    expect(await live()).toMatchObject([
      {
        key: 'container:alpine:3.22:openssl',
        targets: [{ how: 'container', container: 'docker:prometheus', packages: ['libssl3'] }],
      },
    ]);
    await inCheck(async (mcp, turn) => {
      expect(told[turn]?.items[0]?.advisories[0]).toMatchObject({
        id,
        vector: 'CVSS:3.1/AV:N',
        text: expect.stringContaining('visitor'),
      });
      const answer = await mcp.call('security_report', {
        ...REPORT,
        title: 'An update for Prometheus',
        summary: 'A visitor could read data.',
        items: [{ ...REPORT.items[0], why: 'A visitor could read data.' }],
      });
      expect(answer.isError).toBe(false);
    });
    const [f] = await live();
    const [message] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, f?.threadRootId ?? ''));
    expect(message?.text).toContain(id);
    expect(message?.text).toContain('image');
    expect(message?.text).toContain('3.5.4-r1');
    data.truncated = true;
    await pass();
    expect(await live()).toHaveLength(1);
    data.truncated = false;
    data.items = [{ name: 'libssl3', source: 'openssl', version: '3.5.4-r1' }];
    await pass();
    expect(await live()).toHaveLength(0);
  } finally {
    if (before === undefined) delete guest.image_id;
    else guest.image_id = before;
    fake.packages.containers.delete(key);
    fake.packages.installed.delete('basalt');
  }
});

it('compares the person’s own GitLab and names the connections it leaves out', async () => {
  const connect = (id: string, catalogId: string, label: string, baseUrl: string) => ({
    id,
    burrowId: TEST_BURROW_ID,
    catalogId,
    label,
    handle: id,
    transport: 'rest' as const,
    signIn: 'token' as const,
    baseUrl,
  });
  const own = connect('cnc_own_git', 'gitlab', 'Our GitLab', 'https://git.example.com');
  const all = [
    own,
    connect('cnc_hosted_git', 'gitlab', 'Hosted GitLab', 'https://gitlab.com'),
    connect('cnc_notes', 'notion', 'Team notes', 'https://api.notion.com'),
    connect('cnc_api', 'custom_api', 'Stock API', 'https://stock.example.com'),
  ];
  await t.services.db.insert(catalogConnections).values(all);
  try {
    await trackConnection(t.services, own, { version: '18.5.1-ee', product: 'GitLab' }, null, now);
    publish({
      cveMetadata: { cveId: 'CVE-2026-6161', state: 'PUBLISHED' },
      containers: {
        cna: {
          descriptions: [{ lang: 'en', value: 'A visitor could read a private project.' }],
          affected: [
            {
              vendor: 'GitLab',
              product: 'GitLab',
              versions: [{ version: '18.5', status: 'affected', lessThan: '18.5.4' }],
            },
          ],
          metrics: [{ cvssV3_1: { baseScore: 5, vectorString: 'CVSS:3.1/AV:N' } }],
        },
      },
    });
    await pass();
    expect((await live()).find((f) => f.key === 'gitlab')).toMatchObject({
      targets: [{ thing: 'connection:cnc_own_git', how: 'service', fixed: '18.5.4' }],
    });
    const [passed] = await t.services.db
      .select()
      .from(securityPasses)
      .where(eq(securityPasses.burrowId, TEST_BURROW_ID));
    const names = (why: string) => passed?.places.find((p) => p.why === why)?.names;
    expect(names('makers')).toEqual(expect.arrayContaining(['Hosted GitLab', 'Team notes']));
    expect(names('makers')).not.toContain('Our GitLab');
    expect(names('skipped')).toContain('Stock API');
    const { places } = await page();
    expect(places.some((p) => String(p.words).includes('Team notes'))).toBe(true);
    expect(places.some((p) => String(p.words).includes('Stock API'))).toBe(true);
  } finally {
    await t.services.db.delete(catalogConnections).where(
      inArray(
        catalogConnections.id,
        all.map((c) => c.id),
      ),
    );
  }
});
