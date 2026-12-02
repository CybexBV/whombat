import type { Approval } from '@whombat/core';

/**
 * Whether an approval is one of the assistant's Finance cards (its action carries which Finance act it asks for). A
 * Finance step runs now or not at all: the box refuses a later time, so the apps offer no *Yes, tonight* for it.
 */
export function isFinanceCard(approval: Pick<Approval, 'action'>): boolean {
  const { action } = approval;
  return action.type === 'custom' && typeof action.params.data.finance === 'string';
}
