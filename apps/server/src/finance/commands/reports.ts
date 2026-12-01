/**
 * Reports' changes: explaining a difference with the accountant's figures and setting the accountant's VAT return (docs/architecture/finance.md). Built by a later part of Finance: its commands are made with
 * `financeCommand` (`../module`), so they check the owner and the switch, and are listed here.
 */
import type { CommandDef } from '../../commit/types';

export const FINANCE_REPORTS_COMMANDS: CommandDef[] = [];
