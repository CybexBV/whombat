/**
 * What booking does when an approved document booked its items (`itemsBooked`), after the approval committed: first
 * the payments the owner said are the same purchase as that document (`draftSamePurchasePayments`), then the payments
 * that surely pay what it booked, booked with it as one press would (`pairBookedItems`), then re-matching the waiting
 * payments that name its items (`rematchBookedItems`), so the owner's own answer goes before Whombat's.
 */
import { onFinanceHook } from '../hooks';
import { draftSamePurchasePayments } from './pairs-command';
import { rematchBookedItems } from './rematch';
import { pairBookedItems } from './sure-pairs';

export function listenForBookedItems(): () => void {
  return onFinanceHook('itemsBooked', async (services, event) => {
    try {
      await draftSamePurchasePayments(services, event);
    } finally {
      try {
        await pairBookedItems(services, event);
      } finally {
        await rematchBookedItems(services, event);
      }
    }
  });
}
