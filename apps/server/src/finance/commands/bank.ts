/**
 * Bank statements and lines: closing `paid_by_other` questions on lines naming another of the business's own accounts
 * (docs/architecture/finance.md). Ignoring, restoring and proposing a booking for a line live in `commands/booking.ts`.
 */
import type { CommandDef } from '../../commit/types';
import { financeCloseOwnAccountQuestions } from '../bank/own-accounts';

export const FINANCE_BANK_COMMANDS: CommandDef[] = [financeCloseOwnAccountQuestions];
