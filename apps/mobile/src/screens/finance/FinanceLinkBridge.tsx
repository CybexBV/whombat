/**
 * Tells the phone's link handling whether the phone shows Finance (`navigation/financeLinks.ts`), so a Finance Inbox
 * item opens To do's questions here while it does and the web otherwise. Mounted once, for the owner, beside the
 * navigator; links go to the web again when it goes.
 */
import { useEffect } from 'react';
import { usePhoneFinance } from '../../data/usePhoneFinance';
import { setPhoneFinance } from '../../navigation/financeLinks';

export function FinanceLinkBridge() {
  const on = usePhoneFinance();
  useEffect(() => {
    setPhoneFinance(on);
    return () => setPhoneFinance(false);
  }, [on]);
  return null;
}
