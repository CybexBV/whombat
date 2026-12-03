/**
 * Every Finance route, one file per part (`settings`, `documents`, `todo`, `booking`, `bank`, `imports`, `reports`, `mail`).
 * Each is made with `financeRoute` or `financeNotBuilt` (`../module`), so each checks the owner and the switch.
 */
import type { RouteDef } from '../../routes/define';
import { financeReceiptRoutes } from '../receipts/routes';
import { financeBankRoutes } from './bank';
import { financeBookingRoutes } from './booking';
import { financeDocumentRoutes } from './documents';
import { financeImportRoutes } from './imports';
import { financeMailRoutes } from './mail';
import { financePairRoutes } from './pairs';
import { financeReportRoutes } from './reports';
import { financeSettingsRoutes } from './settings';
import { financeTodoRoutes } from './todo';

export const financeRoutes: RouteDef[] = [
  ...financeSettingsRoutes,
  ...financeDocumentRoutes,
  ...financeTodoRoutes,
  ...financeBookingRoutes,
  ...financeBankRoutes,
  ...financeImportRoutes,
  ...financeReportRoutes,
  ...financeMailRoutes,
  ...financeReceiptRoutes,
  ...financePairRoutes,
];
