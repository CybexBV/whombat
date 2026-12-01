/**
 * Imports (audit files, opening balances, bank statements, payroll, the accountant's VAT figures): preview and run in chunks (docs/architecture/finance.md). Built by a later part of Finance: its commands are made with
 * `financeCommand` (`../module`), so they check the owner and the switch, and are listed here.
 */
import type { CommandDef } from '../../commit/types';

export const FINANCE_IMPORTS_COMMANDS: CommandDef[] = [];
