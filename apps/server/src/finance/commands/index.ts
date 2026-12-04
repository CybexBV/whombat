/**
 * Every Finance command, one list per part (`settings`, `documents`, `booking`, `bank`, `imports`, `reports`,
 * `mail`), receipts' own (`../receipts`), re-matching after bookings and the double check on costs, registered with the
 * pipeline in `commands/index.ts`.
 */
import type { CommandDef } from '../../commit/types';
import { financePairPayments, financePurchasePair } from '../booking/pairs-command';
import { financeRematchItems } from '../booking/rematch';
import { financeItemAnswer } from '../receipts/items';
import { financeReceiptType } from '../receipts/type';
import { FINANCE_BANK_COMMANDS } from './bank';
import { FINANCE_BOOKING_COMMANDS } from './booking';
import { FINANCE_DOCUMENT_COMMANDS } from './documents';
import { FINANCE_IMPORTS_COMMANDS } from './imports';
import { FINANCE_MAIL_COMMANDS } from './mail';
import { FINANCE_REPORTS_COMMANDS } from './reports';
import { FINANCE_SETTINGS_COMMANDS } from './settings';

export const FINANCE_COMMANDS: CommandDef[] = [
  ...FINANCE_SETTINGS_COMMANDS,
  ...FINANCE_DOCUMENT_COMMANDS,
  ...FINANCE_BOOKING_COMMANDS,
  ...FINANCE_BANK_COMMANDS,
  ...FINANCE_IMPORTS_COMMANDS,
  ...FINANCE_REPORTS_COMMANDS,
  ...FINANCE_MAIL_COMMANDS,
  financeReceiptType,
  financeItemAnswer,
  financeRematchItems,
  financePurchasePair,
  financePairPayments,
] as CommandDef[];
