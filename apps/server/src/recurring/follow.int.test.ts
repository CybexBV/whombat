/**
 * Postgres because a failed message insert must roll back a completed watch, and two restarted
 * workers must agree on one signed reply in the owner's original thread.
 */
import { hostAlertCheck, newId } from '@whombat/core';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyBurrowChain } from '../audit/verify';
import {
  accounts,
  catalogConnections,
  events,
  incidents,
  lookResearches,
  messages,
  notifications,
  principals,
  quietWindows,
  watchOffs,
} from '../db/schema/index';
import { HEARTBEAT_RULE } from '../hosts/quiet-lines';
import { hostsFor } from '../hosts/service';
import { FakeHostsService } from '../hosts/testing/fake';
import { IncidentWatcher } from '../incidents/watch';
import { reportLook, settleResearch, startResearch } from '../looks/research';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { withFollowUps } from './follow';
import { WEEK_MS } from './progress';

const hub = new FakeHostsService();
const w = useAutomationWorld({
  env: { WHOMBAT_HOSTS_SOCKET: hub.socket, WHOMBAT_HOSTS_TOKEN_FILE: hub.tokenFile },
});
beforeAll(async () => {
  await hub.start();
});
afterAll(async () => {
  await hub.stop();
});
const minute = 60_000;
const day = 24 * 60 * minute;
const check = 'conn.answers';

async function report(dispatchId: string, fixed = true) {
  return w.ok(IDS.dusty, reportLook, {
    dispatchId,
    report: { title: 'The service answers', summary: 'I restarted it.', fixed },
  });
}

async function start(handle: string, kind: 'connection' | 'server' = 'connection') {
  const { db } = w.services;
  const id =
    kind === 'server'
      ? handle
      : await insertConnection(w.services, {
          burrowId: w.burrowId,
          handle,
          label: handle,
          catalogId: 'grafana',
          fields: { url: 'http://127.0.0.1:9' },
          secret: 'test-token',
        });
  const thingId = `${kind}:${id}`;
  const checkId = kind === 'server' ? hostAlertCheck(HEARTBEAT_RULE).check : check;
  // Three independent incidents. The two oldest will have aged out before the follow-up ends.
  await db.insert(incidents).values(
    [29, 28, 1].map((days) => ({
      id: newId('incident'),
      burrowId: w.burrowId,
      thingId,
      kind,
      name: handle,
      checkId,
      nature: 'down' as const,
      words: 'Not answering',
      startedAt: new Date(w.now().getTime() - days * day),
      endedAt: new Date(w.now().getTime() - days * day + 10 * minute),
    })),
  );
  // A look started by hand, or before the update, has no saved recurrence marker.
  const turn = await w.ok(IDS.dusty, startResearch, {
    look: {
      key: thingId,
      kind,
      name: handle,
      rank: 0,
      reason: 'Offline',
      check: checkId,
      subject: '',
      since: null,
      question: null,
      lines: [],
    },
    personId: IDS.mara,
  });
  if (!turn) throw new Error('Missing turn');
  const { researchId, dispatchId } = turn;
  const row = async () => {
    const [look] = await w.services.db.select().from(lookResearches).where(eq(lookResearches.id, researchId));
    if (!look?.threadRootId) throw new Error('Missing thread');
    return look;
  };
  const problem = async () =>
    (await withFollowUps(w.services, w.burrowId, [])).find((p) => p.thingId === thingId);
  const replies = () =>
    w.services.db
      .select()
      .from(messages)
      .where(like(messages.clientId, `look-follow:${researchId}:%`));
  const read = () =>
    w.services.db
      .update(catalogConnections)
      .set({ glance: { status: 'ok', facts: [], lines: [] }, glanceAt: w.now() })
      .where(eq(catalogConnections.id, id));
  return { id, thingId, row, problem, replies, read, dispatchId, researchId };
}

async function pass() {
  await new IncidentWatcher(w.services).pass();
  await w.services.background.settle();
}

describe('following a reported fix', () => {
  it('retries an interrupted final reply once after a restart, in the thread even after its look settled', async () => {
    const f = await start('attic');
    await report(f.dispatchId, false);
    expect(await f.problem()).toBeUndefined();
    await report(f.dispatchId);
    const fixed = await f.row();
    const watch = fixed.followUp;
    if (!watch) throw new Error('Missing follow-up');
    w.advance(minute);
    await report(f.dispatchId);
    expect((await f.row()).followUp).toEqual(watch);
    await w.ok(IDS.dusty, settleResearch, { gone: [fixed.id], unreported: [], revive: [] });
    // Resume a week of monitoring from the last successful pass. The coverage rule is tested in progress.test.ts.
    const end = Date.parse(watch.progress.until);
    w.setNow(new Date(end - 5 * minute));
    const previous = w.now().toISOString();
    await w.services.db
      .update(lookResearches)
      .set({
        followUp: { ...watch, lastPassAt: previous, progress: { ...watch.progress, checkedAt: previous } },
      })
      .where(eq(lookResearches.id, fixed.id));
    expect(await f.problem()).toMatchObject({
      followUp: { state: 'watching', checkedAt: previous },
      fixes: [{ at: watch.progress.startedAt }],
    });
    w.advance(5 * minute);
    await f.read();
    await w.services
      .sql`alter table messages add constraint fail_reply check (client_id not like 'look-follow:%') not valid`;
    try {
      await pass();
      expect(await f.replies()).toEqual([]);
      expect((await f.problem())?.followUp?.state).toBe('watching');
    } finally {
      await w.services.sql`alter table messages drop constraint fail_reply`;
    }
    await w.restart();
    await Promise.all([pass(), pass()]);
    expect((await f.problem())?.followUp).toMatchObject({ state: 'quiet', checkedAt: w.now().toISOString() });
    const replies = await f.replies();
    expect(replies).toMatchObject([
      { conversationId: IDS.dmDusty, authorId: IDS.dusty, threadRootId: fixed.threadRootId },
    ]);
    expect(replies[0]?.text).toContain('attic');
    expect(replies[0]?.text).toContain('a week');
    expect(
      await w.services.db
        .select()
        .from(notifications)
        .where(eq(notifications.messageId, replies[0]?.id ?? '')),
    ).toEqual([]);
    const recorded = await w.services.db.select().from(events).where(eq(events.type, 'look.followed'));
    expect(recorded).toMatchObject([
      { actorId: IDS.dusty, text: null, payload: { lookResearchId: fixed.id, state: 'quiet' } },
    ]);
    expect((await verifyBurrowChain(w.services.db, w.burrowId)).ok).toBe(true);
  });

  it('waits through maintenance and a quiet window, then reports an unverified week in the owner’s language', async () => {
    const f = await start('study');
    await report(f.dispatchId);
    w.advance(WEEK_MS);
    await f.read();
    w.services.maintenance.quarantined = true;
    try {
      await pass();
      expect(await f.replies()).toEqual([]);
    } finally {
      w.services.maintenance.quarantined = false;
    }
    await w.services.db.insert(quietWindows).values({
      id: 'quiet_study',
      ownerId: w.burrowId,
      thingId: f.thingId,
      startsAt: w.now(),
      endsAt: new Date(w.now().getTime() + minute),
      createdAt: w.now(),
    });
    await pass();
    expect(await f.replies()).toEqual([]);
    expect(await f.problem()).toBeUndefined();
    const [person] = await w.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    await w.services.db
      .update(accounts)
      .set({ preferences: { theme: 'system', timeZone: null, locale: 'nl-NL' } })
      .where(eq(accounts.id, person?.accountId ?? ''));
    w.advance(2 * minute);
    await f.read();
    await pass();
    expect((await f.problem())?.followUp?.state).toBe('unknown');
    expect((await f.replies())[0]?.text).toContain('controles');
  });

  it('drops removed or replaced targets and switched-off checks, and never revives a deleted root', async () => {
    const removed = await start('removed');
    const changed = await start('moved');
    const off = await start('muted');
    const cleared = await start('cleared');
    const all = [removed, changed, off, cleared];
    for (const f of all) await report(f.dispatchId);
    w.advance(minute);
    const { db } = w.services;
    await db.delete(catalogConnections).where(eq(catalogConnections.id, removed.id));
    await db
      .update(catalogConnections)
      .set({ hubCheckChangedAt: w.now() })
      .where(eq(catalogConnections.id, changed.id));
    await db
      .insert(watchOffs)
      .values({ ownerId: w.burrowId, thingId: off.thingId, checkId: check, at: w.now() });
    await db
      .update(messages)
      .set({ deletedAt: w.now() })
      .where(eq(messages.id, (await cleared.row()).threadRootId ?? ''));
    // Neither opening the view before the next pass nor a retry after it should revive them.
    const listed = await withFollowUps(w.services, w.burrowId, []);
    expect(listed.filter((p) => all.some((f) => f.thingId === p.thingId))).toEqual([]);
    await pass();
    await db.delete(watchOffs).where(and(eq(watchOffs.thingId, off.thingId), eq(watchOffs.checkId, check)));
    w.advance(WEEK_MS);
    await pass();
    for (const f of all) {
      expect(await f.problem()).toBeUndefined();
      expect(await f.replies()).toEqual([]);
    }
  });

  it('finds a brief return in history when the first pass after restart already sees it answering', async () => {
    const f = await start('vault');
    await report(f.dispatchId);
    w.advance(day);
    const when = w.now();
    w.advance(10 * minute);
    await w.services.db.insert(incidents).values({
      id: newId('incident'),
      burrowId: w.burrowId,
      thingId: f.thingId,
      kind: 'connection',
      name: 'vault',
      checkId: check,
      nature: 'down',
      words: 'Not answering',
      startedAt: when,
      endedAt: w.now(),
    });
    w.advance(day);
    await f.read();
    await w.restart();
    await pass();
    expect((await f.problem())?.followUp).toMatchObject({ state: 'returned', checkedAt: when.toISOString() });
    await pass();
    expect(await f.replies()).toHaveLength(1);
  });

  it('waits when host rules are unavailable, but an explicit opt-out permanently cancels the watch', async () => {
    const f = await start('granite', 'server');
    await report(f.dispatchId);
    expect((await f.problem())?.followUp?.state).toBe('watching');
    const hosts = hostsFor(w.services);
    const failed = vi.spyOn(hosts, 'watchRaw').mockRejectedValue(new Error('Hub unavailable'));
    try {
      w.advance(minute);
      await pass();
      expect((await f.row()).followUp).toMatchObject({ progress: { state: 'watching' }, gap: true });
      expect(await f.problem()).toBeUndefined();
    } finally {
      failed.mockRestore();
    }
    expect((await f.problem())?.followUp?.state).toBe('watching');
    const card = (hub.fleet.servers as Record<string, unknown>[]).find((s) => s.id === f.id);
    if (!card) throw new Error('Missing server');
    card.maintenance = { id: 'quiet', until: new Date(w.now().getTime() + day).toISOString() };
    hosts.forget();
    w.advance(5 * minute);
    await pass();
    expect(await f.problem()).toBeUndefined();
    expect((await f.row()).followUp?.progress.state).toBe('watching');
    card.maintenance = null;
    hosts.forget();
    expect((await f.problem())?.followUp?.state).toBe('watching');
    hub.watchOffs.set(f.id, [{ rule: HEARTBEAT_RULE, by: IDS.mara, at: w.now().toISOString() }]);
    hosts.forget();
    w.advance(minute);
    expect(await f.problem()).toBeUndefined();
    await pass();
    expect((await f.row()).followUp).toBeNull();
    hub.watchOffs.delete(f.id);
    hosts.forget();
    w.advance(WEEK_MS);
    await pass();
    expect(await f.problem()).toBeUndefined();
    expect(await f.replies()).toEqual([]);
  });
});
