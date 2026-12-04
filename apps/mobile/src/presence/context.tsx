/**
 * What the sharing switch needs from the phone, for the Whombat that is open: its name in the engine, what the phone
 * allows, the way to ask and to open Settings, and the engine. The signed-in app gives the real one (`ApplianceRoot`);
 * without one (the demo world) the switch says this phone can't share Home or Away.
 */
import { createContext, useContext } from 'react';
import type { PresenceEngine } from './engine';
import type { PresenceAccess, PresenceTarget } from './model';

/** The open Whombat as the engine names it. */
export type PresenceHere = Pick<
  PresenceTarget,
  'key' | 'orgId' | 'device' | 'peerId' | 'registry' | 'community'
>;

export interface PresencePhone {
  here: PresenceHere;
  access(): Promise<PresenceAccess>;
  /** Asks the phone for location, “While using” first, then “Always”. */
  ask(): Promise<PresenceAccess>;
  openSettings(): void;
  engine: Pick<PresenceEngine, 'targets' | 'subscribe' | 'start' | 'stop' | 'update'>;
}

export const PresencePhoneContext = createContext<PresencePhone | null>(null);

export function usePresencePhone(): PresencePhone | null {
  return useContext(PresencePhoneContext);
}
