/**
 * Finance's bank routes (docs/architecture/finance.md): statements, their lines and what is done with a line. A later
 * part's: they answer `not_built` until then.
 */
import { api } from '@whombat/core';
import type { RouteDef } from '../../routes/define';
import { financeNotBuilt } from '../module';

const F = api.finance;

export const financeBankRoutes: RouteDef[] = [
  financeNotBuilt(F.bankStatements),
  financeNotBuilt(F.bankLines),
  financeNotBuilt(F.bankAct),
];
