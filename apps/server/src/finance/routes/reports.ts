/**
 * Finance's report routes (docs/architecture/finance.md): trial balance, ledger, open items, the VAT return, the
 * comparison with the accountant's figures, and the CSV export. A later part's: they answer `not_built` until then.
 */
import { api } from '@whombat/core';
import type { RouteDef } from '../../routes/define';
import { financeNotBuilt } from '../module';

const F = api.finance;

export const financeReportRoutes: RouteDef[] = [
  financeNotBuilt(F.reportsTrialBalance),
  financeNotBuilt(F.reportsLedger),
  financeNotBuilt(F.reportsOpenItems),
  financeNotBuilt(F.reportsVat),
  financeNotBuilt(F.reportsComparison),
  financeNotBuilt(F.differencesExplain),
  financeNotBuilt(F.referenceSetVat),
  financeNotBuilt(F.exportsCsv),
];
