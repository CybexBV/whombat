/**
 * Channels (docs/decisions/members-channels.md): only the owner makes and changes one, every
 * change is a signed event that everyone on the Whombat hears, everyone lists them with their own unread threads, reads
 * and settles their threads, and hears about mentions of them and replies in threads they wrote in. Needs Postgres:
 * the thread lists, unread counts and settling are SQL over the messages, markers and dispatches.
 */
import {
  type AnyEndpoint,
  type Approval,
  api,
  type MemberAccess,
  newId,
  type RealtimeEvent,
  topics,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { liveDispatch, RUNNER, runnerCall } from '../agent-commands/testing';
import { sendMessage } from '../commands/messages';
import { approvals, dispatches, events, messages, notifications, principals, runs } from '../db/schema/index';
import { onBehalfOf } from '../mcp/tools';
import { eventForMember } from '../members/approval-view';
import { personUnreadCounts } from '../read/conversations';
import { loadMessageRow, loadMessages } from '../read/messages';
import { aboutChannel } from '../realtime/hub';
import type { HandlerContext } from '../routes/define';
import { workRoutes } from '../routes/work';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { withRollbackSchema } from '../test/release';
import { sessionFor } from '../test/tokens';
import { createChannel } from './commands';
import { channelRoutes } from './routes';
import { addTestMember } from './testing';

const t = useTestServer({ seed: true, app: true });
const B = '/api/v1/burrows/burrow-hq';
const cookies: Record<string, string> = {};
const frames: { topic: string; event: RealtimeEvent }[] = [];
let ask: string;
let talk: string;
let work: string;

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

async function post(authorId: string, conversationId: string, text: string, threadRootId?: string) {
  const res = await t.commit(authorId, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id as string;
}

async function newChannel(name: string): Promise<string> {
  const { channel } = await ok<{ channel: { id: string } }>(call(IDS.mara, 'POST', '/channels', { name }));
  return channel.id;
}

/** The turns queued in a channel, oldest first. */
async function turns(conversationId: string) {
  return t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.conversationId, conversationId), eq(dispatches.state, 'queued')))
    .orderBy(dispatches.createdAt, dispatches.id);
}

beforeAll(async () => {
  cookies[IDS.mara] = (await sessionFor(t.services, IDS.mara)).cookie;
  ask = await addMember('Noor', 'ask');
  talk = await addMember('Tess', 'talk');
  work = await addMember('Wim', 'work');
  t.services.push.control = async () => {};
  t.services.bus.onFrame((f) => frames.push({ topic: f.topic, event: f.event }));
});

beforeEach(() => {
  frames.length = 0;
});

describe('making and changing channels', () => {
  it('lets only the owner make and change one, signs ids only and tells everyone', async () => {
    const refused = await call(ask, 'POST', '/channels', { name: 'algemeen' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'not_allowed', details: { code: 'owner_only' } } });

    const id = await newChannel('Algemeen overleg');
    const listed = await ok<{ channels: { id: string; slug: string; name: string }[] }>(
      call(ask, 'GET', '/channels'),
    );
    expect(listed.channels).toContainEqual(
      expect.objectContaining({ id, slug: 'algemeen-overleg', name: 'Algemeen overleg', archived: false }),
    );
    const told = frames.filter((f) => f.event.type === 'channels.changed').map((f) => f.topic);
    expect(told).toEqual(expect.arrayContaining([`me:${IDS.mara}`, `me:${ask}`, `me:${talk}`, `me:${work}`]));

    const [created] = await t.services.db
      .select()
      .from(events)
      .where(eq(events.type, 'channel.created'))
      .orderBy(events.seq);
    expect(created?.payload).toEqual({ conversationId: id });

    expect((await call(work, 'PATCH', `/channels/${id}`, { name: 'x' })).statusCode).toBe(403);
    const renamed = await ok<{ channel: { name: string; assistantListens: string } }>(
      call(IDS.mara, 'PATCH', `/channels/${id}`, { name: 'Overleg', assistantListens: 'all' }),
    );
    expect(renamed.channel).toMatchObject({ name: 'Overleg', assistantListens: 'all' });

    await ok(call(IDS.mara, 'PATCH', `/channels/${id}`, { archived: true }));
    const open = await ok<{ channels: { id: string }[] }>(call(ask, 'GET', '/channels'));
    expect(open.channels.map((c) => c.id)).not.toContain(id);
  });

  it('makes no channel while the release the box would go back to doesn’t know members', async () => {
    const opened = t.services.releaseCompatibility;
    try {
      for (const schema of [null, '0049_update_notes'] as const) {
        t.services.releaseCompatibility = withRollbackSchema(schema);
        const refused = await call(IDS.mara, 'POST', '/channels', { name: 'later' });
        expect(refused.statusCode).toBe(409);
        expect(refused.json()).toMatchObject({ error: { details: { code: 'members_later' } } });
      }
    } finally {
      t.services.releaseCompatibility = opened;
    }
  });

  it('sends an app from before channels none, refuses it every other channel op, and sends it no turn’s work in one', async () => {
    const list = channelRoutes.find((d) => d.endpoint === api.channels.list);
    const none = await list?.handler({
      services: t.services,
      query: {},
      protocolMinor: 23,
    } as unknown as HandlerContext<typeof api.channels.list>);
    expect(none).toEqual({ channels: [] });
    // Chat's list stays the owner's rooms only.
    const chats = await ok<{ chats: { id: string }[] }>(call(IDS.mara, 'GET', '/chats'));
    const ids = (await ok<{ channels: { id: string }[] }>(call(IDS.mara, 'GET', '/channels'))).channels.map(
      (c) => c.id,
    );
    expect(chats.chats.some((c) => ids.includes(c.id))).toBe(false);
    const id = await newChannel('older-apps');
    for (const endpoint of [api.channels.people, api.channels.threads, api.channels.create]) {
      const def = channelRoutes.find((d) => d.endpoint === endpoint);
      const answer = def?.handler({
        services: t.services,
        access: { burrow: { id: t.burrowId }, principal: { id: IDS.mara } },
        params: { conversationId: id },
        query: {},
        body: { name: 'x' },
        protocolMinor: 23,
      } as unknown as HandlerContext<typeof api.channels.people>);
      await expect(answer).rejects.toMatchObject({ code: 'not_found' });
    }
    const card = { conversationId: id } as unknown as Approval;
    const burrowTopic = topics.burrow(t.burrowId);
    expect(await aboutChannel(t.services, burrowTopic, { type: 'approval.updated', approval: card })).toBe(
      true,
    );
    const chat = { conversationId: IDS.dmDusty } as unknown as Approval;
    expect(await aboutChannel(t.services, burrowTopic, { type: 'approval.updated', approval: chat })).toBe(
      false,
    );
  });

  it('lists, reads and sends an app from before channels no run asked in one', async () => {
    const id = await newChannel('older-runs');
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 7101,
      agentId: IDS.dusty,
      title: 'tidy the notes',
      branch: 'feat/older-runs',
      status: 'live',
      askedById: work,
      conversationId: id,
      startedAt: new Date(),
    });
    const handle = (endpoint: AnyEndpoint, protocolMinor?: number) =>
      workRoutes
        .find((d) => d.endpoint === endpoint)
        ?.handler({
          services: t.services,
          access: { burrow: { id: t.burrowId }, principal: { id: IDS.mara, kind: 'person' } },
          params: { number: 7101 },
          query: { limit: 200 },
          protocolMinor,
        } as unknown as HandlerContext<typeof api.runs.list>);
    const listed = async (minor?: number) =>
      ((await handle(api.runs.list, minor)) as { runs: { id: string }[] }).runs.map((r) => r.id);
    expect(await listed()).toContain(runId);
    expect(await listed(23)).not.toContain(runId);
    await expect(handle(api.runs.get, 23)).rejects.toMatchObject({ code: 'not_found' });
    await expect(handle(api.runs.log, 23)).rejects.toMatchObject({ code: 'not_found' });
    const line = { type: 'run.log', runId, line: { seq: 1, at: new Date().toISOString(), text: 'x' } };
    expect(await aboutChannel(t.services, topics.run(runId), line as unknown as RealtimeEvent)).toBe(true);
  });
});

describe('threads in a channel', () => {
  it('opens a thread for every top-level message, with unread markers per person', async () => {
    const id = await newChannel('threads');
    const root = await post(talk, id, 'Lunch at noon?');
    const owner = await ok<{ threads: { rootId: string; unread: number }[] }>(
      call(IDS.mara, 'GET', `/channels/${id}/unread`),
    );
    expect(owner.threads).toEqual([{ rootId: root, unread: 1 }]);
    // The writer has nothing new in it.
    expect((await ok<{ threads: unknown[] }>(call(talk, 'GET', `/channels/${id}/unread`))).threads).toEqual(
      [],
    );

    const reply = await post(ask, id, 'Yes!', root);
    const listed = await ok<{ threads: { rootId: string; replyCount: number; room?: string }[] }>(
      call(work, 'GET', `/channels/${id}/threads?state=open`),
    );
    expect(listed.threads).toEqual([expect.objectContaining({ rootId: root, replyCount: 1 })]);
    expect(listed.threads[0]).not.toHaveProperty('room');
    const channel = (await ok<{ channels: { id: string; unread: number }[] }>(call(work, 'GET', '/channels')))
      .channels;
    expect(channel.find((c) => c.id === id)?.unread).toBe(1);

    // Reading is the reader's own; the others still see it as new.
    await ok(call(work, 'POST', `/channels/${id}/threads/${root}/read`, { messageId: reply }));
    expect((await ok<{ threads: unknown[] }>(call(work, 'GET', `/channels/${id}/unread`))).threads).toEqual(
      [],
    );
    expect(
      (await ok<{ threads: unknown[] }>(call(IDS.mara, 'GET', `/channels/${id}/unread`))).threads,
    ).toHaveLength(1);
    await ok(call(work, 'POST', `/channels/${id}/threads/${root}/unread`));
    expect(
      (await ok<{ threads: unknown[] }>(call(work, 'GET', `/channels/${id}/unread`))).threads,
    ).toHaveLength(1);

    // A member settles it for everyone; everyone with the channel open hears it.
    const settled = await ok<{ thread: { settled: { how: string } | null }; eventId?: string }>(
      call(talk, 'PUT', `/channels/${id}/threads/${root}/settled`, { settled: true }),
    );
    expect(settled.thread.settled).toMatchObject({ how: 'person' });
    expect(settled.eventId).toEqual(expect.any(String));
    expect(frames).toContainEqual(
      expect.objectContaining({
        topic: `conv:${id}`,
        event: expect.objectContaining({
          type: 'channel.settled',
          conversationId: id,
          rootId: root,
          eventId: settled.eventId,
        }),
      }),
    );
    const shelf = await ok<{ threads: { rootId: string }[] }>(
      call(IDS.mara, 'GET', `/channels/${id}/threads?state=settled`),
    );
    expect(shelf.threads.map((x) => x.rootId)).toEqual([root]);
  });

  it('stops waiting on the assistant’s question once anyone in the channel answers it', async () => {
    const id = await newChannel('questions');
    const root = await post(talk, id, '@Dusty can you book the room?');
    const asked = await t.commit(IDS.dusty, sendMessage, {
      conversationId: id,
      text: 'For how many people?',
      threadRootId: root,
      asks: true,
    });
    expect(asked.status).toBe('ok');
    const row = async () =>
      (
        await ok<{ threads: { rootId: string; waiting?: boolean }[] }>(
          call(IDS.mara, 'GET', `/channels/${id}/threads?state=open`),
        )
      ).threads.find((th) => th.rootId === root);
    expect((await row())?.waiting).toBe(true);
    // A member answers, not the owner: the question is answered for everyone.
    await post(ask, id, 'Six.', root);
    expect((await row())?.waiting).toBe(false);
  });

  it('never names another room’s thread through a channel', async () => {
    const id = await newChannel('walls');
    const elsewhere = await post(IDS.mara, IDS.dmDusty, 'Private');
    const res = await call(ask, 'POST', `/channels/${id}/threads/${elsewhere}/read`, {
      messageId: elsewhere,
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('who hears about a channel message', () => {
  it('tells everyone who sees it about every new message and reply, each at their own level, and each their own badge', async () => {
    const id = await newChannel('heard');
    frames.length = 0;
    // Tess hears only about mentions of her and threads she wrote in here; nobody else's choice changes.
    const chosen = await ok<{ channel: { notify: string } }>(
      call(talk, 'PUT', `/channels/${id}/notify`, { notify: 'mentions' }),
    );
    expect(chosen.channel.notify).toBe('mentions');
    expect(frames.filter((f) => f.event.type === 'channels.changed').map((f) => f.topic)).toEqual([
      `me:${talk}`,
    ]);
    const listed = async (who: string) =>
      (await ok<{ channels: { id: string; notify: string }[] }>(call(who, 'GET', '/channels'))).channels.find(
        (c) => c.id === id,
      )?.notify;
    expect(await listed(talk)).toBe('mentions');
    expect(await listed(work)).toBe('all');
    expect(await listed(IDS.mara)).toBe('all');
    const root = await post(ask, id, 'Who has the keys?');
    const said = [root];
    said.push(await post(IDS.mara, id, '@Wim do you?', root));
    said.push(await post(talk, id, 'Not me.', root));
    const rows = await t.services.db
      .select({
        principalId: notifications.principalId,
        kind: notifications.kind,
        messageId: notifications.messageId,
      })
      .from(notifications)
      .where(inArray(notifications.messageId, said));
    const of = (who: string, messageId: string) =>
      rows.filter((r) => r.principalId === who && r.messageId === messageId).map((r) => r.kind);
    // A new message: the owner and Wim hear it; Noor wrote it, Tess chose less.
    expect(of(IDS.mara, root)).toEqual(['message']);
    expect(of(work, root)).toEqual(['message']);
    expect(of(ask, root)).toEqual([]);
    expect(of(talk, root)).toEqual([]);
    // Wim is named; Noor wrote the thread; nobody hears about their own message.
    expect(of(work, said[1] as string)).toEqual(['mention']);
    expect(of(ask, said[1] as string)).toEqual(['reply']);
    expect(rows.filter((r) => r.principalId === talk)).toEqual([]);
    // Back to the default.
    const back = await ok<{ channel: { notify: string } }>(
      call(talk, 'PUT', `/channels/${id}/notify`, { notify: null }),
    );
    expect(back.channel.notify).toBe('all');
    // Every person's devices get the channel's badge on their own topic.
    const badges = frames.filter((f) => f.event.type === 'conversation.unread').map((f) => f.topic);
    expect(badges).toEqual(expect.arrayContaining([`me:${IDS.mara}`, `me:${ask}`, `me:${work}`]));
  });
});

describe('what a member hears besides', () => {
  it('tells no member about an archived channel, and counts it in no member’s badge', async () => {
    const id = await newChannel('kept');
    const root = await post(ask, id, 'Old news');
    await ok(call(IDS.mara, 'PATCH', `/channels/${id}`, { archived: true }));
    frames.length = 0;
    const said = await post(IDS.mara, id, '@Wim @Noor still here?', root);
    const rows = await t.services.db
      .select({ principalId: notifications.principalId })
      .from(notifications)
      .where(eq(notifications.messageId, said));
    expect(rows.filter((r) => r.principalId === ask || r.principalId === work)).toEqual([]);
    const badges = frames.filter((f) => f.event.type === 'conversation.unread').map((f) => f.topic);
    expect(badges).not.toContain(`me:${ask}`);
    expect(badges).not.toContain(`me:${work}`);
    expect([...(await personUnreadCounts(t.services.db, t.burrowId, id, null)).keys()]).toEqual([IDS.mara]);
  });

  it('sends a read or a mark unread only to the reader’s own devices', async () => {
    const id = await newChannel('reads');
    const root = await post(talk, id, 'Hello');
    const badges = () =>
      frames
        .filter((f) => f.event.type === 'conversation.unread' && f.event.conversationId === id)
        .map((f) => f.topic);
    frames.length = 0;
    await ok(call(work, 'POST', `/channels/${id}/threads/${root}/read`, { messageId: root }));
    await t.services.background.settle();
    expect(badges()).toEqual([`me:${work}`]);
    frames.length = 0;
    await ok(call(work, 'POST', `/channels/${id}/threads/${root}/unread`));
    await t.services.background.settle();
    expect(badges()).toEqual([`me:${work}`]);
  });
});

describe('reading a channel’s thread', () => {
  it('reads the reader’s notifications of it on all their devices and clears them from their phones', async () => {
    const id = await newChannel('read-notes');
    const root = await post(ask, id, 'Lunch?');
    const named = await post(IDS.mara, id, '@Wim are you in?', root);
    const clears: { to: readonly string[]; clear?: boolean }[] = [];
    t.services.push.control = async (to, _payload, options) => {
      clears.push({ to, ...(options?.clear ? { clear: true } : {}) });
    };
    try {
      frames.length = 0;
      await ok(call(work, 'POST', `/channels/${id}/threads/${root}/read`, { messageId: named }));
      await t.services.background.settle();
      const [row] = await t.services.db
        .select({ readAt: notifications.readAt })
        .from(notifications)
        .where(and(eq(notifications.messageId, named), eq(notifications.principalId, work)));
      expect(row?.readAt).not.toBeNull();
      expect(frames.filter((f) => f.event.type === 'notification.read').map((f) => f.topic)).toEqual([
        topics.me(work),
      ]);
      expect(clears).toContainEqual({ to: [work], clear: true });
    } finally {
      t.services.push.control = async () => {};
    }
  });
});

describe('a command card in a channel', () => {
  it('shows a member where it stands, never the command or how its run went wrong', async () => {
    const id = await newChannel('commands');
    const asked = await post(ask, id, '@Dusty please deploy web-1');
    // The member's own turn asks to run the command: its card is made as the server makes every command card.
    const turn = await liveDispatch(t, { conversationId: id, threadRootId: asked });
    await t.services.db
      .update(dispatches)
      .set({ askedById: ask, capped: true })
      .where(eq(dispatches.id, turn.id));
    const authorized = await runnerCall(
      t,
      'POST',
      '/commands/authorize',
      {},
      {
        dispatchId: turn.id,
        attempt: 1,
        runnerId: RUNNER,
        command: 'ssh web-1 ./deploy.sh',
        category: 'deploy_production',
        target: 'web-1',
        reason: 'Ship it',
      },
    );
    expect(authorized.body).toMatchObject({ outcome: 'pending' });
    const approvalId = authorized.body.approvalId as string;
    const [made] = await t.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
    if (!made?.messageId) throw new Error('no card');
    await t.services.db
      .update(approvals)
      .set({ execution: { ...made.execution, state: 'failed', error: 'permission denied on web-1' } })
      .where(eq(approvals.id, approvalId));
    const row = await loadMessageRow(t.services.db, made.messageId);
    if (!row) throw new Error('row');
    const cardOf = async (viewer: string) => {
      const [m] = await loadMessages(t.services.db, [row], viewer);
      return m?.card?.kind === 'approval' ? m.card.approval : null;
    };
    const owner = await cardOf(IDS.mara);
    expect(owner?.action).toMatchObject({ params: { command: 'ssh web-1 ./deploy.sh', reason: 'Ship it' } });
    // The command is in more of the card than its action.
    expect(JSON.stringify([owner?.whatHappens, owner?.summary])).toContain('deploy.sh');
    expect(owner?.execution.error).toBe('permission denied on web-1');
    const member = await cardOf(ask);
    expect(member).toMatchObject({
      id: approvalId,
      state: 'pending',
      execution: { state: 'failed', error: null },
    });
    // Live, as on a read.
    const live = owner && eventForMember({ type: 'approval.updated', approval: owner });
    for (const shown of [JSON.stringify(member), JSON.stringify(live)]) {
      for (const word of ['deploy.sh', 'Ship it', 'permission denied'])
        expect(shown, word).not.toContain(word);
    }
    expect(member?.actionHash).toBeUndefined();
  });
});

describe('when the assistant answers in a channel', () => {
  it('wakes for a mention by the owner or a member who may ask, never for a member who may only talk', async () => {
    const id = await newChannel('wakes');
    await post(talk, id, '@Dusty what is the weather?');
    expect(await turns(id)).toEqual([]);

    const fromOwner = await post(IDS.mara, id, '@Dusty is pve-02 fine?');
    const fromAsk = await post(ask, id, '@Dusty can you restart it?');
    const queued = await turns(id);
    expect(queued.map((d) => [d.threadRootId, d.askedById, d.capped])).toEqual([
      [fromOwner, IDS.mara, false],
      [fromAsk, ask, true],
    ]);
    // Every turn is the owner's.
    const [owner] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    expect(new Set(queued.map((d) => d.onBehalfOfAccountId))).toEqual(new Set([owner?.accountId]));
    // Messages without a mention and away from the assistant don't wake it.
    await post(work, id, 'Morning all');
    expect(await turns(id)).toHaveLength(2);
  });

  it('wakes for a reply right after its own message, and for everything when the channel says so', async () => {
    const id = await newChannel('replies');
    const root = await post(work, id, 'Plan for today');
    await post(IDS.dusty, id, 'Here is the plan.', root);
    await post(work, id, 'Thanks, go ahead', root);
    expect((await turns(id)).map((d) => [d.threadRootId, d.askedById, d.capped])).toEqual([
      [root, work, false],
    ]);

    await ok(call(IDS.mara, 'PATCH', `/channels/${id}`, { assistantListens: 'all' }));
    const plain = await post(ask, id, 'Is the backup done?');
    expect((await turns(id)).map((d) => d.threadRootId)).toContain(plain);
  });

  it('wakes for a reply after its own message when only a quiet automation request came between', async () => {
    const id = await newChannel('quiet between');
    const root = await post(work, id, 'Plan for today');
    await post(IDS.dusty, id, 'Here is the plan.', root);
    // An automation's quiet request: nobody sees it, so the reply still follows the assistant's message.
    const between = await post(talk, id, 'Checking the help desk.', root);
    await t.services.db.update(messages).set({ quiet: true }).where(eq(messages.id, between));
    await post(work, id, 'Thanks, go ahead', root);
    expect((await turns(id)).map((d) => [d.threadRootId, d.askedById])).toEqual([[root, work]]);
  });

  it('acts for a member with the owner’s standing and names the member as who asked', async () => {
    const id = await newChannel('standing');
    await post(work, id, '@Dusty check my mail');
    const [turn] = await turns(id);
    if (!turn) throw new Error('no turn');
    const behalf = await onBehalfOf(t.services, turn);
    expect(behalf).toMatchObject({ principalId: IDS.mara, askedById: work });
    expect(behalf.text).toContain('Wim');
    // The log still says who asked.
    const made = await t.services.pipeline.commit(
      createChannel,
      { name: 'asked-by-wim' },
      { burrowId: t.burrowId, actorId: IDS.mara, onBehalfOf: behalf },
    );
    if (made.status !== 'ok') throw new Error('not made');
    const [event] = await t.services.db.select().from(events).where(inArray(events.id, made.eventIds));
    expect(event?.onBehalfOfId).toBe(work);
  });

  it('keeps a capped and an uncapped request apart in one thread', async () => {
    const id = await newChannel('apart');
    const root = await post(IDS.mara, id, '@Dusty look at the logs');
    await post(ask, id, '@Dusty and restart nginx', root);
    await post(IDS.mara, id, '@Dusty also check disk space', root);
    const queued = await turns(id);
    expect(queued.map((d) => d.capped).sort()).toEqual([false, true]);
  });
});

describe('deleting a channel', () => {
  it('deletes only an archived channel, only the owner’s way, and only once nothing in it is going on', async () => {
    const admin = await addMember('Ada', 'talk');
    await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, admin));
    const id = await newChannel('weg');
    const root = await post(IDS.mara, id, 'Plans for Friday');
    await post(talk, id, 'Count me in', root);
    const remove = (who: string) => call(who, 'DELETE', `/channels/${id}`);

    expect((await remove(ask)).json()).toMatchObject({ error: { details: { code: 'owner_only' } } });
    const open = await remove(IDS.mara);
    expect(open.statusCode).toBe(409);
    expect(open.json()).toMatchObject({ error: { details: { code: 'channel_not_archived' } } });

    await ok(call(admin, 'PATCH', `/channels/${id}`, { archived: true }));
    // An admin archives and brings back, but deleting everyone's words for good is the owner's.
    const byAdmin = await remove(admin);
    expect(byAdmin.statusCode).toBe(403);
    expect(byAdmin.json()).toMatchObject({ error: { details: { code: 'owner_only' } } });

    // An assistant's turn still waiting there keeps it.
    await post(IDS.mara, id, '@Dusty sum up the plans', root);
    const busy = await remove(IDS.mara);
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { details: { code: 'channel_busy' } } });
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.conversationId, id));

    frames.length = 0;
    const done = await ok<{ conversationId: string; removed: number }>(remove(IDS.mara));
    expect(done).toEqual({ conversationId: id, removed: 3 });
    expect(await t.services.db.select().from(messages).where(eq(messages.conversationId, id))).toEqual([]);
    const [signed] = await t.services.db.select().from(events).where(eq(events.type, 'channel.deleted'));
    expect(signed?.payload).toMatchObject({ conversationId: id, removed: 3 });
    expect(frames.filter((f) => f.event.type === 'channels.changed').map((f) => f.topic)).toEqual(
      expect.arrayContaining([`me:${IDS.mara}`, `me:${admin}`]),
    );

    // Nobody sees it any more, the owner neither, and nothing is posted there.
    for (const archived of [false, true]) {
      const listed = await ok<{ channels: { id: string }[] }>(
        call(IDS.mara, 'GET', `/channels${archived ? '?archived=true' : ''}`),
      );
      expect(listed.channels.map((c) => c.id)).not.toContain(id);
    }
    expect((await call(IDS.mara, 'GET', `/channels/${id}/threads`)).statusCode).toBe(404);
    expect((await call(IDS.mara, 'PATCH', `/channels/${id}`, { archived: false })).statusCode).toBe(404);
    expect((await remove(IDS.mara)).statusCode).toBe(404);
    await expect(
      t.commit(IDS.mara, sendMessage, { conversationId: id, text: 'still here?' }),
    ).rejects.toThrow();
    // Its name is free again.
    const again = await ok<{ channel: { slug: string } }>(
      call(IDS.mara, 'POST', '/channels', { name: 'weg' }),
    );
    expect(again.channel.slug).toBe('weg');
  });
});
