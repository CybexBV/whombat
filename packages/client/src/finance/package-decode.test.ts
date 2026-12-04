/**
 * Contract and backward-compatibility decode tests for Finance's period package (`FINANCE_PERIOD_PACKAGE_MINOR`):
 * - Validates `PackagePeriodKey`, `FinancePackageQuery` and `FinancePackageManifest` (including the reserved
 *   `vat_filing` section and future `vat_filing` files);
 * - Confirms forward-tolerant decoding of future manifest sections/fields via `decodeForUi`;
 * - Confirms that `finance.exportsPackage` is an export-only read op absent from assistant settings and MCP
 *   `finance_report`, and that previous minor (`FINANCE_ANSWERS_MINOR`) report answers stay 100% compatible.
 */
import { newId } from '@whombat/core';
import {
  api,
  FinancePackageManifest,
  FinancePackageQuery,
  MCP_TOOLS,
  PackagePeriodKey,
} from '@whombat/core/contracts';
import {
  API_OPERATIONS,
  assistantSetting,
  FINANCE_ANSWERS_MINOR,
  FINANCE_PERIOD_PACKAGE_MINOR,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { decodeForUi } from '../tolerant';

describe('Finance period package contracts', () => {
  it('accepts quarters and years only in PackagePeriodKey and FinancePackageQuery', () => {
    const adminId = newId('financeAdministration');
    expect(PackagePeriodKey.safeParse('2027-Q1').success).toBe(true);
    expect(PackagePeriodKey.safeParse('2027-Q4').success).toBe(true);
    expect(PackagePeriodKey.safeParse('2027').success).toBe(true);
    expect(PackagePeriodKey.safeParse('2027-01').success).toBe(false);
    expect(PackagePeriodKey.safeParse('2027-Q5').success).toBe(false);
    expect(PackagePeriodKey.safeParse('2027-Q0').success).toBe(false);
    expect(FinancePackageQuery.parse({ administrationId: adminId, period: '2027-Q2' })).toEqual({
      administrationId: adminId,
      period: '2027-Q2',
    });
  });

  it('registers finance.exportsPackage as a non-mutating export op outside MCP finance_report', () => {
    expect(FINANCE_PERIOD_PACKAGE_MINOR).toBeGreaterThan(FINANCE_ANSWERS_MINOR);
    expect(SESSION_PROTOCOL.minor).toBeGreaterThanOrEqual(FINANCE_PERIOD_PACKAGE_MINOR);
    const spec = API_OPERATIONS.get(api.finance.exportsPackage.id);
    expect(spec?.mutating).toBe(false);
    expect(spec?.transfer).toBe('export');
    expect(spec?.exportable).toBe(true);
    expect(assistantSetting(api.finance.exportsPackage.id).access).toBe('none');
    // Assistant's `finance_report` must not gain a `package` kind (files belong to the owner's ZIP download).
    const mcpReport = MCP_TOOLS.finance_report.input.safeParse({
      administrationId: newId('financeAdministration'),
      report: 'package',
    });
    expect(mcpReport.success).toBe(false);
  });

  it('parses a period package manifest and tolerates future item-14 fields cleanly', () => {
    const adminId = newId('financeAdministration');
    const docId = newId('financeDocument');
    const dossierId = newId('financeDossier');
    const entryId = newId('financeEntry');
    const sha = 'a'.repeat(64);
    const origSha = 'b'.repeat(64);

    const manifest = {
      schemaVersion: 1 as const,
      generatedAt: '2027-04-02T09:00:00.000Z',
      period: '2027-Q1',
      periodKind: 'quarter' as const,
      range: { from: '2027-01-01', to: '2027-03-31' },
      asOf: '2027-04-02',
      partial: false,
      administration: {
        id: adminId,
        name: 'Holding',
        legalName: 'Voorbeeld Holding B.V.',
        legalForm: 'B.V.',
        formKind: 'bv' as const,
        vatFiling: 'returns' as const,
        vatCashScheme: false,
        baseCurrency: 'EUR',
        fiscalYearStartMonth: 1,
        startDate: '2027-01-01',
        vatPeriod: 'quarter' as const,
        officialFiler: 'accountant' as const,
      },
      sections: {
        reports: { included: true, fileCount: 6 },
        accountant: { included: true, fileCount: 2 },
        originals: { included: true, fileCount: 2 },
        vat_filing: {
          included: false,
          fileCount: 0,
          note: 'Reserved for VAT return filing and settlement records.',
        },
      },
      summary: {
        files: 10,
        originals: 1,
        exifStrippedPhotos: 1,
        accountantItems: 2,
        openDifferences: 1,
        explainedDifferences: 1,
        omittedFiles: 0,
      },
      files: [
        {
          path: 'originals/receipts/2027-01-12_lunch.jpg',
          section: 'originals' as const,
          mediaType: 'image/jpeg',
          size: 1200,
          sha256: sha,
          originalSha256: origSha,
          exifStripped: true,
          source: {
            kind: 'archive_document' as const,
            documentId: docId,
            originalName: 'lunch.jpg',
            folder: 'receipts' as const,
            day: '2027-01-12',
            firstSource: 'upload' as const,
            receivedAt: '2027-01-12T12:00:00.000Z',
            sources: [{ source: 'upload' as const, name: 'lunch.jpg', seenAt: '2027-01-12T12:00:00.000Z' }],
          },
          evidence: {
            dossiers: [
              {
                dossierId,
                kind: 'receipt' as const,
                status: 'booked' as const,
                role: 'original' as const,
                counterpartyName: 'Bakkerij Voorbeeld',
                invoiceNumber: null,
                issueDate: '2027-01-12',
                relatedDossierId: null,
              },
            ],
            entries: [
              {
                entryId,
                entryNumber: 7,
                entryDate: '2027-01-12',
                link: 'dossier' as const,
              },
            ],
            imports: [],
            bankStatements: [],
          },
        },
      ],
      omitted: [],
    };

    expect(FinancePackageManifest.parse(manifest)).toEqual(manifest);
    // Forward-tolerant decoding strips extra fields a future release (e.g. item 14) may add.
    const withFutureExtra = { ...manifest, vatFilingMetadata: { filedAt: '2027-04-20' } };
    const decoded = decodeForUi(FinancePackageManifest, withFutureExtra);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.data.period).toBe('2027-Q1');

    // What was left out says why, and differences name the periods still waiting on an import.
    const leftOut = {
      ...manifest,
      files: [
        {
          path: 'accountant/differences.csv',
          section: 'accountant' as const,
          mediaType: 'text/csv; charset=utf-8',
          size: 10,
          sha256: sha,
          source: {
            kind: 'differences' as const,
            period: '2027-Q1',
            subPeriods: ['2027-01'],
            waitingPeriods: ['2027-Q1'],
          },
        },
      ],
      omitted: (['missing_file', 'unreadable', 'photo_metadata'] as const).map((reason) => ({
        path: `originals/receipts/${reason}.heic`,
        section: 'originals' as const,
        reason,
        documentId: docId,
        message: 'Left out.',
      })),
    };
    expect(FinancePackageManifest.parse(leftOut)).toEqual(leftOut);

    // An original linked only by this business's dossier or booking carries neutral provenance.
    const firstFile = manifest.files[0];
    if (!firstFile) throw new Error('expected first file');
    const neutralOriginal = {
      ...manifest,
      files: [
        {
          ...firstFile,
          source: {
            ...firstFile.source,
            originalName: 'document.pdf',
            firstSource: null,
            receivedAt: null,
            sources: [],
          },
        },
      ],
    };
    expect(FinancePackageManifest.parse(neutralOriginal)).toEqual(neutralOriginal);
  });
});
