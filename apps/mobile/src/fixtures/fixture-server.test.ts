import { api, type RealtimeEvent } from '@whombat/core';
import { createFixtureFetch, type FixtureFetchOptions } from '@whombat/fixtures/fetch';
import { beforeEach, describe, expect, it } from 'vitest';
import { approvalScreen } from '../data/approval';
import { vaultAgentRows } from '../data/vault';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { minutesAfterSeed, worldContext } from '../test/world';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup(fetchOptions?: FixtureFetchOptions) {
  const timers: { fn: () => void; ms: number }[] = [];
  const now = createClock(minutesAfterSeed(0), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(fetchOptions),
    now,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  });
  const client = demoClient(server.fetch);
  const events: RealtimeEvent[] = [];
  server.realtime.onEvent((e) => events.push(e));
  server.realtime.connect();
  return { server, client, timers, events };
}

describe('fixture server', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('approve → APPROVED · DEPLOYING with Undo; undo → pending again', async () => {
    const result = await s.client.approvals.decide({
      params: { burrow, number: 12 },
      body: { decision: 'approve' },
    });
    if (result.status !== 'ok') throw new Error(result.status);
    // Viewed a few seconds after deciding.
    const ctx = worldContext(minutesAfterSeed(0.1));
    const approved = approvalScreen(result.data.approval, ctx, '#billing-v2');
    expect(approved.label).toBe('APPROVED · DEPLOYING');
    expect(approved.tone).toBe('ok');
    expect(approved.conditions[2]).toMatchObject({ note: 'you · just now', met: true });
    expect(approved.message).toContain('billing-api');
    expect(approved.footer).toEqual({ kind: 'undo', canUndo: true });
    expect(s.events.map((e) => e.type)).toEqual(['approval.updated']);

    const undone = await s.client.approvals.undo({ params: { burrow, number: 12 } });
    if (undone.status !== 'ok') throw new Error(undone.status);
    expect(approvalScreen(undone.data.approval, ctx).label).toBe('NEEDS A PERSON');
  });

  it('the agent in Mara’s Chat thinks, then its reply arrives live', async () => {
    const sent = await s.client.messages.send({
      params: { burrow, conversationId: 'cnv_dm-dusty' },
      body: { text: 'Can you check the VAT rounding too?', clientId: 'c-1' },
    });
    if (sent.status !== 'ok') throw new Error(sent.status);
    expect(s.events.map((e) => e.type)).toEqual(['typing']);
    expect(s.events[0]).toMatchObject({ type: 'typing', principalId: 'prn_dusty', active: true });
    expect(s.timers).toHaveLength(1);

    // Until the reply is "delivered", history does not show it.
    const before = await s.client.messages.list({ params: { burrow, conversationId: 'cnv_dm-dusty' } });
    expect(before.messages.at(-1)?.text).toBe('Can you check the VAT rounding too?');

    s.timers[0]?.fn();
    const created = s.events.at(-1);
    expect(created?.type).toBe('message.created');
    if (created?.type !== 'message.created') throw new Error('no reply');
    expect(created.message.authorId).toBe('prn_dusty');
    const after = await s.client.messages.list({ params: { burrow, conversationId: 'cnv_dm-dusty' } });
    expect(after.messages.at(-1)?.id).toBe(created.message.id);
    // Both sort after the Chat's history (the cache orders messages by time).
    const sentAt = Date.parse(sent.data.message.createdAt);
    const history = before.messages.slice(0, -1).map((m) => Date.parse(m.createdAt));
    expect(sentAt).toBeGreaterThan(Math.max(...history));
    expect(Date.parse(created.message.createdAt)).toBeGreaterThan(sentAt);
    expect(after.messages.at(-2)?.createdAt).toBe(sent.data.message.createdAt);
  });
});

describe('the Vault in the fixture world', () => {
  it('switches “Neo can use this” off and on, names an API’s variable, and keeps it (VS-03, CT-1240; AP-5280)', async () => {
    const s = setup();
    const entryId = 'vlt_grafana';
    const params = { burrow, entryId };
    const named = await s.client.request(api.vault.setKeyEnvName, {
      params,
      body: { envName: 'GRAFANA_TOKEN' },
    });
    if (named.status !== 'ok') throw new Error(named.status);
    expect(named.data.entry.key?.envName).toBe('GRAFANA_TOKEN');
    const off = await s.client.vault.takeKey({ params });
    if (off.status !== 'ok') throw new Error(off.status);
    expect(off.data.entry.key).toBeNull();
    const again = await s.client.vault.get({ params: { burrow, entryId } });
    expect(again.entry.key).toBeNull();
    const list = await s.client.vault.list({ params: { burrow } });
    expect(list.entries.find((e) => e.id === entryId)?.agentOn).toBe(false);
    // Settings → Agent → Keys lists the entries on for it (AP-4992).
    const rows = vaultAgentRows(list.entries);
    expect(rows.some((r) => r.entryId === entryId)).toBe(false);
    expect(rows.some((r) => r.entryId === 'vlt_homeassistant')).toBe(true);
  });
});
