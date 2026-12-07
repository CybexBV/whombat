/**
 * Every Finance command, one list per part (`settings`, `periods`, `documents`, `booking`, `bank`, `imports`,
 * `reports`, `mail`, `year-end`, `deadlines`, the bank link's in `../bank-link`, the assistant's help with To do in
 * `../assistant`), the ECB rates' store
 * (`fx/rates.ts`), receipts' own (`../receipts`), re-matching after bookings and the double check on costs,
 * registered with the pipeline in `commands/index.ts`.
 */
import type { CommandDef } from '../../commit/types';
import { FINANCE_AI_READING_COMMANDS } from '../ai-reading/commands';
import { financeAddDocument } from '../assistant/add-document';
import { financeAnswerBatch } from '../assistant/answers';
import { FINANCE_BANK_LINK_COMMANDS } from '../bank-link/commands';
import { financePairPayments, financePurchasePair } from '../booking/pairs-command';
import { financeRematchItems } from '../booking/rematch';
import { financeStoreFxRates } from '../fx/rates';
import { financeItemAnswer, financeItemAnswers } from '../receipts/items';
import { financeReceiptType } from '../receipts/type';
import { FINANCE_VAT_FILING_COMMANDS } from '../vat-filing/commands';
import { FINANCE_BANK_COMMANDS } from './bank';
import { FINANCE_BOOKING_COMMANDS } from './booking';
import { FINANCE_DEADLINE_COMMANDS } from './deadlines';
import { FINANCE_DOCUMENT_COMMANDS } from './documents';
import { FINANCE_IMPORTS_COMMANDS } from './imports';
import { FINANCE_MAIL_COMMANDS } from './mail';
import { FINANCE_PERIOD_COMMANDS } from './periods';
import { FINANCE_REPORTS_COMMANDS } from './reports';
import { FINANCE_SETTINGS_COMMANDS } from './settings';
import { FINANCE_SETUP_COMMANDS } from './setup';
import { FINANCE_YEAR_END_COMMANDS } from './year-end';

export const FINANCE_COMMANDS: CommandDef[] = [
  ...FINANCE_SETTINGS_COMMANDS,
  ...FINANCE_PERIOD_COMMANDS,
  ...FINANCE_DOCUMENT_COMMANDS,
  ...FINANCE_BOOKING_COMMANDS,
  ...FINANCE_BANK_COMMANDS,
  ...FINANCE_IMPORTS_COMMANDS,
  ...FINANCE_REPORTS_COMMANDS,
  ...FINANCE_MAIL_COMMANDS,
  financeStoreFxRates,
  ...FINANCE_YEAR_END_COMMANDS,
  ...FINANCE_DEADLINE_COMMANDS,
  ...FINANCE_SETUP_COMMANDS,
  financeReceiptType,
  financeItemAnswer,
  financeItemAnswers,
  financeRematchItems,
  financePurchasePair,
  financePairPayments,
  ...FINANCE_BANK_LINK_COMMANDS,
  ...FINANCE_AI_READING_COMMANDS,
  ...FINANCE_VAT_FILING_COMMANDS,
  financeAnswerBatch,
  financeAddDocument,
] as CommandDef[];
