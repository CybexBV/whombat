/**
 * Finance's import routes (docs/architecture/finance.md): audit files, opening balances, bank statements, payroll runs
 * and the accountant's VAT figures, previewed and then run in chunks. A later part's: they answer `not_built` until
 * then.
 */
import { api } from '@whombat/core';
import type { RouteDef } from '../../routes/define';
import { financeNotBuilt } from '../module';

const F = api.finance;

export const financeImportRoutes: RouteDef[] = [
  financeNotBuilt(F.importsList),
  financeNotBuilt(F.importsGet),
  financeNotBuilt(F.importsPreview),
  financeNotBuilt(F.importsRun),
  financeNotBuilt(F.payrollRuns),
];
