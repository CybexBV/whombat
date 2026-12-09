import { useQueryClient } from '@tanstack/react-query';
import type { AnyEndpoint } from '@whombat/core/contracts';
import type { CommitResult, ResponseData } from '../http/types';
import { useApiMutation } from '../react/mutations';
import { invalidateHosts } from './apply';

export const AFTER: Partial<Record<string, readonly string[]>> = {
  'hosts.guestAction': ['hosts.getGuest', 'hosts.listGuests', 'hosts.getServer', 'hosts.manageRead'],
  'hosts.manage': [
    'hosts.manageRead',
    'hosts.getGuest',
    'hosts.listGuests',
    'hosts.getServer',
    'hosts.fleet',
  ],
  // A new name shows in the sidebar and on Home too.
  'hosts.updateServer': ['hosts.serverSettings', 'hosts.getServer', 'hosts.fleet', 'home.overview'],
  'hosts.removeServer': ['hosts.fleet', 'hosts.status', 'home.overview'],
  'hosts.serverAction': ['hosts.getServer', 'hosts.fleet'],
  // A Mac's screen step changes what its page says (the password, the lock, the helper).
  'hosts.screen': ['hosts.getServer'],
  // An on-request disk breakdown updates what the Storage tab shows.
  'hosts.diskUsage': ['hosts.getServer'],
  // Update now also clears the halt.
  'hosts.updateAgent': ['hosts.serverSettings', 'hosts.getServer', 'hosts.agentSettings', 'hosts.fleet'],
  'hosts.updateAgentSettings': ['hosts.agentSettings', 'hosts.serverSettings'],
  'hosts.ackAlert': ['hosts.listAlerts', 'hosts.fleet', 'hosts.getServer', 'home.overview', 'watch.list'],
  'hosts.unackAlert': ['hosts.listAlerts', 'hosts.fleet', 'hosts.getServer', 'home.overview', 'watch.list'],
  'hosts.createMaintenance': ['hosts.listMaintenance', 'hosts.fleet', 'hosts.getServer'],
  'hosts.removeMaintenance': ['hosts.listMaintenance', 'hosts.fleet', 'hosts.getServer'],
  'hosts.createCheck': ['hosts.listChecks'],
  'hosts.updateCheck': ['hosts.listChecks'],
  'hosts.removeCheck': ['hosts.listChecks'],
  'hosts.createEnrollment': ['hosts.listEnrollments'],
  'hosts.approveEnrollment': ['hosts.listEnrollments', 'hosts.fleet', 'hosts.status', 'home.overview'],
  'hosts.rejectEnrollment': ['hosts.listEnrollments', 'home.overview'],
  'hosts.repoint': ['hosts.addressChange', 'home.overview'],
};

/**
 * A hosts change (`useHostsChange(api.hosts.manage).mutateAsync({params, body})`): resolves to its `CommitResult`
 * and, when it went through, refetches the reads it touches.
 */
export function useHostsChange<E extends AnyEndpoint>(ep: E) {
  const qc = useQueryClient();
  return useApiMutation(ep, {
    onSuccess: (result: CommitResult<ResponseData<E>>) => {
      if (result.status === 'ok') invalidateHosts(qc, AFTER[ep.id] ?? []);
    },
  });
}
