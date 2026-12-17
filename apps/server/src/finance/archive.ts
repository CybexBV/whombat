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
import { and, eq, inArray, sql } from 'drizzle-orm';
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

/**
 * Stores a batch of staged documents in one command step: takes all advisory locks in sorted key order in one query,
 * commits distinct staged files to disk in parallel, batch-inserts new `finance_documents` and
 * `finance_document_sources`, then emits `finance.document_stored` and schedules handlers identically to
 * `storeDocument`.
 */
export async function storeDocuments(
  tx: Tx,
  ctx: ApplyContext,
  items: readonly { staged: StagedDocument; source: DocumentSource }[],
): Promise<{ document: FinanceDocumentRow; duplicate: boolean }[]> {
  if (items.length === 0) return [];
  if (items.length === 1) {
    const only = items[0] as { staged: StagedDocument; source: DocumentSource };
    return [await storeDocument(tx, ctx, only.staged, only.source)];
  }
  const archive = financeArchive(ctx.services);
  const keyed = items.map((item) => ({
    ...item,
    sha256: item.staged.staged.sha256,
    key: blobKey(item.staged.staged.sha256),
  }));
  const distinctKeys = [...new Set(keyed.map((i) => i.key))].sort();
  const keyValues = sql.join(
    distinctKeys.map((k) => sql`${k}`),
    sql`, `,
  );
  // Single lock query in sorted key order avoids deadlocks and keeps pipeline's ChainCursor warm across emits below.
  await tx.execute(
    sql`select pg_advisory_xact_lock(${FINANCE_ARCHIVE_LOCK}::int, hashtext(k)) from unnest(array[${keyValues}]::text[]) as k`,
  );

  // Commit one staged blob per distinct key in parallel (coalesces directory fsync latency); discard intra-batch dupes.
  const firstByKey = new Set<string>();
  await Promise.all(
    keyed.map((item) => {
      if (firstByKey.has(item.key)) return archive.files.discard(item.staged.staged);
      firstByKey.add(item.key);
      return archive.files.commit(item.staged.staged, item.key);
    }),
  );

  const distinctShas = [...new Set(keyed.map((i) => i.sha256))];
  const existing = await tx
    .select()
    .from(financeDocuments)
    .where(and(eq(financeDocuments.burrowId, ctx.burrow.id), inArray(financeDocuments.sha256, distinctShas)));
  const bySha = new Map<string, FinanceDocumentRow>(existing.map((d) => [d.sha256, d]));
  const already = new Set(bySha.keys());

  const toInsert: (typeof financeDocuments.$inferInsert)[] = [];
  const queuedSha = new Set<string>();
  for (const item of keyed) {
    if (bySha.has(item.sha256) || queuedSha.has(item.sha256)) continue;
    queuedSha.add(item.sha256);
    toInsert.push({
      id: newId('financeDocument'),
      burrowId: ctx.burrow.id,
      sha256: item.sha256,
      size: item.staged.staged.size,
      mediaType: item.staged.mediaType,
      originalName: item.staged.name,
      path: item.key,
      firstSource: item.source.kind,
      receivedAt: ctx.now,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
  }
  if (toInsert.length > 0) {
    const inserted = await tx.insert(financeDocuments).values(toInsert).returning();
    for (const doc of inserted) bySha.set(doc.sha256, doc);
  }

  const results: { document: FinanceDocumentRow; duplicate: boolean }[] = [];
  const sources: (typeof financeDocumentSources.$inferInsert)[] = [];
  for (const item of keyed) {
    const document = bySha.get(item.sha256);
    if (!document) throw new Error('finance document not stored');
    const duplicate = already.has(item.sha256);
    already.add(item.sha256);
    results.push({ document, duplicate });
    sources.push({
      burrowId: ctx.burrow.id,
      documentId: document.id,
      source: item.source.kind,
      sourceRef: { ...item.source.ref, name: item.staged.name },
      seenAt: ctx.now,
    });
  }
  await tx.insert(financeDocumentSources).values(sources);

  const services = ctx.services;
  for (let i = 0; i < keyed.length; i++) {
    const item = keyed[i] as (typeof keyed)[number];
    const { document, duplicate } = results[i] as { document: FinanceDocumentRow; duplicate: boolean };
    await ctx.emit({
      type: 'finance.document_stored',
      kind: 'System',
      text: null,
      where: null,
      payload: { documentId: document.id, duplicate, source: item.source.kind },
    });
    if (storedHandlers.size > 0) {
      const event: FinanceDocumentStoredEvent = {
        burrowId: ctx.burrow.id,
        documentId: document.id,
        duplicate,
        source: item.source,
      };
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
    }
  }
  return results;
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
