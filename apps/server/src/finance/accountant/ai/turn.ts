/**
 * The quiet `finance_read` turn that reads one of the accountant's files: its context and the one file it fetches.
 * - It is told only that file's name and kind of file, and the facts of its own business it needs to place it (name,
 *   legal form, how often it files VAT, when its fiscal year starts, its currency): never the books, other businesses,
 *   the chat, memory or notes.
 * - The file's text goes as the read's own attachment (`att_fin_<run>_text`), page by page and bounded like a
 *   document's, which the runner puts after the instructions as data. A file without text isn't sent at all.
 * - Every step asks the owner's consent as it is then (`accountantReadRefusal`), and again once the text is loaded,
 *   right before it goes out.
 */

import { createHash } from 'node:crypto';
import {
  type AttachmentRef,
  type FinanceAccountantReadContext,
  type FinanceReadDispatchContext,
  newId,
} from '@whombat/core';
import { extractAccountantIdentifiersFromText } from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../../db/client';
import { financeAdministrations, financeDocumentPages, financeDocuments } from '../../../db/schema/index';
import type { DispatchRow } from '../../../runtime/context';
import type { Services } from '../../../services';
import { currentAiRoute, gatewayWhere } from '../../ai-reading/models';
import {
  type FinanceReadBinding,
  FinanceReadRefused,
  financeReadText,
  financeReadTextAttId,
} from '../../ai-reading/turn';
import {
  type AccountantRead,
  accountantReadOfTurn,
  accountantReadRefusal,
  accountantReadRunId,
} from './consent';

/** The name the runner gives the file's text. */
const TEXT_NAME = 'file-text.txt';

type TurnRow = Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'threadRootId' | 'runtime'>;

/** A page mark of the read's own written into a file's words could make the model name the wrong page: it is put out. */
const PAGE_MARK = /^[ \t]*-{2,}[ \t]*page[ \t]+\d+[ \t]*-{2,}[ \t]*$/gim;

/** A file's text as its read gives it, page by page and bounded; null when it has none, or names a citizen service number. */
export async function accountantFileText(
  db: Db | Tx,
  documentId: string,
): Promise<{ text: string; whole: Set<number> } | null> {
  const pages = await db
    .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(eq(financeDocumentPages.documentId, documentId))
    .orderBy(asc(financeDocumentPages.page));
  // A citizen service number never goes to a model, whatever the file was taken for: such text has nothing to send.
  if (extractAccountantIdentifiersFromText(pages.map((p) => p.text)).privatePerson) return null;
  return financeReadText(
    pages.map((p) => ({ page: p.page, text: p.text.replace(PAGE_MARK, '(page mark)') })),
  );
}

/** The read of a turn while its file may still go to the model; else why not. */
async function consentedRead(
  db: Db | Tx,
  row: TurnRow,
  route: FinanceReadBinding['where'],
): Promise<{ read: AccountantRead } | { refused: FinanceReadRefused['problem'] }> {
  const read = await accountantReadOfTurn(db, row);
  if (!read) return { refused: 'stopped' };
  const refused = await accountantReadRefusal(db, row.burrowId, read.file, read, route);
  return refused ? { refused } : { read };
}

/** Whether a `finance_read` turn reads one of the accountant's files (and not a dossier's document). */
export async function isAccountantReadTurn(db: Db | Tx, row: TurnRow): Promise<boolean> {
  return (await accountantReadOfTurn(db, row)) !== null;
}

/**
 * Builds the turn's `financeRead` context and its one attachment, the file's text. Throws `FinanceReadRefused` when the
 * owner's consent no longer holds, the file has no text, or the release the box would go back to doesn't know these
 * reads: the turn doesn't run then.
 */
export async function accountantReadContextOf(
  services: Services,
  db: Db,
  row: TurnRow & Pick<DispatchRow, 'conversationId'>,
  binding: FinanceReadBinding,
): Promise<{ financeRead: FinanceReadDispatchContext; attachments: AttachmentRef[] }> {
  if (!(await services.financeGate.accountantReadingReady())) throw new FinanceReadRefused('not_yet');
  const consent = await consentedRead(db, row, binding.where);
  if ('refused' in consent) throw new FinanceReadRefused(consent.refused);
  const { file } = consent.read;
  const [[doc], [admin]] = await Promise.all([
    db
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, file.documentId), eq(financeDocuments.burrowId, row.burrowId))),
    db
      .select()
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, file.adminId ?? ''),
          eq(financeAdministrations.burrowId, row.burrowId),
        ),
      ),
  ]);
  if (!doc || !admin) throw new FinanceReadRefused('stopped');
  const text = await accountantFileText(db, doc.id);
  // Without text nothing could be checked against the file's pages: it isn't sent.
  if (!text) throw new FinanceReadRefused('unsupported_file');

  const runId = accountantReadRunId(row.id);
  const bytes = Buffer.from(text.text, 'utf8');
  const attachments: AttachmentRef[] = [
    {
      id: financeReadTextAttId(runId),
      messageId: row.threadRootId ?? newId('message'),
      conversationId: row.conversationId,
      name: TEXT_NAME,
      contentType: 'text/plain',
      size: bytes.byteLength,
      kind: 'text',
      width: null,
      height: null,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  ];
  const accountant: FinanceAccountantReadContext = {
    fileId: file.id,
    business: {
      name: admin.legalName.slice(0, 200),
      legalForm: admin.legalForm?.slice(0, 80) ?? null,
      vatPeriod: admin.vatPeriod,
      fiscalYearStartMonth: admin.fiscalYearStartMonth,
    },
    // Finance's rules guessed only when the file's own words told them something.
    guess: file.readSource === 'text' ? file.kind : null,
    pages: doc.pageCount,
    textPages: text.whole.size,
  };

  // Loading took a moment: a business switched off meanwhile, and the turn doesn't start.
  const still = await consentedRead(db, row, binding.where);
  if ('refused' in still) throw new FinanceReadRefused(still.refused);
  return {
    financeRead: {
      runId,
      documentId: doc.id,
      isReceipt: false,
      fileName: file.name.slice(0, 255),
      mediaType: doc.mediaType.slice(0, 120),
      pageCount: doc.pageCount,
      baseCurrency: admin.baseCurrency,
      ...(binding.endpoint ? { endpoint: binding.endpoint } : {}),
      accountant,
    },
    attachments,
  };
}

/** One file a read's runner fetches. */
type ReadFile = { bytes: Buffer; contentType: string; filename: string };

/**
 * Serves the file's text to its reading turn's runner, and nothing else: asked by its id only, while the owner's consent
 * holds, before the text is loaded and again once it is.
 */
export async function accountantReadAttachment(
  services: Services,
  dispatch: TurnRow,
  attachmentId: string,
): Promise<ReadFile | null> {
  if (attachmentId !== financeReadTextAttId(accountantReadRunId(dispatch.id))) return null;
  const read = await accountantReadOfTurn(services.db, dispatch);
  if (!read) return null;
  const now = () => currentAiRoute(services, dispatch.burrowId, read.provider);
  const first = await consentedRead(services.db, dispatch, await now());
  if ('refused' in first) return null;
  const text = await accountantFileText(services.db, read.file.documentId);
  if (!text) return null;
  const still = await consentedRead(services.db, dispatch, await now());
  if ('refused' in still) return null;
  return { bytes: Buffer.from(text.text, 'utf8'), contentType: 'text/plain', filename: TEXT_NAME };
}

/**
 * Whether the AI gateway may forward a reading turn's request through `connection`, asked right before it forwards: only
 * while the file may still go to its business's model, and only to the place the owner agreed to.
 */
export async function accountantReadRelayAllowed(
  db: Db,
  dispatch: TurnRow,
  provider: 'claude' | 'codex',
  connection: { id: string; baseUrl: string; name: string },
): Promise<boolean> {
  const through = gatewayWhere(provider, {
    connectionId: connection.id,
    name: connection.name,
    baseUrl: connection.baseUrl,
  });
  return !('refused' in (await consentedRead(db, dispatch, through)));
}
