/**
 * What booking does when an approved document booked its items (`itemsBooked`), after the approval committed: first
 * the payments the owner said are the same purchase as that document (`draftSamePurchasePayments`), then re-matching
 * the waiting payments that name its items (`rematchBookedItems`), so the owner's own answer goes before A2's rule.
 */
import { onFinanceHook } from '../hooks';
import { draftSamePurchasePayments } from './pairs-command';
import { rematchBookedItems } from './rematch';

export function listenForBookedItems(): () => void {
  return onFinanceHook('itemsBooked', async (services, event) => {
    try {
      await draftSamePurchasePayments(services, event);
    } finally {
      await rematchBookedItems(services, event);
    }
  });
}
