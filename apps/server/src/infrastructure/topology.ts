import type { InfrastructureGraph } from '@whombat/core';
import type { Services } from '../services';

/** Automatic investigations need paths, never live sessions. Keep the service readers out of watcher startup. */
export async function recurringTopology(services: Services, burrowId: string): Promise<InfrastructureGraph> {
  const { infrastructureTopology } = await import('./graph');
  return infrastructureTopology(services, burrowId);
}
