/**
 * Shared links (docs/decisions/share-links.md): the person shares a thread of their Chat, control keeps only a sealed
 * copy that the link's key opens, the list says how often it was opened, stopping deletes the copy (now, or in the
 * round when control can't be reached), a deleted thread's link stops, and the assistant's ask becomes a card whose yes
 * makes the link; a Finance answer shows as one line, without its pictures or its words in the title. Needs Postgres: the link's row, the thread's messages and the approval go through the commit pipeline.
 */
import { openSnapshot, parseShareLocation, shareFromBase64url } from '@whombat/core/share';
import { and, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decideApproval } from '../commands/approvals';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { approvals, attachments, dispatches, events, messages, shares } from '../db/schema/index';
import { ManagerCallError } from '../managed/ports';
import { FakeManager } from '../managed/testing';
import { IDS } from '../seed/test-world';
import { makePng, upload } from '../test/files';
import { useTestServer } from '../test/harness';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { waitFor } from '../test/runner';
import { sessionFor } from '../test/tokens';
import { createShare } from './commands';
import { SHARE_WORDS, useShares } from './publish';
import { shareRound } from './round';

const t = useTestServer({ seed: true, app: true });
let mine: PersonalSetup;
let cookie: string;
const manager = new FakeManager();

beforeAll(async () => {
  mine = await addPersonalAgent(t.services, t.burrowId, IDS.mara, {
    name: 'Dusty',
    services: null,
    grants: [],
  });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  useShares(t.services, manager);
});

beforeEach(() => {
  manager.shareFails = null;
});

async function thread(...texts: string[]) {
  const first = await t.commit(IDS.mara, sendMessage, { conversationId: mine.dmId, text: texts[0] });
  if (first.status !== 'ok') throw new Error('send');
  const rootId = (first.result as { id: string }).id;
  // The turn the question started is over, so the thread can be deleted later.
  await t.services.db.update(dispatches).set({ state: 'done' });
  for (const [i, text] of texts.slice(1).entries()) {
    const who = i % 2 === 0 ? mine.agentId : IDS.mara;
    const res = await t.commit(who, sendMessage, { conversationId: mine.dmId, text, threadRootId: rootId });
    if (res.status !== 'ok') throw new Error('reply');
  }
  await t.services.db.update(dispatches).set({ state: 'done' });
  return rootId;
}

const req = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `/api/v1/burrows/burrow-hq${url}`,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload }),
  });

function opened(url: string) {
  const [path, hash] = url.replace(/^https?:\/\/[^/]+/, '').split('#');
  const at = parseShareLocation(path ?? '', `#${hash ?? ''}`);
  if (!at) throw new Error('not a share link');
  const kept = manager.shares.get(at.id);
  if (!kept) return null;
  return openSnapshot(shareFromBase64url(kept.envelope) as Uint8Array, at.id, at.key);
}

describe('shared links', () => {
  it('previews what a link shows and what to look at first', async () => {
    const rootId = await thread('Where is the NAS?', 'It is at 192.168.1.20 on your network.');
    const res = await req('POST', '/shares/preview', { rootId });
    expect(res.statusCode, res.body).toBe(200);
    const p = res.json();
    expect(p).toMatchObject({
      messages: 2,
      pictures: 0,
      fits: { withPictures: true, withoutPictures: true },
    });
    expect(p.warnings.map((w: { kind: string }) => w.kind)).toEqual(['address']);
  });

  it('leaves out what an outsiders’ run posted', async () => {
    const rootId = await thread('Any mail today?', 'Yes: an invoice came in.', 'Thanks');
    await t.services.db
      .update(messages)
      .set({ outsidersRun: true })
      .where(and(eq(messages.threadRootId, rootId), eq(messages.authorId, mine.agentId)));
    const res = await req('POST', '/shares/preview', { rootId });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().messages).toBe(2);
  });

  it('shows a Finance answer as one line, without its pictures, and takes no title from it', async () => {
    const figure = '4.321,00';
    const said = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: `Acme Supplies B.V. sent an invoice of €${figure}.`,
    });
    if (said.status !== 'ok') throw new Error('send');
    const rootId = (said.result as { id: string }).id;
    await t.services.db.update(dispatches).set({ state: 'done' });
    const asked = await t.commit(IDS.mara, sendMessage, {
      conversationId: mine.dmId,
      text: 'Thanks, I will pay it on Friday.',
      threadRootId: rootId,
    });
    if (asked.status !== 'ok') throw new Error('reply');
    await t.services.db.update(dispatches).set({ state: 'done' });
    // The answer is a Finance answer, with a picture of the invoice.
    const picture = await upload(t.api, { cookie }, mine.dmId, 'invoice.png', makePng(8, 8), 'image/png');
    await t.services.db.update(attachments).set({ messageId: rootId }).where(eq(attachments.id, picture.id));
    await t.services.db.update(messages).set({ finance: true }).where(eq(messages.id, rootId));

    const preview = await req('POST', '/shares/preview', { rootId });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ messages: 2, pictures: 0 });
    expect(preview.json().title).toContain('Friday');
    expect(preview.body).not.toContain(figure);
    expect(preview.body).not.toContain('Acme');

    const made = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.body).not.toContain('Acme');
    const snapshot = opened(made.json().share.url);
    expect(snapshot?.messages.map((m) => m.from)).toEqual(['assistant', 'person']);
    expect(snapshot?.messages[0]?.text).toContain('Finance');
    expect(snapshot?.pictures).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain(figure);
    expect(JSON.stringify(snapshot)).not.toContain('Acme');
  });

  it('takes no title from a Finance answer at the thread’s start when the link starts at a later reply', async () => {
    const figure = '7.654,00';
    const said = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: `Example Trading B.V. owes you €${figure}.`,
    });
    if (said.status !== 'ok') throw new Error('send');
    const rootId = (said.result as { id: string }).id;
    await t.services.db.update(dispatches).set({ state: 'done' });
    // What the thread is about is on its first message too.
    await t.services.db
      .update(messages)
      .set({
        finance: true,
        subjectKind: 'connection',
        subjectId: 'c-1',
        subjectName: 'Example Trading ledger',
      })
      .where(eq(messages.id, rootId));
    const asked = await t.commit(IDS.mara, sendMessage, {
      conversationId: mine.dmId,
      text: 'Remind me on Monday to chase it.',
      threadRootId: rootId,
    });
    if (asked.status !== 'ok') throw new Error('reply');
    const fromMessageId = (asked.result as { id: string }).id;
    await t.services.db.update(dispatches).set({ state: 'done' });
    const answered = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: 'I will remind you on Monday.',
      threadRootId: rootId,
    });
    if (answered.status !== 'ok') throw new Error('answer');
    await t.services.db.update(dispatches).set({ state: 'done' });

    const preview = await req('POST', '/shares/preview', { rootId, fromMessageId });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ messages: 2 });
    expect(preview.json().title).toContain('Monday');
    expect(preview.body).not.toContain(figure);
    expect(preview.body).not.toContain('Example Trading');

    const made = await req('POST', '/shares', { rootId, fromMessageId, pictures: true, expiry: '7d' });
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json().share.title).toContain('Monday');
    expect(made.body).not.toContain('Example Trading');
    const snapshot = opened(made.json().share.url);
    expect(snapshot?.title).toContain('Monday');
    expect(snapshot?.messages.map((m) => m.from)).toEqual(['person', 'assistant']);
    expect(JSON.stringify(snapshot)).not.toContain(figure);
    expect(JSON.stringify(snapshot)).not.toContain('Example Trading');
    const list = await req('GET', '/shares');
    expect(list.body).not.toContain('Example Trading');
  });

  it('keeps a Finance answer’s picture out when a later reply lists it too', async () => {
    const rootId = await thread('Show me the invoice');
    const answer = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: 'Here is the invoice of €1.234,00.',
      threadRootId: rootId,
    });
    if (answer.status !== 'ok') throw new Error('answer');
    const answerId = (answer.result as { id: string }).id;
    const again = await t.commit(mine.agentId, sendMessage, {
      conversationId: mine.dmId,
      text: 'It is above.',
      threadRootId: rootId,
    });
    if (again.status !== 'ok') throw new Error('again');
    const againId = (again.result as { id: string }).id;
    await t.services.db.update(dispatches).set({ state: 'done' });
    const picture = await upload(
      t.api,
      { cookie },
      mine.dmId,
      'acme-invoice-1234.png',
      makePng(8, 8),
      'image/png',
    );
    await t.services.db
      .update(attachments)
      .set({ messageId: answerId })
      .where(eq(attachments.id, picture.id));
    await t.services.db.update(messages).set({ finance: true }).where(eq(messages.id, answerId));
    // The later reply, not a Finance answer, names the same file.
    await t.services.db
      .update(messages)
      .set({ attachmentIds: [picture.id] })
      .where(eq(messages.id, againId));

    const preview = await req('POST', '/shares/preview', { rootId });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ messages: 3, pictures: 0 });
    const made = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
    expect(made.statusCode, made.body).toBe(201);
    const snapshot = opened(made.json().share.url);
    expect(snapshot?.pictures).toEqual([]);
    expect(JSON.stringify(snapshot)).not.toContain('acme-invoice');
  });

  it('shares a thread: control keeps a sealed copy only the link opens, for seven days', async () => {
    const rootId = await thread('Plan a trip to Lisbon', 'May is lovely there.', 'And the food?');
    const res = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
    expect(res.statusCode, res.body).toBe(201);
    const { share } = res.json();
    expect(share).toMatchObject({ state: 'live', messages: 3, rootId, stopping: false });
    const days = (Date.parse(share.expiresAt) - Date.parse(share.createdAt)) / 86_400_000;
    expect(Math.round(days)).toBe(7);
    const snapshot = opened(share.url);
    expect(snapshot?.messages.map((m) => m.from)).toEqual(['person', 'assistant', 'person']);
    expect(snapshot?.assistant.name).toBe('Dusty');
    // The copy at control can't be read without the key in the link's fragment.
    expect(manager.shares.get(share.id)?.envelope).not.toContain('Lisbon');
    const [event] = await t.services.db.select().from(events).where(eq(events.type, 'share.created'));
    expect(JSON.stringify(event?.payload)).not.toContain('Lisbon');
  });

  it('shares from one message of the thread on', async () => {
    const rootId = await thread('First question', 'First answer', 'Second question');
    const preview = await req('POST', '/shares/preview', { rootId });
    expect(preview.json().messages).toBe(3);
    const all = await t.services.db.query.messages.findMany({
      where: (m, { eq: is }) => is(m.threadRootId, rootId),
      orderBy: (m, { asc }) => [asc(m.createdAt), asc(m.ord)],
    });
    const res = await req('POST', '/shares', {
      rootId,
      fromMessageId: all[1]?.id,
      pictures: false,
      expiry: '1d',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(opened(res.json().share.url)?.messages.map((m) => m.text)).toEqual(['Second question']);
  });

  it('lists the links with how often each was opened, and stops one at control', async () => {
    const rootId = await thread('Something to share');
    const made = (await req('POST', '/shares', { rootId, pictures: true, expiry: 'never' })).json().share;
    const kept = manager.shares.get(made.id);
    if (kept) kept.views = 3;
    const list = (await req('GET', '/shares')).json().shares;
    expect(list.find((s: { id: string }) => s.id === made.id)).toMatchObject({ views: 3, expiresAt: null });
    const stop = await req('DELETE', `/shares/${made.id}`);
    expect(stop.statusCode, stop.body).toBe(200);
    expect(stop.json().share).toMatchObject({ state: 'stopped', stopping: false });
    expect(manager.shares.has(made.id)).toBe(false);
  });

  it('stops a link here when control can’t be reached and deletes the copy in the round', async () => {
    const rootId = await thread('Another one');
    const made = (await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' })).json().share;
    manager.shareFails = new ManagerCallError(
      '/v1/runtime/shares/delete',
      503,
      'control_unreachable',
      'down',
    );
    const stop = await req('DELETE', `/shares/${made.id}`);
    expect(stop.json().share).toMatchObject({ state: 'stopped', stopping: true });
    manager.shareFails = null;
    await shareRound(t.services);
    expect(manager.shares.has(made.id)).toBe(false);
    const [row] = await t.services.db.select().from(shares).where(eq(shares.id, made.id));
    expect(row?.stopPending).toBe(false);
  });

  it('says so in plain words when control isn’t there and keeps no link', async () => {
    const rootId = await thread('Not today');
    manager.shareFails = new ManagerCallError('/v1/runtime/shares/put', 0, 'unreachable', 'no socket');
    const res = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
    expect(res.statusCode).toBe(503);
    const rows = await t.services.db.select().from(shares).where(eq(shares.rootId, rootId));
    expect(rows).toHaveLength(0);
  });

  it('names Whombat Link when it is off, whether the box or control finds it so', async () => {
    const rootId = await thread('Needs Link');
    for (const fails of [
      new ManagerCallError(
        '/v1/runtime/shares/put',
        404,
        'unavailable',
        'Whombat Link is off on this Whombat',
      ),
      new ManagerCallError(
        '/v1/runtime/shares/put',
        502,
        'control_refused',
        'entitlement_withheld link_off: control refused share.put: off',
      ),
    ]) {
      manager.shareFails = fails;
      const res = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.message).toBe(SHARE_WORDS.noCloud);
    }
    // A manager without the share routes, Link on or not: not Link's fault.
    manager.shareFails = new ManagerCallError('/v1/runtime/shares/put', 404, 'not_found', 'no such route');
    const old = await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' });
    expect(old.json().error.message).toBe(SHARE_WORDS.noServers);
    manager.shareFails = null;
  });

  it('stops the link of a thread that was deleted', async () => {
    const rootId = await thread('Delete me later');
    const made = (await req('POST', '/shares', { rootId, pictures: true, expiry: '7d' })).json().share;
    const gone = await t.commit(IDS.mara, deleteMessage, { messageId: rootId });
    expect(gone.status).toBe('ok');
    await shareRound(t.services);
    expect(manager.shares.has(made.id)).toBe(false);
    const [row] = await t.services.db.select().from(shares).where(eq(shares.id, made.id));
    expect(row?.stoppedAt).not.toBeNull();
  });

  it('turns the assistant’s ask into a card, and its yes makes the link', async () => {
    const rootId = await thread('Share this with my sister');
    const asked = await t.commit(mine.agentId, createShare, {
      rootId,
      pictures: true,
      expiry: '7d',
      personId: IDS.mara,
    });
    expect(asked.status).toBe('pending_approval');
    if (asked.status !== 'pending_approval') return;
    expect(await t.services.db.select().from(shares).where(eq(shares.rootId, rootId))).toHaveLength(0);
    const [a] = await t.services.db.select().from(approvals).where(eq(approvals.id, asked.approvalId));
    const yes = await t.commit(IDS.mara, decideApproval, { number: a?.number, decision: 'approve' });
    expect(yes.status).toBe('ok');
    const row = await waitFor(
      async () => {
        const [made] = await t.services.db.select().from(shares).where(eq(shares.rootId, rootId));
        return made?.viewerUrl ? made : null;
      },
      5_000,
      'the link',
    );
    expect(row.createdById).toBe(mine.agentId);
  });

  it('returns null views when control view lookup fails', async () => {
    const rootId = await thread('Views unavailable');
    const made = (await req('POST', '/shares', { rootId, pictures: false, expiry: '7d' })).json().share;
    manager.shareFails = new ManagerCallError('/v1/runtime/shares/views', 503, 'control_unreachable', 'down');
    try {
      const list = (await req('GET', '/shares')).json().shares;
      expect(list.find((s: { id: string }) => s.id === made.id)?.views).toBeNull();
    } finally {
      manager.shareFails = null;
    }
  });
});
