/**
 * A file on a Finance answer has its own rule (`access.ts`, `inFiles` in `space.ts`, the portable Files collector): the
 * owner reads it, the assistant's own login doesn't, a turn reads it only with Finance in view in the answer's thread,
 * no agent finds it in Files, and a backup's Files list leaves it out (it travels with its marked message). Needs
 * Postgres: the turns, the Finance mark, the files and the backup are rows and jobs of the server.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { api, type BackupFileView, buildPath } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { readBackupBody } from '../backups/body';
import { backupsFor } from '../backups/service';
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

    const other = await turnRow((await dustyTurn('Is the NAS backed up?')).dispatchId);
    expect(await dispatchReadableAttachment(db(), other, WINDOW_SIZE, financeFile)).toBeNull();
    // Nor among the files of the messages it is shown: a Finance answer at the top of the room is not in its place.
    const shown = (await dispatchAttachments(db(), other, WINDOW_SIZE)).map((a) => a.id);
    expect(shown).toContain(plainFile);
    expect(shown).not.toContain(topFile);
    const listed = (await dispatchFiles(db(), other))?.entries.map((e) => e.id) ?? [];
    expect(listed).not.toContain(financeFile);
    expect(listed).toContain(plainFile);
  });

  it('stays out of a backup’s Files list', async () => {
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
    const path = join(t.services.config.WHOMBAT_BACKUP_FILES_DIR as string, 'finance-files.wbk');
    await writeFile(path, bytes);
    const ids: unknown[] = [];
    await readBackupBody(path, PASSWORD, {
      manifest: () => {},
      record: (kind, v) => {
        if (kind.kind === 'records') ids.push((v as { id?: unknown }).id);
      },
    });
    expect(ids).toContain(plainFile);
    expect(ids).not.toContain(financeFile);
  });
});
