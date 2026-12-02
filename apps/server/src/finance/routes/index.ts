/**
 * Every Finance route, one file per part (`settings`, `documents`, `booking`, `bank`, `imports`, `reports`, `mail`).
 * Each is made with `financeRoute` or `financeNotBuilt` (`../module`), so each checks the owner and the switch.
 */
import type { RouteDef } from '../../routes/define';
import { financeBankRoutes } from './bank';
import { financeBookingRoutes } from './booking';
import { financeDocumentRoutes } from './documents';
import { financeImportRoutes } from './imports';
import { financeMailRoutes } from './mail';
import { financeReportRoutes } from './reports';
import { financeSettingsRoutes } from './settings';

export const financeRoutes: RouteDef[] = [
  ...financeSettingsRoutes,
  ...financeDocumentRoutes,
  ...financeBookingRoutes,
  ...financeBankRoutes,
  ...financeImportRoutes,
  ...financeReportRoutes,
  ...financeMailRoutes,
];
