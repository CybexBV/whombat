/**
 * The bar's tabs on this phone now: the viewer's (a member has Chat and Settings) and All Whombats' when it is on. Our
 * bar, iOS's own bar and the navigator read the same answer.
 */
import { useMemo } from 'react';
import { useAllOn } from '../all/host';
import { tabsIn } from '../all/model';
import { tabsFor } from '../data/memberApp';
import { useRole } from '../data/role';
import type { Tab } from '../data/shell';

/** The bar's tabs in their order. */
export function useBarTabs(): readonly Tab[] {
  const { role } = useRole();
  const all = useAllOn();
  return useMemo(() => tabsIn(all, tabsFor(role)), [all, role]);
}
