/**
 * Finance's import routes (docs/architecture/finance.md, Imports): audit files, opening balances, bank statements,
 * payroll runs and the accountant's VAT return. A preview reads the uploaded file outside any transaction and keeps
 * what it would do; running it hands it to the runner, which commits it in chunks. Owner only (`financeRoute`).
 */
import { api } from '@whombat/core';
import { and, desc, eq, ne } from 'drizzle-orm';
import { financeImports, financePayrollRuns } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { commitAs } from '../../routes/burrows';
import type { RouteDef } from '../../routes/define';
import { statementFiles } from '../bank/camt';
import { BANK_LINK_IMPORT } from '../bank-link/commands';
import {
  financeRunImport,
  financeStoreImportPreview,
  importPeriod,
  outdated,
  sameImport,
} from '../commands/imports';
import { documentBytes, documentOf } from '../imports/document';
import { afterPage, encodePage } from '../imports/paging';
import { previewImport } from '../imports/preview';
import { toFinanceImport, toFinancePayrollRun } from '../imports/views';
import { previewOf } from '../imports/work';
import { financeRoute } from '../module';
import { administrationOf } from '../reads';

const F = api.finance;

export const financeImportRoutes: RouteDef[] = [
  financeRoute(F.importsList, async ({ access, services, query }) => {
    const rows = await services.db
      .select()
      .from(financeImports)
      .where(
        and(
          eq(financeImports.burrowId, access.burrow.id),
          // The bank link's own imports aren't files the owner imported: its Settings section says what it brought.
          ne(financeImports.kind, BANK_LINK_IMPORT),
          ...(query.administrationId ? [eq(financeImports.adminId, query.administrationId)] : []),
          ...(query.kind ? [eq(financeImports.kind, query.kind)] : []),
          ...afterPage(query.cursor, financeImports.createdAt, financeImports.id, (v) => new Date(v)),
        ),
      )
      .orderBy(desc(financeImports.createdAt), desc(financeImports.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      imports: page.map(toFinanceImport),
      nextCursor:
        rows.length > query.limit && last ? encodePage(last.createdAt.toISOString(), last.id) : null,
    };
  }),

  financeRoute(F.importsGet, async ({ access, services, params }) => {
    const [row] = await services.db
      .select()
      .from(financeImports)
      .where(
        and(
          eq(financeImports.id, params.importId),
          eq(financeImports.burrowId, access.burrow.id),
          ne(financeImports.kind, BANK_LINK_IMPORT),
        ),
      );
    if (!row) throw notFound('Import');
    return { import: toFinanceImport(row) };
  }),

  financeRoute(F.importsPreview, async (ctx) => {
    const { access, services, body } = ctx;
    const burrowId = access.burrow.id;
    const admin = await administrationOf(services.db, burrowId, body.administrationId);
    const document = await documentOf(services.db, burrowId, body.documentId);
    const period = importPeriod(body.kind, body.period);
    const [earlier] = await services.db
      .select()
      .from(financeImports)
      .where(
        sameImport({
          adminId: admin.id,
          kind: body.kind,
          documentId: document.id,
          target: body.target,
          period,
        }),
      );
    // The same file into the same place again: the import made of it before (the command checks again in its lock),
    // unless it failed and its business changed since, so its preview is read again.
    if (earlier && earlier.status !== 'previewed' && !(await outdated(services.db, earlier, admin.version)))
      return { import: toFinanceImport(earlier) };
    // Read outside any transaction: parsing a large file must not hold the box's write lock.
    const bytes = await documentBytes(services, document);
    const read = bytes
      ? await previewImport(services.db, {
          burrowId,
          admin,
          kind: body.kind,
          target: body.target,
          documentId: document.id,
          bytes,
          period,
          importId: earlier?.id ?? null,
          files: statementFiles(services, burrowId),
        })
      : { preview: previewOf({ problems: [{ code: 'unreadable', at: null, blocking: true }] }), depends: {} };
    const row = await commitAs(ctx, financeStoreImportPreview, {
      administrationId: admin.id,
      kind: body.kind,
      documentId: document.id,
      target: body.target,
      period,
      preview: read.preview,
      // The business, and the rest the preview read, as it read them: running needs them unchanged.
      basis: admin.version,
      depends: read.depends,
    });
    return { import: toFinanceImport(row) };
  }),

  financeRoute(F.importsRun, async (ctx) => {
    const row = await commitAs(ctx, financeRunImport, { importId: ctx.params.importId });
    return { import: toFinanceImport(row) };
  }),

  financeRoute(F.payrollRuns, async ({ access, services, query }) => {
    const rows = await services.db
      .select()
      .from(financePayrollRuns)
      .where(
        and(
          eq(financePayrollRuns.burrowId, access.burrow.id),
          ...(query.administrationId ? [eq(financePayrollRuns.adminId, query.administrationId)] : []),
          ...afterPage(query.cursor, financePayrollRuns.periodKey, financePayrollRuns.id),
        ),
      )
      .orderBy(desc(financePayrollRuns.periodKey), desc(financePayrollRuns.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      runs: page.map(toFinancePayrollRun),
      nextCursor: rows.length > query.limit && last ? encodePage(last.periodKey, last.id) : null,
    };
  }),
];
