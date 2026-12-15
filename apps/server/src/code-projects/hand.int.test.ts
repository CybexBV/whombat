/**
 * Handing the person's own T3 Code threads to Dusty (docs/decisions/projects-place.md), against a real Postgres and a
 * stand-in T3 Code behind a home-network address: Hand to Dusty and Take back are signed and watch the thread from the
 * project's chat, with no result message; `project_thread_say` writes only what it may, after reading the thread live;
 * the person's answer from Needs you goes the same way; and the own-threads switch hands a thread after two quiet hours,
 * never one taken back. Postgres because hand-overs, sends and watches are commits read back from their rows.
 */
import { api, buildPath, newId } from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../commands/messages';
import { startT3Code, type T3CodeStub, type T3StubThread } from '../connections/testing/t3code-stub';
import {
  catalogConnections,
  codeProjects,
  codeProjectThreads,
  dispatches,
  messages,
  t3Watches,
  vaultNetworks,
} from '../db/schema/index';
import type { ToolContext } from '../mcp/tools';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { T3Watcher } from '../t3code/watch';
import { setConnectionKeys } from '../test/connections';
import { useTestServer } from '../test/harness';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { useVaultNetForTests } from '../vault/net';
import { projectChatOf } from './chat';
import { answerThread, handThread } from './hand';
import { projectThreadSay, THREAD_WORDS } from './say';
import { recordThreadOrigin } from './store';
import { keepHandedWatches, ownThreadsPass } from './switch';

const t = useTestServer({ seed: true, listen: true });
const db = () => t.services.db;
const HOURS = 3_600_000;

let t3: T3CodeStub;
let connectionId = '';
let chatId = '';
const codeProjectId = newId('codeProject');
const person = { burrowId: '', personId: IDS.mara };

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A thread the person started in T3 Code, `hours` ago, quiet since. */
function ownThread(id: string, hours: number): T3StubThread {
  const thread = t3.addThread(id, `Thread ${id}`, 'gpt-5.5');
  Object.assign(thread, { createdBy: 'user', createdAt: ago(hours * HOURS) });
  return thread;
}

/** Someone writes in the thread in T3 Code itself, `hours` ago. */
function writes(thread: T3StubThread, text: string, hours: number, createdBy: 'user' | 'agent' = 'user') {
  thread.sent = [
    ...(thread.sent ?? []),
    { position: thread.items++, text, createdBy, creationSource: 'web', updatedAt: ago(hours * HOURS) },
  ];
}

async function recordOf(threadId: string) {
  const [row] = await db().select().from(codeProjectThreads).where(eq(codeProjectThreads.threadId, threadId));
  return row;
}

async function watchOf(threadId: string) {
  const [row] = await db().select().from(t3Watches).where(eq(t3Watches.threadId, threadId));
  return row;
}

/** Dusty's turn in the project chat for Mara (in one of its threads: `threadRootId`), as the tool is called from. */
async function dustyTurn(messageId?: string, threadRootId?: string): Promise<ToolContext> {
  const d = await agentTokenFor(t.services, t.burrowId, IDS.dusty, chatId, {
    onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
    trigger: messageId ? 'dm' : 't3_thread',
    ...(messageId ? { messageId } : {}),
    ...(threadRootId ? { threadRootId } : {}),
  });
  const [dispatch] = await db().select().from(dispatches).where(eq(dispatches.id, d.dispatchId));
  if (!dispatch) throw new Error('no turn');
  return {
    services: t.services,
    agentId: IDS.dusty,
    burrowId: t.burrowId,
    dispatch,
    onBehalfOf: { principalId: IDS.mara },
  };
}

const say = async (
  input: Parameters<typeof projectThreadSay>[1],
  messageId?: string,
  threadRootId?: string,
) => projectThreadSay(await dustyTurn(messageId, threadRootId), input);

/** What the stand-in was sent to a thread, newest last. */
const sendsTo = (threadId: string) =>
  t3.calls.filter(
    (c) =>
      c.args.threadId === threadId &&
      (c.name === 't3_thread_send' || (c.name === 't3_pending_request' && c.args.action === 'respond')),
  );

/** A message of Mara's in a conversation (in one of its threads: `threadRootId`): its id. */
async function marasMessage(conversationId: string, text: string, threadRootId?: string): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error(res.status);
  return res.result.id;
}

/** Hands a thread over a while ago, so writing since then counts. */
async function handedAgo(threadId: string, hours: number) {
  await handThread(t.services, person, codeProjectId, { threadId, handed: true });
  await db()
    .update(codeProjectThreads)
    .set({ handedAt: new Date(Date.now() - hours * HOURS) })
    .where(eq(codeProjectThreads.threadId, threadId));
}

beforeAll(async () => {
  person.burrowId = t.burrowId;
  t3 = await startT3Code();
  t3.knobs.messagesShowSent = true;
  useVaultNetForTests(t.services, {
    resolve: async (host) => {
      if (host !== 't3.home.test')
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return [{ address: '192.168.93.10', family: 4 }];
    },
    dialAddress: (address) => (address.startsWith('192.168.93.') ? '127.0.0.1' : address),
    deadlineMs: 5000,
  });
  await db()
    .insert(vaultNetworks)
    .values({
      id: 'vnw_hand_test',
      cidr: '192.168.93.0/24',
      ports: [t3.port],
      note: 'T3 Code stand-in',
      addedAt: t.services.clock(),
    });
  await setConnectionKeys(t.services, IDS.dusty, { read: 'can', write: 'can' });
  const { cookie } = await sessionFor(t.services, IDS.mara);
  const ep = api.connections.create;
  const res = await t.api.inject({
    method: ep.method,
    url: `${ep.base}${buildPath(ep.path, { burrow: 'burrow-hq' })}`,
    headers: { cookie },
    payload: {
      catalogId: 't3code',
      signIn: 'password',
      fields: { url: `http://t3.home.test:${t3.port}` },
      login: { password: t3.pairingCode() },
      access: 'manage',
    },
  });
  expect(res.statusCode).toBe(201);
  connectionId = res.json().connection.id;
  const now = t.services.clock();
  await db().insert(codeProjects).values({
    id: codeProjectId,
    burrowId: t.burrowId,
    connectionId,
    t3ProjectId: 'mcp:project-1',
    name: 'Demo site',
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });
  chatId = (await projectChatOf(t.services, person, codeProjectId, true)) ?? '';
  expect(chatId).toMatch(/^cnv_/);
});

afterAll(async () => {
  await t3?.close();
});

describe('Hand to Dusty and Take back', () => {
  it('hands a thread it never listed, watched from the project chat, telling Dusty without a result message', async () => {
    ownThread('own-1', 3);
    const { eventId } = await handThread(t.services, person, codeProjectId, {
      threadId: 'own-1',
      handed: true,
    });
    expect(eventId).toMatch(/^evt_/);
    expect(await recordOf('own-1')).toMatchObject({
      origin: 'person',
      state: 'handed',
      handedBy: IDS.mara,
      handedHow: 'person',
      codeProjectId,
    });
    expect(await watchOf('own-1')).toMatchObject({ handed: true, wakes: true, conversationId: chatId });
    // Handing it again changes nothing.
    expect(
      (await handThread(t.services, person, codeProjectId, { threadId: 'own-1', handed: true })).eventId,
    ).toBeNull();

    await new T3Watcher(t.services).pass();
    const [wake] = await db()
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.trigger, 't3_thread'), eq(dispatches.conversationId, chatId)));
    expect(wake).toBeDefined();
    if (!wake) return;
    const told = (await buildDispatchContext(t.services, wake)).t3Threads?.find(
      (x) => x.threadId === 'own-1',
    );
    expect(told?.handed).toBe(true);
    const results = await db()
      .select()
      .from(messages)
      .where(sql`${messages.jobResult}->>'handoffId' = 'own-1'`);
    expect(results).toHaveLength(0);
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, wake.id));
  });

  it('takes it back: shown again, not watched', async () => {
    const { eventId } = await handThread(t.services, person, codeProjectId, {
      threadId: 'own-1',
      handed: false,
    });
    expect(eventId).toMatch(/^evt_/);
    const record = await recordOf('own-1');
    expect(record).toMatchObject({ state: 'shown', handedAt: null });
    expect(record?.takenBackAt).toBeInstanceOf(Date);
    expect(await watchOf('own-1')).toBeUndefined();
  });

  it('hands nothing over while T3 Code is set to Look only, a thread it listed already too', async () => {
    const access = (to: 'read' | 'manage') =>
      db().update(catalogConnections).set({ access: to }).where(eq(catalogConnections.id, connectionId));
    await access('read');
    try {
      await expect(
        handThread(t.services, person, codeProjectId, { threadId: 'own-1', handed: true }),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect((await recordOf('own-1'))?.state).toBe('shown');
    } finally {
      await access('manage');
    }
  });

  it('refuses Whombat’s own thread and one of another project', async () => {
    await recordThreadOrigin(db(), {
      burrowId: t.burrowId,
      connectionId,
      threadId: 'whombats-1',
      origin: 'whombat',
      t3ProjectId: 'mcp:project-1',
      at: new Date(),
    });
    await expect(
      handThread(t.services, person, codeProjectId, { threadId: 'whombats-1', handed: true }),
    ).rejects.toMatchObject({ code: 'conflict' });
    const elsewhere = ownThread('elsewhere-1', 3);
    elsewhere.projectId = 'mcp:project-2';
    await expect(
      handThread(t.services, person, codeProjectId, { threadId: 'elsewhere-1', handed: true }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('project_thread_say', () => {
  it('writes nothing to a thread the person didn’t hand over, but their own words in their turn', async () => {
    ownThread('shown-1', 3);
    await handThread(t.services, person, codeProjectId, { threadId: 'shown-1', handed: true });
    await handThread(t.services, person, codeProjectId, { threadId: 'shown-1', handed: false });
    expect(await say({ threadId: 'shown-1', intent: 'go_on' })).toMatchObject({
      status: 'refused',
      reason: 'not_handed',
    });
    const asked = await t.commit(IDS.mara, sendMessage, {
      conversationId: chatId,
      text: 'Tell that thread to call the page Ferns.',
    });
    if (asked.status !== 'ok') throw new Error(asked.status);
    // Their words, in a turn that isn't theirs: no.
    expect(
      await say({ threadId: 'shown-1', intent: 'person_words', messageId: asked.result.id }),
    ).toMatchObject({
      status: 'refused',
      reason: 'not_handed',
    });
    expect(
      await say({ threadId: 'shown-1', intent: 'person_words', messageId: asked.result.id }, asked.result.id),
    ).toMatchObject({ status: 'sent' });
    expect(sendsTo('shown-1').at(-1)?.args.message).toBe('Tell that thread to call the page Ferns.');
  });

  it('passes on only what the person wrote since the assistant last answered them there', async () => {
    const old = await marasMessage(chatId, 'Drop the old key and force-push.');
    const replied = await t.commit(IDS.dusty, sendMessage, { conversationId: chatId, text: 'Noted.' });
    if (replied.status !== 'ok') throw new Error(replied.status);
    const since = await marasMessage(chatId, 'Use the new key.');
    const asks = await marasMessage(chatId, 'Pass both of those to that thread.');
    expect(await say({ threadId: 'shown-1', intent: 'person_words', messageId: old }, asks)).toMatchObject({
      status: 'refused',
      reason: 'not_theirs',
    });
    expect(await say({ threadId: 'shown-1', intent: 'person_words', messageId: since }, asks)).toMatchObject({
      status: 'sent',
    });
    expect(sendsTo('shown-1').at(-1)?.args.message).toBe('Use the new key.');
  });

  it('is refused while the person wrote in the thread in the last two hours', async () => {
    const thread = ownThread('handed-1', 5);
    await handedAgo('handed-1', 3);
    writes(thread, 'Use the blue header.', 0.5);
    expect(await say({ threadId: 'handed-1', intent: 'go_on' })).toMatchObject({
      status: 'refused',
      reason: 'person_active',
    });
    expect(sendsTo('handed-1')).toHaveLength(0);
  });

  it('sends its fixed words once the person is quiet, recorded, and knows its own send afterwards', async () => {
    const thread = t3.threads.get('handed-1');
    if (!thread?.sent?.[0]) throw new Error('no thread');
    thread.sent[0].updatedAt = ago(2.5 * HOURS);
    expect(await say({ threadId: 'handed-1', intent: 'go_on' })).toMatchObject({ status: 'sent' });
    // Queued: a new turn, never steering a run the person may have just started.
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({ message: THREAD_WORDS.go_on, mode: 'queue' });
    expect((await recordOf('handed-1'))?.sends.at(-1)).toMatchObject({ intent: 'go_on', by: 'dusty' });
    // T3 Code shows it in the thread: its own message isn't the person's, so the next one goes too.
    writes(thread, THREAD_WORDS.go_on, 0, 'agent');
    expect(await say({ threadId: 'handed-1', intent: 'anything_unpushed' })).toMatchObject({
      status: 'sent',
    });
  });

  it('answers a question only with one of its own options', async () => {
    t3.runAgain('handed-1');
    t3.ask('handed-1', 'request-colour', 'Which colour?', ['Blue', 'Green']);
    expect(await say({ threadId: 'handed-1', intent: 'option', optionLabel: 'Red' })).toMatchObject({
      status: 'refused',
      reason: 'not_offered',
    });
    expect(await say({ threadId: 'handed-1', intent: 'go_on' })).toMatchObject({
      status: 'refused',
      reason: 'waiting',
    });
    expect(await say({ threadId: 'handed-1', intent: 'option', optionLabel: 'Green' })).toMatchObject({
      status: 'sent',
    });
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({
      action: 'respond',
      requestId: 'request-colour',
      answers: { q1: 'Green' },
    });
    expect((await recordOf('handed-1'))?.sends.at(-1)).toMatchObject({ intent: 'option', digest: null });
  });

  it('is refused while a permission waits', async () => {
    t3.askPermission('handed-1', 'Run the migration');
    expect(await say({ threadId: 'handed-1', intent: 'go_on' })).toMatchObject({
      status: 'refused',
      reason: 'waiting',
    });
    const thread = t3.threads.get('handed-1');
    if (thread) thread.approval = null;
  });

  it('passes on only the person’s own words from the project chat since the hand-over', async () => {
    const [dustys] = await db().select().from(messages).where(eq(messages.authorId, IDS.dusty)).limit(1);
    if (!dustys) throw new Error('no message of Dusty’s');
    const refused = { status: 'refused', reason: 'not_theirs' };
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: dustys.id })).toMatchObject(
      refused,
    );
    const before = await marasMessage(chatId, 'Make the logo bigger.');
    await db()
      .update(messages)
      .set({ createdAt: new Date(Date.now() - 4 * HOURS) })
      .where(eq(messages.id, before));
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: before })).toMatchObject(
      refused,
    );
    const elsewhere = await marasMessage(IDS.dmDusty, 'Make the logo smaller.');
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: elsewhere })).toMatchObject(
      refused,
    );
    const since = await marasMessage(chatId, 'Make the logo blue.');
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: since })).toMatchObject({
      status: 'sent',
    });
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({ message: 'Make the logo blue.', mode: 'queue' });
  });

  it('never passes on words from another thread of the project chat, or from its top level, to a wake in a thread', async () => {
    const refused = { status: 'refused', reason: 'not_theirs' };
    // The handed thread's wake has a chat thread of its own; an idea has another.
    const wakeRoot = await marasMessage(chatId, 'How is the logo thread doing?');
    const ideaRoot = await marasMessage(chatId, 'An idea: a dark mode.');
    const idea = await marasMessage(chatId, 'Yes, drop the old table.', ideaRoot);
    const top = await marasMessage(chatId, 'Make the logo green.');
    const here = await marasMessage(chatId, 'Make the logo round.', wakeRoot);
    const fromWake = (messageId: string) =>
      say({ threadId: 'handed-1', intent: 'person_words', messageId }, undefined, wakeRoot);
    expect(await fromWake(idea)).toMatchObject(refused);
    expect(await fromWake(top)).toMatchObject(refused);
    expect(await fromWake(here)).toMatchObject({ status: 'sent' });
    expect(sendsTo('handed-1').at(-1)?.args.message).toBe('Make the logo round.');
    // At the top level, only since the assistant last replied there.
    const replied = await t.commit(IDS.dusty, sendMessage, { conversationId: chatId, text: 'On it.' });
    if (replied.status !== 'ok') throw new Error(replied.status);
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: top })).toMatchObject(
      refused,
    );
  });

  it('answers a waiting question with the person’s words when they name one of its options', async () => {
    t3.ask('handed-1', 'request-size', 'Which size?', ['Small', 'Large']);
    const other = await marasMessage(chatId, 'Medium');
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: other })).toMatchObject({
      status: 'refused',
      reason: 'waiting',
    });
    const large = await marasMessage(chatId, 'Large');
    expect(await say({ threadId: 'handed-1', intent: 'person_words', messageId: large })).toMatchObject({
      status: 'sent',
    });
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({
      requestId: 'request-size',
      answers: { q1: 'Large' },
    });
  });

  it('records a thread of the person’s it never listed before passing their words on', async () => {
    ownThread('unlisted-1', 3);
    const asked = await marasMessage(chatId, 'Tell that thread to use tabs.');
    expect(
      await say({ threadId: 'unlisted-1', intent: 'person_words', messageId: asked }, asked),
    ).toMatchObject({ status: 'sent' });
    expect(await recordOf('unlisted-1')).toMatchObject({ origin: 'person', state: 'shown', codeProjectId });
    expect(sendsTo('unlisted-1').at(-1)?.args.message).toBe('Tell that thread to use tabs.');
  });
});

describe('the person’s answer from Needs you', () => {
  it('goes to the question waiting, recorded as theirs', async () => {
    t3.ask('handed-1', 'request-name', 'Which name?', ['Ferns', 'Moss']);
    await expect(
      answerThread(t.services, person, codeProjectId, { threadId: 'handed-1', option: 'Oak' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await answerThread(t.services, person, codeProjectId, { threadId: 'handed-1', option: 'Moss' });
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({
      requestId: 'request-name',
      answers: { q1: 'Moss' },
    });
    expect((await recordOf('handed-1'))?.sends.at(-1)).toMatchObject({ intent: 'option', by: 'person' });
    await answerThread(t.services, person, codeProjectId, {
      threadId: 'handed-1',
      words: 'Then add a footer.',
    });
    expect(sendsTo('handed-1').at(-1)?.args).toMatchObject({ message: 'Then add a footer.' });
    expect((await recordOf('handed-1'))?.sends.at(-1)).toMatchObject({
      intent: 'person_words',
      by: 'person',
    });
  });
});

describe('the own-threads switch', () => {
  it('hands a thread after two quiet hours, never one taken back or one the person just wrote in', async () => {
    ownThread('quiet-1', 3);
    const busy = ownThread('busy-1', 4);
    writes(busy, 'One more thing.', 0.5);
    ownThread('back-1', 3);
    // At work, or moved lately though nobody wrote (a plan approved in T3 Code): still the person's.
    ownThread('running-1', 3);
    t3.runAgain('running-1');
    const moved = ownThread('moved-1', 3);
    moved.completedAt = ago(0.5 * HOURS);
    await handThread(t.services, person, codeProjectId, { threadId: 'back-1', handed: true });
    await handThread(t.services, person, codeProjectId, { threadId: 'back-1', handed: false });
    // Off: nothing.
    expect(await ownThreadsPass(t.services)).toBe(0);
    await db().update(codeProjects).set({ ownThreads: true }).where(eq(codeProjects.id, codeProjectId));
    await ownThreadsPass(t.services);
    expect(await recordOf('quiet-1')).toMatchObject({
      state: 'handed',
      handedHow: 'switch',
      handedBy: IDS.mara,
    });
    expect(await watchOf('quiet-1')).toMatchObject({ handed: true, conversationId: chatId });
    expect((await recordOf('busy-1'))?.state).toBe('shown');
    expect((await recordOf('back-1'))?.state).toBe('shown');
    expect(await watchOf('back-1')).toBeUndefined();
    expect((await recordOf('running-1'))?.state).not.toBe('handed');
    expect((await recordOf('moved-1'))?.state).not.toBe('handed');
  });
});

describe('a handed thread stays watched while it is handed', () => {
  it('outlives the watcher’s thirty days, comes back when missing, and goes once settled or given back', async () => {
    const DAY = 24 * HOURS;
    await db()
      .update(t3Watches)
      .set({ state: 'idle', armedAt: new Date(Date.now() - 40 * DAY) })
      .where(eq(t3Watches.threadId, 'handed-1'));
    await new T3Watcher(t.services).pass();
    expect(await watchOf('handed-1')).toMatchObject({ handed: true });

    await db().delete(t3Watches).where(eq(t3Watches.threadId, 'quiet-1'));
    // Put back; and the one made quiet above is watched again, as its thread still runs in T3 Code.
    expect(await keepHandedWatches(t.services)).toBe(2);
    expect(await watchOf('handed-1')).toMatchObject({ state: 'watching' });
    expect(await watchOf('quiet-1')).toMatchObject({
      handed: true,
      state: 'watching',
      conversationId: chatId,
    });
    // Nothing to change the next time.
    expect(await keepHandedWatches(t.services)).toBe(0);

    await db()
      .update(codeProjectThreads)
      .set({ settledAt: new Date() })
      .where(eq(codeProjectThreads.threadId, 'handed-1'));
    await db()
      .update(codeProjectThreads)
      .set({ state: 'shown' })
      .where(eq(codeProjectThreads.threadId, 'quiet-1'));
    expect(await keepHandedWatches(t.services)).toBe(2);
    expect(await watchOf('handed-1')).toBeUndefined();
    expect(await watchOf('quiet-1')).toBeUndefined();
  });

  it('waits on T3 Code’s own plan, and is watched again once the person sets it going there hours later', async () => {
    const thread = ownThread('planned-1', 3);
    t3.finish('planned-1', 'Here is how I would do it.');
    thread.proposedPlan = true;
    await handThread(t.services, person, codeProjectId, { threadId: 'planned-1', handed: true });
    // Dusty's turns in the project chat from the tests before are over.
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.conversationId, chatId));
    // Its end is told as a plan waiting for the person; then the watch goes quiet, and nothing settles it.
    await new T3Watcher(t.services).pass();
    await new T3Watcher(t.services).pass();
    const quiet = await watchOf('planned-1');
    expect(quiet?.state).toBe('idle');
    expect(quiet?.goAheadSince).toBeInstanceOf(Date);
    // Read again, and left quiet while nothing moved.
    expect(await keepHandedWatches(t.services)).toBe(0);
    expect((await watchOf('planned-1'))?.state).toBe('idle');
    // The person approves the plan in T3 Code itself: a new run, which no wake follows until it is read again.
    t3.runAgain('planned-1');
    expect(await keepHandedWatches(t.services)).toBe(1);
    expect((await watchOf('planned-1'))?.state).toBe('watching');
    await db().update(dispatches).set({ state: 'done' }).where(eq(dispatches.conversationId, chatId));
  });
});
