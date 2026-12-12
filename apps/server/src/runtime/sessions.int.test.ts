/**
 * A Chat thread's Hermes session (hermes-engine.md HE-18, HE-40, HE-S116…HE-S119), against Postgres: which session a
 * turn resumes (the thread's, the same person's, never after it failed), what a resumed session is sent (only what is
 * new since its last turn), and how a deleted thread, an edited message and Clear chats forget the sessions and have the
 * runner delete them from the person's Hermes profile (the runner's Hermes-home service in this process, the scripted
 * Hermes answering `hermes sessions delete`); in a channel thread several people ask in, a member carries on only a
 * session of their own turns from while they saw no more than now: a chat turn, a retry and a run's next turn alike, an
 * admin's and one who sees every channel too, whose engine doesn't search past sessions either; a channel opened to a
 * member during their turn stays shut for it; and a turn they asked in a channel taken from them before it ran doesn't
 * run.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hermesPersonProfile, hermesPolicy } from '@whombat/agent-runtime';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import { type DispatchContext, MCP_TOOLS, newId, RUNNER_SHUTDOWN, runnerApi } from '@whombat/core';
import { HermesHomeService } from '@whombat/runner';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createChannel, updateChannel } from '../channels/commands';
import { addTestMember } from '../channels/testing';
import { clearChat } from '../chats/clear';
import { deleteMessage, editMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { dispatches, hermesSessionDrops, messages, principals, runs } from '../db/schema/index';
import { indexMessage } from '../domain/search-index';
import { recordGatewayRoute } from '../gateway/claim';
import {
  hermesHomeRestored,
  hermesHousekeeping,
  homeOf,
  kickHermesHousekeeping,
} from '../hermes-home/housekeeping';
import { PRUNE_EVERY_MS } from '../hermes-home/prune';
import { useHermesHome } from '../hermes-home/service';
import { onBehalfOf, TOOL_HANDLERS, type ToolContext } from '../mcp/tools';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { waitFor } from '../test/runner';
import { CHANNEL_GONE } from './asker';
import { buildDispatchContext } from './context';
import { chooseSession, dropSessions, sessionForClaim } from './sessions';
import { cancelDispatch } from './stop';

const t = useTestServer({ seed: true, app: true });
const RUNNER = { authorization: 'Bearer dev-runner-token' };
let root = '';
let home: HermesHomeService;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-sessions-'));
  // Private, as the runner makes it: the service refuses a home others can read, whatever the umask.
  root = join(dir, 'root');
  mkdirSync(root, { mode: 0o700 });
  home = new HermesHomeService({ root, bin: await scriptedHermesLauncher(dir) });
  useHermesHome(t.services, home);
});

async function claim(): Promise<DispatchContext> {
  const res = await t.api.inject({
    method: 'POST',
    url: runnerApi.claim.path.replace(/^/, '/internal/runner'),
    headers: RUNNER,
    payload: { runnerId: 'rnr_sessions', providers: ['claude'], waitMs: 2000 },
  });
  expect(res.statusCode).toBe(200);
  const dispatch = runnerApi.claim.response.parse(res.json()).dispatch;
  if (!dispatch) throw new Error('nothing to claim');
  return dispatch;
}

async function beat(ctx: DispatchContext, providerSessionId: string) {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner/dispatches/${ctx.dispatch.id}/progress`,
    headers: RUNNER,
    payload: {
      runnerId: 'rnr_sessions',
      attempt: ctx.dispatch.attempts,
      state: 'running',
      providerSessionId,
    },
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function complete(
  ctx: DispatchContext,
  body: { outcome: 'done' | 'failed'; providerSessionId?: string; error?: string },
) {
  const res = await t.api.inject({
    method: 'POST',
    url: `/internal/runner/dispatches/${ctx.dispatch.id}/complete`,
    headers: RUNNER,
    payload: { runnerId: 'rnr_sessions', attempt: ctx.dispatch.attempts, ...body },
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function say(actor: string, conversationId: string, text: string, threadRootId?: string) {
  const res = await t.commit(actor, sendMessage, {
    conversationId,
    text,
    ...(threadRootId ? { threadRootId } : {}),
  });
  if (res.status !== 'ok') throw new Error('send failed');
  return res.result.id as string;
}

/** A session file as the scripted Hermes keeps it, in the person's profile. */
function hermesSession(id: string): string {
  const dir = join(hermesPersonProfile(root), 'scripted-hermes', 'sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${id}.json`);
  writeFileSync(path, JSON.stringify({ id, cwd: '/', history: [] }));
  return path;
}

const shown = (ctx: DispatchContext) => [
  ...ctx.window.map((m) => m.text),
  ...(ctx.thread ? [ctx.thread.root.text, ...ctx.thread.replies.map((m) => m.text)] : []),
];

describe('a Chat thread’s Hermes session', () => {
  it('a thread’s next turn resumes its session with only what is new; a failed resume starts fresh', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Can you check the backups tonight?');
    const first = await claim();
    expect(first.dispatch.threadRootId).toBe(root);
    expect(first.dispatch.providerSessionId).toBeNull();
    expect(first.session).toMatchObject({ resumed: false });
    expect(shown(first)).toContain('Can you check the backups tonight?');
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-backups' });

    await say(IDS.mara, IDS.dmDusty, 'And the photos share too.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-backups');
    expect(second.session).toMatchObject({ resumed: true });
    // The session has the question already: the thread's first message, then only the new one, which is the request.
    expect(second.trigger?.text).toBe('And the photos share too.');
    expect(second.window).toEqual([]);
    expect(second.thread?.replies.map((m) => m.text)).toEqual(['And the photos share too.']);

    // Hermes lost the session: the turn fails, and its retry starts a fresh one with the whole thread.
    await complete(second, { outcome: 'failed', error: 'couldn’t pick up this conversation again' });
    const [requeued] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, second.dispatch.id));
    expect(requeued).toMatchObject({ state: 'queued', providerSessionId: null });
    // The session it left goes: it read the new message, and the first turn naming it began before that message, so
    // an edit of it would no longer find the session to forget it.
    const [before] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, first.dispatch.id));
    expect(before?.providerSessionId).toBeNull();
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-backups'));
    expect(drops).toHaveLength(1);
    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, second.dispatch.id));
    const retry = await claim();
    expect(retry.dispatch.id).toBe(second.dispatch.id);
    expect(retry.dispatch.providerSessionId).toBeNull();
    expect(retry.session).toMatchObject({ resumed: false });
    await complete(retry, { outcome: 'done', providerSessionId: 'hermes:local-fresh' });

    // The thread goes on in the fresh session.
    await say(IDS.mara, IDS.dmDusty, 'Thanks!', root);
    const third = await claim();
    expect(third.dispatch.providerSessionId).toBe('hermes:local-fresh');
    await complete(third, { outcome: 'done', providerSessionId: 'hermes:local-fresh' });
  });

  it('a turn the server couldn’t hand to the runner keeps its session for the retry', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Look at the printer later.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-printer' });
    await say(IDS.mara, IDS.dmDusty, 'And the scanner.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-printer');
    // Its context couldn't be made: the runner never had the turn, so the session is as its last turn left it.
    const error = 'context: the agent’s grants could not be read';
    await t.services.runtime.finalize(second.dispatch.id, { outcome: 'failed', error }, { unsent: true });
    const [requeued] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, second.dispatch.id));
    expect(requeued).toMatchObject({ state: 'queued', providerSessionId: 'hermes:local-printer' });
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-printer'));
    expect(drops).toHaveLength(0);
    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, second.dispatch.id));
    const retry = await claim();
    expect(retry.dispatch).toMatchObject({
      id: second.dispatch.id,
      providerSessionId: 'hermes:local-printer',
    });
    expect(retry.session).toMatchObject({ resumed: true });
    await complete(retry, { outcome: 'done', providerSessionId: 'hermes:local-printer' });
  });

  it('a turn the server couldn’t hand to the runner gives a session its claim took back to the turn it came from', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Look at the boiler later.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-boiler' });
    await say(IDS.mara, IDS.dmDusty, 'And the radiators.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-boiler');
    const error = 'context: the agent’s grants could not be read';
    await t.services.runtime.finalize(
      second.dispatch.id,
      { outcome: 'failed', error },
      { unsent: 'borrowed' },
    );
    const [requeued] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, second.dispatch.id));
    expect(requeued).toMatchObject({ state: 'queued', providerSessionId: null, claimedAt: null });
    // Outsiders write meanwhile: the retry starts fresh, and the session stays with the turn that ran in it.
    await t.services.db.update(messages).set({ outsidersRun: true }).where(eq(messages.id, root));
    await t.services.db
      .update(dispatches)
      .set({ notBefore: null })
      .where(eq(dispatches.id, second.dispatch.id));
    const retry = await claim();
    expect(retry.dispatch).toMatchObject({ id: second.dispatch.id, providerSessionId: null });
    await complete(retry, { outcome: 'done', providerSessionId: 'hermes:local-boiler-2' });
    const [kept] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, first.dispatch.id));
    expect(kept?.providerSessionId).toBe('hermes:local-boiler');
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-boiler'));
    expect(drops).toHaveLength(0);
  });

  it('a turn the server never handed to the runner doesn’t hide from the next one what came after the session ran', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Look at the garage.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-garage' });
    await say(IDS.mara, IDS.dmDusty, 'Fix the garage door.', root);
    // Its context couldn't be made, twice: it fails for good without the runner ever having had it.
    const error = 'context: the agent’s grants could not be read';
    for (let attempt = 0; attempt < 2; attempt++) {
      const turn = await claim();
      expect(turn.dispatch.providerSessionId).toBe('hermes:local-garage');
      await t.services.runtime.finalize(turn.dispatch.id, { outcome: 'failed', error }, { unsent: true });
      await t.services.db
        .update(dispatches)
        .set({ notBefore: null })
        .where(eq(dispatches.id, turn.dispatch.id));
    }
    await say(IDS.mara, IDS.dmDusty, 'And the lights.', root);
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBe('hermes:local-garage');
    expect(shown(next)).toEqual(expect.arrayContaining(['Fix the garage door.', 'And the lights.']));
    await complete(next, { outcome: 'done', providerSessionId: 'hermes:local-garage' });
  });

  it('a turn that failed or was stopped in a session doesn’t hide from the next one what came before it', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Look at the shed.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-shed' });
    await say(IDS.mara, IDS.dmDusty, 'Paint the shed.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-shed');
    // Failed for good after its claim, as a refusal at the gateway leaves it: the session never read the message.
    await t.services.db
      .update(dispatches)
      .set({ state: 'failed', finishedAt: new Date(), error: 'refused' })
      .where(eq(dispatches.id, second.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'And the fence.', root);
    const third = await claim();
    expect(third.dispatch.providerSessionId).toBe('hermes:local-shed');
    expect(shown(third)).toEqual(expect.arrayContaining(['Paint the shed.', 'And the fence.']));
    await complete(third, { outcome: 'done', providerSessionId: 'hermes:local-shed' });
    // Stopped before the AI got its request: the next turn still reads it.
    await say(IDS.mara, IDS.dmDusty, 'Fix the gutter.', root);
    const fourth = await claim();
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date(), cancelReason: 'cancelled' })
      .where(eq(dispatches.id, fourth.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'And the roof.', root);
    const fifth = await claim();
    expect(fifth.dispatch.providerSessionId).toBe('hermes:local-shed');
    expect(shown(fifth)).toEqual(expect.arrayContaining(['Fix the gutter.', 'And the roof.']));
    await complete(fifth, { outcome: 'done', providerSessionId: 'hermes:local-shed' });
  });

  it('a session whose only turn was stopped is resumed with the whole window, not only the request', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Plan the party.');
    const first = await claim();
    await beat(first, 'hermes:local-party');
    await say(IDS.dusty, IDS.dmDusty, 'I’ll start with the guest list.', root);
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date(), cancelReason: 'cancelled' })
      .where(eq(dispatches.id, first.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'Add Noor.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-party');
    expect(shown(second)).toEqual(expect.arrayContaining(['I’ll start with the guest list.', 'Add Noor.']));
    await complete(second, { outcome: 'done', providerSessionId: 'hermes:local-party' });
  });

  it('a run turn’s retry the server never handed to the runner, in a session taken from a stopped turn, gets the whole window', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Start the gutter run.');
    const started = await claim();
    await beat(started, 'hermes:local-gutters');
    await say(IDS.dusty, IDS.dmDusty, 'I’ll start with the ladder.', root);
    // Stopped: the session may not have read anything after its request.
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date(), cancelReason: 'cancelled' })
      .where(eq(dispatches.id, started.dispatch.id));
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatch.id));
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 9104,
      agentId: IDS.dusty,
      title: 'clear the gutters',
      branch: 'feat/gutters',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      dispatchId: started.dispatch.id,
      startedAt: t.services.clock(),
    });
    const id = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'run_control',
      mode: 'run',
      conversationId: IDS.dmDusty,
      threadRootId: root,
      runId,
      state: 'queued',
      onBehalfOfAccountId: turn?.onBehalfOfAccountId ?? null,
      createdAt: t.services.clock(),
    });
    const first = await claim();
    expect(first.dispatch).toMatchObject({ id, providerSessionId: 'hermes:local-gutters' });
    const error = 'context: the agent’s grants could not be read';
    await t.services.runtime.finalize(id, { outcome: 'failed', error }, { unsent: 'borrowed' });
    await t.services.db.update(dispatches).set({ notBefore: null }).where(eq(dispatches.id, id));
    // Its claim takes the stopped turn's session again: not one its own earlier attempt ran in.
    const retry = await claim();
    expect(retry.dispatch).toMatchObject({ id, attempts: 2, providerSessionId: 'hermes:local-gutters' });
    expect(shown(retry)).toContain('I’ll start with the ladder.');
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, id));
    await t.services.db.update(runs).set({ status: 'done' }).where(eq(runs.id, runId));
  });

  it('a run’s next turn doesn’t carry on the session of a run turn that failed', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Start the invoice run.');
    const started = await claim();
    await complete(started, { outcome: 'done', providerSessionId: 'hermes:local-invoices' });
    await t.services.db
      .update(dispatches)
      .set({ state: 'failed', error: 'boom' })
      .where(eq(dispatches.id, started.dispatch.id));
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatch.id));
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 9103,
      agentId: IDS.dusty,
      title: 'send the invoices',
      branch: 'feat/invoices',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      dispatchId: started.dispatch.id,
      startedAt: t.services.clock(),
    });
    const id = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'run_control',
      mode: 'run',
      conversationId: IDS.dmDusty,
      threadRootId: root,
      runId,
      state: 'queued',
      onBehalfOfAccountId: turn?.onBehalfOfAccountId ?? null,
      createdAt: t.services.clock(),
    });
    const claimed = await t.services.runtime.claimOne('rnr_sessions', ['claude']);
    expect(claimed).toMatchObject({ id, providerSessionId: null });
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, id));
    await t.services.db.update(runs).set({ status: 'done' }).where(eq(runs.id, runId));
  });

  it('a thread with outsiders’ messages starts each turn afresh and keeps the sessions its turns ran in', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Answer the plumber’s mail with me.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-plumber' });
    const quote = await say(IDS.mara, IDS.dmDusty, 'The plumber wrote back.', root);
    await t.services.db.update(messages).set({ outsidersRun: true }).where(eq(messages.id, quote));
    await say(IDS.mara, IDS.dmDusty, 'What did he say?', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBeNull();
    await complete(second, { outcome: 'done', providerSessionId: 'hermes:local-plumber-2' });
    // The first turn's session isn't the second's to leave: it stays, named by the turn that ran in it.
    const [kept] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, first.dispatch.id));
    expect(kept?.providerSessionId).toBe('hermes:local-plumber');
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-plumber'));
    expect(drops).toHaveLength(0);
  });

  it('a session the claim took but the turn didn’t get, as outsiders wrote meanwhile, stays with its turn', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Plan the garden.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-garden' });
    await say(IDS.mara, IDS.dmDusty, 'Add roses.', root);
    const claimed = await t.services.runtime.claimOne('rnr_sessions', ['claude']);
    expect(claimed?.providerSessionId).toBe('hermes:local-garden');
    if (!claimed) throw new Error('nothing claimed');
    // An outsiders' message lands between the claim and the turn's context: the turn starts fresh.
    await t.services.db.update(messages).set({ outsidersRun: true }).where(eq(messages.id, root));
    const ctx = await buildDispatchContext(t.services, claimed, { borrowedSession: true });
    expect(ctx.dispatch.providerSessionId).toBeNull();
    await complete(ctx, { outcome: 'done', providerSessionId: 'hermes:local-garden-2' });
    const [kept] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, first.dispatch.id));
    expect(kept?.providerSessionId).toBe('hermes:local-garden');
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-garden'));
    expect(drops).toHaveLength(0);
  });

  it('a retry that ended before its next claim doesn’t hide what came since the session last ran', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Plan the trip.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-trip' });
    await say(IDS.mara, IDS.dmDusty, 'Book the hotel.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-trip');
    await complete(second, { outcome: 'failed', error: RUNNER_SHUTDOWN });
    // Ended while it waited, as a claim ends one whose run, asker or channel went: its session stays named.
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', finishedAt: new Date(), error: 'moot' })
      .where(eq(dispatches.id, second.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'And the train.', root);
    const third = await claim();
    expect(third.dispatch.providerSessionId).toBe('hermes:local-trip');
    expect(third.session).toMatchObject({ resumed: true });
    expect(shown(third)).toEqual(expect.arrayContaining(['Book the hotel.', 'And the train.']));
    await complete(third, { outcome: 'done', providerSessionId: 'hermes:local-trip' });
  });

  it('a run carried on in a thread with outsiders’ messages starts fresh and leaves the run’s session to its turn', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Start the photo backup run.');
    const started = await claim();
    await complete(started, { outcome: 'done', providerSessionId: 'hermes:local-run' });
    const quote = await say(IDS.mara, IDS.dmDusty, 'The photo service wrote back.', root);
    await t.services.db.update(messages).set({ outsidersRun: true }).where(eq(messages.id, quote));
    await complete(await claim(), { outcome: 'done' });
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatch.id));
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 9102,
      agentId: IDS.dusty,
      title: 'back up the photos',
      branch: 'feat/photo-backup',
      status: 'live',
      askedById: IDS.mara,
      conversationId: IDS.dmDusty,
      dispatchId: started.dispatch.id,
      startedAt: t.services.clock(),
    });
    const id = newId('dispatch');
    await t.services.db.insert(dispatches).values({
      id,
      burrowId: t.burrowId,
      agentId: IDS.dusty,
      trigger: 'run_control',
      mode: 'run',
      conversationId: IDS.dmDusty,
      threadRootId: root,
      runId,
      state: 'queued',
      onBehalfOfAccountId: turn?.onBehalfOfAccountId ?? null,
      createdAt: t.services.clock(),
    });
    const claimed = await t.services.runtime.claimOne('rnr_sessions', ['claude']);
    expect(claimed).toMatchObject({ id, providerSessionId: null });
    const [origin] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatch.id));
    expect(origin?.providerSessionId).toBe('hermes:local-run');
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: t.services.clock() })
      .where(eq(dispatches.id, id));
    await t.services.db.update(runs).set({ status: 'done' }).where(eq(runs.id, runId));
  });

  it('a turn served a tool its session never had starts a fresh one', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Clean up my inbox later.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-inbox' });
    const [row] = await t.services.db
      .select({ served: dispatches.servedTools })
      .from(dispatches)
      .where(eq(dispatches.id, first.dispatch.id));
    expect(row?.served).toContain('post_message');

    // The session began before an update added a tool: Hermes would keep it from the model.
    const before = (row?.served ?? []).filter((name) => name !== 'post_message');
    await t.services.db
      .update(dispatches)
      .set({ servedTools: before })
      .where(eq(dispatches.id, first.dispatch.id));
    await say(IDS.mara, IDS.dmDusty, 'Now, please.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBeNull();
    expect(second.session).toMatchObject({ resumed: false });
    expect(shown(second)).toContain('Clean up my inbox later.');
    await complete(second, { outcome: 'done', providerSessionId: 'hermes:local-inbox-2' });

    // The fresh session has every tool: the thread goes on in it.
    await say(IDS.mara, IDS.dmDusty, 'Thanks!', root);
    const third = await claim();
    expect(third.dispatch.providerSessionId).toBe('hermes:local-inbox-2');
    await complete(third, { outcome: 'done', providerSessionId: 'hermes:local-inbox-2' });
  });

  it('another thread starts its own session', async () => {
    await say(IDS.mara, IDS.dmDusty, 'Something else: what time is it in Tokyo?');
    const other = await claim();
    expect(other.dispatch.providerSessionId).toBeNull();
    await complete(other, { outcome: 'done', providerSessionId: 'hermes:local-tokyo' });
  });

  it('deleting a thread forgets its sessions and the runner deletes them from Mara’s profile', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Draft a note to the landlord.');
    const turn = await claim();
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-landlord' });
    const file = hermesSession('local-landlord');

    expect((await t.commit(IDS.mara, deleteMessage, { messageId: root })).status).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(file), 5_000, 'the session deleted');
    const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(row?.providerSessionId).toBeNull();
  });

  it('an edited message drops the sessions that saw it', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'My door code is 1234, remember it.');
    const turn = await claim();
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-door' });
    const file = hermesSession('local-door');
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: root, text: 'My door code is secret.' })).status,
    ).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(file), 5_000, 'the session deleted');
    // The thread's next turn starts fresh, with the words as they are now.
    await say(IDS.mara, IDS.dmDusty, 'What is it?', root);
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBeNull();
    expect(shown(next)).toContain('My door code is secret.');
    await complete(next, { outcome: 'done' });
  });

  it('an edited message drops the session of a turn that was at work when it was written', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Set up the NAS.');
    const turn = await claim();
    await beat(turn, 'hermes:local-nas');
    const file = hermesSession('local-nas');
    // Written while the turn works: the runner may hand it to that turn as a follow-up.
    const followUp = await say(IDS.mara, IDS.dmDusty, 'The admin password is hunter2.', root);
    expect(
      (
        await t.commit(IDS.mara, editMessage, {
          messageId: followUp,
          text: 'The admin password is in the vault.',
        })
      ).status,
    ).toBe('ok');
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-nas' });
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(file), 5_000, 'the session deleted');
    // The follow-up's own turn starts fresh.
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBeNull();
    await complete(next, { outcome: 'done' });
  });

  it('an edited message drops a session its turn at work names only after the edit', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'The gate code is 9911.');
    const turn = await claim();
    expect(turn.dispatch.providerSessionId).toBeNull();
    // Edited before the runner said which session the turn began: that session read the old words.
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: root, text: 'The gate code is in the vault.' }))
        .status,
    ).toBe('ok');
    await beat(turn, 'hermes:local-gate');
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-gate' });
    const [ended] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(ended?.providerSessionId).toBeNull();
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-gate'));
    expect(drops).toHaveLength(1);
    await say(IDS.mara, IDS.dmDusty, 'And the shed?', root);
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBeNull();
    expect(shown(next)).toContain('The gate code is in the vault.');
    await complete(next, { outcome: 'done', providerSessionId: 'hermes:local-gate-2' });
    // A turn claimed after the edit keeps the session it began.
    const [kept] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, next.dispatch.id));
    expect(kept?.providerSessionId).toBe('hermes:local-gate-2');
  });

  it('an edited message drops a session a stopped turn names only after the edit', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'The safe code is 2468.');
    const turn = await claim();
    expect(turn.dispatch.providerSessionId).toBeNull();
    expect((await t.commit(IDS.mara, cancelDispatch, { dispatchId: turn.dispatch.id })).status).toBe('ok');
    // Edited before the runner let go of the stopped turn: the session it names then read the old words.
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: root, text: 'The safe code is in the vault.' }))
        .status,
    ).toBe('ok');
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-safe' });
    const [ended] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(ended).toMatchObject({ state: 'cancelled', providerSessionId: null, leaseExpiresAt: null });
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-safe'));
    expect(drops).toHaveLength(1);
  });

  it('a stopped turn that failed in a session it names only then has that session forgotten', async () => {
    await say(IDS.mara, IDS.dmDusty, 'Sort the garden tools.');
    const turn = await claim();
    expect((await t.commit(IDS.mara, cancelDispatch, { dispatchId: turn.dispatch.id })).status).toBe('ok');
    await complete(turn, { outcome: 'failed', error: 'stopped', providerSessionId: 'hermes:local-tools' });
    const [ended] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(ended).toMatchObject({ state: 'cancelled', providerSessionId: null, leaseExpiresAt: null });
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-tools'));
    expect(drops).toHaveLength(1);
  });

  it('a turn Whombat ended before its runner let go has a session it names only then forgotten', async () => {
    await say(IDS.mara, IDS.dmDusty, 'Water the plants.');
    const turn = await claim();
    // Taken over: Whombat ended it while the runner still held it.
    await t.services.db
      .update(dispatches)
      .set({ state: 'cancelled', cancelReason: 'cancelled', finishedAt: new Date() })
      .where(eq(dispatches.id, turn.dispatch.id));
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-watering' });
    const [ended] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(ended).toMatchObject({ state: 'cancelled', providerSessionId: null });
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'local-watering'));
    expect(drops).toHaveLength(1);
  });

  it('a session forgotten after the claim chose it reaches the runner as a fresh one, with the whole window', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Plan the barbecue.');
    const first = await claim();
    await say(IDS.dusty, IDS.dmDusty, 'I’ll start with the grill.', root);
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-bbq' });
    await say(IDS.mara, IDS.dmDusty, 'Add corn.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:local-bbq');
    const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, second.dispatch.id));
    if (!row) throw new Error('no turn');
    // Forgotten between the claim's choice and the runner: as an edit committing just then leaves it.
    await t.services.pipeline.transactAccount((tx, session) =>
      dropSessions(
        { tx, services: t.services, background: session.background.bind(session), now: new Date() },
        [{ home: homeOf(row.onBehalfOfAccountId), session: 'local-bbq', dispatchIds: [] }],
      ),
    );
    const again = await buildDispatchContext(t.services, row);
    expect(again.dispatch.providerSessionId).toBeNull();
    expect(shown(again)).toEqual(expect.arrayContaining(['I’ll start with the grill.', 'Add corn.']));
    await complete(second, { outcome: 'done', providerSessionId: 'hermes:local-bbq-2' });
  });

  it('a turn an edit marked between its claim and its session’s choice starts fresh', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'The attic key is under the mat.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:local-attic' });
    await say(IDS.mara, IDS.dmDusty, 'And the cellar key?', root);
    const [queued] = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.threadRootId, root), eq(dispatches.state, 'queued')));
    if (!queued) throw new Error('no turn');
    const claimed = { id: queued.id, attempts: queued.attempts + 1 };
    await t.services.db
      .update(dispatches)
      .set({ state: 'claimed', attempts: claimed.attempts, claimedAt: new Date() })
      .where(eq(dispatches.id, queued.id));
    const choose = () =>
      t.services.pipeline.transactAccount((tx) => sessionForClaim(tx, claimed, queued, null));
    expect(await choose()).toBe('hermes:local-attic');
    await t.services.db
      .update(dispatches)
      .set({ contextForgottenAt: new Date() })
      .where(eq(dispatches.id, queued.id));
    expect(await choose()).toBeNull();
    await t.services.db
      .update(dispatches)
      .set({ state: 'done', finishedAt: new Date() })
      .where(eq(dispatches.id, queued.id));
  });

  it('an edited message drops the session of a turn waiting to try again', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'The alarm code is 5678.');
    const turn = await claim();
    await beat(turn, 'hermes:local-alarm');
    const file = hermesSession('local-alarm');
    // The runner stopped: the turn waits to run again in the same session, without a claim time of its own.
    await complete(turn, { outcome: 'failed', error: RUNNER_SHUTDOWN });
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: root, text: 'The alarm code is secret.' })).status,
    ).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(file), 5_000, 'the session deleted');
    const retry = await claim();
    expect(retry.dispatch).toMatchObject({ id: turn.dispatch.id, providerSessionId: null });
    expect(shown(retry)).toContain('The alarm code is secret.');
    await complete(retry, { outcome: 'done' });
  });

  it('Clear chats deletes the room’s top-level sessions and keeps the threads’', async () => {
    const [thread] = await t.services.db
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(eq(dispatches.providerSessionId, 'hermes:local-tokyo'));
    expect(thread).toBeTruthy();
    // A top-level turn of the room (as before threads), in a session of its own.
    const topLevel = await t.services.db
      .update(dispatches)
      .set({ threadRootId: null, providerSessionId: 'hermes:local-top' })
      .where(eq(dispatches.providerSessionId, 'hermes:local-fresh'))
      .returning({ id: dispatches.id });
    expect(topLevel.length).toBeGreaterThan(0);
    const top = hermesSession('local-top');
    const kept = hermesSession('local-tokyo');
    expect((await t.commit(IDS.mara, clearChat, { room: 'chat' })).status).toBe('ok');
    await t.services.background.settle();
    await home.idle();
    await waitFor(() => !existsSync(top), 5_000, 'the top-level session deleted');
    expect(existsSync(kept)).toBe(true);
  });
});

/** What the server keeps of a forgotten session of Mara's. */
async function forgotten(session: string) {
  const [row] = await t.services.db
    .select()
    .from(hermesSessionDrops)
    .where(and(eq(hermesSessionDrops.home, 'person'), eq(hermesSessionDrops.sessionId, session)));
  return row ?? null;
}

describe('Hermes housekeeping (hermes-native.md HN-K02, HN-K03, HN-K10, HN-K11)', () => {
  it('a delete the runner couldn’t take waits, and is handed over once the runner takes steps again', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Plan the garden party.');
    const turn = await claim();
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-garden' });
    const file = hermesSession('local-garden');
    // The runner takes no step now.
    useHermesHome(t.services, {
      handle: async (req) => ({ id: req.id, ok: false, code: 'unavailable', error: 'no runner' }),
    });
    try {
      expect((await t.commit(IDS.mara, deleteMessage, { messageId: root })).status).toBe('ok');
      await t.services.background.settle();
      expect(existsSync(file)).toBe(true);
      expect(await forgotten('local-garden')).toMatchObject({ handedAt: null });
    } finally {
      useHermesHome(t.services, home);
    }
    await hermesHousekeeping(t.services).run();
    await home.idle();
    expect(existsSync(file)).toBe(false);
    expect((await forgotten('local-garden'))?.handedAt).toBeInstanceOf(Date);
  });

  it('a Digger session’s delete waits until every turn that ran in it ended for good', async () => {
    await say(IDS.mara, IDS.dmDusty, 'Tidy the shared drive.');
    const turn = await claim();
    // The turn moved off the session and waits to run again: its retry still reads its record of what it wrote.
    await complete(turn, { outcome: 'failed', error: RUNNER_SHUTDOWN });
    await t.services.db.insert(hermesSessionDrops).values({
      home: 'person',
      sessionId: 'digger:local-drive',
      dispatchIds: [turn.dispatch.id],
      droppedAt: new Date(),
    });
    await hermesHousekeeping(t.services).run();
    expect(await forgotten('digger:local-drive')).toMatchObject({ handedAt: null });
    const retry = await claim();
    expect(retry.dispatch.id).toBe(turn.dispatch.id);
    await complete(retry, { outcome: 'done' });
    await hermesHousekeeping(t.services).run();
    await home.idle();
    expect((await forgotten('digger:local-drive'))?.handedAt).toBeInstanceOf(Date);
  });

  it('a turn that reports a session after it was forgotten doesn’t name it again', async () => {
    const root = await say(IDS.mara, IDS.dmDusty, 'Book the car for Friday.');
    const turn = await claim();
    await beat(turn, 'hermes:local-car');
    expect(
      (await t.commit(IDS.mara, editMessage, { messageId: root, text: 'Book the car for Saturday.' })).status,
    ).toBe('ok');
    await t.services.background.settle();
    expect(await forgotten('local-car')).not.toBeNull();
    // The turn ends and names the session it ran in: the server doesn't take it back.
    await complete(turn, { outcome: 'done', providerSessionId: 'hermes:local-car' });
    const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, turn.dispatch.id));
    expect(row?.providerSessionId).toBeNull();
  });

  it('a restored home has the sessions forgotten since deleted again', async () => {
    const back = hermesSession('local-garden');
    await t.services.pipeline.transactAccount((tx) => hermesHomeRestored(tx, 'person'));
    await hermesHousekeeping(t.services).run();
    await home.idle();
    expect(existsSync(back)).toBe(false);
    expect((await forgotten('local-garden'))?.handedAt).toBeInstanceOf(Date);
  });

  it('logs a failed listing once per home, then reports recovery and can warn again', async () => {
    const housekeeping = hermesHousekeeping(t.services);
    const warn = vi.spyOn(t.services.log, 'warn');
    const info = vi.spyOn(t.services.log, 'info');
    let fails = true;
    useHermesHome(t.services, {
      handle: async (req) => {
        if (req.method !== 'sessions.list') return home.handle(req);
        return fails
          ? { id: req.id, ok: false, code: 'failed', error: 'missing column' }
          : { id: req.id, ok: true, result: { sessions: [], more: false } };
      },
    });
    const attempt = async () => {
      housekeeping.pruneSoon('person');
      await housekeeping.run();
    };
    try {
      await attempt();
      await attempt();
      const incidents = () =>
        warn.mock.calls.filter(
          ([fields, msg]) =>
            msg === 'hermes sessions not listed' && (fields as { home?: string }).home === 'person',
        );
      expect(incidents()).toHaveLength(1);
      fails = false;
      await attempt();
      expect(info).toHaveBeenCalledWith(
        { home: 'person', failedAttempts: 2 },
        expect.stringContaining('recovered'),
      );
      fails = true;
      await attempt();
      expect(incidents()).toHaveLength(2);
      fails = false;
      await attempt();
    } finally {
      warn.mockRestore();
      info.mockRestore();
      useHermesHome(t.services, home);
    }
  });

  it('prunes Whombat’s sessions no turn names once idle; named, running, recent and others’ stay', async () => {
    await say(IDS.mara, IDS.dmDusty, 'Water the plants on Sunday.');
    const ended = await claim();
    await complete(ended, { outcome: 'done', providerSessionId: 'hermes:local-plants' });
    await say(IDS.mara, IDS.dmDusty, 'Find the train times.');
    const running = await claim();
    await beat(running, 'hermes:local-train');
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const listing = {
      sessions: [
        { id: 'local-orphan', source: 'acp', lastActiveAt: ago(30) },
        { id: 'local-plants', source: 'acp', lastActiveAt: ago(30) },
        { id: 'local-train', source: 'acp', lastActiveAt: ago(20) },
        { id: 'local-cli', source: 'cli', lastActiveAt: ago(40) },
        { id: 'local-new', source: 'acp', lastActiveAt: ago(2) },
      ],
      more: false,
    };
    const orphan = hermesSession('local-orphan');
    const asked: (string | null)[] = [];
    useHermesHome(t.services, {
      handle: async (req) => {
        if (req.method !== 'sessions.list') return home.handle(req);
        const which = (req.params as { home: string }).home;
        asked.push(which);
        return {
          id: req.id,
          ok: true,
          result: which === 'person' ? listing : { sessions: [], more: false },
        };
      },
    });
    const housekeeping = hermesHousekeeping(t.services);
    let runningEnded = false;
    try {
      // Every home was tried when the scripted Hermes answered `unavailable`; the person's is due again now.
      housekeeping.pruneSoon('person');
      await housekeeping.run();
      await home.idle();
      expect(asked).toEqual(['person']);
      expect(existsSync(orphan)).toBe(false);
      const dropped = await forgotten('local-orphan');
      expect(dropped?.handedAt).toBeInstanceOf(Date);
      for (const kept of ['local-plants', 'local-train', 'local-cli', 'local-new'])
        expect(await forgotten(kept), kept).toBeNull();
      // Listed again while the runner may still be deleting it: not recorded again.
      housekeeping.pruneSoon('person');
      await housekeeping.run();
      expect(await forgotten('local-orphan')).toEqual(dropped);

      // Not listed again before its time; a restored home is listed in the round after its commit.
      asked.length = 0;
      await housekeeping.run();
      expect(asked).toEqual([]);
      await t.services.pipeline.transactAccount(async (tx, session) => {
        await hermesHomeRestored(tx, 'person');
        kickHermesHousekeeping(session, { home: 'person' });
      });
      await t.services.background.settle();
      expect(asked).toEqual(['person']);

      // The running turn ends before the clock jumps: a lease sweep in those hours would hand it out again.
      await complete(running, { outcome: 'done', providerSessionId: 'hermes:local-train' });
      runningEnded = true;

      // Hours later both homes are listed again: the person's and the outsiders'.
      asked.length = 0;
      const clock = t.services.clock;
      t.services.clock = () => new Date(clock().getTime() + PRUNE_EVERY_MS + 60_000);
      try {
        await housekeeping.run();
      } finally {
        t.services.clock = clock;
      }
      expect(asked).toEqual(expect.arrayContaining(['person', 'outside']));
    } finally {
      useHermesHome(t.services, home);
      if (!runningEnded)
        await complete(running, { outcome: 'done', providerSessionId: 'hermes:local-train' });
    }
  });
});

describe('a channel thread several people ask in (members-channels.md)', () => {
  let lobby = '';
  /** Picked for the private channel: sees every channel. */
  let lina = '';
  /** Not picked: misses the private channel. */
  let otto = '';

  beforeAll(async () => {
    t.services.push.control = async () => {};
    lina = await addTestMember(t, 'Lina', 'work', IDS.mara);
    otto = await addTestMember(t, 'Otto', 'work', IDS.mara);
    const open = await t.commit(IDS.mara, createChannel, { name: 'lobby' });
    if (open.status !== 'ok') throw new Error('no channel');
    lobby = open.result.conversationId;
    const board = await t.commit(IDS.mara, createChannel, {
      name: 'board',
      visibility: 'picked',
      memberIds: [lina],
    });
    if (board.status !== 'ok') throw new Error('no private channel');
  });

  it('a member who misses a channel carries on only a session all of whose turns they asked for', async () => {
    const root = await say(IDS.mara, lobby, '@Dusty what is on the board this week?');
    const owner = await claim();
    expect(owner.dispatch.threadRootId).toBe(root);
    await complete(owner, { outcome: 'done', providerSessionId: 'hermes:mixed-owner' });

    // The owner's turn may have read the private channel into its session: Otto's starts fresh, with the thread.
    await say(otto, lobby, '@Dusty what should I pick up?', root);
    const first = await claim();
    expect(first.askedBy).toMatchObject({ id: otto, channelsHidden: true });
    expect(first.dispatch.providerSessionId).toBeNull();
    expect(first.session).toMatchObject({ resumed: false });
    expect(shown(first)).toContain('@Dusty what is on the board this week?');
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:mixed-otto' });

    // His own session he carries on.
    await say(otto, lobby, '@Dusty anything else?', root);
    const again = await claim();
    expect(again.dispatch.providerSessionId).toBe('hermes:mixed-otto');
    await complete(again, { outcome: 'done', providerSessionId: 'hermes:mixed-otto' });

    // Lina sees every channel, but the session is Otto's: hers starts fresh too.
    await say(lina, lobby, '@Dusty and for me?', root);
    const seesAll = await claim();
    expect(seesAll.askedBy).toMatchObject({ id: lina, channelsHidden: false });
    expect(seesAll.dispatch.providerSessionId).toBeNull();
    await complete(seesAll, { outcome: 'done', providerSessionId: 'hermes:mixed-lina' });

    // The thread's latest session is hers, who sees the private channel: Otto's next turn starts fresh again.
    await say(otto, lobby, '@Dusty one more thing.', root);
    const fresh = await claim();
    expect(fresh.dispatch.providerSessionId).toBeNull();
    await complete(fresh, { outcome: 'done', providerSessionId: 'hermes:mixed-otto-2' });

    // The owner carries on whatever session the thread has.
    await say(IDS.mara, lobby, '@Dusty thanks all.', root);
    const ownerAgain = await claim();
    expect(ownerAgain.askedBy ?? null).toBeNull();
    await complete(ownerAgain, { outcome: 'done' });
  });

  it('a turn that moves off a session it had starts fresh, and nobody carries that session on', async () => {
    const made = await t.commit(IDS.mara, createChannel, {
      name: 'later',
      visibility: 'picked',
      memberIds: [],
    });
    if (made.status !== 'ok') throw new Error('no channel');
    const later = made.result.conversationId as string;
    const root = await say(otto, lobby, '@Dusty what is new?');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:moved-otto' });

    // The owner opens the channel to Otto: his next turn carries the session on (and may read the channel there), and
    // the runner stops mid-turn, so the turn is queued again with its session.
    expect(
      (await t.commit(IDS.mara, updateChannel, { conversationId: later, memberIds: [otto] })).status,
    ).toBe('ok');
    await say(otto, lobby, '@Dusty and in later?', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:moved-otto');
    await complete(second, { outcome: 'failed', error: RUNNER_SHUTDOWN });

    // The channel is taken from him before it runs again: the turn may not carry the session on, nor take it back
    // through his first turn, which still named it.
    expect((await t.commit(IDS.mara, updateChannel, { conversationId: later, memberIds: [] })).status).toBe(
      'ok',
    );
    const again = await claim();
    expect(again.dispatch.id).toBe(second.dispatch.id);
    expect(again.dispatch.providerSessionId).toBeNull();
    await complete(again, { outcome: 'done' });
    await say(otto, lobby, '@Dusty thanks.', root);
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBeNull();
    await complete(next, { outcome: 'done' });

    // The session is forgotten: his first turn no longer names it, and it is deleted from the home.
    const [kept] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, first.dispatch.id));
    expect(kept?.providerSessionId).toBeNull();
    expect(await dropped('moved-otto')).toBe(true);
  });

  /** Whether a session was forgotten (recorded for deletion from its home). */
  async function dropped(session: string): Promise<boolean> {
    const rows = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, session));
    return rows.length > 0;
  }

  it('a turn that goes on in another session, or on another route, forgets the one it named', async () => {
    const sessionOf = async (id: string) => {
      const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, id));
      return row?.providerSessionId;
    };
    const root = await say(otto, lobby, '@Dusty start a list.');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:otto-list' });

    // His next turn carries the session on, and the runner reports it went on in a new one (the old one was gone).
    await say(otto, lobby, '@Dusty add milk.', root);
    const second = await claim();
    expect(second.dispatch.providerSessionId).toBe('hermes:otto-list');
    await beat(second, 'hermes:otto-list-2');
    expect(await sessionOf(first.dispatch.id)).toBeNull();
    expect(await sessionOf(second.dispatch.id)).toBe('hermes:otto-list-2');
    expect(await dropped('otto-list')).toBe(true);
    await complete(second, { outcome: 'done' });

    // The next one carries on the new session, then starts on another route: the new session is forgotten the same way.
    await say(otto, lobby, '@Dusty add bread.', root);
    const third = await claim();
    expect(third.dispatch.providerSessionId).toBe('hermes:otto-list-2');
    await recordGatewayRoute(t.services, third.dispatch.id, null, { fresh: true });
    expect(await sessionOf(second.dispatch.id)).toBeNull();
    expect(await sessionOf(third.dispatch.id)).toBeNull();
    expect(await dropped('otto-list-2')).toBe(true);
    await complete(third, { outcome: 'done' });
  });

  it('a session only the turn moving off it named is forgotten', async () => {
    const notes = await ottosChannel('notes');
    await say(otto, lobby, '@Dusty draft the notes.');
    const lost = await claim();
    await beat(lost, 'hermes:otto-only-notes');
    await takeFromOtto(notes);
    await complete(lost, { outcome: 'failed', error: RUNNER_SHUTDOWN });
    const retry = await claim();
    expect(retry.dispatch).toMatchObject({ id: lost.dispatch.id, providerSessionId: null });
    const drops = await t.services.db
      .select()
      .from(hermesSessionDrops)
      .where(eq(hermesSessionDrops.sessionId, 'otto-only-notes'));
    expect(drops).toHaveLength(1);
    await complete(retry, { outcome: 'done' });
  });

  it('a turn’s session is chosen by what is hidden from the member now too, not only at its claim', async () => {
    const ledger = await ottosChannel('ledger');
    const root = await say(otto, lobby, '@Dusty what is in ledger?');
    const first = await claim();
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:otto-ledger' });
    await say(otto, lobby, '@Dusty and next month?', root);
    const [queued] = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.threadRootId, root), eq(dispatches.state, 'queued')));
    if (!queued) throw new Error('no turn');
    // As claimed while he still saw the channel: what the first turn recorded.
    const [recorded] = await t.services.db
      .select({ hidden: dispatches.hiddenChannels })
      .from(dispatches)
      .where(eq(dispatches.id, first.dispatch.id));
    const claimed = { ...queued, hiddenChannels: recorded?.hidden ?? [] };
    expect(await chooseSession(t.services.db, claimed, null)).toBe('hermes:otto-ledger');
    // The channel is taken from him before the session is chosen: he starts fresh.
    await takeFromOtto(ledger);
    expect(await chooseSession(t.services.db, claimed, null)).toBeNull();
    await complete(await claim(), { outcome: 'done' });
  });

  /** A channel only Otto is picked for (besides the owner and admins). */
  async function ottosChannel(name: string): Promise<string> {
    const made = await t.commit(IDS.mara, createChannel, { name, visibility: 'picked', memberIds: [otto] });
    if (made.status !== 'ok') throw new Error('no channel');
    return made.result.conversationId as string;
  }

  async function takeFromOtto(channelId: string) {
    const res = await t.commit(IDS.mara, updateChannel, { conversationId: channelId, memberIds: [] });
    expect(res.status).toBe('ok');
  }

  it('a member’s own session is carried on while they see what they saw, and not after a channel was taken away', async () => {
    const plans = await ottosChannel('plans');
    const root = await say(otto, lobby, '@Dusty what is in plans this week?');
    const first = await claim();
    expect(first.askedBy).toMatchObject({ id: otto, channelsHidden: true });
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:otto-plans' });

    // Nothing changed: he carries on his session.
    await say(otto, lobby, '@Dusty and next week?', root);
    const same = await claim();
    expect(same.dispatch.providerSessionId).toBe('hermes:otto-plans');
    await complete(same, { outcome: 'done', providerSessionId: 'hermes:otto-plans' });

    // The owner takes the channel from him: the session may remember what was said there. He starts fresh.
    await takeFromOtto(plans);
    await say(otto, lobby, '@Dusty anything else?', root);
    const fresh = await claim();
    expect(fresh.dispatch.providerSessionId).toBeNull();
    expect(fresh.session).toMatchObject({ resumed: false });
    await complete(fresh, { outcome: 'done', providerSessionId: 'hermes:otto-plans-2' });

    // The fresh one began with what he sees now: he carries it on.
    await say(otto, lobby, '@Dusty thanks.', root);
    const again = await claim();
    expect(again.dispatch.providerSessionId).toBe('hermes:otto-plans-2');
    await complete(again, { outcome: 'done' });
  });

  it('a retry keeps its session only while the member still sees what its first attempt saw', async () => {
    const drafts = await ottosChannel('drafts');
    const requeued = async (id: string) => {
      const [row] = await t.services.db
        .update(dispatches)
        .set({ notBefore: null })
        .where(and(eq(dispatches.id, id), eq(dispatches.state, 'queued')))
        .returning();
      expect(row?.providerSessionId).toBeTruthy();
    };

    await say(otto, lobby, '@Dusty draft the agenda.');
    const kept = await claim();
    await beat(kept, 'hermes:otto-agenda');
    await complete(kept, { outcome: 'failed', error: 'the provider broke' });
    await requeued(kept.dispatch.id);
    const keptAgain = await claim();
    expect(keptAgain.dispatch).toMatchObject({
      id: kept.dispatch.id,
      providerSessionId: 'hermes:otto-agenda',
    });
    await complete(keptAgain, { outcome: 'done' });

    await say(otto, lobby, '@Dusty draft the minutes.');
    const lost = await claim();
    await beat(lost, 'hermes:otto-minutes');
    await takeFromOtto(drafts);
    await complete(lost, { outcome: 'failed', error: 'the provider broke' });
    await requeued(lost.dispatch.id);
    const retry = await claim();
    expect(retry.dispatch.id).toBe(lost.dispatch.id);
    expect(retry.dispatch.providerSessionId).toBeNull();
    expect(retry.session).toMatchObject({ resumed: false });
    await complete(retry, { outcome: 'done' });
  });

  it('a run’s next turn carries on the run’s session only while the member still sees what it saw', async () => {
    const ops = await ottosChannel('ops');
    const root = await say(otto, lobby, '@Dusty tidy up the notes.');
    const started = await claim();
    await complete(started, { outcome: 'done', providerSessionId: 'hermes:otto-run' });
    const [origin] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, started.dispatch.id));
    if (!origin) throw new Error('no turn');
    const runId = newId('run');
    await t.services.db.insert(runs).values({
      id: runId,
      burrowId: t.burrowId,
      number: 9101,
      agentId: IDS.dusty,
      title: 'tidy the notes',
      branch: 'feat/tidy-notes',
      status: 'live',
      askedById: otto,
      conversationId: lobby,
      dispatchId: origin.id,
      startedAt: t.services.clock(),
    });
    const runTurn = async () => {
      const id = newId('dispatch');
      await t.services.db.insert(dispatches).values({
        id,
        burrowId: t.burrowId,
        agentId: IDS.dusty,
        trigger: 'run_control',
        mode: 'run',
        conversationId: lobby,
        threadRootId: root,
        runId,
        state: 'queued',
        onBehalfOfAccountId: origin.onBehalfOfAccountId,
        askedById: otto,
        createdAt: t.services.clock(),
      });
      const claimed = await t.services.runtime.claimOne('rnr_sessions', ['claude']);
      expect(claimed?.id).toBe(id);
      await t.services.db
        .update(dispatches)
        .set({ state: 'done', finishedAt: t.services.clock() })
        .where(eq(dispatches.id, id));
      return claimed?.providerSessionId ?? null;
    };

    expect(await runTurn()).toBe('hermes:otto-run');
    await takeFromOtto(ops);
    expect(await runTurn()).toBeNull();
    await t.services.db.update(runs).set({ status: 'done' }).where(eq(runs.id, runId));
  });

  it('a turn queued in a channel its asker no longer sees is cancelled at its claim, before it reads anything', async () => {
    const payroll = await ottosChannel('payroll');
    const root = await say(otto, payroll, '@Dusty sum up payroll.');
    const [queued] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, root));
    expect(queued).toMatchObject({ state: 'queued', askedById: otto });

    // The owner takes the channel from him while the turn waits.
    await takeFromOtto(payroll);
    expect(await t.services.runtime.claimOne('rnr_sessions', ['claude'])).toBeNull();
    const [cancelled] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, queued?.id ?? ''));
    expect(cancelled).toMatchObject({ state: 'cancelled', error: CHANNEL_GONE, claimedAt: null });
    // Quietly: nothing was posted about it.
    const said = await t.services.db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, payroll), eq(messages.threadRootId, root)));
    expect(said).toEqual([]);
  });

  /** A turn's tools, as its MCP calls run them. */
  async function toolsOf(ctx: DispatchContext) {
    const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, ctx.dispatch.id));
    if (!row) throw new Error('no turn');
    const tools: ToolContext = {
      services: t.services,
      agentId: IDS.dusty,
      burrowId: t.burrowId,
      dispatch: row,
      onBehalfOf: await onBehalfOf(t.services, row),
    };
    return {
      read: (conversationId: string) =>
        TOOL_HANDLERS.read_conversation(
          tools,
          MCP_TOOLS.read_conversation.input.parse({ conversationId, limit: 20 }),
        ),
      find: async (query: string) => {
        const out = await TOOL_HANDLERS.search(tools, MCP_TOOLS.search.input.parse({ query }));
        return out.status === 'ok' ? out.results : [];
      },
    };
  }

  it('a channel opened to a member during their turn stays shut for that turn', async () => {
    const WORD = 'marigoldledger';
    const made = await t.commit(IDS.mara, createChannel, { name: 'finance', visibility: 'picked' });
    if (made.status !== 'ok') throw new Error('no channel');
    const finance = made.result.conversationId as string;
    await indexMessage(t.services.db, await say(IDS.mara, finance, `The budget is ${WORD}.`));

    const root = await say(otto, lobby, '@Dusty what is the budget?');
    const first = await claim();
    expect(first.askedBy).toMatchObject({ id: otto, channelsHidden: true });
    // The owner opens Finance to Otto while the turn runs: it was hidden when the turn began, so the turn reads and
    // finds nothing there, as its record says.
    const opened = await t.commit(IDS.mara, updateChannel, { conversationId: finance, memberIds: [otto] });
    expect(opened.status).toBe('ok');
    const during = await toolsOf(first);
    await expect(during.read(finance)).rejects.toMatchObject({ code: 'not_found' });
    expect(await during.find(WORD)).toEqual([]);
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:otto-budget' });

    // His next turn begins while he sees Finance: it carries that session on and reads there.
    await say(otto, lobby, '@Dusty and now?', root);
    const next = await claim();
    expect(next.dispatch.providerSessionId).toBe('hermes:otto-budget');
    const after = await toolsOf(next);
    await expect(after.read(finance)).resolves.toMatchObject({ status: 'ok' });
    expect((await after.find(WORD)).length).toBeGreaterThan(0);
    await complete(next, { outcome: 'done', providerSessionId: 'hermes:otto-budget' });

    // Finance is taken from him again: the session read it, so his next turn starts fresh.
    await takeFromOtto(finance);
    await say(otto, lobby, '@Dusty one more?', root);
    const fresh = await claim();
    expect(fresh.dispatch.providerSessionId).toBeNull();
    await complete(fresh, { outcome: 'done' });
  });

  it('an admin, who sees every channel, carries on only their own session and doesn’t search past sessions', async () => {
    const pia = await addTestMember(t, 'Pia', 'work', IDS.mara);
    await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, pia));
    const root = await say(IDS.mara, lobby, '@Dusty how did the payroll run go?');
    const owner = await claim();
    expect(owner.askedBy ?? null).toBeNull();
    await complete(owner, { outcome: 'done', providerSessionId: 'hermes:owner-payroll' });

    // The owner's turn may have read an approval card in full: Pia's starts fresh, with the thread.
    await say(pia, lobby, '@Dusty and what comes next?', root);
    const first = await claim();
    expect(first.askedBy).toMatchObject({ id: pia, access: 'work', channelsHidden: false });
    expect(first.dispatch.providerSessionId).toBeNull();
    expect(shown(first)).toContain('@Dusty how did the payroll run go?');
    // Nor does her turn's engine search the owner's past sessions.
    const search = hermesPolicy(first).rules.find((r) => r.tools.includes('session_search'));
    expect(search?.action).toBe('block');
    await complete(first, { outcome: 'done', providerSessionId: 'hermes:pia-payroll' });

    // Her own session she carries on.
    await say(pia, lobby, '@Dusty thanks.', root);
    const again = await claim();
    expect(again.dispatch.providerSessionId).toBe('hermes:pia-payroll');
    await complete(again, { outcome: 'done' });
  });
});
