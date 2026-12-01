/**
 * Who sees which channel (docs/decisions/members-channels.md): a channel open only to the members picked is listed,
 * read, heard about live, counted and notified only for them, the owner and admins; taking someone out holds at once
 * and tells their apps; a turn a member asked for reads and finds nothing in a channel they don't see; a channel says
 * when the assistant works there. Needs Postgres: the rule is read from the channel, its rows and the people on every
 * read, and the searches and counts are SQL.
 */
import {
  DispatchContext,
  MCP_TOOLS,
  type MemberAccess,
  newId,
  type RealtimeEvent,
  topics,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import {
  agentSchedules,
  conversations,
  dispatches,
  notifications,
  principals,
  runs,
} from '../db/schema/index';
import { indexMessage } from '../domain/search-index';
import { onBehalfOf, TOOL_HANDLERS, type ToolContext } from '../mcp/tools';
import { personUnreadCounts } from '../read/conversations';
import { memberMayReceive } from '../realtime/hub';
import { publishDispatch } from '../runtime/activity';
import { buildDispatchContext, type DispatchRow } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { publishPeopleChanged } from './commands';
import { addTestMember } from './testing';

const t = useTestServer({ seed: true, app: true });
const B = '/api/v1/burrows/burrow-hq';
const cookies: Record<string, string> = {};
const frames: { topic: string; event: RealtimeEvent }[] = [];
/** Picked for the private channel. */
let lina: string;
/** Not picked: sees only the channels open to everyone. */
let otto: string;
/** An admin: sees every channel. */
let pia: string;
let open: string;
let secret: string;

async function addMember(name: string, access: MemberAccess): Promise<string> {
  const id = await addTestMember(t, name, access, IDS.mara);
  cookies[id] = (await sessionFor(t.services, id)).cookie;
  return id;
}

const call = (who: string, method: string, url: string, payload?: object) =>
  t.api.inject({
    method,
    url: `${B}${url}`,
    headers: { cookie: cookies[who] as string },
    ...(payload ? { payload } : {}),
  });

async function ok<T>(res: Promise<{ statusCode: number; body: string; json(): unknown }>): Promise<T> {
  const r = await res;
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as T;
}

type Listed = { id: string; visibility: string; memberIds: string[]; working: boolean };
const listed = async (who: string, archived = false) =>
  (await ok<{ channels: Listed[] }>(call(who, 'GET', `/channels${archived ? '?archived=true' : ''}`)))
    .channels;

async function post(authorId: string, conversationId: string, text: string, threadRootId?: string) {
  const res = await t.commit(authorId, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id as string;
}

const told = (type: string) => frames.filter((f) => f.event.type === type).map((f) => f.topic);

beforeAll(async () => {
  cookies[IDS.mara] = (await sessionFor(t.services, IDS.mara)).cookie;
  lina = await addMember('Lina', 'ask');
  otto = await addMember('Otto', 'ask');
  pia = await addMember('Pia', 'talk');
  await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, pia));
  t.services.push.control = async () => {};
  t.services.bus.onFrame((f) => frames.push({ topic: f.topic, event: f.event }));
  open = (await ok<{ channel: { id: string } }>(call(IDS.mara, 'POST', '/channels', { name: 'lobby' })))
    .channel.id;
});

beforeEach(() => {
  frames.length = 0;
});

describe('a channel open only to the members picked', () => {
  it('is made by the owner for Lina, and only the owner, admins and Lina hear of it and list it', async () => {
    const made = await ok<{ channel: Listed }>(
      call(IDS.mara, 'POST', '/channels', { name: 'board', visibility: 'picked', memberIds: [lina] }),
    );
    secret = made.channel.id;
    expect(made.channel).toMatchObject({ visibility: 'picked', memberIds: [lina], working: false });
    expect(told('channels.changed').sort()).toEqual(
      [topics.me(IDS.mara), topics.me(lina), topics.me(pia)].sort(),
    );
    expect((await listed(lina)).map((c) => c.id)).toEqual(expect.arrayContaining([open, secret]));
    expect((await listed(pia)).map((c) => c.id)).toContain(secret);
    expect((await listed(otto)).map((c) => c.id)).toEqual([open]);
    // The owner and admins see every channel: picking them, or someone who isn't a member here, is refused.
    for (const memberIds of [[IDS.mara], [pia], ['prn_nobody']])
      expect(
        (await call(IDS.mara, 'POST', '/channels', { name: 'x', visibility: 'picked', memberIds }))
          .statusCode,
      ).toBe(400);
  });

  it('answers “not found” to Otto for everything in it', async () => {
    const root = await post(lina, secret, 'Budget for next year');
    for (const url of [`/channels/${secret}/threads`, `/channels/${secret}/unread`])
      expect((await call(otto, 'GET', url)).statusCode, url).toBe(404);
    expect(
      (await call(otto, 'POST', `/channels/${secret}/threads/${root}/read`, { messageId: root })).statusCode,
    ).toBe(404);
    expect((await call(lina, 'GET', `/channels/${secret}/threads`)).statusCode).toBe(200);
  });

  it('is never heard live, counted or notified for Otto, also when he is named there', async () => {
    const said = await post(IDS.mara, secret, '@Otto @Lina have a look');
    await t.services.background.settle();
    const rows = await t.services.db
      .select({ principalId: notifications.principalId })
      .from(notifications)
      .where(eq(notifications.messageId, said));
    expect(rows.map((r) => r.principalId)).toContain(lina);
    expect(rows.map((r) => r.principalId)).not.toContain(otto);
    expect(told('conversation.unread')).not.toContain(topics.me(otto));
    expect([...(await personUnreadCounts(t.services.db, t.burrowId, secret, null)).keys()].sort()).toEqual(
      [IDS.mara, lina, pia].sort(),
    );
    const created = frames.find(
      (f) => f.event.type === 'message.created' && f.topic === topics.conversation(secret),
    );
    if (!created) throw new Error('no frame');
    const hears = (id: string) =>
      memberMayReceive(t.services, { id, burrowId: t.burrowId }, created.topic, created.event);
    expect([await hears(lina), await hears(otto), await hears(pia)]).toEqual([true, false, true]);
  });

  it('lets a member in or out at once, and tells them', async () => {
    const owner = (await call(otto, 'PATCH', `/channels/${secret}`, { memberIds: [lina, otto] })).statusCode;
    expect(owner).toBe(403);
    await ok(call(IDS.mara, 'PATCH', `/channels/${secret}`, { memberIds: [lina, otto] }));
    expect(told('channels.changed')).toContain(topics.me(otto));
    expect((await listed(otto)).map((c) => c.id)).toContain(secret);
    frames.length = 0;
    await ok(call(IDS.mara, 'PATCH', `/channels/${secret}`, { memberIds: [otto] }));
    // Lina is taken out: she hears that it changed, and from now on it isn't there for her.
    expect(told('channels.changed')).toContain(topics.me(lina));
    expect((await listed(lina)).map((c) => c.id)).not.toContain(secret);
    expect((await call(lina, 'GET', `/channels/${secret}/threads`)).statusCode).toBe(404);
    // Opened to everyone, its list is gone: picking again starts from what is sent then.
    const opened = await ok<{ channel: Listed }>(
      call(pia, 'PATCH', `/channels/${secret}`, { visibility: 'everyone' }),
    );
    expect(opened.channel).toMatchObject({ visibility: 'everyone', memberIds: [] });
    expect((await listed(lina)).map((c) => c.id)).toContain(secret);
    const closed = await ok<{ channel: Listed }>(
      call(pia, 'PATCH', `/channels/${secret}`, { visibility: 'picked' }),
    );
    expect(closed.channel.memberIds).toEqual([]);
    await ok(call(IDS.mara, 'PATCH', `/channels/${secret}`, { memberIds: [lina] }));
  });

  it('names to each person only a channel they see when the people on the Whombat change', async () => {
    // The channel kept from Otto is the oldest one, which everyone used to be told about.
    const [was] = await t.services.db
      .select({ createdAt: conversations.createdAt })
      .from(conversations)
      .where(eq(conversations.id, secret));
    await t.services.db
      .update(conversations)
      .set({ createdAt: new Date('2000-01-01T00:00:00Z') })
      .where(eq(conversations.id, secret));
    try {
      const named = new Map<string, string>();
      await t.services.db.transaction((tx) =>
        publishPeopleChanged(
          {
            tx,
            publish: (topic, event) => {
              if (event.type === 'channels.changed') named.set(topic, event.conversationId);
            },
          },
          t.burrowId,
        ),
      );
      expect(named.get(topics.me(IDS.mara))).toBe(secret);
      expect(named.get(topics.me(lina))).toBe(secret);
      expect(named.get(topics.me(otto))).toEqual(expect.any(String));
      expect(named.get(topics.me(otto))).not.toBe(secret);
    } finally {
      if (was) await t.services.db.update(conversations).set(was).where(eq(conversations.id, secret));
    }
  });

  it('shows the owner and admins archived channels, never a member', async () => {
    const old = (await ok<{ channel: { id: string } }>(call(pia, 'POST', '/channels', { name: 'old' })))
      .channel.id;
    await ok(call(pia, 'PATCH', `/channels/${old}`, { archived: true }));
    expect((await listed(pia, true)).map((c) => c.id)).toContain(old);
    expect((await listed(IDS.mara, true)).map((c) => c.id)).toContain(old);
    expect((await listed(otto, true)).map((c) => c.id)).not.toContain(old);
  });
});

describe('the assistant in a turn a member asked for', () => {
  const WORD = 'zebracrossingSECRET';
  let turnOf: (asker: string) => Promise<DispatchRow>;

  beforeAll(async () => {
    const hidden = await post(IDS.mara, secret, `The plan is ${WORD}.`);
    await indexMessage(t.services.db, hidden);
    turnOf = async (asker: string) => {
      const asked = await post(asker, open, '@Dusty what did they decide?');
      const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, asked));
      if (!row) throw new Error('no turn');
      return row;
    };
  });

  const ctxOf = async (dispatch: DispatchRow): Promise<ToolContext> => ({
    services: t.services,
    agentId: IDS.dusty,
    burrowId: t.burrowId,
    dispatch,
    onBehalfOf: await onBehalfOf(t.services, dispatch),
  });
  const read = (ctx: ToolContext, conversationId: string) =>
    TOOL_HANDLERS.read_conversation(
      ctx,
      MCP_TOOLS.read_conversation.input.parse({ conversationId, limit: 20 }),
    );
  const search = async (ctx: ToolContext) => {
    const out = await TOOL_HANDLERS.search(ctx, MCP_TOOLS.search.input.parse({ query: WORD }));
    return out.status === 'ok' ? out.results : [];
  };

  it('reads and finds nothing in a channel the member doesn’t see, and its prompt says so', async () => {
    const turn = await turnOf(otto);
    expect(turn.askedById).toBe(otto);
    const ctx = await ctxOf(turn);
    await expect(read(ctx, secret)).rejects.toMatchObject({ code: 'not_found' });
    await expect(read(ctx, open)).resolves.toMatchObject({ status: 'ok' });
    expect(await search(ctx)).toEqual([]);
    // Nor does it write there.
    await expect(
      TOOL_HANDLERS.post_message(
        ctx,
        MCP_TOOLS.post_message.input.parse({ conversationId: secret, text: 'hello' }),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    const context = DispatchContext.parse(await buildDispatchContext(t.services, turn));
    expect(context.facts[0]).toContain('Otto');
  });

  it('starts no run and posts no card or action in a channel the member doesn’t see, nor works on a run there', async () => {
    // A member who may have work done: their turn isn't kept to its own conversation.
    const turn = await turnOf(await addMember('Wes', 'work'));
    expect(turn.capped).toBe(false);
    const ctx = await ctxOf(turn);
    const action = { type: 'merge_pr', params: { prNumber: 7, base: 'main' } } as const;
    const there = [
      () =>
        TOOL_HANDLERS.start_run(
          ctx,
          MCP_TOOLS.start_run.input.parse({
            conversationId: secret,
            title: 'Fix the invoice',
            repo: 'acme/web',
            branch: 'feat/invoice',
            steps: [{ title: 'Fix it', detail: '' }],
          }),
        ),
      () =>
        TOOL_HANDLERS.request_approval(
          ctx,
          MCP_TOOLS.request_approval.input.parse({
            conversationId: secret,
            action,
            whatHappens: ['Merge it'],
            explainer: 'Ready',
            summary: 'Ready',
          }),
        ),
      () =>
        TOOL_HANDLERS.perform_action(
          ctx,
          MCP_TOOLS.perform_action.input.parse({ conversationId: secret, action, reason: 'Ready' }),
        ),
    ];
    for (const call of there) await expect(call()).rejects.toMatchObject({ code: 'not_found' });
    const number = 7201;
    await t.services.db.insert(runs).values({
      id: newId('run'),
      burrowId: t.burrowId,
      number,
      agentId: IDS.dusty,
      title: 'tidy the plan',
      branch: 'feat/plan',
      status: 'live',
      askedById: IDS.mara,
      conversationId: secret,
      startedAt: new Date(),
    });
    await expect(
      TOOL_HANDLERS.run_files(ctx, MCP_TOOLS.run_files.input.parse({ run: number, files: [] })),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('neither lists nor cancels a schedule in a channel the member doesn’t see', async () => {
    const turn = await turnOf(otto);
    const id = newId('agentSchedule');
    const now = new Date();
    await t.services.db.insert(agentSchedules).values({
      id,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      conversationId: secret,
      forAccountId: turn.onBehalfOfAccountId as string,
      prompt: 'Read the plan out.',
      when: { kind: 'every', minutes: 60 },
      status: 'active',
      nextAt: new Date(now.getTime() + 3_600_000),
      anchorAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const schedule = (ctx: ToolContext, input: Record<string, unknown>) =>
      TOOL_HANDLERS.schedule(ctx, MCP_TOOLS.schedule.input.parse(input));
    const ids = (out: unknown) =>
      ((out as { schedules?: { id: string }[] }).schedules ?? []).map((x) => x.id);
    const ottos = await ctxOf(turn);
    expect(ids(await schedule(ottos, { action: 'list' }))).not.toContain(id);
    await expect(schedule(ottos, { action: 'cancel', scheduleId: id })).rejects.toMatchObject({
      code: 'not_found',
    });
    // Lina sees the channel: her turn lists it.
    expect(ids(await schedule(await ctxOf(await turnOf(lina)), { action: 'list' }))).toContain(id);
    const [row] = await t.services.db.select().from(agentSchedules).where(eq(agentSchedules.id, id));
    expect(row?.status).toBe('active');
  });

  it('reads it in a turn of someone who sees it, and in the owner’s own turns', async () => {
    for (const asker of [lina, IDS.mara]) {
      const turn = await turnOf(asker);
      const ctx = await ctxOf(turn);
      await expect(read(ctx, secret)).resolves.toMatchObject({ status: 'ok' });
      expect((await search(ctx)).length).toBeGreaterThan(0);
    }
    // The owner sees every channel: nothing is kept from their own turns.
    const context = DispatchContext.parse(await buildDispatchContext(t.services, await turnOf(IDS.mara)));
    expect(context.facts.join('\n')).not.toContain('see every channel');
  });
});

describe('a channel says when the assistant works there', () => {
  it('while a turn runs in one of its threads, and everyone who sees it hears when that starts and ends', async () => {
    // Earlier tests left turns queued: they end first, so this one is the only one.
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: new Date() })
      .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
    await post(lina, secret, '@Dusty sum it up');
    await t.services.background.settle();
    expect((await listed(lina)).find((c) => c.id === secret)?.working).toBe(true);
    expect(told('channels.changed')).toEqual(expect.arrayContaining([topics.me(lina), topics.me(IDS.mara)]));
    expect(told('channels.changed')).not.toContain(topics.me(otto));

    frames.length = 0;
    const running = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.conversationId, secret), eq(dispatches.state, 'queued')));
    await t.services.pipeline.transact(t.burrowId, async (session) => {
      for (const row of running) {
        const [done] = await session.tx
          .update(dispatches)
          .set({ state: 'done', finishedAt: new Date() })
          .where(eq(dispatches.id, row.id))
          .returning();
        if (done) publishDispatch(session, done);
      }
    });
    await t.services.background.settle();
    expect((await listed(lina)).find((c) => c.id === secret)?.working).toBe(false);
    expect(told('channels.changed')).toContain(topics.me(lina));
  });
});
