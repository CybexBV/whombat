/**
 * Context and document attachment serving for a `finance_read` quiet turn:
 * - Only THAT single Finance document is attached or described — never other books, businesses, conversations,
 *   memory, Vault, connections, or workspace files.
 * - A photo goes as it is when a model takes it so; else a smaller copy the box makes for the read alone
 *   (`photo-copy.ts`), kept as a scan is. The archive keeps the photo as it came.
 * - A scanned PDF sends its page pictures in page order (`scan-read.ts`, found once per read); the PDF itself goes too
 *   whenever a page has no picture or the PDF has text, so a logo or a text page never hides the rest. A long scan
 *   sends its first pages and says how many of how many (`coverage`).
 * - A PDF's text goes as the read's own attachment too (`att_fin_<run>_text`), fetched under the same check as the
 *   file's bytes: nothing of the document is in the turn's context itself.
 * - The route the turn takes is worked out once (`financeReadBinding`): the consent is checked against it, and a model
 *   on the network is reached at the addresses checked then, and no others.
 * - Every step checks the owner's consent as it is then (`aiReadRefusal`): the context isn't built and no file is
 *   served once the business's choice, the place the model runs, the dossier's business or privacy changed, nor once
 *   the owner filled in a document whose read Finance asked for waited in the queue (`readStillWanted`). Loading a file
 *   takes a moment, so consent is asked again once it is loaded, right before anything of it goes out.
 */
import { createHash } from 'node:crypto';
import { ATTACHMENT_LIMITS } from '@whombat/agent-runtime/attachments';
import {
  type AgentEngine,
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
import type { StoredLocalModel } from '../../db/schema/index';
import {
  catalogConnections,
  financeAiReads,
  financeDocumentPages,
  financeDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { localModelContext, localModelRoute } from '../../local-model/check';
import type { DispatchRow } from '../../runtime/context';
import type { Services } from '../../services';
import {
  accountantReadAttachment,
  accountantReadContextOf,
  accountantReadRelayAllowed,
  isAccountantReadTurn,
} from '../accountant/ai/turn';
import { financeArchive } from '../archive';
import {
  aiReadRefusal,
  baseCurrencyOfAdmins,
  type FinanceAiReadRow,
  governingAdminIdsOf,
  readStillWanted,
} from './consent';
import { cloudWhere, currentAiRoute, gatewayWhere, localWhere } from './models';
import { photoForModel } from './photo-copy';
import { heldScan, keptScan, type ReadScan } from './scan-cache';
import { readScan, SCAN_BUDGETS } from './scan-read';
import type { ScanImage, ScanResult } from './scan-worker';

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

/**
 * Whether a turn's model gets a PDF itself, with its pages: Digger hands Claude the file, while Hermes, and Digger for
 * every other model, give a model only pictures and text, so a PDF would reach it as a note that it was left out.
 */
export function routeShowsPdfPages(engine: AgentEngine, provider: string): boolean {
  return engine === 'digger' && provider === 'claude';
}

/**
 * What a read's model is given of a PDF, and how much of it that shows (pure: `scan` is what the worker found, null when
 * the PDF couldn't be opened; `textPages` the pages whose text the model gets whole). The pictures go when there are
 * any; the PDF itself too on a route that reads PDFs' pages itself (`pdfShowsPages`) whenever it fits and a page looked
 * at has no picture or the PDF has text, so a logo or a text page never hides the rest. How much the model sees counts
 * what it receives: the whole PDF when it goes; else the first pages each shown by a picture drawn on it or by its
 * text, and with no page-sized picture of it left out. When even that can't be told (the PDF or its page tree couldn't
 * be read, and not every page the PDF reader counted has text), the read says so.
 */
export function planScan(
  scan: ScanResult | null,
  facts: {
    textPages: ReadonlySet<number>;
    pageCount: number | null;
    pdfFits: boolean;
    pdfShowsPages: boolean;
  },
): ReadScan {
  const { textPages, pageCount, pdfFits, pdfShowsPages } = facts;
  if (!scan?.ok || scan.pages === 0) {
    const images = scan?.ok ? scan.images : [];
    const allText = pageCount !== null && pageCount > 0 && textPages.size >= pageCount;
    const sendOriginal = pdfFits && pdfShowsPages;
    return { images, sendOriginal, coverage: null, coverageUnknown: !(sendOriginal || allText) };
  }
  const looked = Math.min(scan.pages, SCAN_PAGES_LOOKED);
  const wantsPdf = textPages.size > 0 || scan.images.length === 0 || scan.shown.length < looked;
  const sendOriginal = wantsPdf && pdfFits && pdfShowsPages;
  if (sendOriginal) return { images: scan.images, sendOriginal, coverage: null, coverageUnknown: false };
  const shown = new Set(scan.shown);
  const unshown = new Set(scan.unshown);
  // A page with one picture shown and another of its size left out (a scan in bands) is seen only in part.
  const seen = (page: number) => (shown.has(page) || textPages.has(page)) && !unshown.has(page);
  let first = 0;
  while (first < scan.pages && seen(first + 1)) first++;
  const coverage = first < scan.pages ? { pages: first, of: scan.pages } : null;
  return { images: scan.images, sendOriginal, coverage, coverageUnknown: false };
}

/**
 * A PDF's text as a read gives it (pure): page by page, bounded, with the pages whose text fits whole in it. A page cut
 * off at the bound, or after it, isn't counted as seen by its text.
 */
export function financeReadText(
  pages: readonly { page: number; text: string }[],
): { text: string; whole: Set<number> } | null {
  const withText = [...pages].filter((p) => p.text.trim() !== '').sort((a, b) => a.page - b.page);
  if (withText.length === 0) return null;
  const whole = new Set<number>();
  let length = 0;
  const blocks = withText.map((p, i) => {
    const block = `${i > 0 ? '\n\n' : ''}--- Page ${p.page} ---\n${p.text}`;
    length += block.length;
    if (length <= EXTRACTED_TEXT_MAX) whole.add(p.page);
    return block;
  });
  return { text: blocks.join('').slice(0, EXTRACTED_TEXT_MAX), whole };
}

/** A PDF's text as the read gives it; null when it has none. */
async function pdfTextOf(db: Db, documentId: string): Promise<{ text: string; whole: Set<number> } | null> {
  const pages = await db
    .select({ page: financeDocumentPages.page, text: financeDocumentPages.text })
    .from(financeDocumentPages)
    .where(eq(financeDocumentPages.documentId, documentId))
    .orderBy(asc(financeDocumentPages.page));
  return financeReadText(pages);
}

/**
 * A read's scan of its PDF, found once for the read however often the runner fetches its pictures (kept while the read
 * runs, `scan-cache.ts`), and found again the same way when it isn't kept any more (after a restart).
 */
function readScanOf(
  services: Services,
  db: Db,
  read: Pick<FinanceAiReadRow, 'id' | 'provider'>,
  engine: AgentEngine,
  doc: { id: string; path: string; size: number; pageCount: number | null },
): Promise<ReadScan> {
  return heldScan(read.id, async () => {
    const [pdf, text] = await Promise.all([readArchivedBytes(services, doc.path), pdfTextOf(db, doc.id)]);
    const found = pdf ? await readScan(pdf) : null;
    return planScan(found, {
      textPages: text?.whole ?? new Set(),
      pageCount: doc.pageCount,
      pdfFits: doc.size <= ATTACHMENT_LIMITS.documentBytes,
      pdfShowsPages: routeShowsPdfPages(engine, read.provider),
    });
  });
}

/** What a read's model is given of a photo (`photo-copy.ts`), made once for the read like a scan. */
function readPhotoOf(
  services: Services,
  read: Pick<FinanceAiReadRow, 'id'>,
  doc: { path: string; mediaType: string },
): Promise<ReadScan> {
  return heldScan(read.id, async () => {
    const none: ReadScan = { images: [], sendOriginal: false, coverage: null, coverageUnknown: false };
    if (!MODEL_IMAGE_TYPES.has(doc.mediaType.toLowerCase())) return none;
    const bytes = await readArchivedBytes(services, doc.path);
    return bytes ? photoForModel(services.feedback.images, bytes) : none;
  });
}

/** A picture made for a read, by its name: a page's, or a photo's copy named after the photo. */
function pictureName(doc: { originalName: string; mediaType: string }, img: ScanImage, n: number): string {
  if (doc.mediaType.toLowerCase() === 'application/pdf') return `page-${img.page}-${n}.${img.ext}`;
  return `${doc.originalName.replace(/\.[a-z0-9]{1,5}$/i, '') || 'photo'}.${img.ext}`;
}

const SCAN_PAGES_LOOKED = SCAN_BUDGETS.maxPages;

/**
 * How much of its document a read's model was shown, for its report: the first pages of how many, when that was only
 * part of it, or that it isn't known. Kept on the dossier with the read's suggestions.
 */
export async function readCoverageOf(
  services: Services,
  read: Pick<FinanceAiReadRow, 'id' | 'provider' | 'documentId' | 'burrowId'>,
  engine: AgentEngine,
): Promise<{ coverage: { pages: number; of: number } | null; coverageUnknown: boolean }> {
  const [doc] = await services.db
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, read.documentId), eq(financeDocuments.burrowId, read.burrowId)));
  if (doc?.mediaType.toLowerCase() !== 'application/pdf') return { coverage: null, coverageUnknown: false };
  const scan = keptScan(read.id) ?? (await readScanOf(services, services.db, read, engine, doc));
  return { coverage: scan.coverage, coverageUnknown: scan.coverageUnknown };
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
 * of, its name resolved once; a cloud model through the gateway the claim chose (known by its connection and that
 * connection's address), or the vendor directly. A turn moved to another sign-in has no route a business agreed to.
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
  if (!input.gateway) return { where: cloudWhere(input.provider), localModel: null, endpoint: null };
  const [connection] = await services.db
    .select({ id: catalogConnections.id, baseUrl: catalogConnections.baseUrl })
    .from(catalogConnections)
    .where(eq(catalogConnections.id, input.gateway.connectionId));
  if (!connection) return none;
  const where = gatewayWhere(input.provider, {
    connectionId: connection.id,
    name: input.gateway.name,
    baseUrl: connection.baseUrl,
  });
  return { where, localModel: null, endpoint: null };
}

/**
 * Whether the AI gateway relay may forward a `finance_read` turn's request through `connection`, asked right before it
 * forwards: only while the read is still reading and its business still reads with that model, and only to the place
 * the owner agreed to (the connection, its address and the vendor behind it). A business switched off, or a gateway
 * edited or replaced, after the document's files were fetched gets nothing of it.
 */
export async function financeReadRelayAllowed(
  db: Db,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'threadRootId' | 'runtime'>,
  provider: 'claude' | 'codex',
  connection: { id: string; baseUrl: string; name: string },
): Promise<boolean> {
  const read = await aiReadOfTurn(db, dispatch.burrowId, dispatch.id);
  if (!read) return accountantReadRelayAllowed(db, dispatch, provider, connection);
  if (!read.route) return false;
  const through = gatewayWhere(provider, {
    connectionId: connection.id,
    name: connection.name,
    baseUrl: connection.baseUrl,
  });
  return (await aiReadRefusal(db, read, through)) === null;
}

/**
 * The read of a `finance_read` dispatch, while the owner's consent still holds and the document still waits for it;
 * else why not. Asked when the turn is handed to a runner and for each file the runner then fetches: a read Finance asked
 * for that waited in the queue doesn't take a document the owner filled in meanwhile (`readStillWanted`); one the owner
 * asked for goes on. `route` is where the turn goes (its binding); without it, where a document would go right now.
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
  if (refused) return { refused };
  const [dossier] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, read.dossierId), eq(financeDossiers.burrowId, read.burrowId)));
  if (!dossier || !readStillWanted(read, dossier)) return { refused: 'stopped' };
  return { read };
}

/**
 * Builds the `financeRead` context and `AttachmentRef[]` for one `finance_read` dispatch. Throws `FinanceReadRefused`
 * when the owner's consent no longer holds, or the release the box would go back to doesn't know these reads: the turn
 * doesn't run then.
 */
export async function financeReadContextOf(
  services: Services,
  db: Db,
  row: Pick<
    DispatchRow,
    'id' | 'burrowId' | 'trigger' | 'conversationId' | 'threadRootId' | 'engine' | 'runtime'
  >,
  binding: FinanceReadBinding,
): Promise<{ financeRead: FinanceReadDispatchContext; attachments: AttachmentRef[] }> {
  // A turn that reads one of the accountant's files has no dossier read: that file's own reading builds its context.
  if (
    row.trigger === 'finance_read' &&
    !(await aiReadOfTurn(db, row.burrowId, row.id)) &&
    (await isAccountantReadTurn(db, row))
  )
    return accountantReadContextOf(services, db, row, binding);
  if (!(await services.financeGate.aiReadingReady())) throw new FinanceReadRefused('not_yet');
  const consent = await consentedRead(services, db, row, binding);
  if ('refused' in consent) throw new FinanceReadRefused(consent.refused);
  const readRow = consent.read;

  const [[dossier], [doc]] = await Promise.all([
    db
      .select({ id: financeDossiers.id, adminId: financeDossiers.adminId, kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.id, readRow.dossierId), eq(financeDossiers.burrowId, row.burrowId))),
    db
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.id, readRow.documentId), eq(financeDocuments.burrowId, row.burrowId))),
  ]);
  if (!dossier || !doc) throw new FinanceReadRefused('stopped');
  const governing = await governingAdminIdsOf(db, dossier);
  const baseCurrency = await baseCurrencyOfAdmins(
    db,
    row.burrowId,
    governing.length > 0 ? governing : [readRow.adminId],
  );

  const mediaType = doc.mediaType.toLowerCase();
  const attachments: AttachmentRef[] = [];
  const messageId = row.threadRootId ?? newId('message');
  const conversationId = row.conversationId;
  let coverage: { pages: number; of: number } | null = null;
  let coverageUnknown = false;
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

  const picture = (img: ScanImage, n: number): AttachmentRef => ({
    id: financeReadPageAttId(readRow.id, n),
    messageId,
    conversationId,
    name: pictureName(doc, img, n),
    contentType: img.mediaType,
    size: img.bytes.byteLength,
    kind: 'image',
    width: img.width,
    height: img.height,
    sha256: createHash('sha256').update(img.bytes).digest('hex'),
  });

  if (mediaType.startsWith('image/')) {
    // A photo a model can't be given, nor a copy of (a HEIC, or one too large to decode), fails now, not after a turn
    // that only says it couldn't see it.
    const photo = await readPhotoOf(services, readRow, doc);
    const copy = photo.images[0];
    if (photo.sendOriginal) attachments.push(original('image'));
    else if (copy) attachments.push(picture(copy, 1));
    else throw new FinanceReadRefused('unsupported_file');
  } else if (mediaType === 'application/pdf') {
    const text = await pdfTextOf(db, doc.id);
    if (text) {
      const bytes = Buffer.from(text.text, 'utf8');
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
    const scan = await readScanOf(services, db, readRow, row.engine, doc);
    // Nothing the model could read reaches it: no text, no page picture, and no PDF it reads itself.
    if (!text && scan.images.length === 0 && !scan.sendOriginal)
      throw new FinanceReadRefused('unsupported_file');
    for (const [i, img] of scan.images.entries()) attachments.push(picture(img, i + 1));
    if (scan.sendOriginal) attachments.push(original('document'));
    coverage = scan.coverage;
    coverageUnknown = scan.coverageUnknown;
  } else {
    throw new FinanceReadRefused('unsupported_file');
  }

  // Making the pictures took a while: the owner may have switched reading off meanwhile, and then the turn doesn't start.
  const still = await consentedRead(services, db, row, binding);
  if ('refused' in still) throw new FinanceReadRefused(still.refused);

  return {
    financeRead: {
      runId: readRow.id,
      dossierId: readRow.dossierId,
      documentId: readRow.documentId,
      isReceipt: dossier.kind === 'receipt',
      fileName: doc.originalName,
      mediaType: doc.mediaType,
      pageCount: doc.pageCount,
      baseCurrency,
      ...(binding.endpoint ? { endpoint: binding.endpoint } : {}),
      ...(coverage ? { coverage } : {}),
      ...(coverageUnknown ? { coverageUnknown } : {}),
    },
    attachments,
  };
}

/** One file of a read's document, as the runner fetches it. */
type ReadFile = { bytes: Buffer; contentType: string; filename: string };

/**
 * Serves one attachment for an active `finance_read` dispatch (`runnerFetch` in `files/routes.ts`). Checks the owner's
 * consent on every fetch, before the file is loaded and again once it is, right before it goes out, and never serves
 * anything outside that one document.
 */
export async function financeReadAttachment(
  services: Services,
  dispatch: Pick<DispatchRow, 'id' | 'burrowId' | 'trigger' | 'engine' | 'threadRootId' | 'runtime'>,
  attachmentId: string,
): Promise<ReadFile | null> {
  if (
    dispatch.trigger === 'finance_read' &&
    !(await aiReadOfTurn(services.db, dispatch.burrowId, dispatch.id))
  )
    return accountantReadAttachment(services, dispatch, attachmentId);
  const consent = await consentedRead(services, services.db, dispatch);
  if ('refused' in consent) return null;
  const file = await loadReadFile(services, dispatch, consent.read, attachmentId);
  if (!file) return null;
  // Loading took a moment: a business switched off meanwhile (or anything else that ends the read) sends nothing.
  const still = await consentedRead(services, services.db, dispatch);
  return 'refused' in still ? null : file;
}

/** Loads one attachment of a read's document by its id, or null when the id names nothing of it. */
async function loadReadFile(
  services: Services,
  dispatch: Pick<DispatchRow, 'burrowId' | 'engine'>,
  readRow: FinanceAiReadRow,
  attachmentId: string,
): Promise<ReadFile | null> {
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
    return { bytes: Buffer.from(text.text, 'utf8'), contentType: 'text/plain', filename: 'pdf-text.txt' };
  }

  const prefix = `att_fin_${readRow.id}_p`;
  const mediaType = doc.mediaType.toLowerCase();
  if (
    attachmentId.startsWith(prefix) &&
    (mediaType === 'application/pdf' || mediaType.startsWith('image/'))
  ) {
    const idx = Number(attachmentId.slice(prefix.length));
    if (!Number.isSafeInteger(idx) || idx < 1) return null;
    const made =
      mediaType === 'application/pdf'
        ? await readScanOf(services, services.db, readRow, dispatch.engine, doc)
        : await readPhotoOf(services, readRow, doc);
    const img = made.images[idx - 1];
    if (!img) return null;
    return {
      bytes: Buffer.from(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength),
      contentType: img.mediaType,
      filename: pictureName(doc, img, idx),
    };
  }
  return null;
}
