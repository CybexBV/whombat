/**
 * Contracts for Finance's period package for the accountant (`finance.exportsPackage`, from
 * `FINANCE_PERIOD_PACKAGE_MINOR`): a streamed ZIP archive per quarter or fiscal year containing the CSV reports,
 * originals by folder (a photo's copy without its metadata while the archive's original stays as it is), evidence
 * links, "For your accountant", differences and explanations, the VAT returns marked filed in its dates, and
 * `manifest.json`. Kept in its own file so `finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  DossierKind,
  DossierStatus,
  FinanceAdministrationId,
  FinanceDate,
  FinanceDocumentId,
  FinanceDossierId,
  FinanceEntryId,
  FinanceImportId,
  FinanceStatementId,
  FormKind,
  OfficialFiler,
  VatFiling,
  VatPeriod,
} from '../domain/finance.js';
import { BurrowParam, endpoint, QueryBool } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** A quarter (`2027-Q1`) or year (`2027`) period key for an accountant period package. */
export const PackagePeriodKey = z.string().regex(/^\d{4}(-Q[1-4])?$/);
export type PackagePeriodKey = z.infer<typeof PackagePeriodKey>;

/** Query for `finance.exportsPackage`: one administration and one quarter or year. */
export const FinancePackageQuery = z.object({
  administrationId: FinanceAdministrationId,
  period: PackagePeriodKey,
  /**
   * A year as a yearly VAT return counts it, January to December, instead of the fiscal year of the same number (from
   * `FINANCE_MONEY_PICTURE_MINOR`; an older box reads the fiscal year).
   */
  vatYear: QueryBool.optional(),
});
export type FinancePackageQuery = z.infer<typeof FinancePackageQuery>;

/**
 * Top-level sections inside a period package. `vat_filing` holds the VAT returns marked filed in the package's dates:
 * each one's figures as filed, its settlement and payment (from `FINANCE_VAT_FILED_MINOR`).
 */
export const FinancePackageSectionId = z.enum(['reports', 'accountant', 'originals', 'vat_filing', 'icp']);
export type FinancePackageSectionId = z.infer<typeof FinancePackageSectionId>;

/** Where a file inside the period package came from. */
export const FinancePackageFileSource = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('report'),
    report: z.enum(['profit_loss', 'trial_balance', 'journal', 'open_items', 'vat', 'comparison']),
    from: FinanceDate.optional(),
    to: FinanceDate.optional(),
    period: z.string().optional(),
  }),
  z.object({
    kind: z.literal('accountant_list'),
    from: FinanceDate,
    to: FinanceDate,
  }),
  z.object({
    kind: z.literal('differences'),
    period: PackagePeriodKey,
    /** The months, quarters and calendar years inside the package's dates whose differences it holds. */
    subPeriods: z.array(z.string()),
    /** Periods whose accountant's figures were half imported: not compared until the import is done. */
    waitingPeriods: z.array(z.string()).optional(),
  }),
  z.object({
    kind: z.literal('evidence_index'),
    from: FinanceDate,
    to: FinanceDate,
  }),
  z.object({
    kind: z.literal('archive_document'),
    documentId: FinanceDocumentId,
    originalName: z.string(),
    folder: z.enum(['purchases', 'sales', 'receipts', 'other', 'imports']),
    day: FinanceDate,
    firstSource: z.enum(['upload', 'mail', 'import']).nullable(),
    receivedAt: z.string().nullable(),
    sources: z.array(
      z.object({
        source: z.enum(['upload', 'mail', 'import']),
        name: z.string().nullable(),
        seenAt: z.string(),
      }),
    ),
  }),
  z.object({
    kind: z.literal('vat_filing'),
    period: z.string(),
  }),
  z.object({
    kind: z.literal('icp'),
    period: z.string(),
    from: FinanceDate,
    to: FinanceDate,
  }),
  z.object({
    kind: z.literal('eu_kor'),
    period: z.string(),
    from: FinanceDate,
    to: FinanceDate,
  }),
  z.object({
    kind: z.literal('missing_invoices'),
    from: FinanceDate,
    to: FinanceDate,
  }),
]);
export type FinancePackageFileSource = z.infer<typeof FinancePackageFileSource>;

/** Links connecting an original file in the package to dossiers, journal entries, imports and statements. */
export const FinancePackageEvidence = z.object({
  dossiers: z.array(
    z.object({
      dossierId: FinanceDossierId,
      kind: DossierKind,
      status: DossierStatus,
      role: z.enum(['original', 'ubl', 'pdf', 'copy', 'attachment']),
      counterpartyName: z.string().nullable(),
      invoiceNumber: z.string().nullable(),
      issueDate: FinanceDate.nullable(),
      relatedDossierId: FinanceDossierId.nullable(),
    }),
  ),
  entries: z.array(
    z.object({
      entryId: FinanceEntryId,
      entryNumber: z.number().int().min(1),
      entryDate: FinanceDate,
      link: z.enum(['line', 'dossier', 'bank_statement', 'import']),
    }),
  ),
  imports: z.array(
    z.object({
      importId: FinanceImportId,
      kind: z.string(),
      target: z.enum(['books', 'reference']),
    }),
  ),
  bankStatements: z.array(
    z.object({
      statementId: FinanceStatementId,
      statementRef: z.string(),
      fromDate: FinanceDate,
      toDate: FinanceDate,
    }),
  ),
});
export type FinancePackageEvidence = z.infer<typeof FinancePackageEvidence>;

/** One file listed in `manifest.json` (every file in the ZIP except `manifest.json` itself). */
export const FinancePackageManifestFile = z.object({
  path: z.string().min(1),
  section: FinancePackageSectionId,
  mediaType: z.string().min(1),
  size: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  source: FinancePackageFileSource,
  /** For archived originals: sha256 of the untouched original in Finance's archive. */
  originalSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** True when photo EXIF/metadata was stripped from the packaged copy. */
  exifStripped: z.boolean().optional(),
  /** Evidence links for archived originals. */
  evidence: FinancePackageEvidence.optional(),
});
export type FinancePackageManifestFile = z.infer<typeof FinancePackageManifestFile>;

/**
 * A file or report omitted from the package with its structured reason: an original missing from the archive or that
 * can't be read, or a photo whose metadata Whombat can't take out (`photo_metadata`), among them.
 */
export const FinancePackageOmission = z.object({
  path: z.string().min(1),
  section: FinancePackageSectionId,
  reason: z.enum([
    'vat_not_eur',
    'no_retained_earnings',
    'missing_file',
    'unreadable',
    'photo_metadata',
    'too_large',
  ]),
  documentId: FinanceDocumentId.optional(),
  message: z.string().min(1),
});
export type FinancePackageOmission = z.infer<typeof FinancePackageOmission>;

/** Per-section summary in `manifest.json`, with the section's note when it holds nothing. */
export const FinancePackageSectionSummary = z.object({
  included: z.boolean(),
  fileCount: z.number().int().min(0),
  note: z.string().optional(),
});
export type FinancePackageSectionSummary = z.infer<typeof FinancePackageSectionSummary>;

/** The `manifest.json` written at the root of every period package ZIP. */
export const FinancePackageManifest = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  period: PackagePeriodKey,
  periodKind: z.enum(['quarter', 'year']),
  range: z.object({
    from: FinanceDate,
    to: FinanceDate,
  }),
  /** Box calendar date when the package was built. */
  asOf: FinanceDate,
  /** True when the period has not ended yet (`asOf < range.to`). */
  partial: z.boolean(),
  administration: z.object({
    id: FinanceAdministrationId,
    name: z.string(),
    legalName: z.string(),
    legalForm: z.string().nullable(),
    formKind: FormKind.nullable(),
    vatFiling: VatFiling.nullable(),
    vatCashScheme: z.boolean().nullable(),
    baseCurrency: CurrencyCode,
    fiscalYearStartMonth: z.number().int().min(1).max(12),
    startDate: FinanceDate,
    vatPeriod: VatPeriod,
    officialFiler: OfficialFiler,
  }),
  sections: z.record(z.string(), FinancePackageSectionSummary),
  summary: z.object({
    files: z.number().int().min(0),
    originals: z.number().int().min(0),
    exifStrippedPhotos: z.number().int().min(0),
    accountantItems: z.number().int().min(0),
    openDifferences: z.number().int().min(0),
    explainedDifferences: z.number().int().min(0),
    omittedFiles: z.number().int().min(0),
  }),
  files: z.array(FinancePackageManifestFile),
  omitted: z.array(FinancePackageOmission),
});
export type FinancePackageManifest = z.infer<typeof FinancePackageManifest>;

export const financePackageEndpoints = {
  exportsPackage: endpoint({
    id: 'finance.exportsPackage',
    method: 'GET',
    path: `${P}/exports/package`,
    summary:
      'A streamed period package (ZIP) for the accountant: CSV reports, originals by folder with photo EXIF stripped, evidence links, For your accountant, differences and explanations, and manifest.json.',
    params: B,
    query: FinancePackageQuery,
    response: z.unknown(),
    contentType: 'application/zip',
  }),
} as const;
