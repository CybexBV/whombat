/**
 * A Finance file has its own rule (`access.ts`, `inFiles` in `space.ts`, the portable Files collector): the owner reads
 * it, the assistant's own login doesn't, a turn reads it only with Finance in view in the answer's thread, no agent finds
 * it in Files, and a backup's Files list carries its Finance mark. A file saved from a Finance answer keeps that rule
 * once the answer or its thread is deleted, and the migration marks the files already on Finance answers. Needs
 * Postgres: the turns, the Finance mark, the files and the backup are rows and jobs of the server.
 */
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { api, type BackupFileView, buildPath } from '@whombat/core';
import { eq, inArray, or, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { readBackupBody } from '../backups/body';
import { backupsFor } from '../backups/service';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { attachments, dispatches, messages } from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { callTool } from '../mcp/server';
import { withToolActivity } from '../runtime/activity-mcp';
import { WINDOW_SIZE } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { downloadBackup } from '../test/backups';
import { makePng, upload } from '../test/files';
import { useTestServer } from '../test/harness';
import { accountOf, agentTokenFor, sessionFor } from '../test/tokens';
import { dispatchReadableAttachment, readableAttachment } from './access';
import { dispatchAttachments, dispatchFiles } from './dispatch';
import { saveFile } from './space-commands';

const t = useTestServer({ seed: true, app: true });
const db = () => t.services.db;
const PASSWORD = 'correct horse battery';
let cookie = '';
/** The Finance turn's dispatch, the file on its answer, and a file Mara sent on her own question. */
let financeTurn = '';
let financeFile = '';
let plainFile = '';
/** A file on a Finance answer the turn posted at the top of the room. */
let topFile = '';

/** A turn of Dusty's in a new thread of Mara's Chat, woken by her words. */
async function dustyTurn(text: string) {
  const root = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, text });
  if (root.status !== 'ok') throw new Error(root.status);
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: root.result.id,
    threadRootId: root.result.id,
    onBehalfOfAccountId: await accountOf(t.services, IDS.mara),
  });
  return { root: root.result.id, dispatchId, auth: { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId } };
}

/** A picture uploaded to Mara's Chat, then put on `messageId`. */
async function pictureOn(messageId: string, name: string): Promise<string> {
  const picture = await upload(t.api, { cookie }, IDS.dmDusty, name, makePng(8, 8), 'image/png');
  await db().update(attachments).set({ messageId }).where(eq(attachments.id, picture.id));
  return picture.id;
}

/** A picture of the assistant's on `messageId`: in Files only once Mara saves it. */
async function assistantPictureOn(messageId: string, name: string): Promise<string> {
  const id = await pictureOn(messageId, name);
  await db().update(attachments).set({ uploadedById: IDS.dusty }).where(eq(attachments.id, id));
  return id;
}

/** Dusty answers in a new thread of Mara's Chat, from her books or not, with a picture of his Mara saves into Files. */
async function savedAnswerFile(name: string, books: boolean) {
  const turn = await dustyTurn(books ? 'What did I spend on hardware?' : 'Draw me the office plan.');
  if (books) {
    const read = await withToolActivity(t.services, turn.auth, 'finance_overview', {}, () =>
      callTool(t.services, turn.auth, 'finance_overview', {}),
    );
    expect(read.isError, JSON.stringify(read.structuredContent)).not.toBe(true);
  }
  const replied = await callTool(t.services, turn.auth, 'reply_in_thread', {
    messageId: turn.root,
    text: books ? 'Here is the receipt from Acme Supplies B.V.' : 'Here is the plan.',
  });
  const answerId = (replied.structuredContent as { messageId: string }).messageId;
  const [answer] = await db().select().from(messages).where(eq(messages.id, answerId));
  expect(answer?.finance).toBe(books);
  const file = await assistantPictureOn(answerId, name);
  expect((await t.commit(IDS.mara, saveFile, { attachmentId: file, folder: 'Saved' })).status).toBe('ok');
  // Its turns have ended, so the thread may go.
  await db()
    .update(dispatches)
    .set({ state: 'done' })
    .where(or(eq(dispatches.threadRootId, turn.root), eq(dispatches.messageId, turn.root)));
  return { root: turn.root, answerId, file };
}

/** Whether a fresh turn in Mara's Chat finds the file in its Files, and may read it by its id. */
async function freshTurnReaches(file: string) {
  const other = await dustyTurn('Anything new in my files?');
  const listed = await callTool(t.services, other.auth, 'list_files', {});
  const files = (listed.structuredContent as { files: { attachmentId: string }[] }).files;
  const read = await dispatchReadableAttachment(db(), await turnRow(other.dispatchId), WINDOW_SIZE, file);
  return { listed: files.some((f) => f.attachmentId === file), read: read?.id === file };
}

/** The records of a backup of Files alone, by id. */
async function filesBackup(name: string): Promise<Map<unknown, Record<string, unknown>>> {
  const url = (path: string, params: Record<string, string>) => `/api/v1${buildPath(path, params)}`;
  const made = await t.api.inject({
    method: 'POST',
    url: url(api.backups.create.path, { burrow: 'burrow-hq' }),
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ categories: ['files'], password: PASSWORD }),
  });
  expect(made.statusCode, made.body).toBe(201);
  await backupsFor(t.services).settle();
  const file = (made.json() as { file: BackupFileView }).file;
  const bytes = await downloadBackup(t.services, 'burrow-hq', cookie, file.id);
  const path = join(t.services.config.WHOMBAT_BACKUP_FILES_DIR as string, name);
  await writeFile(path, bytes);
  const records = new Map<unknown, Record<string, unknown>>();
  await readBackupBody(path, PASSWORD, {
    manifest: () => {},
    record: (kind, v) => {
      if (kind.kind === 'records') records.set((v as { id?: unknown }).id, v as Record<string, unknown>);
    },
  });
  return records;
}

async function turnRow(id: string) {
  const [row] = await db().select().from(dispatches).where(eq(dispatches.id, id));
  if (!row) throw new Error('no turn');
  return row;
}

beforeAll(async () => {
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  expect((await t.commit(IDS.mara, financeSetEnabled, { enabled: true })).status).toBe('ok');
  const books = await dustyTurn('What do I owe?');
  const read = await withToolActivity(t.services, books.auth, 'finance_overview', {}, () =>
    callTool(t.services, books.auth, 'finance_overview', {}),
  );
  expect(read.isError, JSON.stringify(read.structuredContent)).not.toBe(true);
  const replied = await callTool(t.services, books.auth, 'reply_in_thread', {
    messageId: books.root,
    text: 'Here is the invoice from Acme Supplies B.V.',
  });
  const answerId = (replied.structuredContent as { messageId: string }).messageId;
  const [answer] = await db().select().from(messages).where(eq(messages.id, answerId));
  expect(answer?.finance).toBe(true);
  financeTurn = books.dispatchId;
  financeFile = await pictureOn(answerId, 'acme-invoice.png');
  plainFile = await pictureOn(books.root, 'holiday.png');
  const top = await callTool(t.services, books.auth, 'post_message', {
    conversationId: IDS.dmDusty,
    text: 'The VAT return for the quarter is ready.',
  });
  expect(top.isError, JSON.stringify(top.structuredContent)).not.toBe(true);
  const topId = (top.structuredContent as { messageId: string }).messageId;
  topFile = await pictureOn(topId, 'vat-return.png');
});

describe('a file on a Finance answer', () => {
  it('is read by the owner, not by the assistant’s own login', async () => {
    expect(await readableAttachment(db(), t.burrowId, IDS.mara, financeFile)).not.toBeNull();
    expect(await readableAttachment(db(), t.burrowId, IDS.dusty, financeFile)).toBeNull();
    expect(await readableAttachment(db(), t.burrowId, IDS.dusty, plainFile)).not.toBeNull();
  });

  it('reaches a turn with Finance in view in its thread, and no other turn, not even through Files', async () => {
    const own = await turnRow(financeTurn);
    expect((await dispatchReadableAttachment(db(), own, WINDOW_SIZE, financeFile))?.id).toBe(financeFile);

    const otherTurn = await dustyTurn('Is the NAS backed up?');
    const otherPlain = await pictureOn(otherTurn.root, 'nas-status.png');
    const other = await turnRow(otherTurn.dispatchId);
    expect(await dispatchReadableAttachment(db(), other, WINDOW_SIZE, financeFile)).toBeNull();
    // Nor among the files of the messages it is shown: in a threaded room another thread's files stay in their own
    // thread, and a Finance answer at the top of the room is not in its place.
    const shown = (await dispatchAttachments(db(), other, WINDOW_SIZE)).map((a) => a.id);
    expect(shown).toContain(otherPlain);
    expect(shown).not.toContain(plainFile);
    expect(shown).not.toContain(topFile);
    const listed = (await dispatchFiles(db(), other))?.entries.map((e) => e.id) ?? [];
    expect(listed).not.toContain(financeFile);
    expect(listed).toContain(plainFile);
  });

  it('goes into a backup’s Files list with its Finance mark', async () => {
    const records = await filesBackup('finance-files.wbk');
    expect(records.get(financeFile)).toMatchObject({ type: 'file', finance: true });
    expect(records.get(plainFile)).toBeDefined();
    expect(records.get(plainFile)).not.toHaveProperty('finance');
  });
});

describe('a file saved from a Finance answer', () => {
  it('keeps the owner-only rule when the answer is deleted', async () => {
    const { answerId, file } = await savedAnswerFile('hardware-receipt.png', true);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: answerId })).status).toBe('ok');
    const [row] = await db().select().from(attachments).where(eq(attachments.id, file));
    // Still in Mara's Files, without its message, marked.
    expect(row).toMatchObject({ messageId: null, finance: true });
    expect(row?.filedAt).not.toBeNull();
    expect(await readableAttachment(db(), t.burrowId, IDS.mara, file)).not.toBeNull();
    expect(await readableAttachment(db(), t.burrowId, IDS.dusty, file)).toBeNull();
    expect(await freshTurnReaches(file)).toEqual({ listed: false, read: false });
    expect((await filesBackup('answer-deleted.wbk')).get(file)).toMatchObject({
      message: null,
      finance: true,
    });
  });

  it('is marked as it is saved, and keeps the owner-only rule when its thread is deleted', async () => {
    const { root, file } = await savedAnswerFile('hardware-invoice.png', true);
    const [saved] = await db().select().from(attachments).where(eq(attachments.id, file));
    expect(saved?.finance).toBe(true);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: root })).status).toBe('ok');
    const [row] = await db().select().from(attachments).where(eq(attachments.id, file));
    expect(row).toMatchObject({ messageId: null, finance: true });
    expect(await readableAttachment(db(), t.burrowId, IDS.dusty, file)).toBeNull();
    expect(await freshTurnReaches(file)).toEqual({ listed: false, read: false });
  });
});

describe('a file saved from any other answer', () => {
  it('stays an ordinary saved file when the answer is deleted', async () => {
    const { answerId, file } = await savedAnswerFile('office-plan.png', false);
    expect((await freshTurnReaches(file)).listed).toBe(true);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: answerId })).status).toBe('ok');
    const [row] = await db().select().from(attachments).where(eq(attachments.id, file));
    expect(row).toMatchObject({ messageId: null, finance: false });
    expect(await readableAttachment(db(), t.burrowId, IDS.dusty, file)).not.toBeNull();
    expect(await freshTurnReaches(file)).toEqual({ listed: true, read: true });
    const record = (await filesBackup('plain-deleted.wbk')).get(file);
    expect(record).toMatchObject({ message: null });
    expect(record).not.toHaveProperty('finance');
  });
});

describe('migration 0069', () => {
  it('marks the files already on a Finance answer, and no other', async () => {
    const ids = [financeFile, topFile, plainFile];
    const before = await db().select().from(attachments).where(inArray(attachments.id, ids));
    // Linked without the command that marks them: only the migration's backfill does.
    expect(before.every((a) => !a.finance)).toBe(true);
    const migration = readFileSync(
      new URL('../db/migrations/0069_finance_files.sql', import.meta.url),
      'utf8',
    );
    for (const statement of migration.split('--> statement-breakpoint').map((x) => x.trim()))
      if (statement && !statement.startsWith('ALTER')) await db().execute(sql.raw(statement));
    const after = await db()
      .select({ id: attachments.id, finance: attachments.finance })
      .from(attachments)
      .where(inArray(attachments.id, ids));
    expect(Object.fromEntries(after.map((a) => [a.id, a.finance]))).toEqual({
      [financeFile]: true,
      [topFile]: true,
      [plainFile]: false,
    });
  });
});
