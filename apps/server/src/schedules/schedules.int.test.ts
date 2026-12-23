/**
 * Agents schedule their own turns (docs/decisions/resourceful-agents.md RA-30, RA-DC12…RA-DC15; RA-DS34…RA-DS38):
 * the MCP `schedule` tool (create, list, cancel) for the person the turn is for, with a card in the room resolved per
 * viewer; the ticker (a fake clock) queuing `schedule` turns that carry `DispatchContext.schedule`, collapsing missed
 * runs, ending one-offs and expired ones (both keep the turn they queued last, RA-DS43;
 * a cancel or Remove takes a queued one with it); people's `schedules.*` (list, pause, resume, remove: the person it is
 * for only, one-agent.md OA-S13); a reminder in a person's Chat; and a recurring report in a thread of its own
 * (report-threads.md).
 */
import { api, buildPath, SCHEDULES_ACTIVE_MAX } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { settleThread } from '../chats/settle';
import { sendMessage } from '../commands/messages';
import { HOME_TOOLS, type HomeStub, stubHome } from '../connections/testing/tool-stubs';
import { agentSchedules, dispatches, events, messages, vaultNetworks } from '../db/schema/index';
import { callTool } from '../mcp/server';
import { loadMessages } from '../read/messages';
import { buildDispatchContext } from '../runtime/context';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { recordTurnFailure } from '../runtime/failure';
import { cancelDispatch } from '../runtime/stop';
import { IDS } from '../seed/test-world';
import { insertConnection, setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { addPersonalAgent } from '../test/personal';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { schedulesFor } from './ticker';

const t = useTestServer({ seed: true, app: true });
const MIN = 60_000;
const accounts: Record<string, string> = {};

beforeAll(async () => {
  accounts[IDS.mara] = await accountOf(t.services, IDS.mara);
});

type Out = Record<string, unknown> & {
  status?: string;
  schedule?: Record<string, unknown> & { id: string };
  schedules?: { id: string }[];
  others?: number;
  problems?: string[];
  message?: string;
  error?: { code: string; message: string };
};

/** A turn of `agentId` in `conversationId` for `forId` (null: nobody), and the `schedule` tool in it. */
async function turn(agentId: string, conversationId: string, forId: string | null, threadRootId?: string) {
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, agentId, conversationId, {
    onBehalfOfAccountId: forId ? accounts[forId] : null,
    threadRootId: threadRootId ?? null,
  });
  const auth: AgentAuth = { dispatchId, agentId, burrowId: t.burrowId };
  return {
    dispatchId,
    schedule: async (args: Record<string, unknown>) =>
      (await callTool(t.services, auth, 'schedule', args)).structuredContent as Out,
  };
}

async function scheduleRow(id: string) {
  const [row] = await t.services.db.select().from(agentSchedules).where(eq(agentSchedules.id, id));
  if (!row) throw new Error('no schedule');
  return row;
}

/** The turns a schedule queued. */
const turnsOf = (scheduleId: string) =>
  t.services.db.select().from(dispatches).where(eq(dispatches.scheduleId, scheduleId));

async function rest(who: string, method: 'GET' | 'POST' | 'DELETE', path: string) {
  const { cookie } = await sessionFor(t.services, who);
  const res = await t.api.inject({ method, url: `/api/v1${path}`, headers: { cookie } });
  return {
    status: res.statusCode,
    body: res.json() as Record<string, unknown> & { error?: { code: string } },
  };
}

const PROMPT = 'Check whether the staging deploy finished and tell Mara how it went.';
/** The first test's schedule, every 30 minutes: the ticker's tests run it. */
let made = '';

describe('the schedule tool (RA-30)', () => {
  it('makes one for the person the turn is for, active at once, with a card in the room', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 30 },
      prompt: PROMPT,
    });
    expect(res).toMatchObject({
      status: 'ok',
      schedule: { status: 'active', description: 'Every 30 minutes', prompt: PROMPT, runs: 0 },
      others: 0,
    });
    made = res.schedule?.id as string;
    const row = await scheduleRow(made);
    expect(row).toMatchObject({
      agentId: IDS.dusty,
      conversationId: IDS.billing,
      threadRootId: null,
      forAccountId: accounts[IDS.mara],
      status: 'active',
      createdByDispatchId: dusty.dispatchId,
    });
    expect((row.nextAt?.getTime() ?? 0) - row.anchorAt.getTime()).toBe(30 * MIN);
    expect((row.endsAt?.getTime() ?? 0) - row.createdAt.getTime()).toBe(90 * 86_400_000);
    // The card waits for the turn's reply (dusty-replies.md); a turn that ends without one posts it on its own.
    expect(row.messageId).toBeNull();
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    const posted = await scheduleRow(made);
    // The card: when, never the prompt, in its words; the schedule filled in for a reader (one-person.md OP-S79).
    const [card] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, posted.messageId as string));
    expect(card).toMatchObject({
      authorId: IDS.dusty,
      text: expect.stringContaining('every 30 minutes'),
      card: { kind: 'schedule', scheduleId: made },
      dispatchId: dusty.dispatchId,
    });
    const [forMara] = await loadMessages(t.services.db, [card as NonNullable<typeof card>], IDS.mara);
    expect(forMara?.card).toMatchObject({
      kind: 'schedule',
      schedule: { id: made, prompt: PROMPT, status: 'active' },
    });
    const [forNobody] = await loadMessages(t.services.db, [card as NonNullable<typeof card>], null);
    expect(forNobody?.card).toMatchObject({ kind: 'schedule', schedule: null });
    // Signed by the agent, without the prompt.
    const [signed] = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'schedule.created'), eq(events.actorId, IDS.dusty)));
    expect(signed).toMatchObject({ kind: 'System', text: 'Scheduled a turn' });
    expect(JSON.stringify(signed?.payload)).not.toContain('staging deploy');
  });

  it('comes with the turn’s reply as one message, its buttons making it a question', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const auth: AgentAuth = { dispatchId: dusty.dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    const reply = (
      await callTool(t.services, auth, 'post_message', {
        conversationId: IDS.billing,
        text: 'I’ll check the deploy every hour and tell you how it went.\n**REPLIES:** Stop checking | Every 2 hours',
      })
    ).structuredContent as { status: string; messageId: string };
    expect(reply.status).toBe('ok');
    const [message] = await t.services.db.select().from(messages).where(eq(messages.id, reply.messageId));
    // Buttons under a statement offer a next step: nothing waits for an answer.
    expect(message).toMatchObject({
      text: 'I’ll check the deploy every hour and tell you how it went.',
      card: { kind: 'schedule', scheduleId: id },
      suggestions: ['Stop checking', 'Every 2 hours'],
      asks: false,
    });
    expect((await scheduleRow(id)).messageId).toBe(reply.messageId);
    // Nothing is left to post when the turn ends, and the same words again are that message, not a second one.
    const again = (
      await callTool(t.services, auth, 'post_message', {
        conversationId: IDS.billing,
        text: 'I’ll check the deploy every hour and tell you how it went.',
        more: 'how I check it',
      })
    ).structuredContent as { messageId: string };
    expect(again.messageId).toBe(reply.messageId);
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    const cards = await t.services.db
      .select({ id: messages.id, more: messages.more })
      .from(messages)
      .where(eq(messages.id, reply.messageId));
    expect(cards[0]?.more).toMatchObject({ hint: 'how I check it' });
    const withCard = await t.services.db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.dispatchId, dusty.dispatchId));
    expect(withCard).toHaveLength(1);
  });

  /** The messages a turn posted, oldest first. */
  const turnMessages = (dispatchId: string) =>
    t.services.db.select().from(messages).where(eq(messages.dispatchId, dispatchId)).orderBy(messages.ord);
  const reply = (auth: AgentAuth, text: string) =>
    callTool(t.services, auth, 'post_message', { conversationId: IDS.billing, text });

  it('goes onto the reply the turn posted before it, when the turn ends', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const auth: AgentAuth = { dispatchId: dusty.dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    await reply(auth, 'I’ll look at the deploy every hour.');
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    expect((await scheduleRow(id)).messageId).toBeNull();
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      text: 'I’ll look at the deploy every hour.',
      card: { kind: 'schedule', scheduleId: id },
    });
    expect((await scheduleRow(id)).messageId).toBe(posted[0]?.id);
  });

  it('rides on the answer said again with its buttons, after the schedule was made', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const auth: AgentAuth = { dispatchId: dusty.dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const words = 'I’ll look at the deploy every hour. Shall I tell you only when it fails?';
    const first = (await reply(auth, words)).structuredContent as { messageId: string };
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    const again = (await reply(auth, `${words}\nREPLIES: Only when it fails | Every time`))
      .structuredContent as {
      messageId: string;
      asks: boolean;
    };
    expect(again).toMatchObject({ messageId: first.messageId, asks: true });
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      card: { kind: 'schedule', scheduleId: id },
      suggestions: ['Only when it fails', 'Every time'],
      asks: true,
    });
  });

  it('waits through a retried attempt and comes with the retry’s reply, once', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const auth: AgentAuth = { dispatchId: dusty.dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    expect(
      await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'failed', error: 'model timed out' }),
    ).toBe('queued');
    expect(await turnMessages(dusty.dispatchId)).toHaveLength(0);
    expect((await scheduleRow(id)).messageId).toBeNull();
    // The retry runs and answers.
    await t.services.db
      .update(dispatches)
      .set({ state: 'running' })
      .where(eq(dispatches.id, dusty.dispatchId));
    await reply(auth, 'I’ll look at the deploy every hour.');
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.card).toMatchObject({ kind: 'schedule', scheduleId: id });
  });

  it('never lands on the note saying the turn failed', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    // It failed for good before its card went out (the server stopped in between): a turn without Try again says so
    // in a plain note of its own, posted in the turn.
    const [row] = await t.services.db
      .update(dispatches)
      .set({ state: 'failed', trigger: 'automation' })
      .where(eq(dispatches.id, dusty.dispatchId))
      .returning();
    if (!row) throw new Error('no turn');
    await runInDispatchScope(dispatchScopeOf(row), () =>
      t.commit(IDS.dusty, recordTurnFailure, {
        dispatchId: dusty.dispatchId,
        code: 'internal',
        fallbackText: 'Something went wrong on my side.',
      }),
    );
    const [note] = await turnMessages(dusty.dispatchId);
    expect(note?.card).toBeNull();
    await t.services.runtime.sweep();
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(2);
    expect(posted[0]).toMatchObject({ id: note?.id, card: null });
    expect(posted[1]?.card).toMatchObject({ kind: 'schedule', scheduleId: id });
  });

  it('comes on its own when the person stopped the turn, once no runner holds it', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    // The runner holds the turn while it runs.
    await t.services.db
      .update(dispatches)
      .set({ leaseExpiresAt: new Date(Date.now() + 5 * MIN) })
      .where(eq(dispatches.id, dusty.dispatchId));
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    await t.commit(IDS.mara, cancelDispatch, { dispatchId: dusty.dispatchId });
    // Stopped, but its runner still holds it and may yet post its reply: the card waits.
    await t.services.runtime.sweep();
    expect((await scheduleRow(id)).messageId).toBeNull();
    // The runner never says it ended; its lease runs out.
    await t.services.db
      .update(dispatches)
      .set({ leaseExpiresAt: new Date(Date.now() - MIN) })
      .where(eq(dispatches.id, dusty.dispatchId));
    await t.services.runtime.sweep();
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.card).toMatchObject({ kind: 'schedule', scheduleId: id });
    expect((await scheduleRow(id)).messageId).toBe(posted[0]?.id);
    // Once posted, the next sweep leaves it.
    await t.services.runtime.sweep();
    expect(await turnMessages(dusty.dispatchId)).toHaveLength(1);
  });

  it('comes on its own after the box was down for days, while the schedule still runs', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: PROMPT,
    });
    const id = res.schedule?.id as string;
    // The server stopped before the turn's end posted the card, and came back three days later.
    await t.services.db
      .update(dispatches)
      .set({ state: 'failed', finishedAt: new Date(), leaseExpiresAt: null })
      .where(eq(dispatches.id, dusty.dispatchId));
    await t.services.db
      .update(agentSchedules)
      .set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * MIN) })
      .where(eq(agentSchedules.id, id));
    await t.services.runtime.sweep();
    const posted = await turnMessages(dusty.dispatchId);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.card).toMatchObject({ kind: 'schedule', scheduleId: id });
    expect((await scheduleRow(id)).messageId).toBe(posted[0]?.id);
  });

  it('says what to fix, and that a turn for nobody can’t schedule', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const past = await dusty.schedule({
      action: 'create',
      when: { kind: 'at', at: new Date(Date.now() - MIN).toISOString() },
      prompt: 'Too late',
    });
    expect(past).toEqual({ status: 'invalid', problems: [expect.stringContaining('passed')] });
    const often = await dusty.schedule({
      action: 'create',
      when: { kind: 'cron', expr: '* * * * *', zone: 'Europe/Amsterdam' },
      prompt: 'Every minute',
    });
    expect(often).toEqual({ status: 'invalid', problems: [expect.stringContaining('5 minutes')] });
    const short = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 2 },
      prompt: 'x',
    });
    expect(short.error?.code).toBe('validation_failed');
    // An outsiders' turn isn't served the tool (outsiders-turns.md OT-03): it neither sees the person's schedules in the
    // room nor makes or cancels one.
    const mine = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 90 },
      prompt: 'Check the invoices',
    });
    expect(mine).toMatchObject({ status: 'ok' });
    const nobody = await turn(IDS.dusty, IDS.billing, null);
    const listed = await nobody.schedule({ action: 'list' });
    expect(listed).toMatchObject({ error: { code: 'forbidden' } });
    expect(JSON.stringify(listed)).not.toContain('Check the invoices');
    expect(
      await nobody.schedule({ action: 'create', when: { kind: 'every', minutes: 60 }, prompt: 'x' }),
    ).toMatchObject({ error: { code: 'forbidden' } });
    const id = (mine as { schedule?: { id?: string } }).schedule?.id ?? '';
    expect(await nobody.schedule({ action: 'cancel', scheduleId: id })).toMatchObject({
      error: { code: 'forbidden' },
    });
    expect(await dusty.schedule({ action: 'cancel', scheduleId: id })).toMatchObject({ status: 'ok' });
  });

  it('keeps at most 20 active for the agent', async () => {
    const active = async () =>
      (await t.services.db.select().from(agentSchedules).where(eq(agentSchedules.status, 'active'))).length;
    const mara = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const mine: string[] = [];
    for (let i = await active(); i < SCHEDULES_ACTIVE_MAX; i++) {
      const res = await mara.schedule({
        action: 'create',
        when: { kind: 'every', minutes: 60 + i },
        prompt: `#${i}`,
      });
      expect(res.status).toBe('ok');
      mine.push(res.schedule?.id as string);
    }
    const over = await mara.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 600 },
      prompt: 'x',
    });
    expect(over.status).toBe('invalid');
    expect(over.problems).toHaveLength(1);
    // Mara keeps one of these; the rest end, so the next tests have room.
    for (const id of mine.slice(1))
      await t.services.db
        .update(agentSchedules)
        .set({ status: 'ended', endedReason: 'cancelled', nextAt: null })
        .where(eq(agentSchedules.id, id));
  });
});

describe('people’s schedules.* (RA-30)', () => {
  it('lists the schedules for the person, ended ones of the last week too', async () => {
    const inDm = await (await turn(IDS.dusty, IDS.dmDusty, IDS.mara)).schedule({
      action: 'create',
      when: { kind: 'every', minutes: 120 },
      prompt: 'Mara’s private reminder',
    });
    const dmId = inDm.schedule?.id as string;
    const path = buildPath(api.schedules.list.path, { burrow: 'burrow-hq' });
    const mara = (await rest(IDS.mara, 'GET', path)).body.schedules as Record<string, unknown>[];
    expect(mara.find((s) => s.id === dmId)).toMatchObject({ prompt: 'Mara’s private reminder' });
    expect(mara.every((s) => !('forName' in s) && !('canChange' in s))).toBe(true);
    expect(mara.some((s) => s.status === 'ended')).toBe(true);
  });

  it('pauses, resumes and removes, for the person it is for only', async () => {
    const made = await (await turn(IDS.dusty, IDS.billing, IDS.mara)).schedule({
      action: 'create',
      when: { kind: 'every', minutes: 75 },
      prompt: 'Check the printer queue',
    });
    const id = made.schedule?.id as string;
    const at = (action: 'pause' | 'resume' | 'remove') =>
      buildPath(api.schedules[action].path, { burrow: 'burrow-hq', scheduleId: id });
    const paused = await rest(IDS.mara, 'POST', at('pause'));
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ schedule: { id, status: 'paused', nextAt: null } });
    const resumed = await rest(IDS.mara, 'POST', at('resume'));
    expect(resumed.body).toMatchObject({ schedule: { id, status: 'active' } });
    expect((await scheduleRow(id)).nextAt).not.toBeNull();
    const removed = await rest(IDS.mara, 'DELETE', at('remove'));
    expect(removed.body).toMatchObject({ schedule: { id, status: 'ended', endedReason: 'cancelled' } });
    expect((await rest(IDS.mara, 'DELETE', at('remove'))).status).toBe(409);
    const signed = await t.services.db
      .select({ type: events.type, text: events.text })
      .from(events)
      .where(eq(events.type, 'schedule.paused'));
    expect(signed.map((e) => e.text)).toContain('Paused Dusty’s schedule');
  });
});

describe('the ticker (RA-30)', () => {
  it('queues the turn at its time, for its person, carrying the schedule; missed runs collapse', async () => {
    const row = await scheduleRow(made);
    const first = new Date(row.anchorAt.getTime() + 30 * MIN + 1000);
    // Not due before its time.
    expect(await schedulesFor(t.services).tick(new Date(row.anchorAt.getTime() + 29 * MIN))).toBe(0);
    expect(await schedulesFor(t.services).tick(first)).toBeGreaterThanOrEqual(1);
    const turns = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.scheduleId, row.id), eq(dispatches.trigger, 'schedule')));
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      agentId: IDS.dusty,
      conversationId: IDS.billing,
      threadRootId: null,
      onBehalfOfAccountId: accounts[IDS.mara],
      state: 'queued',
    });
    const after = await scheduleRow(row.id);
    expect(after).toMatchObject({ runs: 1, status: 'active' });
    expect(after.nextAt?.getTime()).toBe(row.anchorAt.getTime() + 60 * MIN);
    const context = await buildDispatchContext(t.services, turns[0] as NonNullable<(typeof turns)[0]>);
    expect(context.schedule).toEqual({
      id: row.id,
      prompt: PROMPT,
      when: { kind: 'every', minutes: 30 },
      runs: 1,
      nextAt: after.nextAt?.toISOString(),
    });
    // Five hours later: one turn, not nine; the next run after now.
    const later = new Date(row.anchorAt.getTime() + 5 * 60 * MIN + 1000);
    await schedulesFor(t.services).tick(later);
    const ran = async () =>
      (await t.services.db.select().from(dispatches).where(eq(dispatches.scheduleId, row.id))).length;
    expect(await ran()).toBe(2);
    const collapsed = await scheduleRow(row.id);
    expect(collapsed.runs).toBe(2);
    expect(collapsed.nextAt?.getTime()).toBe(row.anchorAt.getTime() + 5.5 * 60 * MIN);
    // A tick again at the same moment runs nothing twice.
    expect(await schedulesFor(t.services).tick(later)).toBe(0);
    expect(await ran()).toBe(2);
  });

  it('ends a one-off after it ran and a repeating one after its 90 days', async () => {
    const mara = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const at = new Date(Date.now() + 10 * MIN);
    const once = await mara.schedule({
      action: 'create',
      when: { kind: 'at', at: at.toISOString() },
      prompt: 'Once',
    });
    const onceId = once.schedule?.id as string;
    await schedulesFor(t.services).tick(new Date(at.getTime() + 1000));
    expect(await scheduleRow(onceId)).toMatchObject({
      status: 'ended',
      endedReason: 'done',
      runs: 1,
      nextAt: null,
    });
    // Ending it doesn't take its run with it: the turn the tick queued stays queued, for its person (RA-DS43).
    expect(await turnsOf(onceId)).toMatchObject([
      {
        agentId: IDS.dusty,
        trigger: 'schedule',
        conversationId: IDS.billing,
        onBehalfOfAccountId: accounts[IDS.mara],
        state: 'queued',
        error: null,
      },
    ]);

    const daily = await mara.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 1440 },
      prompt: 'Daily',
    });
    const dailyId = daily.schedule?.id as string;
    const ends = (await scheduleRow(dailyId)).endsAt as Date;
    await schedulesFor(t.services).tick(new Date(ends.getTime() + MIN));
    expect(await scheduleRow(dailyId)).toMatchObject({ status: 'ended', endedReason: 'expired', runs: 1 });
    // Its last run, queued as its 90 days ran out, runs too.
    expect(await turnsOf(dailyId)).toMatchObject([{ trigger: 'schedule', state: 'queued', error: null }]);
  });

  it('the agent’s cancel and a person’s Remove still take a queued run with them (RA-DS43)', async () => {
    const queuedRun = async (prompt: string) => {
      const made = await (await turn(IDS.dusty, IDS.billing, IDS.mara)).schedule({
        action: 'create',
        when: { kind: 'every', minutes: 45 },
        prompt,
      });
      const id = made.schedule?.id as string;
      const row = await scheduleRow(id);
      await schedulesFor(t.services).tick(new Date(row.anchorAt.getTime() + 45 * MIN + 1000));
      expect(await turnsOf(id)).toMatchObject([{ trigger: 'schedule', state: 'queued' }]);
      return id;
    };
    const stopped = [{ trigger: 'schedule', state: 'cancelled', error: 'schedule_stopped' }];

    const byAgent = await queuedRun('Check the queue');
    const cancelled = await (await turn(IDS.dusty, IDS.billing, IDS.mara)).schedule({
      action: 'cancel',
      scheduleId: byAgent,
    });
    expect(cancelled).toMatchObject({ status: 'ok', schedule: { id: byAgent, status: 'ended' } });
    expect(await scheduleRow(byAgent)).toMatchObject({ status: 'ended', endedReason: 'cancelled' });
    expect(await turnsOf(byAgent)).toMatchObject(stopped);

    const byPerson = await queuedRun('Check the backlog');
    const removed = await rest(
      IDS.mara,
      'DELETE',
      buildPath(api.schedules.remove.path, { burrow: 'burrow-hq', scheduleId: byPerson }),
    );
    expect(removed.body).toMatchObject({
      schedule: { id: byPerson, status: 'ended', endedReason: 'cancelled' },
    });
    expect(await turnsOf(byPerson)).toMatchObject(stopped);
  });
});

describe('a check Whombat reads by itself (schedule-checks.md)', () => {
  const TOKEN = 'ha-llat-check-Qm4Zx8Wc2Vb6';
  const CHECK = { connection: 'home-assistant', tool: 'GetLiveContext', path: '/usb/connected' };
  let home: HomeStub;
  /** What Home Assistant answers now; null: an error. */
  let answer: unknown = { usb: { connected: false }, disk: { freeGb: 412 } };
  let at = 0;

  beforeAll(async () => {
    const live = HOME_TOOLS.find((tool) => tool.name === 'GetLiveContext');
    if (!live) throw new Error('no read tool');
    const before = live.answer;
    live.answer = () => {
      if (answer === null) throw new Error('down');
      return JSON.stringify(answer);
    };
    home = await stubHome(TOKEN);
    useVaultNetForTests(t.services, {
      resolve: async () => [{ address: '192.168.90.10', family: 4 }],
      dialAddress: () => '127.0.0.1',
      deadlineMs: 3000,
    });
    await t.services.db.insert(vaultNetworks).values({
      id: 'vnw_schedule_check',
      cidr: '192.168.90.0/24',
      ports: [home.port],
      note: 'Check stub',
      addedAt: t.services.clock(),
    });
    await insertConnection(t.services, {
      catalogId: 'homeassistant',
      burrowId: t.burrowId,
      connectedById: IDS.mara,
      label: 'Home Assistant',
      handle: 'home-assistant',
      fields: { url: `http://ha.home.test:${home.port}` },
      secret: TOKEN,
    });
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    return async () => {
      live.answer = before;
      await home.close();
    };
  });

  /** The next run of a schedule: the tick, and the look beside it. Returns how many turns it has started so far. */
  async function run(id: string) {
    const row = await scheduleRow(id);
    at = Math.max(at, row.nextAt?.getTime() ?? 0) + 1000;
    await schedulesFor(t.services).tick(new Date(at));
    await schedulesFor(t.services).looked();
    return (await turnsOf(id)).length;
  }

  it('starts a turn only when its condition comes true, and tells that turn why', async () => {
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const res = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 5 },
      prompt: 'The phone is plugged in again: end its quiet time.',
      check: { ...CHECK, wakeWhen: 'is', value: true },
    });
    expect(res).toMatchObject({ status: 'ok', schedule: { check: { lastRead: 'false', holds: false } } });
    const id = res.schedule?.id as string;
    expect(await run(id)).toBe(0);
    expect(await run(id)).toBe(0);
    // Nothing started, so nothing ran: the looks are counted apart.
    expect(await scheduleRow(id)).toMatchObject({ runs: 0, lastRunAt: null, checkState: { looks: 3 } });

    answer = { usb: { connected: true }, disk: { freeGb: 412 } };
    expect(await run(id)).toBe(1);
    // Still so: it was told once.
    expect(await run(id)).toBe(1);
    const [woken] = await turnsOf(id);
    expect(woken).toMatchObject({ trigger: 'schedule', onBehalfOfAccountId: accounts[IDS.mara] });
    const context = await buildDispatchContext(t.services, woken as NonNullable<typeof woken>);
    expect(context.schedule?.check).toMatchObject({ why: 'holds', was: 'false', now: 'true' });
    expect(context.schedule?.check?.reads).toContain('GetLiveContext /usb/connected');
    expect(await scheduleRow(id)).toMatchObject({ runs: 1 });
    await dusty.schedule({ action: 'cancel', scheduleId: id });
  });

  it('is given to a schedule that ran every time, which then goes quiet', async () => {
    answer = { usb: { connected: true }, disk: { freeGb: 412 } };
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const made = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: 'Warn Mara when less than 200 GB is free.',
    });
    const id = made.schedule?.id as string;
    expect(await run(id)).toBe(1);
    const disk = { ...CHECK, path: '/disk/freeGb', wakeWhen: 'below', value: 200 };
    expect(await dusty.schedule({ action: 'check', scheduleId: id, check: disk })).toMatchObject({
      status: 'ok',
      schedule: { id, check: { lastRead: '412' } },
    });
    expect(await run(id)).toBe(1);
    answer = { disk: { freeGb: 180 } };
    expect(await run(id)).toBe(2);
    // It can't post a report at every run as well.
    expect(await dusty.schedule({ action: 'report', scheduleId: id, report: 'Free space' })).toMatchObject({
      status: 'invalid',
    });
    await dusty.schedule({ action: 'cancel', scheduleId: id });
  });

  it('says once that it can’t be read, also when the agent may no longer read there', async () => {
    answer = { usb: { connected: false } };
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const made = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 5 },
      prompt: 'Tell Mara when it changes.',
      check: { ...CHECK, wakeWhen: 'changes' },
    });
    const id = made.schedule?.id as string;
    await setConnectionKeys(t.services, IDS.dusty, { read: 'cannot', write: 'cannot' });
    expect(await run(id)).toBe(1);
    expect(await run(id)).toBe(1);
    const [woken] = await turnsOf(id);
    const context = await buildDispatchContext(t.services, woken as NonNullable<typeof woken>);
    expect(context.schedule?.check).toMatchObject({ why: 'unreadable', was: 'false' });
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    // Allowed again, the same value: quiet again.
    expect(await run(id)).toBe(1);
    await dusty.schedule({ action: 'cancel', scheduleId: id });
  });

  it('wakes the agent when its 90 days are up, for nobody looks after that', async () => {
    answer = { usb: { connected: false } };
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const made = await dusty.schedule({
      action: 'create',
      when: { kind: 'every', minutes: 5 },
      prompt: 'Tell Mara when it changes.',
      check: { ...CHECK, wakeWhen: 'changes' },
    });
    const id = made.schedule?.id as string;
    const next = (await scheduleRow(id)).nextAt as Date;
    await t.services.db
      .update(agentSchedules)
      .set({ endsAt: new Date(next.getTime() + 2 * MIN) })
      .where(eq(agentSchedules.id, id));
    await schedulesFor(t.services).tick(new Date(next.getTime() + 1000));
    await schedulesFor(t.services).looked();
    expect(await scheduleRow(id)).toMatchObject({ status: 'ended', endedReason: 'expired', runs: 1 });
    const [woken] = await turnsOf(id);
    const context = await buildDispatchContext(t.services, woken as NonNullable<typeof woken>);
    expect(context.schedule?.check).toMatchObject({ why: 'ending' });
  });

  it('is refused with what to change when it can’t work: a write, no such value, no such connection, asks first', async () => {
    answer = { usb: { connected: false } };
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara);
    const count = async () => (await t.services.db.select().from(agentSchedules)).length;
    const before = await count();
    const make = (check: Record<string, unknown>) =>
      dusty.schedule({ action: 'create', when: { kind: 'every', minutes: 5 }, prompt: 'Look.', check });
    const problem = async (check: Record<string, unknown>) => {
      const res = await make(check);
      expect(res.status, JSON.stringify(check)).toBe('invalid');
      return (res.problems ?? []).join(' ');
    };
    expect(
      await problem({ ...CHECK, tool: 'HassTurnOn', arguments: { name: 'x' }, wakeWhen: 'changes' }),
    ).toContain('only reads');
    expect(await problem({ ...CHECK, path: '/usb/gone', wakeWhen: 'changes' })).toContain('/usb/gone');
    expect(await problem({ ...CHECK, connection: 'nowhere', wakeWhen: 'changes' })).toContain('nowhere');
    expect(await problem({ ...CHECK, wakeWhen: 'below', value: 5 })).toContain('number');
    expect(await problem({ connection: CHECK.connection, tool: CHECK.tool, wakeWhen: 'changes' })).toContain(
      'path',
    );
    await setConnectionKeys(t.services, IDS.dusty, { read: 'ask', write: 'ask' });
    expect(await problem({ ...CHECK, wakeWhen: 'changes' })).toContain('asks the person');
    await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
    expect(await count()).toBe(before);
  });
});

describe('renewing (RA-30)', () => {
  it('renews one of Mara’s that ran its 90 days', async () => {
    const made = await (await turn(IDS.dusty, IDS.billing, IDS.mara)).schedule({
      action: 'create',
      when: { kind: 'every', minutes: 1440 },
      prompt: 'Check the backups',
    });
    const id = made.schedule?.id as string;
    // Its 90 days ran out.
    await t.services.db
      .update(agentSchedules)
      .set({ status: 'ended', endedReason: 'expired', nextAt: null, endsAt: new Date(Date.now() - MIN) })
      .where(eq(agentSchedules.id, id));
    const res = await rest(
      IDS.mara,
      'POST',
      buildPath(api.schedules.resume.path, { burrow: 'burrow-hq', scheduleId: id }),
    );
    expect(res.body).toMatchObject({ schedule: { status: 'active', endedReason: null } });
    const renewed = await scheduleRow(id);
    expect((renewed.endsAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(89 * 86_400_000);
  });
});

describe('a reminder in a person’s Chat (RA-30, RA-04)', () => {
  it('schedules for them and wakes the agent for them at its time', async () => {
    const chat = await addPersonalAgent(t.services, t.burrowId, IDS.mara, { services: null });
    const reminder = await (await turn(chat.agentId, chat.dmId, IDS.mara)).schedule({
      action: 'create',
      when: { kind: 'every', minutes: 60 },
      prompt: 'Remind Mara to call the accountant.',
    });
    expect(reminder.status).toBe('ok');
    const id = reminder.schedule?.id as string;
    const row = await scheduleRow(id);
    await schedulesFor(t.services).tick(new Date(row.anchorAt.getTime() + 61 * MIN));
    expect(await turnsOf(id)).toMatchObject([
      {
        agentId: IDS.dusty,
        trigger: 'schedule',
        conversationId: chat.dmId,
        onBehalfOfAccountId: accounts[IDS.mara],
      },
    ]);
    const path = buildPath(api.schedules.list.path, { burrow: 'burrow-hq' });
    const ids = async (who: string) =>
      ((await rest(who, 'GET', path)).body.schedules as { id: string }[]).map((s) => s.id);
    expect(await ids(IDS.mara)).toContain(id);
  });
});

describe('a promised check in Chat', () => {
  it('runs in the original language and thread even after the person settles it', async () => {
    const chat = await addPersonalAgent(t.services, t.burrowId, IDS.mara, { services: null });
    const ask = await t.commit(IDS.mara, sendMessage, {
      conversationId: chat.dmId,
      text: 'Kun je de back-up straks controleren?',
    });
    if (ask.status !== 'ok') throw new Error('missing question');
    const rootId = ask.result.id;
    const dusty = await turn(chat.agentId, chat.dmId, IDS.mara, rootId);
    const at = new Date(Date.now() + 15 * MIN);
    const promised = await dusty.schedule({
      action: 'create',
      when: { kind: 'at', at: at.toISOString() },
      prompt: PROMPT,
    });
    if (!promised.schedule) throw new Error('no schedule');
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: new Date() })
      .where(eq(dispatches.threadRootId, rootId));
    const settled = await t.commit(IDS.mara, settleThread, { rootId, settled: true });
    expect(settled.status).toBe('ok');
    await schedulesFor(t.services).tick(new Date(at.getTime() + 1000));
    const [check] = await turnsOf(promised.schedule.id);
    if (!check) throw new Error('lost check');
    expect(check).toMatchObject({ threadRootId: rootId, state: 'queued', trigger: 'schedule' });
    const context = await buildDispatchContext(t.services, check);
    expect(context.replyLanguage).toBe('nl');
    expect(context.schedule?.prompt).toBe(PROMPT);
  });
});

describe('a recurring report in a thread of its own (report-threads.md)', () => {
  const DAILY = { kind: 'cron', expr: '5 22 * * *', zone: 'Europe/Amsterdam' } as const;
  /** A thread of the billing room the report is asked for in. */
  async function askedIn(): Promise<string> {
    const [root] = await t.services.db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, IDS.billing), isNull(messages.threadRootId)))
      .limit(1);
    if (!root) throw new Error('no thread');
    return root.id;
  }
  const cardsOf = async (scheduleId: string) =>
    (await t.services.db.select().from(messages).where(eq(messages.conversationId, IDS.billing))).filter(
      (m) => (m.card as { scheduleId?: string } | null)?.scheduleId === scheduleId,
    );

  it('starts its thread with its card, posts there and runs until someone stops it', async () => {
    const asked = await askedIn();
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara, asked);
    const res = await dusty.schedule({
      action: 'create',
      when: DAILY,
      prompt: 'Work out what the battery saved today and post it with this month’s chart.',
      report: '**Battery** savings',
    });
    expect(res).toMatchObject({ status: 'ok', schedule: { report: 'Battery savings', endsAt: null } });
    const id = res.schedule?.id as string;
    const row = await scheduleRow(id);
    expect(row).toMatchObject({ reportTitle: 'Battery savings', endsAt: null, conversationId: IDS.billing });
    expect(row.threadRootId).not.toBe(asked);
    expect(row.messageId).toBe(row.threadRootId);
    // Its card is the new thread's first message, named by the title, and the turn that made it adds no other.
    const [root] = await t.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, row.threadRootId as string));
    expect(root).toMatchObject({
      authorId: IDS.dusty,
      threadRootId: null,
      card: { kind: 'schedule', scheduleId: id },
      text: expect.stringMatching(/^\*\*Battery savings\*\*\n.*every day at 22:05/),
    });
    await t.services.runtime.finalize(dusty.dispatchId, { outcome: 'done' });
    expect((await cardsOf(id)).map((m) => m.id)).toEqual([row.threadRootId]);
    // Its run is a turn in its own thread that knows it is the report.
    await schedulesFor(t.services).tick(new Date((row.nextAt?.getTime() ?? 0) + 1000));
    const [run] = await turnsOf(id);
    expect(run).toMatchObject({
      trigger: 'schedule',
      conversationId: IDS.billing,
      threadRootId: row.threadRootId,
    });
    const context = await buildDispatchContext(t.services, run as NonNullable<typeof run>);
    expect(context.schedule?.report).toBe('Battery savings');
    // A report repeats.
    const once = await dusty.schedule({
      action: 'create',
      when: { kind: 'at', at: new Date(Date.now() + 60 * MIN).toISOString() },
      prompt: 'Sum up.',
      report: 'Once',
    });
    expect(once.status).toBe('invalid');
    expect(once.problems?.join(' ')).toContain('repeats');
    await dusty.schedule({ action: 'cancel', scheduleId: id });
  });

  it('moves a schedule already posting a report where it was made, which keeps running after a pause', async () => {
    const asked = await askedIn();
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara, asked);
    const made = await dusty.schedule({ action: 'create', when: DAILY, prompt: 'Sum up the backups.' });
    const id = made.schedule?.id as string;
    expect(await scheduleRow(id)).toMatchObject({ threadRootId: asked, reportTitle: null });
    // Its next run moves it.
    const later = await turn(IDS.dusty, IDS.billing, IDS.mara, asked);
    const moved = await later.schedule({ action: 'report', scheduleId: id, report: 'Backups this week' });
    expect(moved).toMatchObject({
      status: 'ok',
      schedule: { id, report: 'Backups this week', endsAt: null },
    });
    const row = await scheduleRow(id);
    expect(row.threadRootId).not.toBe(asked);
    expect(row.messageId).toBe(row.threadRootId);
    const [signed] = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'schedule.moved'), eq(events.actorId, IDS.dusty)));
    expect(signed?.payload).toMatchObject({
      scheduleId: id,
      fromThreadRootId: asked,
      threadRootId: row.threadRootId,
    });
    // Asked again, it keeps the thread it has.
    const again = await later.schedule({ action: 'report', scheduleId: id, report: 'Another name' });
    expect(again.schedule?.threadRootId).toBe(row.threadRootId);
    // A pause and a resume give it no 90 days.
    const path = (verb: 'pause' | 'resume') =>
      buildPath(api.schedules[verb].path, { burrow: 'burrow-hq', scheduleId: id });
    expect((await rest(IDS.mara, 'POST', path('pause'))).status).toBe(200);
    expect((await rest(IDS.mara, 'POST', path('resume'))).status).toBe(200);
    expect(await scheduleRow(id)).toMatchObject({ status: 'active', endsAt: null });
    await later.schedule({ action: 'cancel', scheduleId: id });
  });
  it('keeps a run’s numbers and draws them on its card, with a finished month’s chart left in the thread', async () => {
    const asked = await askedIn();
    const dusty = await turn(IDS.dusty, IDS.billing, IDS.mara, asked);
    const plain = await dusty.schedule({ action: 'create', when: DAILY, prompt: 'Sum up the backups.' });
    const bars = { name: 'Saved that day', unit: '€' };
    const line = { name: 'Month so far', unit: '€' };
    // Only a report keeps numbers.
    const refused = await dusty.schedule({
      action: 'record',
      scheduleId: plain.schedule?.id,
      bars,
      points: [{ day: '2026-11-29', bar: 1 }],
    });
    expect(refused.status).toBe('invalid');
    const made = await dusty.schedule({
      action: 'create',
      when: DAILY,
      prompt: 'Battery savings.',
      report: 'Battery',
    });
    const id = made.schedule?.id as string;
    const root = (await scheduleRow(id)).threadRootId as string;
    const recorded = await dusty.schedule({
      action: 'record',
      scheduleId: id,
      bars,
      line,
      points: [
        { day: '2026-11-29', bar: 1.5, line: 30 },
        { day: '2026-11-30', bar: -2.1, line: 27.9 },
      ],
    });
    expect(recorded.status).toBe('ok');
    const card = async () => {
      const [m] = await t.services.db.select().from(messages).where(eq(messages.id, root));
      return m as NonNullable<typeof m>;
    };
    const first = await card();
    expect(first.text).toMatch(/^\*\*Battery\*\*\n/);
    expect(first.text).toContain('30 Nov');
    expect(first.text).toContain('```html');
    // Drawn again in place, not edited by anyone, and nobody is told.
    expect(first.editedAt).toBeNull();
    // The next day starts December: November's chart stays in the thread, and the card shows December.
    await dusty.schedule({
      action: 'record',
      scheduleId: id,
      bars,
      line,
      points: [{ day: '2026-12-01', bar: 3, line: 3 }],
    });
    expect((await card()).text).toContain('1 Dec');
    const replies = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ authorId: IDS.dusty, card: null });
    expect(replies[0]?.text).toContain('November 2026');
    // Its next run is given what was recorded.
    const row = await scheduleRow(id);
    expect(row.reportNumbers?.points).toHaveLength(3);
    await schedulesFor(t.services).tick(new Date((row.nextAt?.getTime() ?? 0) + 1000));
    const [run] = await turnsOf(id);
    const context = await buildDispatchContext(t.services, run as NonNullable<typeof run>);
    expect(context.schedule?.recorded?.points.at(-1)).toMatchObject({ day: '2026-12-01', bar: 3 });
    await dusty.schedule({ action: 'cancel', scheduleId: id });
    await dusty.schedule({ action: 'cancel', scheduleId: plain.schedule?.id });
  });
});
