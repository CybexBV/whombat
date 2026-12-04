/**
 * How a committed change to house automations reaches the engines: the commands call `houseAutomationsAfterCommit`,
 * and the house automation service (registered once per server) brings the engines in step after the commit. Kept
 * apart from the service so the commands don't import it.
 */
import type { HousePresenceState } from '@whombat/core';
import type { TxSession } from '../commit/types';
import type { Services } from '../services';

export interface HouseAutomationChange {
  /** The automation that changed; null when only the house's helpers, sequences or presence did. */
  automationId: string | null;
  /** A helper value the owner set: the engines take it at once. */
  helperId?: string;
  /** Someone's Home/Away/Unknown changed; `version` is when (the house service keeps the newest). */
  presence?: { personId: string; state: HousePresenceState; version: number };
  /** Multiple people's effective presence changed together (such as 12-hour staleness). */
  presenceUpdates?: { personId: string; state: HousePresenceState }[];
  /** Timestamp version shared by `presenceUpdates`. */
  presenceVersion?: number;
  /** People removed from automation presence (sharing turned off, House access revoked, or member removed). */
  presenceRemoved?: { personIds: string[]; all: Record<string, HousePresenceState>; version: number };
}

type Listener = (burrowId: string, change: HouseAutomationChange) => Promise<void>;

const listeners = new WeakMap<Services, Listener>();

/** The house automation service listens here (one per `Services`). */
export function onHouseAutomationsChanged(services: Services, listener: Listener | null): void {
  if (listener) listeners.set(services, listener);
  else listeners.delete(services);
}

/** After this commit, the engines take the change. */
export function houseAutomationsAfterCommit(
  ctx: TxSession,
  automationId: string | null,
  extra: Omit<HouseAutomationChange, 'automationId'> = {},
): void {
  const services = ctx.services;
  const burrowId = ctx.burrowId;
  ctx.after(async () => {
    await listeners.get(services)?.(burrowId, { automationId, ...extra });
  });
}
