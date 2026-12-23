/**
 * Chat (docs/decisions/chat-channel.md CHT-01…CHT-07; one-agent.md OA-04): a person's Chat is their default DM with
 * the agent, threaded — a top-level message opens a thread the assistant answers in, a reply joins its thread's
 * turn, the opening turn sees the end of the last thread, the turn's topic says what the thread is about, and an ask of
 * the turn lands in its thread. `chats.start` starts a thread in Chat with its subject; `chats.list` lists Chat and the
 * Feedback room (task chats from before only with the archived ones); `chats.threads` pages a room's threads. Task
 * chats from before keep their rules (ONE-DW14…ONE-DW16): only the person renames or archives one, the assistant names
 * it once. Nothing makes new task chats (OA-S48): the tests make them as builds before Chat did.
 */
import { hermesPolicy, turnPrompt } from '@whombat/agent-runtime';
import { api, DispatchContext } from '@whombat/core';
import { HOME_CONNECTOR_HELP_MINOR } from '@whombat/protocol/session';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RUNNER } from '../agent-commands/testing';
import { requestApproval } from '../commands/approvals';
import { requestMore, sendMessage } from '../commands/messages';
import {
  accounts,
  catalogConnections,
  changes,
  conversations,
  deviceSkills,
  dispatches,
  events,
  messages,
  principals,
} from '../db/schema/index';
import { linkOfConversation } from '../domain/links';
import { personalDmId } from '../domain/personal-dm';
import {
  type ChangeInput,
  recordChange,
  recordOrMergeChange,
  registerSubjectResolver,
  type SubjectResolver,
  subjectResolverFor,
} from '../home/registry';
import { reportChange } from '../home/reports';
import { runApiHandler } from '../managed/dispatcher';
import { callTool, mcpToolList } from '../mcp/server';
import { buildDispatchContext } from '../runtime/context';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { retryDispatch } from '../runtime/failure';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { taskChatWith } from '../test/task-chats';
import { sessionFor } from '../test/tokens';
import { archiveChat, CHAT_TITLE_SET_TEXT, renameChat, setChatTitle, startChat } from './commands';
import { chatOf, listChats, listThreads } from './read';
import { chatRoutes } from './routes';

const t = useTestServer({ seed: true, app: true });
let mine: PersonalSetup;
let serverResolver: SubjectResolver | null = null;

/** The servers these chats are about; there is no hosts service here (hosts.int.test.ts names real ones). */
const SERVERS: Record<string, string> = { srv_pve02: 'pve-02', srv_reuse: 'reuse-01' };

beforeAll(async () => {
  // No keys: asking for one (“Browse the web”) is an approval whose card shows where it lands.
  mine = await addPersonalAgent(t.services, t.burrowId, IDS.mara, { services: null, grants: [] });
  serverResolver = subjectResolverFor('server');
  registerSubjectResolver('server', async (_ctx, id) => (SERVERS[id] ? { name: SERVERS[id] } : null));
  // Devices still being learned, which a chat may be about.
  const now = new Date();
  const device = (id: string, name: string) => ({
    id,
    burrowId: t.burrowId,
    personId: IDS.mara,
    name,
    profile: { name } as never,
    profileHash: `chats-${id}`,
    host: '192.168.1.41',
    port: 502,
    tested: [],
    testedAt: now,
    status: 'proposed' as const,
    createdAt: now,
    updatedAt: now,
  });
  await t.services.db.insert(deviceSkills).values([device('dev_1', 'Porch'), device('dev_2', 'Garage')]);
});

afterAll(() => {
  if (serverResolver) registerSubjectResolver('server', serverResolver);
});

/** Every turn ends before the next case: each case reads only the turns it queued. */
beforeEach(async () => {
  await t.services.db
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: new Date() })
    .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
});

async function start(
  text: string,
  subject?: { kind: 'server' | 'connection' | 'device'; id: string; name: string },
) {
  const res = await t.commit(IDS.mara, startChat, { text, ...(subject ? { subject } : {}) });
  if (res.status !== 'ok') throw new Error(res.status);
  return res.result;
}

async function send(authorId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await t.commit(authorId, sendMessage, { conversationId: mine.dmId, text, ...extra });
  if (res.status !== 'ok') throw new Error(`send: ${res.status}`);
  return res.result.id as string;
}

async function row(id: string) {
  const [r] = await t.services.db.select().from(conversations).where(eq(conversations.id, id));
  if (!r) throw new Error('no chat');
  return r;
}

async function message(id: string) {
  const [m] = await t.services.db.select().from(messages).where(eq(messages.id, id));
  if (!m) throw new Error('no message');
  return m;
}

/** The turns a message queued: agent, trigger and thread. */
async function turnsOf(messageId: string) {
  return t.services.db
    .select({
      id: dispatches.id,
      agentId: dispatches.agentId,
      trigger: dispatches.trigger,
      threadRootId: dispatches.threadRootId,
    })
    .from(dispatches)
    .where(eq(dispatches.messageId, messageId));
}

/** A task chat as builds before Chat made it, with Mara's first message. */
const legacyChat = (text: string) => taskChatWith(t.services, t.burrowId, mine.agentId, IDS.mara, text);

describe('a thread in Chat (CHT-02, CHT-06)', () => {
  it('starts with chats.start: a top-level message in the person’s Chat with its subject, answered in its thread', async () => {
    const before = await t.services.db.select({ id: conversations.id }).from(conversations);
    const { conversationId, messageId } = await start('Why is pve-02 so hot today?\nIt was fine.', {
      kind: 'server',
      id: 'srv_pve02',
      name: 'pve-02',
    });
    expect(conversationId).toBe(mine.dmId);
    // No new conversation, no `chat.started`: it is a message.
    expect(await t.services.db.select({ id: conversations.id }).from(conversations)).toHaveLength(
      before.length,
    );
    const root = await message(messageId);
    expect(root).toMatchObject({
      authorId: IDS.mara,
      threadRootId: null,
      subjectKind: 'server',
      subjectId: 'srv_pve02',
      subjectName: 'pve-02',
    });
    const [posted] = await t.services.db
      .select({ type: events.type })
      .from(events)
      .orderBy(desc(events.seq))
      .limit(1);
    expect(posted?.type).not.toBe('chat.started');
    expect(await turnsOf(messageId)).toEqual([
      expect.objectContaining({ agentId: mine.agentId, trigger: 'dm', threadRootId: messageId }),
    ]);
  });

  it('asked to reuse it, asks in the thing’s newest thread, opening it again; with none it starts one (NYL-06)', async () => {
    const subject = { kind: 'server' as const, id: 'srv_reuse', name: 'reuse-01' };
    const ask = async (text: string) => {
      const res = await t.commit(IDS.mara, startChat, { text, subject, reuseThread: true });
      if (res.status !== 'ok') throw new Error(res.status);
      return res.result;
    };
    const first = await ask('reuse-01 isn’t answering\nCan you look into it?');
    expect(await message(first.messageId)).toMatchObject({ threadRootId: null, subjectId: 'srv_reuse' });
    await t.services.db
      .update(messages)
      .set({ settledAt: new Date(), settledHow: 'resolved' })
      .where(eq(messages.id, first.messageId));
    // Its first turn is over: the question wakes a turn of its own.
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date() })
      .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
    const again = await ask('reuse-01 isn’t answering\nCan you look into it?');
    expect(again.messageId).not.toBe(first.messageId);
    expect(await message(again.messageId)).toMatchObject({
      threadRootId: first.messageId,
      authorId: IDS.mara,
    });
    // The reply opens the settled thread again and wakes the assistant there.
    expect((await message(first.messageId)).settledAt).toBeNull();
    expect(await turnsOf(again.messageId)).toEqual([
      expect.objectContaining({ agentId: mine.agentId, threadRootId: first.messageId }),
    ]);
    // Without it, a new thread as before.
    const fresh = await start('Another question about reuse-01', subject);
    expect((await message(fresh.messageId)).threadRootId).toBeNull();
  });

  it('names a connection or device subject by the burrow’s own record, and refuses an unknown connection, device or server', async () => {
    const [shared] = await t.services.db
      .insert(catalogConnections)
      .values({
        id: 'con_ha_test',
        catalogId: 'home_assistant',
        burrowId: t.burrowId,
        label: 'Home Assistant · home.lan',
        handle: 'home-assistant',
        transport: 'mcp',
        signIn: 'token',
        baseUrl: 'http://home.lan:8123',
      })
      .returning();
    const { messageId } = await start('Are the lights off?', {
      kind: 'connection',
      id: shared?.id as string,
      name: 'something else',
    });
    expect((await message(messageId)).subjectName).toBe('Home Assistant · home.lan');
    await expect(start('Hi', { kind: 'connection', id: 'con_nope', name: 'Nope' })).rejects.toMatchObject({
      code: 'not_found',
    });
    const device = await start('Is the garage door shut?', {
      kind: 'device',
      id: 'dev_2',
      name: 'Made up',
    });
    expect((await message(device.messageId)).subjectName).toBe('Garage');
    await expect(start('Hi', { kind: 'device', id: 'dev_nope', name: 'Nope' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Device not found.',
    });
    await expect(start('Hi', { kind: 'server', id: 'srv_nope', name: 'Nope' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Server not found.',
    });
  });

  it('gives each top-level message its own turn; a reply joins its thread’s turn; the assistant’s own post stays at the top', async () => {
    const first = await send(IDS.mara, 'Restart the nas tonight');
    const second = await send(IDS.mara, 'And check the UPS');
    await send(IDS.mara, 'After 23:00 please', { threadRootId: first });
    const queued = await t.services.db
      .select({ threadRootId: dispatches.threadRootId })
      .from(dispatches)
      .where(and(eq(dispatches.agentId, mine.agentId), eq(dispatches.state, 'queued')));
    expect(queued.map((d) => d.threadRootId).sort()).toEqual([first, second].sort());
    // The assistant's post that answers nothing (a scheduled check, an automation's result) starts its own thread; a reply under
    // it wakes the assistant there.
    const own = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: 'Your morning.',
    });
    if (own.status !== 'ok') throw new Error(own.status);
    expect((await message(own.result.id)).threadRootId).toBeNull();
    expect(await turnsOf(own.result.id)).toEqual([]);
    const reply = await send(IDS.mara, 'Thanks, anything about mail?', { threadRootId: own.result.id });
    expect(await turnsOf(reply)).toEqual([expect.objectContaining({ threadRootId: own.result.id })]);
  });

  it('a new thread starts fresh, without the last thread; its topic says whose room it is and what the thread is about', async () => {
    const ask = await send(IDS.mara, 'Is the backup done?');
    const answer = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: 'Yes, it finished at 03:12.',
      threadRootId: ask,
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const { messageId } = await start('Try again on pve-02', {
      kind: 'server',
      id: 'srv_pve02',
      name: 'pve-02',
    });
    const [turn] = await turnsOf(messageId);
    const [dispatch] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, turn?.id ?? ''));
    if (!dispatch) throw new Error('no turn');
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, dispatch));
    expect(ctx.thread?.root.id).toBe(messageId);
    expect(ctx.thread?.root.subject).toEqual({ kind: 'server', id: 'srv_pve02', name: 'pve-02' });
    // Nothing of the room comes along, not the last thread's answer nor the earlier question.
    expect(ctx.window).toEqual([]);
    expect(ctx.thread?.replies).toEqual([]);
    expect(ctx.conversation.topic).toContain('Mara');
    expect(ctx.conversation.topic).toContain('pve-02');
    // An ask of that turn lands in its thread (RC-14, CA-01): the card is in Mara's Chat, under her message.
    const asked = await runInDispatchScope(
      { dispatchId: dispatch.id, agentId: mine.agentId, onBehalfOfAccountId: dispatch.onBehalfOfAccountId },
      () =>
        t.commit(mine.agentId, requestApproval, {
          conversationId: mine.dmId,
          action: { type: 'grant_key', params: { keyId: 'web.browse' } },
          title: 'Browse the web',
          question: 'May I look it up?',
          whatHappens: ['Dusty may browse the web.'],
          explainer: 'To read the docs.',
          summary: 'Browse the web',
        }),
    );
    if (asked.status !== 'ok') throw new Error(asked.status);
    const card = await message((asked.result as { messageId: string }).messageId);
    expect(card).toMatchObject({ conversationId: mine.dmId, threadRootId: messageId });
  });

  it('the assistant isn’t served set_chat_title: threads have no titles (CHT-S)', async () => {
    expect((await mcpToolList(t.services, mine.agentId)).map((tool) => tool.name)).not.toContain(
      'set_chat_title',
    );
  });
});

describe('what the assistant changed in its other threads of the Chat (CHT-24)', () => {
  const HOUR = 60 * 60_000;
  /** The turn a top-level message queued, as the claim reads it. */
  async function turnFor(messageId: string) {
    const [turn] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));
    if (!turn) throw new Error('no turn');
    return turn;
  }
  /** A change as Whombat records it, made by the assistant in Mara's Chat unless the case says otherwise. */
  const made = (change: Partial<ChangeInput> & Pick<ChangeInput, 'title'>) =>
    t.services.db.transaction((tx) =>
      recordChange(
        { tx, services: t.services },
        {
          burrowId: t.burrowId,
          actorId: mine.agentId,
          agentId: mine.agentId,
          personId: IDS.mara,
          kind: 'agent.report',
          conversationId: mine.dmId,
          ...change,
        },
      ),
    );
  const titles = async (turn: Awaited<ReturnType<typeof turnFor>>) =>
    DispatchContext.parse(await buildDispatchContext(t.services, turn)).changedElsewhere?.changes.map(
      (c) => c.title,
    ) ?? [];

  it('lists what it reported changing in another thread, never this thread’s, a command it ran or what it can’t place', async () => {
    const a = await send(IDS.mara, 'Turn the generator autostart back on');
    const b = await send(IDS.mara, 'Start the generator for an hour');
    const finance = await send(IDS.mara, 'Book the generator invoice');
    const turnA = await turnFor(a);
    const turnB = await turnFor(b);
    // As the tool reports it in thread A's turn.
    const reported = await runInDispatchScope(
      { dispatchId: turnA.id, agentId: mine.agentId, onBehalfOfAccountId: turnA.onBehalfOfAccountId },
      () =>
        reportChange(
          {
            services: t.services,
            burrowId: t.burrowId,
            agentId: mine.agentId,
            dispatch: turnA,
            personId: IDS.mara,
          },
          { title: 'Turned generator autostart on' },
        ),
    );
    expect(reported.status).toBe('ok');
    await made({ title: 'Ran a command on gen-01', kind: 'hosts.server_command', threadRootId: a });
    await made({ title: 'Started the generator', threadRootId: b });
    // Carried out after a yes on its card: its thread isn't known, so it may be this one's.
    await made({ title: 'Raised the charge limit', threadRootId: null });
    await made({ title: 'Lowered the start level', threadRootId: a, at: new Date(Date.now() - 13 * HOUR) });
    await t.services.db.update(dispatches).set({ finance: true }).where(eq(dispatches.messageId, finance));
    await made({ title: 'Booked the generator invoice', threadRootId: finance });
    await made({ title: 'Switched the porch light', kind: 'thing.control.switch', threadRootId: a });
    await made({ title: 'Ignored a warning', actorId: IDS.mara, kind: 'thing.update', conversationId: null });
    // Another conversation's thread is never this Chat's, whoever reads it.
    await made({ title: 'Changed the channel’s topic', conversationId: IDS.general, threadRootId: a });
    await made({ title: ' \n ', threadRootId: a });
    await made({ title: 'Paused the battery', actorId: IDS.mara, threadRootId: a });
    // What it changed through a connection is listed with the thing's name.
    await t.services.db.insert(catalogConnections).values({
      id: 'con_gx_elsewhere',
      catalogId: 'homeassistant',
      burrowId: t.burrowId,
      label: 'Battery',
      handle: 'battery-elsewhere',
      transport: 'mcp',
      signIn: 'token',
      baseUrl: 'http://10.100.0.6:8123',
    });
    await made({
      title: 'Raised the generator start level\nto 12%',
      kind: 'connection.call',
      threadRootId: a,
      subject: { kind: 'connection', id: 'con_gx_elsewhere', name: 'Battery' },
    });
    // Work handed to T3 Code changes no thing, and its words can come from an outsiders' report.
    await t.services.db.insert(catalogConnections).values({
      id: 'con_t3_elsewhere',
      catalogId: 't3code',
      burrowId: t.burrowId,
      label: 'T3 Code',
      handle: 't3-elsewhere',
      transport: 'mcp',
      signIn: 'token',
      baseUrl: 'http://10.100.0.5:3773',
    });
    await made({
      title: 'Asked T3 Code to look into the generator',
      kind: 'connection.call',
      threadRootId: a,
      subject: { kind: 'connection', id: 'con_t3_elsewhere', name: 'T3 Code' },
    });

    const seen = await titles(turnB);
    expect(seen).toContain('Turned generator autostart on');
    const listed = DispatchContext.parse(await buildDispatchContext(t.services, turnB)).changedElsewhere;
    expect(listed?.changes.at(-1)).toMatchObject({
      title: 'Raised the generator start level to 12%',
      on: 'Battery',
    });
    for (const left of [
      'Ran a command on gen-01',
      'Started the generator',
      'Raised the charge limit',
      'Lowered the start level',
      'Booked the generator invoice',
      'Switched the porch light',
      'Ignored a warning',
      'Changed the channel’s topic',
      '',
      'Paused the battery',
      'Asked T3 Code to look into the generator',
    ])
      expect(seen).not.toContain(left);
    // Removing T3 Code keeps its changes: they still aren't listed.
    await t.services.db.delete(catalogConnections).where(eq(catalogConnections.id, 'con_t3_elsewhere'));
    expect(await titles(turnB)).not.toContain('Asked T3 Code to look into the generator');
    // Asked at the desk too: the desk keeps only Finance out, and the list holds none of it.
    expect(await titles({ ...turnB, fromDesk: true })).toContain('Turned generator autostart on');
  });

  it('a resumed session is told the whole window again, with what was put back since', async () => {
    const a = await send(IDS.mara, 'Set the minimum charge to 15%');
    const b = await send(IDS.mara, 'Is the battery charging?');
    const first = await made({
      title: 'Set the minimum charge to 15%',
      threadRootId: a,
      at: new Date(Date.now() - 2 * 60_000),
    });
    // Thread B's first turn ran a minute ago, after that change: a change made while a turn runs, a session compacted
    // or one from before the list can't have taken it in, so the list doesn't count on it.
    const last = new Date(Date.now() - 60_000);
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', providerSessionId: 'hermes:local-elsewhere', claimedAt: last, finishedAt: last })
      .where(eq(dispatches.messageId, b));
    await made({ title: 'Removed the charge limit', threadRootId: a, at: new Date(Date.now() - 30_000) });
    await t.services.db.update(changes).set({ undoneAt: new Date() }).where(eq(changes.id, first));
    const reply = await send(IDS.mara, 'And now?', { threadRootId: b });
    const next = { ...(await turnFor(reply)), providerSessionId: 'hermes:local-elsewhere' };
    const list =
      DispatchContext.parse(await buildDispatchContext(t.services, next)).changedElsewhere?.changes ?? [];
    const shown = new Map(list.map((c) => [c.title, c.undone ?? false]));
    expect(shown.get('Set the minimum charge to 15%')).toBe(true);
    expect(shown.get('Removed the charge limit')).toBe(false);
  });

  it('shows at most twelve, the newest, oldest first, saying earlier ones were left out', async () => {
    const a = await send(IDS.mara, 'Run the battery test');
    const b = await send(IDS.mara, 'How full is the battery?');
    // Each a millisecond apart and newer than every earlier case's (a retry's are newer than its first try's).
    const base = Date.now() - 14;
    for (let n = 0; n <= 12; n++)
      await made({ title: `Step ${n}`, threadRootId: a, at: new Date(base + n + 1) });
    // Words only of spaces Postgres's own class doesn't know take no place.
    await made({ title: '\u00a0\u3000', threadRootId: a, at: new Date(base + 14) });
    const capped = DispatchContext.parse(
      await buildDispatchContext(t.services, await turnFor(b)),
    ).changedElsewhere;
    expect(capped?.changes.map((c) => c.title)).toEqual(
      Array.from({ length: 12 }, (_, i) => `Step ${i + 1}`),
    );
    expect(capped?.more).toBe(true);
  });

  it('a settings save merges only into the thing’s last change, and only in the same thread', async () => {
    const a = await send(IDS.mara, 'Give vm-01 more memory');
    const b = await send(IDS.mara, 'Give vm-01 another CPU');
    // A millisecond apart, so the thing's last change is never a tie.
    const base = Date.now() - 4;
    let n = 0;
    const save = (threadRootId: string, field: string) =>
      t.services.db.transaction((tx) =>
        recordOrMergeChange(
          { tx, services: t.services },
          {
            burrowId: t.burrowId,
            actorId: mine.agentId,
            agentId: mine.agentId,
            personId: IDS.mara,
            kind: 'hosts.server_settings',
            title: 'Changed vm-01',
            conversationId: mine.dmId,
            threadRootId,
            at: new Date(base + ++n),
          },
          {
            key: 'hosts.server_settings:vm-elsewhere:',
            fields: [field],
            title: (fields) => `Changed the ${fields.join(' and ')} of vm-01`,
            undo: () => null,
          },
        ),
      );
    await save(a, 'memory');
    expect((await save(b, 'CPUs')).merged).toBe(false);
    // Not into the first either: its Undo would take back the other thread's save too.
    const third = await save(a, 'CPUs');
    expect(third.merged).toBe(false);
    expect(await save(a, 'name')).toEqual({ changeId: third.changeId, merged: true });
  });
});

describe('Chat’s rooms and threads (CHT-07)', () => {
  it('lists Chat and, once it exists, Feedback; task chats from before only with the archived ones', async () => {
    const legacy = await legacyChat('An old task');
    const rooms = await listChats(t.services.db, { id: IDS.mara, burrowId: t.burrowId }, { rooms: true });
    expect(rooms.map((c) => c.id)).toEqual([mine.dmId]);
    expect(rooms[0]).toMatchObject({ default: true, room: 'chat' });
    expect((await t.commit(IDS.mara, archiveChat, { conversationId: legacy })).status).toBe('ok');
    const all = await listChats(
      t.services.db,
      { id: IDS.mara, burrowId: t.burrowId },
      { rooms: true, archived: true },
    );
    expect(all.find((c) => c.id === legacy)).toMatchObject({ room: 'task', default: false });
  });

  it('pages a room’s threads, newest activity first, about one thing, with whether the assistant works on one', async () => {
    const page = await listThreads(t.services.db, { id: IDS.mara, burrowId: t.burrowId }, { limit: 2 });
    expect(page.threads).toHaveLength(2);
    expect(page.next).not.toBeNull();
    const lastAts = page.threads.map((th) => th.lastAt);
    expect([...lastAts].sort().reverse()).toEqual(lastAts);
    const rest = await listThreads(
      t.services.db,
      { id: IDS.mara, burrowId: t.burrowId },
      { before: page.next as string, limit: 50 },
    );
    expect(rest.next).toBeNull();
    const ids = [...page.threads, ...rest.threads].map((th) => th.rootId);
    expect(new Set(ids).size).toBe(ids.length);
    const about = await listThreads(
      t.services.db,
      { id: IDS.mara, burrowId: t.burrowId },
      { subject: { kind: 'server', id: 'srv_pve02' } },
    );
    expect(about.threads.map((th) => th.text).sort()).toEqual(
      ['Try again on pve-02', 'Why is pve-02 so hot today?'].sort(),
    );
    expect(about.threads[0]).toMatchObject({
      conversationId: mine.dmId,
      room: 'chat',
      authorId: IDS.mara,
      subject: { kind: 'server', id: 'srv_pve02', name: 'pve-02' },
    });
    const { messageId } = await start('Is the heat pump on?');
    const [top] = (await listThreads(t.services.db, { id: IDS.mara, burrowId: t.burrowId })).threads;
    expect(top).toMatchObject({ rootId: messageId, working: true, replyCount: 0 });
    // No Feedback room yet: nothing in it, nothing settled.
    expect(
      await listThreads(t.services.db, { id: IDS.mara, burrowId: t.burrowId }, { room: 'feedback' }),
    ).toEqual({ threads: [], next: null, settledCount: 0 });
  });

  it('REST: start answers the Chat and the thread’s first message; threads and list are the caller’s', async () => {
    const { cookie } = await sessionFor(t.services, IDS.mara);
    const res = await t.api.inject({
      method: 'POST',
      url: '/api/v1/burrows/burrow-hq/chats',
      headers: { cookie },
      payload: {
        text: 'Turn off the porch light at 23:00',
        subject: { kind: 'device', id: 'dev_1', name: 'Porch' },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.conversation.id).toBe(mine.dmId);
    expect(body.conversation.chat).toBeUndefined();
    expect(body.message).toMatchObject({
      text: 'Turn off the porch light at 23:00',
      threadRootId: null,
      subject: { kind: 'device', id: 'dev_1', name: 'Porch' },
    });
    const threads = await t.api.inject({
      method: 'GET',
      url: '/api/v1/burrows/burrow-hq/chats/threads?subjectKind=device&subjectId=dev_1',
      headers: { cookie },
    });
    expect(threads.statusCode, threads.body).toBe(200);
    expect(threads.json().threads.map((th: { rootId: string }) => th.rootId)).toEqual([body.message.id]);
    const list = await t.api.inject({
      method: 'GET',
      url: '/api/v1/burrows/burrow-hq/chats',
      headers: { cookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().chats.map((c: { room: string }) => c.room)).toEqual(['chat']);
  });
});

describe('a private question from the Home app', () => {
  it('offers a search in Home from ordinary private Chat without a Home question or any authority', async () => {
    const { messageId } = await start('Help me met het aansluiten van Hue beneden.');
    const [turn] = await turnsOf(messageId);
    if (!turn) throw new Error('no turn');
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const tools = await mcpToolList(t.services, mine.agentId, turn.id);
    const fields = tools.find((tool) => tool.name === 'post_card')?.inputSchema.properties;
    expect(fields).toHaveProperty('homeConnector');
    expect(fields).not.toHaveProperty('homeProposal');
    const post = {
      conversationId: mine.dmId,
      threadRootId: messageId,
      text: 'Kies de bridge in Home.',
      card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral' },
      homeConnector: { intent: 'start', query: 'Philips Hue' },
    };
    for (const bad of [
      { ...post, threadRootId: 'msg_another' },
      { ...post, text: '' },
      { ...post, text: '…' },
      { ...post, text: 'MORE: details' },
      { ...post, homeConnector: { intent: 'help', query: 'Philips Hue' } },
      { ...post, homeConnector: { intent: 'place', suggestions: [{ device: 1, room: 1 }] } },
      { ...post, homeConnector: { intent: 'start', bridge: 'local' } },
      { ...post, homeProposal: { kind: 'control', value: true } },
    ])
      expect((await callTool(t.services, auth, 'post_card', bad)).isError).toBe(true);
    const result = await callTool(t.services, auth, 'post_card', post);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const [reply] = await t.services.db.select().from(messages).where(eq(messages.threadRootId, messageId));
    expect(reply?.card).toEqual({ ...post.card, homeConnector: post.homeConnector });
  });
  it('limits a reviewed connector thread to the exact intent and items, even on follow-up', async () => {
    const connector = {
      intent: 'place' as const,
      family: 'Philips Hue',
      evidence: 'verified' as const,
      requires: [],
      allowed: true,
      devices: 2,
      rooms: 1,
    };
    const answer = await t.commit(IDS.mara, startChat, {
      text: 'Propose names for the two lights.',
      homeQuestion: { topic: 'device', chat: mine.dmId, assistant: mine.agentId, connector },
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const root = answer.result.messageId;
    expect((await message(root)).card).toMatchObject({
      homeQuestion: 'device',
      homeConnectorRequest: connector,
    });
    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no turn');
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const tools = await mcpToolList(t.services, mine.agentId, turn.id);
    expect(tools.map((tool) => tool.name)).toEqual(['post_card']);
    expect(tools[0]?.inputSchema.properties).toHaveProperty('homeConnector');
    const post = {
      conversationId: mine.dmId,
      threadRootId: root,
      text: 'Check the room in Home.',
      card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral' },
      homeConnector: { intent: 'place', suggestions: [{ device: 1, name: 'Lamp', room: 1 }] },
    };
    for (const bad of [
      { ...post, text: '' },
      { ...post, text: '…' },
      { ...post, text: 'MORE: extra' },
      { ...post, text: 'Lamp' },
      { ...post, homeConnector: { intent: 'resume' } },
      { ...post, homeConnector: { intent: 'place', suggestions: [{ device: 1, room: 2 }] } },
      { ...post, homeConnector: undefined },
      { ...post, suggestions: ['Approve'] },
    ])
      expect((await callTool(t.services, auth, 'post_card', bad)).isError).toBe(true);
    const result = await callTool(t.services, auth, 'post_card', post);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const [reply] = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(reply?.card).toEqual({ ...post.card, homeConnector: post.homeConnector });
  });
  it('pins the destination and lets the assistant return only a matching suggestion in that thread', async () => {
    const homeQuestion = { topic: 'control' as const, chat: mine.dmId, assistant: mine.agentId };
    const input = { text: 'Turn this off.', homeQuestion };
    const wrong = { ...homeQuestion, chat: 'cnv_elsewhere' };
    await expect(t.commit(IDS.mara, startChat, { ...input, homeQuestion: wrong })).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(t.commit(IDS.mara, startChat, { ...input, reuseThread: true })).rejects.toMatchObject({
      code: 'forbidden',
    });
    const answer = await t.commit(IDS.mara, startChat, input);
    if (answer.status !== 'ok') throw new Error(answer.status);
    const root = answer.result.messageId;
    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no turn');
    const [dispatch] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.id));
    if (!dispatch) throw new Error('no dispatch');
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, dispatch));
    expect(ctx.thread?.root.card).toMatchObject({ kind: 'pill', homeQuestion: 'control' });
    expect(turnPrompt(ctx)).toContain('homeProposal');
    expect(turnPrompt(ctx)).toContain(root);
    expect(hermesPolicy(ctx)).toMatchObject({ default: 'block', review: false });
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const tools = await mcpToolList(t.services, mine.agentId, turn.id);
    expect(tools.map((t) => t.name)).toEqual(['post_card']);
    expect(tools[0]?.inputSchema.properties).toHaveProperty('homeProposal');
    const post = {
      conversationId: mine.dmId,
      threadRootId: root,
      text: 'Switch off?',
      card: {
        kind: 'pill',
        tone: 'neutral',
        text: 'Whombat Home',
      },
      homeProposal: { kind: 'control', value: false },
    };
    for (const bad of [
      { ...post, threadRootId: undefined },
      { ...post, conversationId: wrong.chat },
      { ...post, homeProposal: undefined },
      { ...post, suggestions: ['Yes'] },
      { ...post, homeProposal: { kind: 'control', value: false, device: 'other' } },
    ]) {
      expect((await callTool(t.services, auth, 'post_card', bad)).isError).toBe(true);
    }
    expect((await callTool(t.services, auth, 'post_message', post)).isError).toBe(true);
    const result = await callTool(t.services, auth, 'post_card', post);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const [reply] = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(reply).toMatchObject({
      conversationId: mine.dmId,
      authorId: mine.agentId,
      card: { ...post.card, homeProposal: post.homeProposal },
    });
  });
  it('takes a routine of listed controls only on an automation question, never with a single change', async () => {
    const answer = await t.commit(IDS.mara, startChat, {
      text: 'When everyone leaves, turn off the lights and arm the alarm.',
      homeQuestion: { topic: 'rule', chat: mine.dmId, assistant: mine.agentId },
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const root = answer.result.messageId;
    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no turn');
    const [dispatch] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.id));
    if (!dispatch) throw new Error('no dispatch');
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, dispatch));
    expect(turnPrompt(ctx)).toContain('homeRoutine');
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const tools = await mcpToolList(t.services, mine.agentId, turn.id);
    expect(tools[0]?.inputSchema.properties).toHaveProperty('homeRoutine');
    const homeRoutine = {
      name: 'Leaving home',
      when: { on: 'presence', who: 'everyone', change: 'leaves' },
      steps: [
        { do: 'set', control: 'c1', value: false },
        { do: 'mode', to: 'away' },
      ],
      missing: ['alarm'],
    };
    const post = {
      conversationId: mine.dmId,
      threadRootId: root,
      text: 'Lights off and Away when you leave. The alarm isn’t included.',
      card: { kind: 'pill', tone: 'neutral', text: 'Whombat Home' },
      homeRoutine,
    };
    for (const bad of [
      { ...post, homeProposal: { kind: 'rule', name: 'X', when: { on: 'time', at: '08:00' }, value: true } },
      { ...post, homeRoutine: { ...homeRoutine, steps: [{ do: 'disarm' }] } },
      { ...post, homeRoutine: { ...homeRoutine, device: 'hall-light' } },
    ]) {
      expect((await callTool(t.services, auth, 'post_card', bad)).isError).toBe(true);
    }
    const result = await callTool(t.services, auth, 'post_card', post);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    const [reply] = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(reply?.card).toEqual({ ...post.card, homeRoutine });
    const change = await t.commit(IDS.mara, startChat, {
      text: 'Turn it off.',
      homeQuestion: { topic: 'control', chat: mine.dmId, assistant: mine.agentId },
    });
    if (change.status !== 'ok') throw new Error(change.status);
    const [other] = await turnsOf(change.result.messageId);
    if (!other) throw new Error('no turn');
    const onChange = { dispatchId: other.id, agentId: mine.agentId, burrowId: t.burrowId };
    const offered = await mcpToolList(t.services, mine.agentId, other.id);
    expect(offered[0]?.inputSchema.properties).not.toHaveProperty('homeRoutine');
    const routineOnChange = { ...post, threadRootId: change.result.messageId };
    expect((await callTool(t.services, onChange, 'post_card', routineOnChange)).isError).toBe(true);
  });
  it('keeps a retried Home request limited to the original proposal', async () => {
    const answer = await t.commit(IDS.mara, startChat, {
      text: 'Turn it off.',
      homeQuestion: { topic: 'control', chat: mine.dmId, assistant: mine.agentId },
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const root = answer.result.messageId;
    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no turn');
    await t.services.db
      .update(dispatches)
      .set({ state: 'running', runnerId: RUNNER, attempts: 9, claimedAt: t.services.clock() })
      .where(eq(dispatches.id, turn.id));
    await t.services.runtime.finalize(turn.id, {
      outcome: 'failed',
      error: 'offline',
      failure: { code: 'provider' },
    });
    const retry = await t.commit(IDS.mara, retryDispatch, { dispatchId: turn.id });
    if (retry.status !== 'ok') throw new Error(retry.status);
    const { dispatchId } = retry.result;
    const auth = { dispatchId, agentId: mine.agentId, burrowId: t.burrowId };
    const offered = await mcpToolList(t.services, mine.agentId, dispatchId);
    expect(offered.map((tool) => tool.name)).toEqual(['post_card']);
    const post = {
      conversationId: mine.dmId,
      threadRootId: root,
      text: 'Switch off?',
      card: { kind: 'pill', tone: 'neutral', text: 'Whombat Home' },
      homeProposal: { kind: 'control', value: false },
    };
    expect((await callTool(t.services, auth, 'post_message', post)).isError).toBe(true);
    expect((await callTool(t.services, auth, 'post_card', post)).isError).not.toBe(true);
  });
  it('offers no tools on a read-only question or follow-up', async () => {
    const answer = await t.commit(IDS.mara, startChat, {
      text: 'What changed?',
      homeQuestion: { topic: 'energy', chat: mine.dmId, assistant: mine.agentId },
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const [turn] = await turnsOf(answer.result.messageId);
    if (!turn) throw new Error('no turn');
    expect(await mcpToolList(t.services, mine.agentId, turn.id)).toEqual([]);
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date() })
      .where(eq(dispatches.id, turn.id));
    const reply = await send(IDS.mara, 'And the gas?', { threadRootId: answer.result.messageId });
    const [next] = await turnsOf(reply);
    if (!next) throw new Error('no reply turn');
    expect(await mcpToolList(t.services, mine.agentId, next.id)).toEqual([]);
    const [dispatch] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, next.id));
    if (!dispatch) throw new Error('no dispatch');
    const short = await runInDispatchScope(dispatchScopeOf(dispatch), () =>
      send(mine.agentId, 'Gas use fell.', {
        threadRootId: answer.result.messageId,
        more: 'Show the daily totals',
      }),
    );
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, next.id));
    expect((await t.commit(IDS.mara, requestMore, { messageId: short })).status).toBe('ok');
    const expand = (await turnsOf(short)).find((turn) => turn.trigger === 'expand');
    if (!expand) throw new Error('no detail turn');
    expect(await mcpToolList(t.services, mine.agentId, expand.id)).toEqual([]);
  });
  it('accepts connector help at minor 145+, refuses older apps, members and the assistant, serves no tools and allows plain-text replies only in that thread', async () => {
    const startRoute = chatRoutes.find((r) => r.endpoint.id === api.chats.start.id);
    if (!startRoute) throw new Error('missing chats.start route');
    const [maraRow] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!maraRow?.accountId) throw new Error('no account for mara');
    const [ownerAccount] = await t.services.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, maraRow.accountId));
    if (!ownerAccount) throw new Error('no owner account row');
    const helpConnector = {
      intent: 'help' as const,
      family: 'UniFi Protect',
      evidence: 'family' as const,
      requires: [],
      allowed: false,
      help: {
        step: 'sign_in' as const,
        guide: ['Open Protect settings and create an API key.'],
        found: 'none' as const,
        problem: 'login_refused',
      },
    };
    const body = {
      text: 'Hij zegt dat mijn sleutel niet werkt, waar maak ik de juiste aan?',
      homeQuestion: {
        topic: 'device' as const,
        chat: mine.dmId,
        assistant: mine.agentId,
        connector: helpConnector,
      },
    };

    // An older app (< minor 145) is refused when starting a connector help question.
    await expect(
      runApiHandler(
        t.services,
        startRoute,
        api.chats.start.id,
        ownerAccount,
        { params: { burrow: 'burrow-hq' }, body },
        HOME_CONNECTOR_HELP_MINOR - 1,
      ),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Members (even admins) and the assistant's own turns are refused as today.
    const memberId = 'prn_member_help';
    await t.services.db
      .insert(principals)
      .values({
        id: memberId,
        burrowId: t.burrowId,
        kind: 'person',
        name: 'Noor',
        shortName: 'Noor',
        handle: 'noor_help',
        initials: 'NO',
        tone: 'blue',
        publicKey: maraRow.publicKey,
        fingerprint: maraRow.fingerprint,
        secretKeyEnc: maraRow.secretKeyEnc,
        memberAccess: 'work',
        memberRole: 'admin',
      })
      .onConflictDoNothing();
    await expect(t.commit(memberId, startChat, body)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(t.commit(mine.agentId, startChat, body)).rejects.toMatchObject({ code: 'forbidden' });

    // An app at minor 145+ starts the thread and keeps the help request on the root pill.
    const started = await runApiHandler(
      t.services,
      startRoute,
      api.chats.start.id,
      ownerAccount,
      { params: { burrow: 'burrow-hq' }, body },
      HOME_CONNECTOR_HELP_MINOR,
    );
    const startedBody = started.body as { message: { id: string; card: Record<string, unknown> } };
    const root = startedBody.message.id;
    expect(startedBody.message.card).toMatchObject({
      kind: 'pill',
      homeQuestion: 'device',
      homeConnectorRequest: helpConnector,
    });

    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no help turn');
    const [dispatch] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.id));
    if (!dispatch) throw new Error('no help dispatch');
    const ctx = DispatchContext.parse(await buildDispatchContext(t.services, dispatch));
    const prompt = turnPrompt(ctx);
    expect(prompt).toContain('UniFi Protect');
    expect(prompt).toContain('sign_in');
    expect(prompt).toContain('login_refused');
    expect(prompt).not.toContain('post_card');
    expect(hermesPolicy(ctx)).toMatchObject({ default: 'block', review: false });

    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    expect(await mcpToolList(t.services, mine.agentId, turn.id)).toEqual([]);

    // No card tool, no top-level post, no empty reply, no reply to another thread.
    const other = await start('Another thread.');
    for (const [toolName, args] of [
      [
        'post_card',
        {
          conversationId: mine.dmId,
          threadRootId: root,
          text: 'Open Home to continue.',
          card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral' },
          homeConnector: { intent: 'help' },
        },
      ],
      ['post_message', { conversationId: mine.dmId, text: 'Open Integrations in Protect.' }],
      ['reply_in_thread', { messageId: other.messageId, text: 'Wrong thread.' }],
      ['reply_in_thread', { messageId: root, text: '   ' }],
      ['reply_in_thread', { messageId: root, text: 'MORE: extra' }],
      ['reply_in_thread', { messageId: root, text: 'With file.', attachmentIds: ['att_1'] }],
    ] as const) {
      expect((await callTool(t.services, auth, toolName, args)).isError, toolName).toBe(true);
    }

    // The runner delivers the model's final text through reply_in_thread for this exact thread: plain words, no card.
    const delivered = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: root,
      text: 'Maak in UniFi Protect onder Instellingen → Integraties een nieuwe API-sleutel aan.',
    });
    expect(delivered.isError, JSON.stringify(delivered.content)).not.toBe(true);
    const [reply] = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(reply?.card).toBeNull();
    expect(reply?.text).toContain('Instellingen → Integraties');

    // Follow-up in the same thread stays tool-free and keeps the help prompt with earlier replies.
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, turn.id));
    const followUp = await send(IDS.mara, 'Ik zie Integraties niet staan.', { threadRootId: root });
    const [next] = await turnsOf(followUp);
    if (!next) throw new Error('no follow-up turn');
    expect(await mcpToolList(t.services, mine.agentId, next.id)).toEqual([]);
    const [nextDispatch] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, next.id));
    if (!nextDispatch) throw new Error('no follow-up dispatch');
    const nextCtx = DispatchContext.parse(await buildDispatchContext(t.services, nextDispatch));
    const nextPrompt = turnPrompt(nextCtx);
    expect(nextPrompt).toContain('Ik zie Integraties niet staan.');
    expect(nextPrompt).toContain('Instellingen → Integraties');
    expect(nextPrompt).not.toContain('post_card');
  });
  it('puts a plain answer to a read-only question in its thread, and nothing anywhere else', async () => {
    const answer = await t.commit(IDS.mara, startChat, {
      text: 'Why did we use so much power yesterday?',
      homeQuestion: { topic: 'energy', chat: mine.dmId, assistant: mine.agentId },
    });
    if (answer.status !== 'ok') throw new Error(answer.status);
    const root = answer.result.messageId;
    const [turn] = await turnsOf(root);
    if (!turn) throw new Error('no turn');
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const other = await start('Another thread.');
    for (const [name, args] of [
      ['post_message', { conversationId: mine.dmId, text: 'The boiler ran twice.' }],
      ['reply_in_thread', { messageId: other.messageId, text: 'The boiler ran twice.' }],
      ['reply_in_thread', { messageId: root, text: 'MORE: the hours' }],
      ['reply_in_thread', { messageId: root, text: 'See this.', attachmentIds: ['att_1'] }],
    ] as const)
      expect((await callTool(t.services, auth, name, args)).isError, name).toBe(true);
    // The runner posts a turn's last words with this tool, which the assistant itself is never shown.
    const posted = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: root,
      text: 'The boiler ran twice.',
    });
    expect(posted.isError, JSON.stringify(posted.content)).not.toBe(true);
    const replies = await t.services.db.select().from(messages).where(eq(messages.threadRootId, root));
    expect(replies.map((r) => r.text)).toEqual(['The boiler ran twice.']);
  });
});

describe('task chats from before Chat (ONE-DW14…ONE-DW16)', () => {
  it('the assistant improves the title once; a person’s own name for it settles it', async () => {
    const conversationId = await legacyChat('hey can you look at the nas, something with disks maybe');
    const better = await t.commit(mine.agentId, setChatTitle, { conversationId, title: 'NAS disk check' });
    expect(better.status).toBe('ok');
    expect((await row(conversationId)).chatTitle).toBe('NAS disk check');
    await expect(
      t.commit(mine.agentId, setChatTitle, { conversationId, title: 'Again' }),
    ).rejects.toMatchObject({ code: 'conflict', message: CHAT_TITLE_SET_TEXT });
    const other = await legacyChat('Second one');
    expect((await t.commit(IDS.mara, renameChat, { conversationId: other, title: 'Mine' })).status).toBe(
      'ok',
    );
    await expect(
      t.commit(mine.agentId, setChatTitle, { conversationId: other, title: 'Whombat’s' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    // Whombat can't name its person's Chat.
    await expect(
      t.commit(mine.agentId, setChatTitle, { conversationId: mine.dmId, title: 'x' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('only the person renames or archives one; Chat is neither; links open the task chat', async () => {
    const conversationId = await legacyChat('Archive me');
    await expect(t.commit(IDS.mara, archiveChat, { conversationId: mine.dmId })).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await t.commit(IDS.mara, archiveChat, { conversationId })).status).toBe('ok');
    expect(chatOf(await row(conversationId))?.archivedAt).toBeDefined();
    expect(await linkOfConversation(t.services.db, await row(conversationId))).toEqual({
      type: 'chat',
      id: conversationId,
    });
    expect((await linkOfConversation(t.services.db, await row(mine.dmId))).type).toBe('dm');
    // The default DM is still the one approvals and Vault asks use.
    expect(await personalDmId(t.services.db, mine.agentId, IDS.mara)).toBe(mine.dmId);
  });

  it('a person’s top-level message in a task chat stays flat', async () => {
    const conversationId = await legacyChat('Flat one');
    const res = await t.commit(IDS.mara, sendMessage, { conversationId, text: 'More here' });
    if (res.status !== 'ok') throw new Error(res.status);
    // It joins the turn its first message queued: one turn, at the top level.
    const turns = await t.services.db
      .select({ threadRootId: dispatches.threadRootId })
      .from(dispatches)
      .where(and(eq(dispatches.conversationId, conversationId), eq(dispatches.state, 'queued')));
    expect(turns).toEqual([{ threadRootId: null }]);
  });
});
