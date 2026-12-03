/**
 * Every Finance route, one file per part (`settings`, `documents`, `todo`, `booking`, `bank`, `imports`, `reports`, `mail`,
 * `bank-link`).
 * Each is made with `financeRoute` or `financeNotBuilt` (`../module`), so each checks the owner and the switch.
 */
import type { RouteDef } from '../../routes/define';
import { financeBankRoutes } from './bank';
import { financeBankLinkRoutes } from './bank-link';
import { financeBookingRoutes } from './booking';
import { financeDocumentRoutes } from './documents';
import { financeImportRoutes } from './imports';
import { financeMailRoutes } from './mail';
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
  ...financeBankLinkRoutes,
];
