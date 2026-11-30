/**
 * A Servers command a member's turn asks the owner for, read by the member (docs/decisions/members-channels.md): the
 * command is on the owner's card and in the words the card was posted with, and nowhere a member reads it (the session's
 * reads, its live frames, their notification, the channel's thread rows), nor in what the assistant reads in a turn the
 * member asked for. Needs Postgres and the fake hosts service: the card is made as a real Servers call makes it.
 */
import { turnPrompt } from '@whombat/agent-runtime';
import { MCP_TOOLS, newId, topics } from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { decideApproval } from '../commands/approvals';
import { sendMessage } from '../commands/messages';
import { CONNECTION_TOOL_HANDLERS } from '../connections/tools';
import {
  approvals,
  conversations,
  dispatches,
  messages,
  notifications,
  serverAsks,
} from '../db/schema/index';
import { startHosts } from '../hosts/index';
import { ensureServersConnection } from '../hosts/provision';
import { FakeHostsService } from '../hosts/testing/fake';
import type { TestSessionClient } from '../managed/testing';
import { onBehalfOf, TOOL_HANDLERS, type ToolContext } from '../mcp/tools';
import { loadMessageRow, loadMessages } from '../read/messages';
import { buildDispatchContext, type DispatchRow } from '../runtime/context';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { setConnectionKeys } from '../test/connections';
import { useManagedRuntime } from '../test/managed';

const fake = new FakeHostsService();
const m = useManagedRuntime({
  seed: true,
  env: { WHOMBAT_HOSTS_SOCKET: fake.socket, WHOMBAT_HOSTS_TOKEN_FILE: fake.tokenFile },
});

/** The command, and a word of it that must never reach the member. */
const COMMAND = 'cat /srv/payroll/zebra-ledger.csv';
const SECRET = 'zebra-ledger';

let member: string;
let noor: TestSessionClient;
let channelId: string;

const ctxOf = async (dispatch: DispatchRow): Promise<ToolContext> => ({
  services: m.t.services,
  agentId: IDS.dusty,
  burrowId: m.t.burrowId,
  dispatch,
  onBehalfOf: await onBehalfOf(m.t.services, dispatch),
});

beforeAll(async () => {
  await fake.start();
  startHosts(m.t.services);
  // Made here as the server's start makes it (both share one tool sync): it is there with its tools once this returns.
  if (!(await ensureServersConnection(m.t.services))) throw new Error('no Servers connection');
  await setConnectionKeys(m.t.services, IDS.dusty, { read: 'can', write: 'can' });
  // The owner set this server to ask before risky actions: a command there waits for their yes.
  await m.t.services.db.insert(serverAsks).values({
    burrowId: TEST_BURROW_ID,
    serverId: 'shale',
    asksFirst: 'risky',
    changedById: IDS.mara,
    changedAt: new Date(),
  });
  member = await addTestMember(m.t, 'Noor', 'ask', IDS.mara);
  channelId = newId('conversation');
  await m.t.services.db
    .insert(conversations)
    .values({ id: channelId, burrowId: TEST_BURROW_ID, kind: 'channel', slug: 'ops', title: 'ops' });
  noor = await m.client(await m.enroll(member));
});

afterAll(async () => {
  await fake.stop();
});

describe('a Servers command card a member’s turn asks for', () => {
  it('keeps the command away from everything the member and their turn read', async () => {
    noor.send({ t: 'subscribe', sub: 'ops', topics: [topics.conversation(channelId)] });
    await noor.waitFor((x) => x.t === 'subscribed');

    // Noor asks in the channel; the turn the mention starts asks the owner before it runs the command.
    const asked = await m.t.commit(member, sendMessage, {
      conversationId: channelId,
      text: '@Dusty what is in the payroll file on shale?',
    });
    if (asked.status !== 'ok') throw new Error('not posted');
    const rootId = asked.result.id as string;
    const [turn] = await m.t.services.db.select().from(dispatches).where(eq(dispatches.messageId, rootId));
    if (!turn) throw new Error('no turn');
    expect(turn).toMatchObject({ askedById: member, capped: true });
    const ctx = await ctxOf(turn);
    // As the turn's MCP calls run: in its scope, capped as it is.
    const called = await runInDispatchScope(dispatchScopeOf(turn), () =>
      CONNECTION_TOOL_HANDLERS.connection_call(
        ctx,
        MCP_TOOLS.connection_call.input.parse({
          connection: 'servers',
          tool: 'server_command',
          arguments: { server: 'shale', command: COMMAND, reason: 'Read the file' },
        }),
      ),
    );
    expect(called.status).toBe('pending_approval');
    await m.t.services.background.settle();
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.conversationId, channelId))
      .orderBy(desc(approvals.number))
      .limit(1);
    if (!approval?.messageId) throw new Error('no card');
    const cardId = approval.messageId;

    // The owner's card and the words it was posted with name the command.
    const row = await loadMessageRow(m.t.services.db, cardId);
    if (!row) throw new Error('no message');
    expect(row.threadRootId).toBe(rootId);
    expect(row.text).toContain(SECRET);
    const [owners] = await loadMessages(m.t.services.db, [row], IDS.mara);
    expect(JSON.stringify(owners)).toContain(SECRET);

    // Live: the frame that brought the card to Noor's device.
    await m.runtime.events.flushed();
    const frame = await noor.waitFor(
      (x) =>
        x.t === 'event' &&
        (x as unknown as { event: { message?: { id: string } } }).event.message?.id === cardId,
    );
    // Read: the thread, the message itself and the channel's thread rows on Noor's session.
    const params = { burrow: 'burrow-hq', messageId: rootId };
    const thread = await noor.request('messages.thread', { params, query: {} });
    const one = await noor.request('messages.get', { params: { burrow: 'burrow-hq', messageId: cardId } });
    const rows = await noor.request('channels.threads', {
      params: { burrow: 'burrow-hq', conversationId: channelId },
      query: {},
    });
    for (const answer of [thread, one, rows]) expect(answer).toMatchObject({ t: 'result' });
    // Noor wrote the thread, so the card's message tells her.
    const told = await m.t.services.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.messageId, cardId), eq(notifications.principalId, member)));
    expect(told).toHaveLength(1);
    // The assistant in Noor's turn: what it reads and its prompt.
    const read = await TOOL_HANDLERS.read_conversation(
      ctx,
      MCP_TOOLS.read_conversation.input.parse({ conversationId: channelId, threadRootId: rootId, limit: 20 }),
    );
    const context = await buildDispatchContext(m.t.services, turn);
    // A card an outsiders' automation posted: a turn reads its message as a quoted line, still in the member's words.
    await m.t.services.db.update(messages).set({ outsidersRun: true }).where(eq(messages.id, cardId));
    const readQuoted = await TOOL_HANDLERS.read_conversation(
      ctx,
      MCP_TOOLS.read_conversation.input.parse({ conversationId: channelId, threadRootId: rootId, limit: 20 }),
    );
    const contextQuoted = await buildDispatchContext(m.t.services, turn);
    await m.t.services.db.update(messages).set({ outsidersRun: false }).where(eq(messages.id, cardId));
    // The approval's search document holds the card in full; the server's name finds it.
    const found = await TOOL_HANDLERS.search(ctx, MCP_TOOLS.search.input.parse({ query: 'shale' }));
    // The owner says no: the reply under the card names it as the member's card does.
    const declined = await m.t.commit(IDS.mara, decideApproval, {
      number: approval.number,
      decision: 'decline',
    });
    expect(declined.status).toBe('ok');
    const after = await noor.request('messages.thread', { params, query: {} });

    const shown = { frame, thread, one, rows, told, read, context, readQuoted, contextQuoted, found, after };
    const leaks = Object.entries(shown).filter(([, value]) => JSON.stringify(value).includes(SECRET));
    expect(leaks.map(([what]) => what)).toEqual([]);
    // What the member reads still says what the card is about and that it waits for the owner.
    const card = (one as unknown as { output: { message: { text: string; card: { approval: unknown } } } })
      .output.message;
    expect(card.text).toContain('server_command');
    expect(card.card.approval).toMatchObject({
      state: 'pending',
      action: { type: 'connection_call', params: { tool: 'server_command' } },
    });
  });

  it('after the owner’s yes, the turn that carries on for the member reads the call as the member’s card', async () => {
    const asked = await m.t.commit(member, sendMessage, {
      conversationId: channelId,
      text: '@Dusty and the ledger on shale?',
    });
    if (asked.status !== 'ok') throw new Error('not posted');
    const [turn] = await m.t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.messageId, asked.result.id as string));
    if (!turn) throw new Error('no turn');
    const called = await runInDispatchScope(dispatchScopeOf(turn), async () =>
      CONNECTION_TOOL_HANDLERS.connection_call(
        await ctxOf(turn),
        MCP_TOOLS.connection_call.input.parse({
          connection: 'servers',
          tool: 'server_command',
          arguments: { server: 'shale', command: COMMAND, reason: 'Read the file' },
        }),
      ),
    );
    expect(called.status).toBe('pending_approval');
    // The asking turn ended; the owner's yes runs the call and wakes the assistant for Noor again.
    await m.t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: new Date() })
      .where(eq(dispatches.id, turn.id));
    await m.t.services.background.settle();
    const [approval] = await m.t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.createdByDispatchId, turn.id));
    if (!approval) throw new Error('no card');
    const approved = await m.t.commit(IDS.mara, decideApproval, {
      number: approval.number,
      decision: 'approve',
    });
    expect(approved.status).toBe('ok');
    const woken = async () =>
      (
        await m.t.services.db
          .select()
          .from(dispatches)
          .where(and(eq(dispatches.approvalId, approval.id), eq(dispatches.trigger, 'approval_granted')))
      )[0];
    await expect.poll(async () => (await woken())?.id ?? null, { timeout: 10_000 }).not.toBeNull();
    const wake = await woken();
    if (!wake) throw new Error('not woken');
    expect(wake).toMatchObject({ askedById: member, capped: true });

    const context = await buildDispatchContext(m.t.services, wake);
    expect(context.grantedApproval).toMatchObject({
      id: approval.id,
      state: 'approved',
      action: { type: 'connection_call', params: { tool: 'server_command' } },
    });
    // What the call returned stays: Noor asked for it and the owner said yes. Nothing else names the command.
    expect(context.grantedResult).toMatchObject({ outcome: 'done' });
    expect(JSON.stringify({ ...context, grantedResult: null })).not.toContain(SECRET);
    const prompt = turnPrompt(context);
    expect(prompt).toContain('[[/call result]]');
    expect(prompt.replace(/\[\[call result[\s\S]*?\[\[\/call result\]\]/g, '')).not.toContain(SECRET);
  });
});
