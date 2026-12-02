/**
 * Whether Finance shows, on its own: the web shell's sidebar and Settings' list read only this, and importing it from
 * `./react` would put every Finance screen's hook in the page's first download.
 */
import { api } from '@whombat/core/contracts';
import { useSessionProtocol } from '../react/context';
import { useMyRole } from '../react/members';
import { queryHook } from '../react/queries';
import { financeFilesShown } from './files';
import { financeAvailable, financeShown } from './index';

const useStatusQuery = queryHook(api.finance.status);

/**
 * Finance on this Whombat for this viewer: whether the box can have it (`available`: the owner, a box that speaks it),
 * whether the place shows (`shown`: and it is on), and the status itself. Nothing is asked of a box that can't have it
 * or by anyone but its owner.
 */
export function useFinanceStatus(burrow: string | null | undefined) {
  const protocol = useSessionProtocol();
  const role = useMyRole(burrow);
  const owner = role.known && role.role === 'owner';
  const available = financeAvailable({ protocol, owner });
  const query = useStatusQuery(available && burrow ? { params: { burrow } } : null, {
    retry: false,
    staleTime: 60_000,
  });
  return {
    available,
    shown: financeShown({ protocol, owner, enabled: query.data?.enabled }),
    /** Whether Files shows the Finance folder (`financeFilesShown`). */
    files: financeFilesShown({ protocol, owner, enabled: query.data?.enabled }),
    ...query,
  };
}
