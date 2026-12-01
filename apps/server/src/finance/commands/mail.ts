/**
 * Mail intake: the folders Finance reads invoices from, and reading them (docs/architecture/finance.md). Built by a later part of Finance: its commands are made with
 * `financeCommand` (`../module`), so they check the owner and the switch, and are listed here.
 */
import type { CommandDef } from '../../commit/types';

export const FINANCE_MAIL_COMMANDS: CommandDef[] = [];
