/**
 * Postgres connects the two watchers, the assistant's queued turns, the owner's plan card and the watch
 * that must survive the end of the investigation. The shared storage case supplies the map and saved outages.
 */
import { type InfrastructureView, type LookReportInput, newId } from '@whombat/core';
import { and, eq, gt } from 'drizzle-orm';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { trackConnection } from '../changes/connections';
import { addTestMember } from '../channels/testing';
import {
  catalogConnections,
  dispatches,
  incidents,
  lookResearches,
  messages,
  watchOffs,
} from '../db/schema/index';
import { IncidentWatcher } from '../incidents/watch';
import * as infrastructure from '../infrastructure/graph';
import { Graph } from '../infrastructure/graph-model';
import { liveResearchRowForThing } from '../looks/reads';
import { LookWatcher, RETRY_AFTER_MS } from '../looks/watch';
import { loadMessageRow, loadMessages } from '../read/messages';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { addPersonalAgent } from '../test/personal';
import { sessionFor, tokenForDispatch } from '../test/tokens';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe.each(['looks', 'incidents'])('with %s running first', (first) => {
  const t = useTestServer({ seed: true, listen: true });

  async function report(dispatchId: string, input: LookReportInput) {
    const { token } = await tokenForDispatch(t.services, dispatchId);
    const mcp = await mcpClient(t.baseUrl, token);
    try {
      const result = await mcp.client.callTool({ name: 'look_report', arguments: input });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    } finally {
      await mcp.close();
    }
    await t.services.db.update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, dispatchId));
    await t.services.background.settle();
  }

  it('investigates recovered outages, waits for consent and reports a return once in the same private thread', async () => {
    const { services, burrowId } = t;
    const { db } = services;
    const clock = services.clock;
    const firstNight = Date.parse('2026-11-10T02:00:00Z');
    let now = new Date(firstNight);
    services.clock = () => now;
    onTestFinished(() => {
      services.clock = clock;
    });
    const advance = (ms: number) => {
      now = new Date(now.getTime() + ms);
    };
    const { agentId, dmId } = await addPersonalAgent(services, burrowId, IDS.mara, { services: null });
    const { cookie } = await sessionFor(services, IDS.mara);
    await db.update(catalogConnections).set({ status: 'active', glance: null });
    const connection = { burrowId, catalogId: 'grafana', label: 'Studio dashboards' };
    const id = await insertConnection(services, {
      ...connection,
      fields: { url: 'http://127.0.0.1:9' },
      secret: 'test-token',
    });
    const key = `connection:${id}`;
    const research = () => liveResearchRowForThing(db, burrowId, key);
    const problem = async () => {
      const response = await t.api.inject({
        url: '/api/v1/burrows/burrow-hq/infrastructure',
        headers: { cookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<InfrastructureView>().problems.find((p) => p.thingId === key);
    };

    let incidents = new IncidentWatcher(services);
    const looks = new LookWatcher(services, { ready: async () => true });
    // Both jobs run every minute. Either can see the fourth outage before the other commits.
    const pass = async (investigate: boolean) => {
      if (investigate && first === 'looks') await looks.pass();
      await incidents.pass();
      if (investigate && first === 'incidents') await looks.pass();
    };
    const reading = async (status: 'offline' | 'ok', investigate = false) => {
      const offline = {
        check: 'conn.answers',
        tone: 'bad',
        nature: 'problem',
        title: 'Not answering',
        confirm: 2,
        seen: 2,
        offline: true,
      } as const;
      await db
        .update(catalogConnections)
        .set({
          glance: { status, facts: [], lines: status === 'offline' ? [offline] : [] },
          glanceAt: now,
        })
        .where(eq(catalogConnections.id, id));
      await pass(investigate);
      advance(MINUTE);
      await pass(investigate);
    };

    // Each night the service changes version shortly before it stops answering, then comes back.
    const starts: string[] = [];
    await trackConnection(services, { ...connection, id }, { version: '12.0.0' }, null, now);
    for (const night of [0, 1, 2]) {
      now = new Date(firstNight + night * DAY + 5 * MINUTE);
      await trackConnection(services, { ...connection, id }, { version: `12.0.${night + 1}` }, null, now);
      advance(5 * MINUTE);
      starts.unshift(now.toISOString());
      await reading('offline');
      advance(4 * MINUTE);
      await reading('ok');
    }

    await looks.pass();
    expect(await research()).toBeNull();
    advance(MINUTE);
    await looks.pass();
    const looking = await research();
    if (!looking?.threadRootId || !looking.dispatchId) throw new Error('Missing automatic investigation');
    const root = looking.threadRootId;
    expect(looking).toMatchObject({ state: 'looking', conversationId: dmId, personId: IDS.mara });
    const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, looking.dispatchId));
    if (!turn) throw new Error('Missing look turn');
    expect(turn).toMatchObject({ trigger: 'look', threadRootId: root });
    expect((await buildDispatchContext(services, turn)).look?.recurring).toMatchObject({
      active: false,
      occurrences: starts,
      changes: [{ count: 3 }],
    });

    const fix = { label: 'Stagger updates', step: 'Update the replicas one at a time and verify readiness.' };
    await report(turn.id, {
      title: 'The dashboards went offline three times',
      summary: 'Each outage followed an update. I can stagger the updates.',
      fixed: false,
      fix,
    });
    advance(MINUTE);
    await looks.pass();
    const found = await research();
    if (!found?.planMessageId) throw new Error('Missing plan in Chat');
    const card = await loadMessageRow(db, found.planMessageId);
    if (!card) throw new Error('Missing plan message');
    expect(card).toMatchObject({ conversationId: dmId, threadRootId: root });
    const [message] = await loadMessages(db, [card], IDS.mara);
    expect(message?.card).toMatchObject({
      kind: 'look_plan',
      plan: { state: 'waiting', steps: [fix.label] },
    });
    const proposed = await problem();
    expect(proposed).toMatchObject({ threadRootId: root, fixes: [] });
    expect(proposed?.followUp).toBeUndefined();
    const fixTurns = () =>
      db
        .select()
        .from(dispatches)
        .where(and(eq(dispatches.threadRootId, root), eq(dispatches.trigger, 'look_fix')));
    const approve = (as: string) =>
      t.api.inject({
        method: 'POST',
        url: '/api/v1/burrows/burrow-hq/looks/fix',
        headers: { cookie: as },
        payload: { key },
      });
    const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
    expect((await approve((await sessionFor(services, member)).cookie)).statusCode).toBe(404);
    expect(await fixTurns()).toHaveLength(0);
    const consent = await approve(cookie);
    expect(consent.statusCode, consent.body).toBe(200);
    const turns = await fixTurns();
    expect(turns).toHaveLength(1);
    const [fixTurn] = turns;
    if (!fixTurn) throw new Error('Missing approved turn');
    expect((await buildDispatchContext(services, fixTurn)).look?.plan).toMatchObject([
      { text: fix.label, step: fix.step },
    ]);
    advance(MINUTE);
    const fixedAt = now;
    await report(fixTurn.id, {
      title: 'Updates are staggered',
      summary: 'Both replicas are answering after the rolling update.',
      fixed: true,
    });
    advance(MINUTE);
    await looks.pass();
    expect(await research()).toBeNull();
    expect(await problem()).toMatchObject({
      threadRootId: root,
      followUp: {
        state: 'watching',
        startedAt: fixedAt.toISOString(),
        until: new Date(fixedAt.getTime() + 7 * DAY).toISOString(),
      },
    });

    // Even a fresh watcher must remember the fix. Replaying a pass must not post a second reply.
    incidents = new IncidentWatcher(services);
    await reading('ok');
    advance(DAY);
    const returnedAt = now.toISOString();
    await reading('offline', true);
    advance(MINUTE);
    incidents = new IncidentWatcher(services);
    await pass(true);
    await services.background.settle();
    expect(await problem()).toMatchObject({
      active: true,
      count: 4,
      lastAt: returnedAt,
      fixes: [{ at: fixedAt.toISOString() }],
      threadRootId: root,
      followUp: { state: 'returned' },
    });
    // The return has one reply. It must not also open another investigation with stale history.
    advance(4 * MINUTE);
    await reading('ok', true);
    advance(MINUTE);
    await pass(true);
    await services.background.settle();
    expect(await research()).toBeNull();
    const laterTurns = await db
      .select({ trigger: dispatches.trigger })
      .from(dispatches)
      .where(and(eq(dispatches.threadRootId, root), gt(dispatches.createdAt, fixedAt)));
    expect(laterTurns).toEqual([]);
    const replies = await db
      .select({
        authorId: messages.authorId,
        conversationId: messages.conversationId,
        threadRootId: messages.threadRootId,
        text: messages.text,
      })
      .from(messages)
      .where(gt(messages.createdAt, fixedAt));
    expect(replies).toMatchObject([{ conversationId: dmId, threadRootId: root, authorId: agentId }]);
    expect(replies[0]?.text).toContain(connection.label);

    // The single reply only covers that episode. A fifth outage within the week is fresh evidence.
    advance(DAY);
    await reading('offline', true);
    advance(MINUTE);
    await pass(true);
    const again = await research();
    expect(again?.threadRootId).toBe(root);
    expect(again?.lines.find((l) => l.recurring)?.recurring).toMatchObject({ active: true, count: 5 });
  });
});

describe('shared storage', () => {
  const t = useTestServer({ seed: true });

  it('gives the automatic look and the owner the same evidence across different VMs', async () => {
    const { services, burrowId } = t;
    const { db } = services;
    await addPersonalAgent(services, burrowId, IDS.mara, { services: null });
    const now = services.clock();
    const graph = new Graph(now);
    async function connection(handle: string, label: string, catalogId = 'grafana') {
      const id = await insertConnection(services, {
        burrowId,
        handle,
        label,
        catalogId,
        fields: { url: 'http://127.0.0.1:9' },
      });
      const thingId = `connection:${id}`;
      graph.add({
        id: thingId,
        thingId,
        name: label,
        kind: catalogId === 'synology' ? 'storage' : 'service',
        status: 'up',
      });
      return { id, thingId, handle, label, catalogId, burrowId };
    }
    const disk = await connection('files', 'Studio files', 'synology');
    const subject = await connection('studio', 'Studio dashboards');
    const peer = await connection('hall', 'Hall dashboards');
    const muted = await connection('office', 'Office dashboards');
    const backupOnly = await connection('loft', 'Loft dashboards');
    for (const service of [subject, peer, muted, backupOnly]) {
      const vm = `vm:${service.handle}`;
      graph.add({ id: vm, name: service.handle, kind: 'vm', status: 'up' });
      graph.link(service.thingId, vm, 'runs_on', 'settings');
      if (service === backupOnly) graph.link(vm, disk.thingId, 'backs_up_to', 'backup');
      else graph.link(vm, disk.thingId, 'stores_on', 'host');
    }
    const snapshot = graph.finish();
    const map = vi.spyOn(infrastructure, 'infrastructureGraph').mockResolvedValue(snapshot);
    const topology = vi.spyOn(infrastructure, 'infrastructureTopology').mockResolvedValue(snapshot);
    onTestFinished(() => {
      map.mockRestore();
      topology.mockRestore();
    });
    await db
      .update(catalogConnections)
      .set({ status: 'active', glance: { status: 'ok', facts: [], lines: [] }, glanceAt: now });

    // Only the subject has three outages. All the others failed alongside it on the last two days.
    const day = (ago: number) => new Date(now.getTime() - ago * DAY);
    await trackConnection(services, disk, { version: '1.0' }, null, day(4));
    for (const ago of [3, 2, 1]) {
      const startedAt = day(ago);
      const changedAt = new Date(startedAt.getTime() - MINUTE);
      await trackConnection(services, disk, { version: `1.${4 - ago}` }, null, changedAt);
      const affected = ago === 3 ? [subject] : [subject, peer, muted, backupOnly, disk];
      await db.insert(incidents).values(
        affected.map(({ thingId, label }) => ({
          id: newId('incident'),
          burrowId,
          thingId,
          name: label,
          kind: 'connection' as const,
          checkId: 'conn.answers',
          words: 'Not answering',
          nature: 'down' as const,
          startedAt,
          endedAt: new Date(startedAt.getTime() + 5 * MINUTE),
        })),
      );
    }
    await db
      .insert(watchOffs)
      .values({ ownerId: burrowId, thingId: muted.thingId, checkId: 'conn.answers', at: now });

    // Read the paths only when starting the investigation, before anyone has opened Infrastructure.
    const looks = new LookWatcher(services, { ready: async () => true });
    await looks.pass();
    expect(topology).not.toHaveBeenCalled();
    await looks.pass();
    expect(topology).toHaveBeenCalledTimes(1);
    const research = await liveResearchRowForThing(db, burrowId, subject.thingId);
    if (!research?.dispatchId) throw new Error('Missing automatic investigation');
    const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, research.dispatchId));
    if (!turn) throw new Error('Missing look turn');
    expect(turn.trigger).toBe('look');
    const { look } = await buildDispatchContext(services, turn);

    // Neither another pass with the same pattern nor the page with its own map needs another lookup.
    await looks.pass();
    expect(map).not.toHaveBeenCalled();
    const { cookie } = await sessionFor(services, IDS.mara);
    const response = await t.api.inject({
      url: '/api/v1/burrows/burrow-hq/infrastructure',
      headers: { cookie },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(topology).toHaveBeenCalledTimes(1);
    const problem = response.json<InfrastructureView>().problems.find((p) => p.thingId === subject.thingId);
    expect(problem?.shared).toMatchObject([
      {
        nodeId: disk.thingId,
        name: disk.label,
        kind: 'storage',
        episodes: 2,
        lastAt: day(1).toISOString(),
        incidents: 2,
        peers: [{ thingId: peer.thingId, name: peer.label, count: 2 }],
        changes: [{ count: 3 }],
      },
    ]);
    expect(look?.recurring?.shared).toEqual(problem?.shared);

    // A later turn must not direct the assistant to a service the owner has since muted.
    await db.update(dispatches).set({ state: 'failed' }).where(eq(dispatches.id, turn.id));
    await looks.pass();
    await db
      .insert(watchOffs)
      .values({ ownerId: burrowId, thingId: peer.thingId, checkId: 'conn.answers', at: now });
    await db
      .update(lookResearches)
      .set({ stateAt: new Date(now.getTime() - RETRY_AFTER_MS) })
      .where(eq(lookResearches.id, research.id));
    await looks.pass();
    const again = await liveResearchRowForThing(db, burrowId, subject.thingId);
    if (!again?.dispatchId || again.dispatchId === turn.id) throw new Error('Missing retry');
    const [retry] = await db.select().from(dispatches).where(eq(dispatches.id, again.dispatchId));
    if (!retry) throw new Error('Missing retry turn');
    const context = await buildDispatchContext(services, retry);
    expect(context.look?.recurring?.count).toBe(3);
    expect(context.look?.recurring?.shared).toBeUndefined();
  });
});
