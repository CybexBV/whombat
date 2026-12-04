/**
 * Context and document attachment serving for a `finance_read` quiet turn:
 * - Only THAT single Finance document is attached or described — never other books, businesses, conversations,
 *   memory, Vault, connections, or workspace files.
 * - Images (receipt photos) are sent directly as `kind: 'image'`.
 * - A scanned PDF sends its page pictures in page order (`scan-read.ts`, found once per read); the PDF itself goes too
 *   whenever a page has no picture or the PDF has text, so a logo or a text page never hides the rest. A long scan
 *   sends its first pages and says how many of how many (`coverage`).
 * - A PDF's text goes as the read's own attachment too (`att_fin_<run>_text`), fetched under the same check as the
 *   file's bytes: nothing of the document is in the turn's context itself.
 * - The route the turn takes is worked out once (`financeReadBinding`): the consent is checked against it, and a model
 *   on the network is reached at the addresses checked then, and no others.
 * - Every step checks the owner's consent as it is then (`aiReadRefusal`): the context isn't built and no file is
 *   served once the business's choice, the place the model runs, the dossier's business or privacy changed.
 */
import { createHash } from 'node:crypto';
import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime';
import {
  type AgentProvider,
  type AttachmentRef,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAiModelWhere,
  type FinanceAiReadProblem,
  type FinanceReadDispatchContext,
  type FinanceReadEndpoint,
  type GatewayDispatchContext,
  type LocalModelDispatchContext,
  newId,
} from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeAiReads,
  financeDocumentPages,
  financeDocuments,
  financeDossiers,
} from '../../db/schema/index';
import type { StoredLocalModel } from '../../db/schema/index';
import { localModelContext, localModelRoute } from '../../local-model/check';
import type { DispatchRow } from '../../runtime/context';
import type { Services } from '../../services';
import { financeArchive } from '../archive';
import { aiReadRefusal, type FinanceAiReadRow } from './consent';
import { cloudWhere, currentAiRoute, gatewayWhere, localWhere } from './models';
import { readScan, SCAN_BUDGETS } from './scan-read';
import type { ScanImage } from './scan-worker';

export type { FinanceAiReadRow };

/** Max extracted PDF text characters included in the quiet turn's context when a PDF had text. */
const EXTRACTED_TEXT_MAX = 40_000;

/** Attachment id scheme for Finance AI reading turns (never collides with public `att_...` message attachments). */
export function financeReadOriginalAttId(runId: string): string {
  return `att_fin_${runId}_orig`;
}

export function financeReadPageAttId(runId: string, pageIndex: number): string {
  return `att_fin_${runId}_p${pageIndex}`;
}

/** The read's PDF text, served as an attachment of its own. */
export function financeReadTextAttId(runId: string): string {
  return `att_fin_${runId}_text`;
}

/** A read the server won't go on with: the turn doesn't start (`service.ts` ends it without running it). */
export class FinanceReadRefused extends Error {
  constructor(readonly problem: FinanceAiReadProblem) {
    super(`finance read refused: ${problem}`);
    this.name = 'FinanceReadRefused';
  }
}

/** Looks up the `finance_ai_reads` row owned by this dispatch, or null. */
export async function aiReadOfTurn(
  db: Db | Tx,
  burrowId: string,
  dispatchId: string,
): Promise<FinanceAiReadRow | null> {
  const [row] = await db
    .select()
    .from(financeAiReads)
    .where(and(eq(financeAiReads.burrowId, burrowId), eq(financeAiReads.dispatchId, dispatchId)))
    .limit(1);
  return row ?? null;
}

/** Reads archived document bytes (bounded by `FINANCE_DOCUMENT_MAX_BYTES`). */
async function readArchivedBytes(services: Services, path: string): Promise<Buffer | null> {
  const stream = await financeArchive(services).open(path);
  if (!stream) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.byteLength;
      if (total > FINANCE_DOCUMENT_MAX_BYTES) return null;
      chunks.push(buf);
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks);
}

/** The kinds of photo every model reads. */
const MODEL_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

/* One scan per read -------------------------------------------------------------------------------------------------- */

interface ReadScan {
  at: number;
  images: ScanImage[];
  /** Whether the PDF itself goes too. */
  sendPdf: boolean;
  coverage: { pages: number; of: number } | null;
}

/** How long a read's scan is kept: as long as the read may run. */
const SCAN_KEPT_MS = 11 * 60_000;
/** Reads whose scans are kept at once. */
const SCANS_KEPT = 6;
const scans = new Map<string, Promise<ReadScan>>();
const settled = new Map<string, ReadScan>();

function forgetOldScans(now: number): void {
  for (const [id, scan] of settled)
    if (now - scan.at > SCAN_KEPT_MS) {
      settled.delete(id);
      scans.delete(id);
    }
  while (scans.size > SCANS_KEPT) {
    const oldest = scans.keys().next().value;
    if (oldest === undefined) break;
    scans.delete(oldest);
    settled.delete(oldest);
  }
}

/**
 * The pictures of a read's PDF, found once for the read however often the runner fetches them. `pdfFits`: whether the
 * PDF itself is small enough to give a model (`ATTACHMENT_LIMITS.documentBytes`); one too big goes as its pictures only.
 */
function scanOf(
  readId: string,
  bytes: () => Promise<Buffer | null>,
  hasText: boolean,
  pdfFits: boolean,
): Promise<ReadScan> {
  forgetOldScans(Date.now());
  const known = scans.get(readId);
  if (known) return known;
  const run = (async (): Promise<ReadScan> => {
    const pdf = await bytes();
    const found = pdf ? await readScan(pdf) : null;
    const scan: ReadScan = !found?.ok
      ? { at: Date.now(), images: [], sendPdf: pdfFits, coverage: null }
      : (() => {
          const looked = Math.min(found.pages, SCAN_PAGES_LOOKED);
          // Every page looked at has its picture: the pictures go alone; else (and for a PDF with text) the PDF too.
          const wantsPdf =
            hasText || found.images.length === 0 || found.covered < looked || found.pages === 0;
          const sendPdf = wantsPdf && pdfFits;
          const coverage =
            !sendPdf && found.pages > found.covered
              ? { pages: found.covered, of: Math.max(1, found.pages) }
              : null;
          return { at: Date.now(), images: found.images, sendPdf, coverage };
        })();
    settled.set(readId, scan);
    return scan;
  })();
  scans.set(readId, run);
  run.catch(() => scans.delete(readId));
  return run;
}

const SCAN_PAGES_LOOKED = SCAN_BUDGETS.maxPages;

/** How much of its document a read's model was shown, when that was only part of it (null: all, or not known). */
export function readCoverage(readId: string): { pages: number; of: number } | null {
  return settled.get(readId)?.coverage ?? null;
}

/** Forgets a read's scan (tests). */
export function forgetReadScan(readId: string): void {
  scans.delete(readId);
  settled.delete(readId);
}

/* Context and files -------------------------------------------------------------------------------------------------- */

/** The route a read's turn takes, worked out once when its context is built. */
export interface FinanceReadBinding {
  /** Where the turn takes the document; null when the model can't be reached where it is set up. */
  where: FinanceAiModelWhere | null;
  /** The model on the network as the turn is told of it (null for a cloud model). */
  localModel: LocalModelDispatchContext | null;
  /** The addresses a model on the network was checked at: the runner connects to these only. */
  endpoint: FinanceReadEndpoint | null;
}

/**
 * The route a `finance_read` turn really takes: the model on the network from the same configuration the turn is told
 * of, its name resolved once; a cloud model through the gateway the claim chose (known by its connection), or the
 * vendor directly. A turn moved to another sign-in has no route a business agreed to.
 */
export async function financeReadBinding(
  services: Services,
  input: {
    provider: AgentProvider;
    model: string | null | undefined;
    localModel: StoredLocalModel | null;
    localKey: () => string | null;
    gateway: GatewayDispatchContext | null;
    fellBack: boolean;
  },
): Promise<FinanceReadBinding> {
  const none: FinanceReadBinding = { where: null, localModel: null, endpoint: null };
  if (input.provider === 'local') {
    const stored = input.localModel;
    const route = stored ? await localModelRoute(services, stored) : null;
    if (!stored || !route) return none;
    return {
      where: localWhere(route),
      localModel: localModelContext(stored, input.localKey(), input.model),
      endpoint: { kind: route.kind, addresses: route.addresses },
    };
  }
  if (input.fellBack) return none;
  const where = input.gateway
    ? gatewayWhere(input.provider, input.gateway.connectionId, input.gateway.name)
    : cloudWhere(input.provider);
  return { where, localModel: null, endpoint: null };
}

/**
 * The read of a `finance_read` dispatch, while the owner's consent still holds; else why not. `route` is where the
 * turn goes (its binding); without it, where a document would go right now.
 */
async function consentedRead(
  services: Services,
  db: Db,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger'>,
  binding?: FinanceReadBinding,
): Promise<{ read: FinanceAiReadRow } | { refused: FinanceAiReadProblem }> {
  if (dispatch.trigger !== 'finance_read') return { refused: 'stopped' };
  const read = await aiReadOfTurn(db, dispatch.burrowId, dispatch.id);
  if (!read) return { refused: 'stopped' };
  const route = binding ? binding.where : await currentAiRoute(services, dispatch.burrowId, read.provider);
  const refused = await aiReadRefusal(db, read, route);
  return refused ? { refused } : { read };
}

/** A PDF's text as the read gives it, page by page and bounded; null when it has none. */
async function pdfTextOf(db: Db, documentId: string): Promise<string | null> {
  const pages = await db
    .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(eq(financeDocumentPages.documentId, documentId))
    .orderBy(asc(financeDocumentPages.page));
  const withText = pages.filter((p) => p.text.trim() !== '');
  if (withText.length === 0) return null;
  return withText
    .map((p) => `--- Page ${p.page} ---\n${p.text}`)
    .join('\n\n')
    .slice(0, EXTRACTED_TEXT_MAX);
}

/**
 * Builds the `financeRead` context and `AttachmentRef[]` for one `finance_read` dispatch. Throws `FinanceReadRefused`
 * when the owner's consent no longer holds, or the release the box would go back to doesn't know these reads: the turn
 * doesn't run then.
 */
export async function financeReadContextOf(
  services: Services,
  db: Db,
  row: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'conversationId' | 'threadRootId'>,
  binding: FinanceReadBinding,
): Promise<{ financeRead: FinanceReadDispatchContext; attachments: AttachmentRef[] }> {
  if (!(await services.newerAutomations.financeAiReadingReady()))
    throw new FinanceReadRefused('provider_not_ready');
  const consent = await consentedRead(services, db, row, binding);
  if ('refused' in consent) throw new FinanceReadRefused(consent.refused);
  const readRow = consent.read;

  const [[admin], [dossier], [doc]] = await Promise.all([
    db
      .select({ baseCurrency: financeAdministrations.baseCurrency })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, readRow.adminId)),
    db
      .select({ kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, readRow.dossierId), eq(financeDossiers.burrowId, row.burrowId))),
    db
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, readRow.documentId), eq(financeDocuments.burrowId, row.burrowId))),
  ]);
  if (!admin || !dossier || !doc) throw new FinanceReadRefused('stopped');

  const mediaType = doc.mediaType.toLowerCase();
  const attachments: AttachmentRef[] = [];
  const messageId = row.threadRootId ?? newId('message');
  const conversationId = row.conversationId;
  let coverage: { pages: number; of: number } | null = null;
  const original = (kind: 'image' | 'document'): AttachmentRef => ({
    id: financeReadOriginalAttId(readRow.id),
    messageId,
    conversationId,
    name: doc.originalName,
    contentType: doc.mediaType,
    size: doc.size,
    kind,
    width: null,
    height: null,
    sha256: doc.sha256,
  });

  if (mediaType.startsWith('image/')) {
    // A photo a model can't be given (a HEIC, or one over the size a turn sends) fails now, not after a turn that
    // only says it couldn't see it. The apps make photos fit before they upload them.
    if (!MODEL_IMAGE_TYPES.has(mediaType) || doc.size > ATTACHMENT_LIMITS.imageBytes)
      throw new FinanceReadRefused('unsupported_file');
    attachments.push(original('image'));
  } else if (mediaType === 'application/pdf') {
    const text = await pdfTextOf(db, doc.id);
    if (text) {
      const bytes = Buffer.from(text, 'utf8');
      attachments.push({
        id: financeReadTextAttId(readRow.id),
        messageId,
        conversationId,
        name: 'pdf-text.txt',
        contentType: 'text/plain',
        size: bytes.byteLength,
        kind: 'text',
        width: null,
        height: null,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    const scan = await scanOf(
      readRow.id,
      () => readArchivedBytes(services, doc.path),
      text !== null,
      doc.size <= ATTACHMENT_LIMITS.documentBytes,
    );
    if (scan.images.length === 0 && !scan.sendPdf) throw new FinanceReadRefused('unsupported_file');
    for (const [i, img] of scan.images.entries()) {
      attachments.push({
        id: financeReadPageAttId(readRow.id, i + 1),
        messageId,
        conversationId,
        name: `page-${img.page}-${i + 1}.${img.ext}`,
        contentType: img.mediaType,
        size: img.bytes.byteLength,
        kind: 'image',
        width: img.width,
        height: img.height,
        sha256: createHash('sha256').update(img.bytes).digest('hex'),
      });
    }
    if (scan.sendPdf) attachments.push(original('document'));
    coverage = scan.coverage;
  } else {
    throw new FinanceReadRefused('unsupported_file');
  }

  return {
    financeRead: {
      runId: readRow.id,
      dossierId: readRow.dossierId,
      documentId: readRow.documentId,
      isReceipt: dossier.kind === 'receipt',
      fileName: doc.originalName,
      mediaType: doc.mediaType,
      pageCount: doc.pageCount,
      baseCurrency: admin.baseCurrency,
      ...(binding.endpoint ? { endpoint: binding.endpoint } : {}),
      ...(coverage ? { coverage } : {}),
    },
    attachments,
  };
}

/**
 * Serves one attachment for an active `finance_read` dispatch (`runnerFetch` in `files/routes.ts`). Checks the owner's
 * consent on every fetch and never serves anything outside that one document.
 */
export async function financeReadAttachment(
  services: Services,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger'>,
  attachmentId: string,
): Promise<{ bytes: Buffer; contentType: string; filename: string } | null> {
  const consent = await consentedRead(services, services.db, dispatch);
  if ('refused' in consent) return null;
  const readRow = consent.read;
  const [doc] = await services.db
    .select()
    .from(financeDocuments)
    .where(
      and(eq(financeDocuments.id, readRow.documentId), eq(financeDocuments.burrowId, dispatch.burrowId)),
    );
  if (!doc) return null;

  if (attachmentId === financeReadOriginalAttId(readRow.id)) {
    const bytes = await readArchivedBytes(services, doc.path);
    if (!bytes) return null;
    return { bytes, contentType: doc.mediaType, filename: doc.originalName };
  }

  if (attachmentId === financeReadTextAttId(readRow.id)) {
    const text = await pdfTextOf(services.db, doc.id);
    if (!text) return null;
    return { bytes: Buffer.from(text, 'utf8'), contentType: 'text/plain', filename: 'pdf-text.txt' };
  }

  const prefix = `att_fin_${readRow.id}_p`;
  if (attachmentId.startsWith(prefix) && doc.mediaType.toLowerCase() === 'application/pdf') {
    const idx = Number(attachmentId.slice(prefix.length));
    if (!Number.isSafeInteger(idx) || idx < 1) return null;
    const scan = await scanOf(
      readRow.id,
      () => readArchivedBytes(services, doc.path),
      false,
      doc.size <= ATTACHMENT_LIMITS.documentBytes,
    );
    const img = scan.images[idx - 1];
    if (!img) return null;
    return {
      bytes: Buffer.from(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength),
      contentType: img.mediaType,
      filename: `page-${img.page}-${idx}.${img.ext}`,
    };
  }
  return null;
}
