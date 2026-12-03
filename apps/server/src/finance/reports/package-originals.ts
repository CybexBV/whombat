/**
 * Originals & evidence-link resolution for Finance's period package (`package.ts`).
 *
 * Collects every archived document belonging to an administration for `[from, to]` inside one snapshot:
 * 1. Live non-duplicate, non-set-aside dossiers of the administration whose document day falls in `[from, to]`.
 * 2. Every document cited as evidence by journal entries dated in `[from, to]` (directly on `finance_lines`,
 *    through the entry's posting/proposal dossier, through a bank line's statement, or through `entry.import_id`),
 *    so every document referenced in `reports/journal.csv` is present in `originals/`.
 * 3. Bank statements overlapping `[from, to]` and completed imports covering `[from, to]`.
 *
 * Places each document once in its folder (`purchases`, `sales`, `receipts`, `other`, `imports`, matching
 * `shelf.ts`), assigns a deterministic collision-free path under `originals/<folder>/`, and records full
 * evidence links and source provenance for `originals/evidence.csv` and `manifest.json`.
 */
import {
  type DossierKind,
  type DossierStatus,
  type FinanceArchiveFolder,
  type FinanceDate,
  toCsv,
} from '@whombat/core';
import type { FinancePackageEvidence, FinancePackageFileSource } from '@whombat/core/contracts';
import { and, asc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeImports,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { dayIn } from '../dates';
import type { AdministrationRow } from '../views';

type Reader = Db | Tx;

const FOLDER_ORDER: readonly FinanceArchiveFolder[] = ['purchases', 'sales', 'receipts', 'other', 'imports'];

export interface PackagedOriginalPlan {
  documentId: string;
  archivePath: string;
  originalName: string;
  mediaType: string;
  originalSha256: string;
  originalSize: number;
  firstSource: 'upload' | 'mail' | 'import';
  receivedAt: string;
  folder: FinanceArchiveFolder;
  day: FinanceDate;
  packagePath: string;
  sources: Extract<FinancePackageFileSource, { kind: 'archive_document' }>['sources'];
  evidence: FinancePackageEvidence;
}

export interface PackagedOriginalOutcome {
  plan: PackagedOriginalPlan;
  packagedSha256: string;
  packagedSize: number;
  exifStripped: boolean;
}

function dossierFolder(kind: string, status: string): FinanceArchiveFolder {
  if (status === 'not_invoice' || kind === 'other') return 'other';
  if (kind === 'purchase_invoice' || kind === 'purchase_credit_note') return 'purchases';
  if (kind === 'sales_invoice' || kind === 'sales_credit_note') return 'sales';
  if (kind === 'receipt') return 'receipts';
  return 'other';
}

function folderRank(folder: FinanceArchiveFolder): number {
  const i = FOLDER_ORDER.indexOf(folder);
  return i >= 0 ? i : FOLDER_ORDER.length;
}

/** Sanitizes an original file name into a safe single path segment preserving its extension. */
export function sanitizeFileName(raw: string): string {
  const base = raw
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/[\p{Cc}<>:"|?*]/gu, '_')
    .replace(/^\.+/, '')
    .trim();
  const clean = (base || 'document').replace(/\s+/g, ' ');
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf('.');
  if (dot > 0 && clean.length - dot <= 16) {
    const ext = clean.slice(dot);
    return `${clean.slice(0, 120 - ext.length)}${ext}`;
  }
  return clean.slice(0, 120);
}

function withCollisionSuffix(name: string, docId: string): string {
  const suffix = docId.replace(/^fdc_/, '').slice(0, 8) || docId.slice(-8);
  const dot = name.lastIndexOf('.');
  if (dot > 0 && name.length - dot <= 16) {
    return `${name.slice(0, dot)}_${suffix}${name.slice(dot)}`;
  }
  return `${name}_${suffix}`;
}

interface EntryLink {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  link: 'line' | 'dossier' | 'bank_statement' | 'import';
}

/**
 * Loads all original documents for `admin` in `[from, to]` along with their folder placement,
 * source provenance and evidence links. Runs inside the caller's snapshot transaction.
 */
export async function loadPackageOriginals(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  subPeriods: readonly string[],
  timeZone: string,
): Promise<PackagedOriginalPlan[]> {
  const subPeriodSet = new Set(subPeriods);

  // 1. Live non-duplicate, non-set-aside dossiers of this administration.
  const allDossierDocs = await db
    .select({
      documentId: financeDossierDocuments.documentId,
      role: financeDossierDocuments.role,
      dossierId: financeDossiers.id,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      fields: financeDossiers.fields,
      relatedDossierId: financeDossiers.relatedDossierId,
      counterpartyName: financeCounterparties.name,
      receivedAt: financeDocuments.receivedAt,
    })
    .from(financeDossierDocuments)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossierDocuments.burrowId, burrowId),
        eq(financeDossiers.adminId, admin.id),
        ne(financeDossiers.status, 'duplicate'),
        sql`not (${financeDossiers.status} = 'not_invoice' and ${financeDossiers.setAsideAt} is not null)`,
      ),
    );

  const dossiersByDoc = new Map<string, FinancePackageEvidence['dossiers']>();
  const dossiersById = new Map<string, (typeof allDossierDocs)[number][]>();
  const dossierDocMeta = new Map<string, { folder: FinanceArchiveFolder; day: FinanceDate }>();
  const includedDocIds = new Set<string>();

  for (const row of allDossierDocs) {
    const issueDate =
      typeof row.fields?.issueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.fields.issueDate)
        ? row.fields.issueDate
        : null;
    const day = issueDate ?? dayIn(row.receivedAt, timeZone);
    const folder = dossierFolder(row.kind, row.status);
    const party =
      row.counterpartyName ??
      (row.kind.startsWith('sales')
        ? (row.fields?.buyer?.name ?? null)
        : (row.fields?.supplier?.name ?? null));

    const entry = {
      dossierId: row.dossierId,
      kind: row.kind as DossierKind,
      status: row.status as DossierStatus,
      role: row.role,
      counterpartyName: party?.slice(0, 200) ?? null,
      invoiceNumber: row.fields?.invoiceNumber?.slice(0, 80) ?? null,
      issueDate,
      relatedDossierId: row.relatedDossierId,
    };
    const list = dossiersByDoc.get(row.documentId) ?? [];
    list.push(entry);
    dossiersByDoc.set(row.documentId, list);

    const byId = dossiersById.get(row.dossierId) ?? [];
    byId.push(row);
    dossiersById.set(row.dossierId, byId);

    const prev = dossierDocMeta.get(row.documentId);
    if (!prev || folderRank(folder) < folderRank(prev.folder) || (folder === prev.folder && day < prev.day)) {
      dossierDocMeta.set(row.documentId, { folder, day });
    }

    if (day >= from && day <= to) {
      includedDocIds.add(row.documentId);
    }
  }

  // 2. Journal entries in `[from, to]` and every evidence document they link to.
  const entriesInRange = await db
    .select({
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      importId: financeEntries.importId,
      dossierId: financeProposals.dossierId,
    })
    .from(financeEntries)
    .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .leftJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(
      and(
        eq(financeEntries.adminId, admin.id),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
      ),
    )
    .orderBy(asc(financeEntries.number));

  const entryIds = entriesInRange.map((e) => e.entryId);
  const entryMetaById = new Map(entriesInRange.map((e) => [e.entryId, e]));
  const entriesByDoc = new Map<string, EntryLink[]>();

  const addEntryLink = (docId: string, link: EntryLink) => {
    includedDocIds.add(docId);
    const list = entriesByDoc.get(docId) ?? [];
    if (!list.some((x) => x.entryId === link.entryId && x.link === link.link)) {
      list.push(link);
      entriesByDoc.set(docId, list);
    }
  };

  // Dossier documents linked via entry -> posting -> proposal -> dossier.
  const entryImportIds = new Set<string>();
  for (const e of entriesInRange) {
    if (e.dossierId) {
      for (const dd of dossiersById.get(e.dossierId) ?? []) {
        addEntryLink(dd.documentId, {
          entryId: e.entryId,
          entryNumber: e.entryNumber,
          entryDate: e.entryDate,
          link: 'dossier',
        });
      }
    }
    if (e.importId) entryImportIds.add(e.importId);
  }

  // Direct line document links and bank-line statement links.
  if (entryIds.length > 0) {
    const lineEvidence = await db
      .select({
        entryId: financeLines.entryId,
        documentId: financeLines.documentId,
        bankLineId: financeLines.bankLineId,
        statementDocId: financeBankStatements.documentId,
      })
      .from(financeLines)
      .leftJoin(financeBankLines, eq(financeBankLines.id, financeLines.bankLineId))
      .leftJoin(financeBankStatements, eq(financeBankStatements.id, financeBankLines.statementId))
      .where(and(eq(financeLines.adminId, admin.id), inArray(financeLines.entryId, entryIds)));

    for (const row of lineEvidence) {
      const e = entryMetaById.get(row.entryId);
      if (!e) continue;
      if (row.documentId) {
        addEntryLink(row.documentId, {
          entryId: e.entryId,
          entryNumber: e.entryNumber,
          entryDate: e.entryDate,
          link: 'line',
        });
      }
      if (row.statementDocId) {
        addEntryLink(row.statementDocId, {
          entryId: e.entryId,
          entryNumber: e.entryNumber,
          entryDate: e.entryDate,
          link: 'bank_statement',
        });
      }
    }
  }

  // 3. Bank statements overlapping `[from, to]`.
  const statements = await db
    .select({
      id: financeBankStatements.id,
      documentId: financeBankStatements.documentId,
      statementRef: financeBankStatements.statementRef,
      fromDate: financeBankStatements.fromDate,
      toDate: financeBankStatements.toDate,
    })
    .from(financeBankStatements)
    .where(
      and(
        eq(financeBankStatements.adminId, admin.id),
        lte(financeBankStatements.fromDate, to),
        gte(financeBankStatements.toDate, from),
      ),
    )
    .orderBy(asc(financeBankStatements.fromDate), asc(financeBankStatements.statementRef));

  const statementsByDoc = new Map<string, FinancePackageEvidence['bankStatements']>();
  for (const s of statements) {
    includedDocIds.add(s.documentId);
    const list = statementsByDoc.get(s.documentId) ?? [];
    list.push({
      statementId: s.id,
      statementRef: s.statementRef,
      fromDate: s.fromDate,
      toDate: s.toDate,
    });
    statementsByDoc.set(s.documentId, list);
  }

  // 4. Completed imports covering `[from, to]` or cited by entries in `[from, to]`.
  const allImports = await db
    .select({
      id: financeImports.id,
      kind: financeImports.kind,
      documentId: financeImports.documentId,
      target: financeImports.target,
      status: financeImports.status,
      preview: financeImports.preview,
      createdAt: financeImports.createdAt,
    })
    .from(financeImports)
    .where(eq(financeImports.adminId, admin.id))
    .orderBy(asc(financeImports.createdAt));

  const importsByDoc = new Map<string, FinancePackageEvidence['imports']>();
  const importDayByDoc = new Map<string, FinanceDate>();

  for (const imp of allImports) {
    const citedByEntry = entryImportIds.has(imp.id);
    const preview = imp.preview as Record<string, unknown> | null;
    const pFrom =
      typeof preview?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(preview.from) ? preview.from : null;
    const pTo = typeof preview?.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(preview.to) ? preview.to : null;
    const pPeriod = typeof preview?.period === 'string' ? preview.period : null;
    const createdDay = dayIn(imp.createdAt, timeZone);

    const overlapsSpan = pFrom && pTo ? pFrom <= to && pTo >= from : false;
    const matchesPeriod = pPeriod ? subPeriodSet.has(pPeriod) : false;
    const matchesStartDate =
      (imp.kind === 'opening_csv' || imp.kind === 'xaf') &&
      imp.target === 'books' &&
      admin.startDate >= from &&
      admin.startDate <= to;
    const matchesCreated = !pFrom && !pTo && !pPeriod && createdDay >= from && createdDay <= to;

    const inPeriod =
      citedByEntry ||
      (imp.status === 'done' && (overlapsSpan || matchesPeriod || matchesStartDate || matchesCreated));
    if (!inPeriod) continue;

    includedDocIds.add(imp.documentId);
    const list = importsByDoc.get(imp.documentId) ?? [];
    list.push({ importId: imp.id, kind: imp.kind, target: imp.target });
    importsByDoc.set(imp.documentId, list);
    const impDay = pFrom && pFrom >= from && pFrom <= to ? pFrom : createdDay;
    if (!importDayByDoc.has(imp.documentId)) importDayByDoc.set(imp.documentId, impDay);

    if (citedByEntry) {
      for (const e of entriesInRange) {
        if (e.importId === imp.id) {
          addEntryLink(imp.documentId, {
            entryId: e.entryId,
            entryNumber: e.entryNumber,
            entryDate: e.entryDate,
            link: 'import',
          });
        }
      }
    }
  }

  if (includedDocIds.size === 0) return [];

  const docIds = [...includedDocIds];
  const [docRows, sourceRows] = await Promise.all([
    db
      .select()
      .from(financeDocuments)
      .where(and(eq(financeDocuments.burrowId, burrowId), inArray(financeDocuments.id, docIds))),
    db
      .select({
        documentId: financeDocumentSources.documentId,
        source: financeDocumentSources.source,
        sourceRef: financeDocumentSources.sourceRef,
        seenAt: financeDocumentSources.seenAt,
      })
      .from(financeDocumentSources)
      .where(
        and(
          eq(financeDocumentSources.burrowId, burrowId),
          inArray(financeDocumentSources.documentId, docIds),
        ),
      )
      .orderBy(asc(financeDocumentSources.seenAt)),
  ]);

  const sourcesByDoc = new Map<
    string,
    Extract<FinancePackageFileSource, { kind: 'archive_document' }>['sources']
  >();
  for (const s of sourceRows) {
    const ref = s.sourceRef as Record<string, unknown> | null;
    const name = typeof ref?.name === 'string' ? ref.name.slice(0, 255) : null;
    const list = sourcesByDoc.get(s.documentId) ?? [];
    list.push({ source: s.source, name, seenAt: s.seenAt.toISOString() });
    sourcesByDoc.set(s.documentId, list);
  }

  // Build sortable plans before assigning collision-free file names.
  const draftPlans = docRows.map((doc) => {
    const dMeta = dossierDocMeta.get(doc.id);
    const folder: FinanceArchiveFolder = dMeta?.folder ?? 'imports';
    const receivedDay = dayIn(doc.receivedAt, timeZone);
    const stmtDay = statementsByDoc.get(doc.id)?.[0]?.fromDate ?? null;
    const day: FinanceDate = dMeta?.day ?? stmtDay ?? importDayByDoc.get(doc.id) ?? receivedDay;
    const entries = (entriesByDoc.get(doc.id) ?? []).sort(
      (a, b) => a.entryNumber - b.entryNumber || a.link.localeCompare(b.link),
    );
    const dossiers = (dossiersByDoc.get(doc.id) ?? []).sort((a, b) => a.dossierId.localeCompare(b.dossierId));
    return {
      documentId: doc.id,
      archivePath: doc.path,
      originalName: doc.originalName,
      mediaType: doc.mediaType,
      originalSha256: doc.sha256,
      originalSize: doc.size,
      firstSource: doc.firstSource,
      receivedAt: doc.receivedAt.toISOString(),
      folder,
      day,
      sources: sourcesByDoc.get(doc.id) ?? [],
      evidence: {
        dossiers,
        entries,
        imports: importsByDoc.get(doc.id) ?? [],
        bankStatements: statementsByDoc.get(doc.id) ?? [],
      },
    };
  });

  draftPlans.sort(
    (a, b) =>
      folderRank(a.folder) - folderRank(b.folder) ||
      a.day.localeCompare(b.day) ||
      a.originalName.localeCompare(b.originalName) ||
      a.documentId.localeCompare(b.documentId),
  );

  // Assign deterministic, collision-free ZIP paths under `originals/<folder>/`.
  const usedPaths = new Set<string>();
  return draftPlans.map((p) => {
    const baseName = `${p.day}_${sanitizeFileName(p.originalName)}`;
    let candidate = `originals/${p.folder}/${baseName}`;
    if (usedPaths.has(candidate.toLowerCase())) {
      candidate = `originals/${p.folder}/${withCollisionSuffix(baseName, p.documentId)}`;
    }
    let bump = 2;
    while (usedPaths.has(candidate.toLowerCase())) {
      candidate = `originals/${p.folder}/${withCollisionSuffix(baseName, `${p.documentId}_${bump++}`)}`;
    }
    usedPaths.add(candidate.toLowerCase());
    return { ...p, packagePath: candidate };
  });
}

/** Formats `originals/evidence.csv` linking every packaged original to its dossiers, entries, imports and hashes. */
export function formatEvidenceCsv(outcomes: readonly PackagedOriginalOutcome[]): string {
  const header = [
    'package path',
    'folder',
    'document id',
    'original name',
    'media type',
    'date',
    'dossier ids',
    'dossier kinds',
    'dossier statuses',
    'document roles',
    'counterparties',
    'invoice numbers',
    'entry numbers',
    'entry ids',
    'import ids',
    'statement refs',
    'first source',
    'exif stripped',
    'original sha256',
    'packaged sha256',
  ];
  const rows = outcomes.map(({ plan, packagedSha256, exifStripped }) => {
    const uniq = (values: readonly (string | null | undefined)[]) =>
      [...new Set(values.filter((v): v is string => Boolean(v)))].join('; ');
    return [
      plan.packagePath,
      plan.folder,
      plan.documentId,
      plan.originalName,
      plan.mediaType,
      plan.day,
      uniq(plan.evidence.dossiers.map((d) => d.dossierId)),
      uniq(plan.evidence.dossiers.map((d) => d.kind)),
      uniq(plan.evidence.dossiers.map((d) => d.status)),
      uniq(plan.evidence.dossiers.map((d) => d.role)),
      uniq(plan.evidence.dossiers.map((d) => d.counterpartyName)),
      uniq(plan.evidence.dossiers.map((d) => d.invoiceNumber)),
      uniq(plan.evidence.entries.map((e) => String(e.entryNumber))),
      uniq(plan.evidence.entries.map((e) => e.entryId)),
      uniq(plan.evidence.imports.map((i) => `${i.importId} (${i.kind})`)),
      uniq(plan.evidence.bankStatements.map((s) => s.statementRef)),
      plan.firstSource,
      exifStripped ? 'yes' : 'no',
      plan.originalSha256,
      packagedSha256,
    ];
  });
  return toCsv([header, ...rows]);
}
