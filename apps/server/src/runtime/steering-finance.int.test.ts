/**
 * What Finance gave back never joins a running turn without Finance in view (`steering.ts`, docs/architecture/finance.md):
 * the owner's note under a Finance card and a message with a Finance file stop the follow-up's offer, the person's
 * words before them still join, and the note runs as its own turn, which is a Finance turn from its start. A turn
 * marked as a Finance turn takes the note in full. Needs Postgres: turns, messages, files and their Finance marks are
 * rows, and a follow-up is merged through the commit pipeline under the burrow lock.
 */
import { type DispatchContext, runnerApi } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { sendMessage } from '../commands/messages';
import { defineCommand } from '../commit/types';
import { attachments, dispatches } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { financeSetEnabled } from '../finance/commands/settings';
import { loadConversationRow } from '../read/conversations';
import { IDS } from '../seed/test-world';
import { makePng, upload } from '../test/files';
import { useTestServer } from '../test/harness';
import { chatWith } from '../test/rooms';
import { sessionFor } from '../test/tokens';

type ProgressResponse = z.output<typeof runnerApi.progress.response>;

const t = useTestServer({ seed: true, app: true });
const AUTH = { authorization: 'Bearer dev-runner-token' };
const RUNNER = 'rnr_steer_finance';
/** The owner's private Chat with Dusty, where Finance may be read. */
let chat = '';
let maraCookie: Record<string, string> = {};
/** What the owner wrote under the card: it names the books. */
const NOTE = 'No, Acme Supplies B.V.’s invoice 2027-044 goes on 4300.';

beforeAll(async () => {
  chat = await chatWith(t.services, t.burrowId, IDS.dusty, IDS.mara);
  maraCookie = { cookie: (await sessionFor(t.services, IDS.mara)).cookie };
  expect((await t.commit(IDS.mara, financeSetEnabled, { enabled: true })).status).toBe('ok');
});

async function post(url: string, payload: unknown) {
  return t.api.inject({ method: 'POST', url, headers: AUTH, payload: payload as object });
}

async function claimed(): Promise<DispatchContext> {
  const res = await post('/internal/runner/claim', { runnerId: RUNNER, providers: ['claude'], waitMs: 0 });
  expect(res.statusCode).toBe(200);
  const ctx = runnerApi.claim.response.parse(res.json()).dispatch;
  if (!ctx) throw new Error('nothing was claimed');
  return ctx;
}

async function beat(ctx: DispatchContext, injected: string[] = []): Promise<ProgressResponse> {
  const res = await post(`/internal/runner/dispatches/${ctx.dispatch.id}/progress`, {
    state: 'running',
    runnerId: RUNNER,
    attempt: ctx.dispatch.attempts,
    ...(injected.length ? { injected } : {}),
  });
  expect(res.statusCode).toBe(200);
  return runnerApi.progress.response.parse(res.json());
}

async function complete(ctx: DispatchContext) {
  const res = await post(`/internal/runner/dispatches/${ctx.dispatch.id}/complete`, {
    runnerId: RUNNER,
    attempt: ctx.dispatch.attempts,
    outcome: 'done',
  });
  expect(res.statusCode).toBe(200);
}

async function drain() {
  for (const r of await t.services.db.select().from(dispatches))
    if (r.state === 'queued' || r.state === 'claimed' || r.state === 'running')
      await t.services.db.update(dispatches).set({ state: 'done' }).where(eq(dispatches.id, r.id));
}

async function queued() {
  return (await t.services.db.select().from(dispatches).where(eq(dispatches.state, 'queued'))).filter(
    (d) => d.agentId === IDS.dusty && d.conversationId === chat,
  );
}

async function say(text: string, threadRootId: string, attachmentIds?: string[]): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, {
    conversationId: chat,
    text,
    threadRootId,
    ...(attachmentIds ? { attachmentIds } : {}),
  });
  if (res.status !== 'ok') throw new Error('send failed');
  return res.result.id;
}

/** The owner's no under a Finance card, with their note: posted as a decline posts it, a Finance message. */
const financeNote = defineCommand({
  name: 'test_finance_note',
  schema: z.object({ conversationId: z.string(), threadRootId: z.string(), text: z.string() }),
  async apply(tx, ctx, input) {
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation) throw new Error('no conversation');
    const posted = await postMessage(ctx, {
      conversation,
      threadRootId: input.threadRootId,
      text: input.text,
      mentions: [IDS.dusty],
      dispatchTrigger: 'approval_declined',
      finance: true,
    });
    return { id: posted.id };
  },
});

async function declined(threadRootId: string): Promise<string> {
  const res = await t.commit(IDS.mara, financeNote, {
    conversationId: chat,
    threadRootId,
    text: `@Dusty, I declined the Finance step. ${NOTE}`,
  });
  if (res.status !== 'ok') throw new Error('note not posted');
  return res.result.id;
}

/** The owner asks Dusty in their Chat; his turn is claimed and running, without Finance in view. */
async function ownerAsks(): Promise<{ turn: DispatchContext; root: string }> {
  await drain();
  const sent = await t.commit(IDS.mara, sendMessage, {
    conversationId: chat,
    text: '@Dusty fix the rounding',
  });
  if (sent.status !== 'ok') throw new Error('send failed');
  const turn = await claimed();
  expect(turn.financeTurn).toBeUndefined();
  expect((await beat(turn)).inject).toBeUndefined();
  const root = turn.dispatch.threadRootId;
  if (!root) throw new Error('the turn has no thread');
  return { turn, root };
}

describe('a running turn without Finance in view', () => {
  it('takes the owner’s follow-up up to their Finance note, which runs as its own Finance turn', async () => {
    const { turn, root } = await ownerAsks();
    const first = await say('@Dusty and the refunds too', root);
    const note = await declined(root);
    // The note's wake joined the queued follow-up, as a no does.
    const [q] = await queued();
    if (!q) throw new Error('no follow-up queued');
    expect(await queued()).toHaveLength(1);

    const offered = await beat(turn);
    expect(offered.inject?.map((i) => i.messageId)).toEqual([first]);
    expect(JSON.stringify(offered.inject)).not.toContain('2027-044');

    // Delivered: the follow-up is merged, and the note queued as one of its own, which is never offered.
    const merged = await beat(turn, [q.id]);
    expect(merged.inject).toBeUndefined();
    const rest = await queued();
    expect(rest.map((d) => d.messageId)).toEqual([note]);
    expect((await beat(turn)).inject).toBeUndefined();

    await complete(turn);
    const own = await claimed();
    expect(own.dispatch.id).toBe(rest[0]?.id);
    expect(own.trigger?.id).toBe(note);
    expect(own.financeTurn).toBe(true);
    await complete(own);
  });

  it('never takes a message with a Finance file, nor the file', async () => {
    const { turn, root } = await ownerAsks();
    const first = await say('@Dusty and the refunds too', root);
    const png = await upload(t.api, maraCookie, chat, 'books.png', makePng(4, 4));
    const withFile = await say('@Dusty this one', root, [png.id]);
    // A file that was on a Finance answer keeps the mark wherever it goes.
    await t.services.db.update(attachments).set({ finance: true }).where(eq(attachments.id, png.id));
    const [q] = await queued();
    if (!q) throw new Error('no follow-up queued');
    const offered = await beat(turn);
    expect(offered.inject?.map((i) => i.messageId)).toEqual([first]);
    expect(offered.inject?.flatMap((i) => i.attachments)).toEqual([]);
    await beat(turn, [q.id]);
    expect((await queued()).map((d) => d.messageId)).toEqual([withFile]);
    await complete(turn);
    await drain();
  });
});

describe('a running Finance turn', () => {
  it('takes the owner’s Finance note in full, with the follow-up before it', async () => {
    const { turn, root } = await ownerAsks();
    // A Finance tool ran in it: the turn is marked, and its engine was told.
    await t.services.db.update(dispatches).set({ finance: true }).where(eq(dispatches.id, turn.dispatch.id));
    const first = await say('@Dusty and the refunds too', root);
    const note = await declined(root);
    const offered = await beat(turn);
    expect(offered.inject?.map((i) => i.messageId)).toEqual([first, note]);
    expect(offered.inject?.find((i) => i.messageId === note)?.message.text).toContain('2027-044');
    await complete(turn);
    await drain();
  });
});
