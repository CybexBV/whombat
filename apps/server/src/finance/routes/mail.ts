/**
 * Finance's mail routes (docs/architecture/finance.md): the mail folders Finance reads invoices from. A later part's:
 * they answer `not_built` until then.
 */
import { api } from '@whombat/core';
import type { RouteDef } from '../../routes/define';
import { financeNotBuilt } from '../module';

const F = api.finance;

export const financeMailRoutes: RouteDef[] = [
  financeNotBuilt(F.mailSourcesList),
  financeNotBuilt(F.mailSourcesFolders),
  financeNotBuilt(F.mailSourcesUpsert),
  financeNotBuilt(F.mailSourcesRemove),
  financeNotBuilt(F.mailSourcesBackfill),
];
