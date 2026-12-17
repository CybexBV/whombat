/**
 * Every Finance route, one file per part (`settings`, `documents`, `todo`, `booking`, `bank`, `imports`, `reports`, `mail`,
 * `year-end`, `deadlines`, `bank-link`, `payment-rules`, `accountant`).
 * Each is made with `financeRoute` or `financeNotBuilt` (`../module`), so each checks the owner and the switch.
 */
import type { RouteDef } from '../../routes/define';
import { financeAiReadingRoutes } from '../ai-reading/routes';
import { financeReceiptRoutes } from '../receipts/routes';
import { financeAccountantRoutes } from './accountant';
import { financeBankRoutes } from './bank';
import { financeBankLinkRoutes } from './bank-link';
import { financeBookingRoutes } from './booking';
import { financeDeadlineRoutes } from './deadlines';
import { financeDocumentRoutes } from './documents';
import { financeImportRoutes } from './imports';
import { financeMailRoutes } from './mail';
import { financePairRoutes } from './pairs';
import { financePaymentRuleRoutes } from './payment-rules';
import { financeReportRoutes } from './reports';
import { financeSettingsRoutes } from './settings';
import { financeTodoRoutes } from './todo';
import { financeVatFilingRoutes } from './vat-filing';
import { financeYearEndRoutes } from './year-end';

export const financeRoutes: RouteDef[] = [
  ...financeSettingsRoutes,
  ...financeDocumentRoutes,
  ...financeTodoRoutes,
  ...financeBookingRoutes,
  ...financeBankRoutes,
  ...financeImportRoutes,
  ...financeReportRoutes,
  ...financeMailRoutes,
  ...financeYearEndRoutes,
  ...financeDeadlineRoutes,
  ...financeReceiptRoutes,
  ...financeBankLinkRoutes,
  ...financePairRoutes,
  ...financePaymentRuleRoutes,
  ...financeAiReadingRoutes,
  ...financeVatFilingRoutes,
  ...financeAccountantRoutes,
];
