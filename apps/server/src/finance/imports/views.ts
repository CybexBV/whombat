/** Imports and payroll runs as the apps see them (`@whombat/core` `domain/finance.ts`). Reads only. */
import type { FinanceImport, FinancePayrollRun, ImportKind, ImportSummary } from '@whombat/core';
import type { financeImports, financePayrollRuns } from '../../db/schema/index';

export type ImportRow = typeof financeImports.$inferSelect;
export type PayrollRunRow = typeof financePayrollRuns.$inferSelect;

export function toFinanceImport(row: ImportRow): FinanceImport {
  return {
    id: row.id,
    administrationId: row.adminId,
    kind: row.kind as ImportKind,
    target: row.target,
    status: row.status,
    documentId: row.documentId,
    preview: row.preview ?? null,
    progress: { done: row.progress.done, total: row.progress.total },
    error: row.error
      ? {
          code: row.error.code,
          ...(row.error.problems?.length ? { problems: row.error.problems.slice(0, 200) } : {}),
        }
      : null,
    summary: (row.summary as ImportSummary | null) ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export function toFinancePayrollRun(row: PayrollRunRow): FinancePayrollRun {
  return {
    id: row.id,
    administrationId: row.adminId,
    provider: row.provider,
    runRef: row.runRef,
    period: row.periodKey,
    importId: row.importId,
    proposalId: row.proposalId,
  };
}
