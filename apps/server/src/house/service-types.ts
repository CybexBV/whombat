/**
 * Shared types and member-reset listener registry for `HouseService`.
 * Split out of `service.ts` to keep the coordinator file compact; re-exported from `service.ts`.
 */
import type { HouseSnapshot, RealtimeEventOf } from '@whombat/core';
import type { Services } from '../services';
import type { HouseAlarmChange } from './alarm-runtime';
import type { HouseServiceAutomationPush } from './native-engine';

export type HouseLiveFrameTarget =
  | string
  | { sessionKey?: string; subKey: string; protocolMinor?: number; roomScreen?: boolean };

export interface PreparedLiveFrame {
  event: RealtimeEventOf<'house.update'>;
  /** Advances session sequence, throttle timestamp, and diff baselines once the frame is accepted for send. */
  commit: () => void;
}

export type SnapshotLoader = (
  services: Services,
  burrowId: string,
  options?: {
    resolveCausesForRoomId?: string | null;
    resolveCausesForRoomIds?: readonly string[];
    deviceIds?: readonly string[];
  },
) => Promise<HouseSnapshot | null>;

export interface HouseMemberResetEvent {
  burrowId: string;
  principalId: string;
  houseId: string;
  revision: number;
  serverStartId: string;
  hasSee: boolean;
  at: string;
}

export type MemberResetListener = (event: HouseMemberResetEvent) => void;

const memberResetListeners = new WeakMap<Services, Set<MemberResetListener>>();

/** Subscribes to per-member House permission reset notifications for `services` (survives service swaps in tests). */
export function onHouseMemberReset(services: Services, listener: MemberResetListener): () => void {
  let set = memberResetListeners.get(services);
  if (!set) {
    set = new Set();
    memberResetListeners.set(services, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

/** Reads the active member-reset listeners for `services` (internal to `HouseService`). */
export function getHouseMemberResetListeners(services: Services): Set<MemberResetListener> | undefined {
  return memberResetListeners.get(services);
}

/** What the house automations listen to: the house service connected, what it says about them, a source's states. */
export interface HouseAutomationHooks {
  onConnected(): void;
  onPush(push: HouseServiceAutomationPush): void;
  onStateChanged(sourceId: string): void;
  /** A native device emitted a momentary event (button press, dimmer click, doorbell ring) with its kind. */
  onDeviceEvent?(sourceId: string, externalId: string, eventKind: string, atMs: number): void;
  /** Whombat's own alarm changed state: the state it changed to, and the automation that changed it, if one did. */
  onAlarmChanged?(burrowId: string, change: HouseAlarmChange): void;
}
