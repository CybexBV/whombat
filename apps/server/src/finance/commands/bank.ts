/**
 * Bank statements and lines: ignoring, restoring and proposing a booking for a line (docs/architecture/finance.md). Built by a later part of Finance: its commands are made with
 * `financeCommand` (`../module`), so they check the owner and the switch, and are listed here.
 */
import type { CommandDef } from '../../commit/types';

export const FINANCE_BANK_COMMANDS: CommandDef[] = [];
