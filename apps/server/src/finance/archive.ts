/**
 * Finance's archive of original documents (docs/decisions/finance.md, docs/architecture/finance.md): the invoices,
 * receipts, statements and audit files the books rest on, byte for byte, under `$WHOMBAT_HOME/finance/`
 * (`WHOMBAT_FINANCE_DIR` in tests) in the same content-addressed layout as attachments (`sha256/ab/cd/<sha256>`).
 *
 * - Bytes are staged outside any transaction (`stage`, with a size limit and the file's type worked out as it
 *   arrives), then stored inside the command under the archive's own lock on that key (`storeDocument`).
 * - The same bytes are one document: a second copy (by mail and by upload, or uploaded twice) adds a source to the
 *   document already there and stores nothing new.
 * - Whombat never deletes an original: there is no delete here, and nothing sweeps the archive.
 * - Other parts of Finance hear about every stored document through `onFinanceDocumentStored`, after the commit.
 */
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  contentTypeForName,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceDocument,
  type JsonObject,
  newId,
} from '@whombat/core';
import { and, eq, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Config } from '../config';
import type { Tx } from '../db/client';
import { financeDocumentSources, financeDocuments } from '../db/schema/index';
import { Sniffer, type SniffResult } from '../files/sniff';
import { blobKey, LocalFileStore, type StagedFile, TooManyBytes } from '../files/store';
import { hostPaths } from '../lib/host-paths';
import type { Services } from '../services';
import { loggedError } from './log';
import { financeError } from './module';

/** The advisory lock class of an archive key ("WHFA"), apart from attachments' so the two never wait on each other. */
export const FINANCE_ARCHIVE_LOCK = 0x57484641;

export type FinanceDocumentRow = typeof financeDocuments.$inferSelect;
export type FinanceSourceKind = 'upload' | 'mail' | 'import';

/** `$WHOMBAT_HOME/finance` (or `WHOMBAT_FINANCE_DIR`, tests). */
export function financeDir(config: Pick<Config, 'WHOMBAT_HOME' | 'WHOMBAT_FINANCE_DIR'>): string {
  if (config.WHOMBAT_FINANCE_DIR) return config.WHOMBAT_FINANCE_DIR;
  return join(hostPaths({ WHOMBAT_HOME: config.WHOMBAT_HOME }).whombatHome, 'finance');
}

/** Bytes staged for the archive, with what they are. */
export interface StagedDocument {
  staged: StagedFile;
  mediaType: string;
  name: string;
}

/** What `storeDocument` records about where the bytes came from. */
export interface DocumentSource {
  kind: FinanceSourceKind;
  /** Ids and the file's name (the upload, the connection and message, the import): never the document's text. */
  ref: JsonObject;
}

/** What other parts of Finance hear after a document was stored (a duplicate too: its new source matters). */
export interface FinanceDocumentStoredEvent {
  burrowId: string;
  documentId: string;
  duplicate: boolean;
  source: DocumentSource;
}

export type FinanceDocumentStoredHandler = (
  services: Services,
  event: FinanceDocumentStoredEvent,
) => Promise<void>;

const storedHandlers = new Set<FinanceDocumentStoredHandler>();

/**
 * Runs `handler` after every commit that stored a document (as background work, one document at a time). Returns a
 * function that stops it, for tests.
 */
export function onFinanceDocumentStored(handler: FinanceDocumentStoredHandler): () => void {
  storedHandlers.add(handler);
  return () => storedHandlers.delete(handler);
}

const BY_EXTENSION: Record<string, string> = {
  xml: 'application/xml',
  xaf: 'application/xml',
  csv: 'text/csv',
  txt: 'text/plain',
  pdf: 'application/pdf',
};

/**
 * A document's media type: what its bytes are (a PDF, a picture), else what its name says for the text formats books
 * come in, whose bytes alone don't tell (an XML audit file, a CSV in an older encoding).
 */
export function financeMediaType(sniffed: SniffResult, name: string): string {
  const found = sniffed.ok ? sniffed.value.contentType : null;
  if (found && found !== 'application/octet-stream' && found !== 'text/plain') return found;
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  return BY_EXTENSION[ext] ?? found ?? contentTypeForName(name) ?? 'application/octet-stream';
}

/** The media type of a document Finance holds in memory only (a mailbox's test run): the one staging it would give. */
export function financeMediaTypeOf(bytes: Buffer, name: string): string {
  const sniffer = new Sniffer();
  sniffer.observe(bytes);
  return financeMediaType(sniffer.result(name), name);
}

export class FinanceArchive {
  readonly root: string;
  readonly files: LocalFileStore;

  constructor(root: string) {
    this.root = root;
    this.files = new LocalFileStore(root);
  }

  /** Stages bytes for the archive (outside any transaction): refused past `FINANCE_DOCUMENT_MAX_BYTES`. */
  async stage(
    source: Readable | Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
    name: string,
    maxBytes = FINANCE_DOCUMENT_MAX_BYTES,
  ): Promise<StagedDocument> {
    const sniffer = new Sniffer();
    try {
      const staged = await this.files.stage(source, {
        maxBytes: Math.min(maxBytes, FINANCE_DOCUMENT_MAX_BYTES),
        observe: (chunk) => sniffer.observe(chunk),
      });
      return { staged, mediaType: financeMediaType(sniffer.result(name), name), name };
    } catch (err) {
      if (err instanceof TooManyBytes)
        throw financeError('too_large', 'That file is too large for Finance.', { limit: err.limit });
      throw err;
    }
  }

  /** Drops staged bytes that were never stored. */
  async discard(staged: StagedDocument): Promise<void> {
    await this.files.discard(staged.staged).catch(() => {});
  }

  /** An archived original's bytes (an inclusive range), or null when the file is missing. */
  open(path: string, range?: { start: number; end: number }): Promise<Readable | null> {
    return this.files.open(path, range);
  }

  size(path: string): Promise<number | null> {
    return this.files.size(path);
  }
}

/** The archive of a server (one per services). */
export function financeArchive(services: Pick<Services, 'config'>): FinanceArchive {
  const s = services as Pick<Services, 'config'> & { financeArchive?: FinanceArchive };
  s.financeArchive ??= new FinanceArchive(financeDir(services.config));
  return s.financeArchive;
}

/**
 * Stores staged bytes as a document, inside the command: under the archive lock on the key, the file is moved into
 * place (a key already there keeps its file), then the document is found by its hash or made, and the source is added.
 * The staged copy is used or dropped either way. Emits `finance.document_stored` (ids only).
 */
export async function storeDocument(
  tx: Tx,
  ctx: ApplyContext,
  staged: StagedDocument,
  source: DocumentSource,
): Promise<{ document: FinanceDocumentRow; duplicate: boolean }> {
  const archive = financeArchive(ctx.services);
  const sha256 = staged.staged.sha256;
  const key = blobKey(sha256);
  await tx.execute(sql`select pg_advisory_xact_lock(${FINANCE_ARCHIVE_LOCK}::int, hashtext(${key}))`);
  await archive.files.commit(staged.staged, key);
  const [found] = await tx
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.burrowId, ctx.burrow.id), eq(financeDocuments.sha256, sha256)));
  let document = found;
  if (!document) {
    [document] = await tx
      .insert(financeDocuments)
      .values({
        id: newId('financeDocument'),
        burrowId: ctx.burrow.id,
        sha256,
        size: staged.staged.size,
        mediaType: staged.mediaType,
        originalName: staged.name,
        path: key,
        firstSource: source.kind,
        receivedAt: ctx.now,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
  }
  if (!document) throw new Error('finance document not stored');
  await tx.insert(financeDocumentSources).values({
    burrowId: ctx.burrow.id,
    documentId: document.id,
    source: source.kind,
    sourceRef: { ...source.ref, name: staged.name },
    seenAt: ctx.now,
  });
  const duplicate = Boolean(found);
  await ctx.emit({
    type: 'finance.document_stored',
    kind: 'System',
    text: null,
    where: null,
    payload: { documentId: document.id, duplicate, source: source.kind },
  });
  const event: FinanceDocumentStoredEvent = {
    burrowId: ctx.burrow.id,
    documentId: document.id,
    duplicate,
    source,
  };
  const services = ctx.services;
  if (storedHandlers.size > 0)
    ctx.background(
      'finance document stored',
      async () => {
        for (const handler of [...storedHandlers]) {
          try {
            await handler(services, event);
          } catch (err) {
            services.log.warn(
              { err: loggedError(err), documentId: event.documentId },
              'finance document handler failed',
            );
          }
        }
      },
      `finance-document:${document.id}`,
    );
  return { document, duplicate };
}

/** A document as the apps see it; `mailedAt` (the mail's own date) where the caller read it. */
export function toFinanceDocument(row: FinanceDocumentRow, mailedAt?: string | null): FinanceDocument {
  return {
    id: row.id,
    sha256: row.sha256,
    size: row.size,
    mediaType: row.mediaType.slice(0, 100),
    name: row.originalName.slice(0, 255),
    source: row.firstSource,
    receivedAt: row.receivedAt.toISOString(),
    pageCount: row.pageCount,
    ...(mailedAt !== undefined ? { mailedAt } : {}),
  };
}
