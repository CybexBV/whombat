/**
 * Whether the phone shows Finance itself (docs/decisions/finance.md, “Finance on the phone”): for the box's owner while
 * Finance is on, on a box that answers every question the phone asks in place. Everywhere else Finance stays on the
 * web, as before.
 */
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useSessionProtocol } from '@whombat/client/react';
import { useBurrowBase } from './BurrowProvider';
import { financePhoneOn } from './financePhone';

export function usePhoneFinance(): boolean {
  const { slug } = useBurrowBase();
  const status = useFinanceStatus(slug);
  const protocol = useSessionProtocol();
  return financePhoneOn({ protocol, shown: status.shown });
}
