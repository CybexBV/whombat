/**
 * Whether an everyday ask offers *Yes, tonight* (a yes that runs in the Whombat's quiet hours for changes), the rule the
 * web and the phone share. Pure.
 */
import type { Approval } from '@whombat/core';
import { isFinanceCard } from './financeCard';
import { teamReportDraftOf } from './teamReports';

/**
 * Not for the assistant's draft report or a Finance step, which run now or not at all, nor for a fix card (`yes:
 * 'fix'`), which asks *Fix it* · *Not now*: a fix is a pull request reviewed before it merges, nothing to hold for the
 * quiet hours.
 */
export function approvalOffersTonight(approval: Pick<Approval, 'action' | 'state' | 'yes'>): boolean {
  return teamReportDraftOf(approval) === null && !isFinanceCard(approval) && approval.yes !== 'fix';
}
