/**
 * The person's Whombats' agents on the open Whombat's screens (`knownAgents.ts`): the phone's registry, with All
 * Whombats' live word where it runs. Empty in the demo world, which has one Whombat and keeps no registry.
 */
import type { KnownAgentOf } from '@whombat/client';
import { useMemo } from 'react';
import { useAllSnapshots } from '../all/host';
import { useManaged } from '../managed/context';
import { knownAgentsOf } from './knownAgents';

export interface KnownAgents {
  /** The open Whombat's device id; null outside a managed Whombat. */
  device: string | null;
  /** Every Whombat the phone knows, this one too, each with its agent as last seen. */
  boxes: readonly KnownAgentOf[];
  /** “Keep both”: keeps this agent name on this phone; null where nothing is remembered. */
  keep: ((name: string) => void) | null;
}

const NONE: readonly KnownAgentOf[] = [];

export function useKnownAgents(): KnownAgents {
  const managed = useManaged();
  const pool = useAllSnapshots();
  // The managed value is new whenever the open Whombat's record changes (a name kept, an agent seen), so this reads
  // the registry again then.
  return useMemo(
    () => ({
      device: managed?.applianceId ?? null,
      boxes: managed?.knownWhombats ? knownAgentsOf(managed.knownWhombats(), pool) : NONE,
      keep: managed?.keepAgentName ?? null,
    }),
    [managed, pool],
  );
}
