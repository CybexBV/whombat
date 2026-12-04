/**
 * What Finance leaves alone (docs/architecture/finance.md, "Mail intake"): mail it reads but doesn't keep. The mail
 * intake asks before it stores a document, so what it leaves alone never enters the archive; reading a stored document
 * into a dossier asks again, for one stored before the answer changed.
 *
 * - An **unknown document**: from the inbox or all received mail (where invoices come mixed with everything else), its
 *   text doesn't read like an invoice (terms, a ticket, a letter, also from a supplier Finance knows), or it can't be
 *   read at all (a scan) and nothing from its sender was kept before. An upload, mail in a label or folder of the
 *   owner's own and a UBL file Finance could read are always kept.
 * - A **private invoice**: by mail, from a supplier the owner said sent them a private invoice, and naming none of the
 *   businesses the mail source is for (routing finds nothing of theirs on it, or only another company's ids). One that
 *   names a business, even weakly, still comes in. One sent only to a business's address, which that business lets
 *   decide, stays private: the owner said so of this supplier, which is more particular than an address.
 */
import type { DossierKind, FinanceMailSource, InvoiceFields, JsonObject } from '@whombat/core';
import { mailFolderKind, ourParty, readsLikeInvoice } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeCounterparties,
  financeDocumentSources,
  financeDossierDocuments,
  financeDossiers,
} from '../../db/schema/index';
import { findCounterparty } from '../counterparties';
import { kindAndRouting, routingAdministrations } from '../routing/facts';

type Reader = Pick<Db | Tx, 'select'>;
export type SourceRow = { source: string; sourceRef: JsonObject };

/** What reading a document gave, as far as leaving it alone goes. */
export interface ReadFacts {
  format: 'ubl' | 'pdf' | 'image' | 'other';
  /** Null when nothing could be read (a scan, a broken or locked file). */
  fields: InvoiceFields | null;
  pages: readonly string[];
}

/**
 * A document's source as the mail intake stores it, as far as leaving alone and routing read it: mail from that folder,
 * that sender, for those businesses.
 */
export function mailSourceRow(
  folder: { provider: string; folderId: string; adminIds: readonly string[] },
  sender: string | null,
): SourceRow {
  return {
    source: 'mail',
    sourceRef: {
      provider: folder.provider,
      folderId: folder.folderId,
      sender,
      adminIds: [...folder.adminIds],
    },
  };
}

/** A source that is mail from the inbox or all received mail, where invoices come mixed with everything else. */
export function fromAllMail(s: SourceRow): boolean {
  const { provider, folderId } = s.sourceRef;
  return (
    s.source === 'mail' &&
    typeof provider === 'string' &&
    typeof folderId === 'string' &&
    mailFolderKind(provider as FinanceMailSource['provider'], folderId) !== null
  );
}

/** The mail senders a document's sources name (lower case). */
export function sendersOf(sources: readonly SourceRow[]): string[] {
  const out = new Set<string>();
  for (const s of sources)
    if (s.source === 'mail' && typeof s.sourceRef.sender === 'string' && s.sourceRef.sender)
      out.add(s.sourceRef.sender.toLowerCase());
  return [...out];
}

/** Why Finance leaves a document alone, or null when it keeps it. */
export type LeftAlone = 'unknown' | 'private' | null;

/** Whether Finance leaves this document alone, and why. */
export async function leavesAlone(
  db: Reader,
  burrowId: string,
  sources: readonly SourceRow[],
  read: ReadFacts,
): Promise<LeftAlone> {
  if (await unknownDocument(db, burrowId, sources, read)) return 'unknown';
  if (read.fields && (await privateInvoice(db, burrowId, sources, read.fields))) return 'private';
  return null;
}

/**
 * Whether a document is unknown (see the header): only from the inbox or all received mail. Text that doesn't read like
 * an invoice says enough, whoever sent it: a supplier's terms come with every invoice of theirs. A document without
 * text can't tell, so it is kept only from a sender Finance kept something from before.
 */
export async function unknownDocument(
  db: Reader,
  burrowId: string,
  sources: readonly SourceRow[],
  read: ReadFacts,
): Promise<boolean> {
  if (sources.length === 0 || !sources.every(fromAllMail)) return false;
  if (read.fields) return read.format !== 'ubl' && !readsLikeInvoice(read.fields, read.pages);
  return !(await knownSender(db, burrowId, sendersOf(sources)));
}

/**
 * Whether Finance kept a document from one of these senders before: one in a dossier that isn't “not an invoice”
 * (the owner's reopen of one put aside makes its sender one).
 */
export async function knownSender(
  db: Reader,
  burrowId: string,
  senders: readonly string[],
): Promise<boolean> {
  if (senders.length === 0) return false;
  const [hit] = await db
    .select({ one: sql`1` })
    .from(financeDocumentSources)
    .innerJoin(
      financeDossierDocuments,
      eq(financeDossierDocuments.documentId, financeDocumentSources.documentId),
    )
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .where(
      and(
        eq(financeDocumentSources.burrowId, burrowId),
        eq(financeDocumentSources.source, 'mail'),
        inArray(sql<string>`lower(${financeDocumentSources.sourceRef}->>'sender')`, [...senders]),
        ne(financeDossiers.status, 'not_invoice'),
      ),
    )
    .limit(1);
  return hit !== undefined;
}

/** Whether the owner said of any supplier that it sent them a private invoice (until then nothing is private). */
export async function anyPrivateSupplier(db: Reader, burrowId: string): Promise<boolean> {
  const [hit] = await db
    .select({ one: sql`1` })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.burrowId, burrowId), isNotNull(financeCounterparties.privateAt)))
    .limit(1);
  return hit !== undefined;
}

/** The kinds a private invoice can be: what the owner buys, or a document whose kind couldn't be told. */
function bought(kind: DossierKind): boolean {
  return kind === 'other' || ourParty(kind) === 'buyer';
}

/**
 * Whether a document by mail is a private invoice (see the header). Only mail: what the owner uploads, they meant for
 * Finance. Every source must be mail, so the same file uploaded too is kept.
 */
export async function privateInvoice(
  db: Reader,
  burrowId: string,
  sources: readonly SourceRow[],
  fields: InvoiceFields,
): Promise<boolean> {
  if (sources.length === 0 || !sources.every((s) => s.source === 'mail')) return false;
  const supplier = fields.supplier;
  if (!supplier.name?.trim() && !supplier.vatId && !supplier.registrationId && !supplier.iban) return false;
  const admins = await routingAdministrations(db, burrowId);
  const { kind, routing } = kindAndRouting(fields, admins, sources);
  if (!bought(kind)) return false;
  const nothingNamed =
    (routing.decision === 'ask' && (routing.reason === 'no_evidence' || routing.reason === 'not_ours')) ||
    (routing.decision === 'assigned' && routing.rule === 'buyer_address');
  if (!nothingNamed) return false;
  const found = await findCounterparty(db, burrowId, {
    name: supplier.name?.trim() ?? '',
    vatId: supplier.vatId,
    registrationId: supplier.registrationId,
    iban: supplier.iban,
    country: supplier.address?.country ?? null,
  });
  return found?.privateAt != null;
}
